"""Zero-dependency RFC 8439 ChaCha20-Poly1305 AEAD secret vault and checkpoint sealer.

Implements in pure Python 3.10+ standard library (zero third-party packages):
  - RFC 8439 ChaCha20 stream cipher, Poly1305 one-time MAC, and ChaCha20-Poly1305 AEAD
    with constant-time tag verification prior to decryption.
  - RFC 5869 HKDF-SHA256 and PBKDF2-HMAC-SHA256 (>= 600,000 iterations) domain-separated KDFs.
  - Symlink-safe, TOCTOU-free filesystem helpers (`ensure_secure_dir`, `atomic_write_0600`,
    `atomic_write_mode`) enforcing mode bits before writing bytes to disk.
  - Host master key resolution (`$CREDENTIALS_DIRECTORY/open_vgpu_master_key`,
    `OPEN_VGPU_MASTER_KEY_FILE`, or 0400 `<state_dir>/.master.key`).
  - Purpose-bound secret envelopes (`seal_secret_envelope`, `open_secret_envelope`) and
    chunked `O_NOFOLLOW` SHA-256 directory/checkpoint sealing (`seal_artifact_manifest`,
    `verify_artifact_manifest`).
"""
from __future__ import annotations

import base64
import binascii
import errno
import hashlib
import hmac
import json
import os
import secrets
import stat
import struct
import time
from pathlib import Path
from typing import Any

from .errors import Error

ENVELOPE_SCHEMA = "open_vgpu.secret.envelope.v1"
SEAL_SCHEMA = "open_vgpu.artifact.seal.v1"
MIN_PBKDF2_ITERATIONS = 600_000
PBKDF2_ITERATIONS = 600_000

_MASK32 = 0xFFFFFFFF
_CHACHA_CONSTANTS = (0x61707865, 0x3320646E, 0x79622D32, 0x6B206574)
_POLY1305_P = (1 << 130) - 5
_CHUNK_BYTES = 4 * 1024 * 1024


def _rotl32(value: int, shift: int) -> int:
    return ((value << shift) & _MASK32) | (value >> (32 - shift))


def _quarter_round(state: list[int], a: int, b: int, c: int, d: int) -> None:
    state[a] = (state[a] + state[b]) & _MASK32
    state[d] ^= state[a]
    state[d] = _rotl32(state[d], 16)

    state[c] = (state[c] + state[d]) & _MASK32
    state[b] ^= state[c]
    state[b] = _rotl32(state[b], 12)

    state[a] = (state[a] + state[b]) & _MASK32
    state[d] ^= state[a]
    state[d] = _rotl32(state[d], 8)

    state[c] = (state[c] + state[d]) & _MASK32
    state[b] ^= state[c]
    state[b] = _rotl32(state[b], 7)


def chacha20_block(key: bytes, counter: int, nonce: bytes) -> bytes:
    """RFC 8439 Section 2.3 ChaCha20 64-byte block function."""
    if not isinstance(key, (bytes, bytearray, memoryview)) or len(key) != 32:
        raise ValueError("ChaCha20 key must be exactly 32 bytes")
    if not isinstance(nonce, (bytes, bytearray, memoryview)) or len(nonce) != 12:
        raise ValueError("ChaCha20 nonce must be exactly 12 bytes")
    if isinstance(counter, bool) or not isinstance(counter, int) or not (0 <= counter <= _MASK32):
        raise ValueError("ChaCha20 block counter must be a 32-bit unsigned integer")

    key_words = struct.unpack("<8I", bytes(key))
    nonce_words = struct.unpack("<3I", bytes(nonce))
    init = [
        *_CHACHA_CONSTANTS,
        *key_words,
        counter & _MASK32,
        *nonce_words,
    ]
    working = list(init)
    for _ in range(10):
        _quarter_round(working, 0, 4, 8, 12)
        _quarter_round(working, 1, 5, 9, 13)
        _quarter_round(working, 2, 6, 10, 14)
        _quarter_round(working, 3, 7, 11, 15)
        _quarter_round(working, 0, 5, 10, 15)
        _quarter_round(working, 1, 6, 11, 12)
        _quarter_round(working, 2, 7, 8, 13)
        _quarter_round(working, 3, 4, 9, 14)
    return struct.pack("<16I", *((working[i] + init[i]) & _MASK32 for i in range(16)))


def chacha20_xor(key: bytes, counter: int, nonce: bytes, data: bytes) -> bytes:
    """RFC 8439 Section 2.4 ChaCha20 stream encryption and decryption."""
    if not isinstance(key, (bytes, bytearray, memoryview)) or len(key) != 32:
        raise ValueError("ChaCha20 key must be exactly 32 bytes")
    if not isinstance(nonce, (bytes, bytearray, memoryview)) or len(nonce) != 12:
        raise ValueError("ChaCha20 nonce must be exactly 12 bytes")
    if isinstance(counter, bool) or not isinstance(counter, int) or not (0 <= counter <= _MASK32):
        raise ValueError("ChaCha20 block counter must be a 32-bit unsigned integer")
    raw = bytes(data)
    if not raw:
        return b""
    n_blocks = (len(raw) + 63) // 64
    if counter + n_blocks > _MASK32 + 1:
        raise ValueError("ChaCha20 message exceeds 32-bit block counter limit")
    out = bytearray(len(raw))
    key_b = bytes(key)
    nonce_b = bytes(nonce)
    for blk_idx in range(n_blocks):
        ks = chacha20_block(key_b, counter + blk_idx, nonce_b)
        start = blk_idx * 64
        chunk = raw[start : start + 64]
        k_int = int.from_bytes(ks[: len(chunk)], "little")
        c_int = int.from_bytes(chunk, "little")
        out[start : start + len(chunk)] = (c_int ^ k_int).to_bytes(len(chunk), "little")
    return bytes(out)


def poly1305_mac(msg: bytes, otk: bytes) -> bytes:
    """RFC 8439 Section 2.5 Poly1305 one-time authenticator returning a 16-byte tag."""
    if not isinstance(otk, (bytes, bytearray, memoryview)) or len(otk) != 32:
        raise ValueError("Poly1305 one-time key must be exactly 32 bytes")
    otk_b = bytes(otk)
    msg_b = bytes(msg)
    r = int.from_bytes(otk_b[:16], "little") & 0x0FFFFFFC0FFFFFFC0FFFFFFC0FFFFFFF
    s = int.from_bytes(otk_b[16:32], "little")
    acc = 0
    for offset in range(0, len(msg_b), 16):
        chunk = msg_b[offset : offset + 16]
        n = int.from_bytes(chunk + b"\x01", "little")
        acc = ((acc + n) * r) % _POLY1305_P
    tag_int = (acc + s) & ((1 << 128) - 1)
    return tag_int.to_bytes(16, "little")


def _pad16(data: bytes) -> bytes:
    rem = len(data) % 16
    return b"" if rem == 0 else (b"\x00" * (16 - rem))


def _aead_mac_input(aad: bytes, ciphertext: bytes) -> bytes:
    return (
        aad
        + _pad16(aad)
        + ciphertext
        + _pad16(ciphertext)
        + struct.pack("<QQ", len(aad), len(ciphertext))
    )


def aead_chacha20_poly1305_encrypt(
    key: bytes,
    nonce: bytes,
    plaintext: bytes,
    aad: bytes = b"",
) -> tuple[bytes, bytes]:
    """RFC 8439 Section 2.8 ChaCha20-Poly1305 AEAD encryption returning `(ciphertext, tag)`."""
    if not isinstance(key, (bytes, bytearray, memoryview)) or len(key) != 32:
        raise ValueError("AEAD key must be 32 bytes")
    if not isinstance(nonce, (bytes, bytearray, memoryview)) or len(nonce) != 12:
        raise ValueError("AEAD nonce must be 12 bytes")
    key_b = bytes(key)
    nonce_b = bytes(nonce)
    pt_b = bytes(plaintext)
    aad_b = bytes(aad)
    otk = chacha20_block(key_b, 0, nonce_b)[:32]
    ciphertext = chacha20_xor(key_b, 1, nonce_b, pt_b)
    tag = poly1305_mac(_aead_mac_input(aad_b, ciphertext), otk)
    return ciphertext, tag


def aead_chacha20_poly1305_decrypt(
    key: bytes,
    nonce: bytes,
    ciphertext: bytes,
    tag: bytes,
    aad: bytes = b"",
) -> bytes:
    """RFC 8439 Section 2.8 ChaCha20-Poly1305 AEAD decryption with constant-time MAC check first."""
    if not isinstance(key, (bytes, bytearray, memoryview)) or len(key) != 32:
        raise Error("crypto_auth_failed", "invalid AEAD key length", 403)
    if not isinstance(nonce, (bytes, bytearray, memoryview)) or len(nonce) != 12:
        raise Error("crypto_auth_failed", "invalid AEAD nonce length", 403)
    if not isinstance(tag, (bytes, bytearray, memoryview)) or len(tag) != 16:
        raise Error("crypto_auth_failed", "invalid AEAD authentication tag length", 403)
    key_b = bytes(key)
    nonce_b = bytes(nonce)
    ct_b = bytes(ciphertext)
    tag_b = bytes(tag)
    aad_b = bytes(aad)
    if (len(ct_b) + 63) // 64 > _MASK32:
        raise Error("crypto_auth_failed", "ciphertext exceeds ChaCha20 counter bound", 403)
    otk = chacha20_block(key_b, 0, nonce_b)[:32]
    expected_tag = poly1305_mac(_aead_mac_input(aad_b, ct_b), otk)
    if not hmac.compare_digest(expected_tag, tag_b):
        raise Error("crypto_auth_failed", "ChaCha20-Poly1305 authentication tag mismatch", 403)
    return chacha20_xor(key_b, 1, nonce_b, ct_b)


def hkdf_sha256(ikm: bytes, *, salt: bytes, info: bytes, length: int = 32) -> bytes:
    """RFC 5869 HKDF-SHA256 Extract-and-Expand."""
    if isinstance(length, bool) or not isinstance(length, int) or not (1 <= length <= 255 * 32):
        raise ValueError("invalid HKDF-SHA256 output length")
    ikm_b = bytes(ikm)
    salt_b = bytes(salt) if salt else (b"\x00" * 32)
    info_b = bytes(info)
    prk = hmac.new(salt_b, ikm_b, hashlib.sha256).digest()
    okm = bytearray()
    prev = b""
    counter = 1
    while len(okm) < length:
        prev = hmac.new(prk, prev + info_b + bytes([counter]), hashlib.sha256).digest()
        okm.extend(prev)
        counter += 1
    return bytes(okm[:length])


def derive_key_pbkdf2(
    passphrase: str | bytes,
    *,
    salt: bytes,
    purpose: str,
    iterations: int = PBKDF2_ITERATIONS,
) -> bytes:
    """Derive a 256-bit AEAD key via PBKDF2-HMAC-SHA256 (>= 600,000 iters) + HKDF domain separation."""
    if not isinstance(salt, (bytes, bytearray, memoryview)) or len(salt) < 16:
        raise Error("invalid_envelope", "PBKDF2 salt must be at least 16 bytes", 400)
    if isinstance(iterations, bool) or not isinstance(iterations, int) or iterations < MIN_PBKDF2_ITERATIONS:
        raise Error(
            "weak_kdf_params",
            f"PBKDF2 iterations must be >= {MIN_PBKDF2_ITERATIONS}",
            400,
        )
    if not isinstance(purpose, str) or not purpose.strip():
        raise Error("invalid_envelope", "key derivation purpose must be non-empty", 400)
    raw_pass = passphrase.encode("utf-8") if isinstance(passphrase, str) else bytes(passphrase)
    if not raw_pass:
        raise Error("passphrase_required", "passphrase must not be empty", 400)
    salt_b = bytes(salt)
    mk = hashlib.pbkdf2_hmac("sha256", raw_pass, salt_b, iterations, dklen=32)
    return hkdf_sha256(
        mk,
        salt=salt_b,
        info=f"open-vgpu.aead.v1|{purpose}".encode("utf-8"),
        length=32,
    )


def ensure_secure_dir(
    directory: Path | str,
    *,
    mode: int = 0o700,
    error_code: str = "insecure_state_dir",
) -> Path:
    """Create or verify a non-symlink directory with restricted permissions (`0700` by default)."""
    d = Path(directory)
    if d.is_symlink():
        raise Error(error_code, f"refusing symlinked directory {d}", 503)
    d.mkdir(parents=True, exist_ok=True, mode=mode)
    try:
        st = os.lstat(d)
    except OSError as exc:
        raise Error(error_code, f"cannot stat directory {d}: {exc}", 503) from None
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
        raise Error(error_code, f"{d} must be a non-symlink directory", 503)
    euid = os.geteuid()
    if st.st_uid not in {0, euid}:
        raise Error(error_code, f"directory {d} is owned by unexpected UID {st.st_uid}", 503)
    if st.st_uid == euid and stat.S_IMODE(st.st_mode) != mode:
        os.chmod(d, mode)
    return d


def atomic_write_mode(
    dest: Path | str,
    payload: bytes,
    *,
    mode: int = 0o600,
    secure_parent: bool = False,
    parent_mode: int = 0o700,
    error_code: str = "insecure_file_path",
) -> Path:
    """Atomically write `payload` via an `O_CREAT | O_EXCL | O_NOFOLLOW` temporary file."""
    target = Path(dest)
    parent = target.parent
    if parent.is_symlink():
        raise Error(error_code, f"refusing symlinked parent directory {parent}", 503)
    if secure_parent:
        ensure_secure_dir(parent, mode=parent_mode, error_code=error_code)
    elif not parent.exists():
        parent.mkdir(parents=True, exist_ok=True, mode=parent_mode)
    try:
        pst = os.lstat(parent)
    except OSError as exc:
        raise Error(error_code, f"cannot stat parent directory {parent}: {exc}", 503) from None
    if stat.S_ISLNK(pst.st_mode) or not stat.S_ISDIR(pst.st_mode):
        raise Error(error_code, f"parent path {parent} is not a real directory", 503)
    if target.is_symlink():
        raise Error(error_code, f"refusing to overwrite symlink at {target}", 503)

    data = bytes(payload)
    tmp = parent / f".{target.name}.{os.getpid()}.{secrets.token_hex(8)}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    # Create temp file 0600 initially so partially written bytes are never group/world-readable.
    try:
        fd = os.open(str(tmp), flags, 0o600)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error(error_code, f"refusing symlink temporary path {tmp}", 503) from None
        raise
    try:
        os.fchmod(fd, 0o600)
        view = memoryview(data)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
        os.fsync(fd)
        if mode != 0o600:
            os.fchmod(fd, mode)
    except BaseException:
        os.close(fd)
        try:
            tmp.unlink()
        except OSError:
            pass
        raise
    os.close(fd)
    if target.is_symlink():
        try:
            tmp.unlink()
        except OSError:
            pass
        raise Error(error_code, f"refusing to replace symlink at {target}", 503)
    os.replace(tmp, target)
    return target


def atomic_write_0600(
    dest: Path | str,
    payload: bytes,
    *,
    secure_parent: bool = False,
    error_code: str = "insecure_file_path",
) -> Path:
    """Atomically write a private `0600` file with mode enforced before writing a single byte."""
    return atomic_write_mode(
        dest,
        payload,
        mode=0o600,
        secure_parent=secure_parent,
        parent_mode=0o700,
        error_code=error_code,
    )


def _decode_master_key_bytes(raw_data: bytes, source: Path) -> bytes:
    if len(raw_data) == 32:
        return raw_data
    stripped = raw_data.strip()
    if len(stripped) == 64:
        try:
            return bytes.fromhex(stripped.decode("ascii"))
        except (UnicodeDecodeError, ValueError):
            pass
    try:
        text = stripped.decode("ascii")
        pad = "=" * ((4 - (len(text) % 4)) % 4)
        decoded = base64.urlsafe_b64decode(text + pad)
    except (UnicodeDecodeError, binascii.Error, ValueError) as exc:
        raise Error("invalid_key_file", f"master key {source} has invalid encoding: {exc}", 503) from None
    if len(decoded) != 32:
        raise Error("invalid_key_file", f"master key {source} must decode to 32 bytes", 503)
    return decoded


def _open_verified_master_key(cand: Path, *, euid: int, must_exist: bool) -> bytes | None:
    if cand.is_symlink():
        raise Error("insecure_key_file", f"refusing symlinked master key {cand}", 503)
    if not cand.exists():
        if must_exist:
            raise Error("invalid_key_file", f"OPEN_VGPU_MASTER_KEY_FILE {cand} does not exist", 503)
        return None
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(cand), flags)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_key_file", f"refusing symlinked master key {cand}", 503) from None
        if exc.errno == errno.ENOENT and not must_exist:
            return None
        raise Error("insecure_key_file", f"cannot open master key {cand}: {exc}", 503) from None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise Error("insecure_key_file", f"master key {cand} must be a regular file", 503)
        if (st.st_mode & 0o077) != 0:
            raise Error(
                "insecure_key_file",
                f"master key {cand} must not grant group or world permissions",
                503,
            )
        if st.st_uid not in {0, euid}:
            raise Error(
                "insecure_key_file",
                f"master key {cand} is owned by unexpected UID {st.st_uid}",
                503,
            )
        raw = os.read(fd, 512)
    finally:
        os.close(fd)
    return _decode_master_key_bytes(raw, cand)


def load_or_create_host_master_key(state_dir: Path | str) -> bytes:
    """Resolve 32-byte host master key from systemd credentials, env key file, or 0400 local key."""
    candidates: list[tuple[Path, bool]] = []
    cred_dir = os.environ.get("CREDENTIALS_DIRECTORY", "").strip()
    if cred_dir:
        candidates.append((Path(cred_dir) / "open_vgpu_master_key", False))
    env_kf = os.environ.get("OPEN_VGPU_MASTER_KEY_FILE", "").strip()
    if env_kf:
        candidates.append((Path(env_kf), True))
    st_dir = ensure_secure_dir(Path(state_dir))
    local_kf = st_dir / ".master.key"
    candidates.append((local_kf, False))

    euid = os.geteuid()
    for cand, must_exist in candidates:
        existing = _open_verified_master_key(cand, euid=euid, must_exist=must_exist)
        if existing is not None:
            return existing

    fresh = secrets.token_bytes(32)
    encoded = base64.urlsafe_b64encode(fresh) + b"\n"
    staged = st_dir / f".master.key.{os.getpid()}.{secrets.token_hex(8)}.tmp"
    atomic_write_mode(staged, encoded, mode=0o400, secure_parent=True, error_code="insecure_key_file")
    try:
        if local_kf.is_symlink():
            raise Error("insecure_key_file", f"refusing symlinked master key {local_kf}", 503)
        try:
            os.link(staged, local_kf)
            return fresh
        except FileExistsError:
            winner = _open_verified_master_key(local_kf, euid=euid, must_exist=True)
            assert winner is not None
            return winner
        except OSError as exc:
            if exc.errno not in {errno.EPERM, errno.ENOTSUP, getattr(errno, "EOPNOTSUPP", errno.ENOTSUP), errno.EXDEV}:
                raise Error("insecure_key_file", f"cannot publish master key {local_kf}: {exc}", 503) from None
            os.replace(staged, local_kf)
            return fresh
    finally:
        try:
            staged.unlink()
        except OSError:
            pass


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii")


def _b64u_decode(raw: Any, field: str) -> bytes:
    if not isinstance(raw, str) or not raw.strip():
        raise Error("invalid_envelope", f"envelope field {field!r} must be a non-empty string", 400)
    clean = raw.strip()
    pad = "=" * ((4 - (len(clean) % 4)) % 4)
    try:
        return base64.urlsafe_b64decode(clean + pad)
    except (binascii.Error, ValueError) as exc:
        raise Error("invalid_envelope", f"invalid base64url in {field!r}: {exc}", 400) from None


def seal_aead_envelope(
    plaintext: bytes,
    *,
    purpose: str,
    master_key: bytes | None = None,
    passphrase: str | None = None,
    iterations: int = PBKDF2_ITERATIONS,
) -> dict[str, Any]:
    """Encrypt payload bytes inside a purpose-bound RFC 8439 ChaCha20-Poly1305 AEAD JSON envelope."""
    if not isinstance(purpose, str) or not purpose.strip():
        raise Error("invalid_envelope", "envelope purpose must be a non-empty string", 400)
    if (master_key is None) == (passphrase is None):
        raise ValueError("provide exactly one of master_key or passphrase")

    salt = secrets.token_bytes(16)
    nonce = secrets.token_bytes(12)
    if passphrase is not None:
        kdf_name = "pbkdf2-hmac-sha256"
        iters = iterations
        aead_key = derive_key_pbkdf2(passphrase, salt=salt, purpose=purpose, iterations=iters)
    else:
        assert master_key is not None
        if not isinstance(master_key, (bytes, bytearray, memoryview)) or len(master_key) != 32:
            raise ValueError("master_key must be exactly 32 bytes")
        kdf_name = "hkdf-sha256"
        iters = 0
        aead_key = hkdf_sha256(
            bytes(master_key),
            salt=salt,
            info=f"open-vgpu.aead.v1|{purpose}".encode("utf-8"),
            length=32,
        )

    aad_obj = {
        "iterations": iters,
        "kdf": kdf_name,
        "purpose": purpose,
        "schema": ENVELOPE_SCHEMA,
    }
    aad = json.dumps(aad_obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
    ct, tag = aead_chacha20_poly1305_encrypt(aead_key, nonce, bytes(plaintext), aad=aad)
    return {
        "schema": ENVELOPE_SCHEMA,
        "aead": "chacha20-poly1305",
        "kdf": kdf_name,
        "iterations": iters,
        "purpose": purpose,
        "created_at": int(time.time()),
        "salt_b64": _b64u_encode(salt),
        "nonce_b64": _b64u_encode(nonce),
        "ciphertext_b64": _b64u_encode(ct),
        "tag_b64": _b64u_encode(tag),
    }


def open_aead_envelope(
    env_doc: dict[str, Any],
    *,
    expected_purpose: str,
    master_key: bytes | None = None,
    passphrase: str | None = None,
) -> bytes:
    """Verify purpose AAD and Poly1305 MAC in constant time, then decrypt the AEAD envelope."""
    if not isinstance(env_doc, dict):
        raise Error("invalid_envelope", "envelope must be a JSON object", 400)
    if env_doc.get("schema") != ENVELOPE_SCHEMA or env_doc.get("aead") != "chacha20-poly1305":
        raise Error("invalid_envelope", "unsupported cryptographic envelope schema or cipher", 400)
    if env_doc.get("purpose") != expected_purpose:
        raise Error(
            "envelope_purpose_mismatch",
            f"envelope purpose {env_doc.get('purpose')!r} does not match expected {expected_purpose!r}",
            403,
        )

    raw_iters = env_doc.get("iterations", 0)
    if isinstance(raw_iters, bool) or not isinstance(raw_iters, int) or raw_iters < 0:
        raise Error("invalid_envelope", "envelope iterations must be a non-negative integer", 400)

    salt = _b64u_decode(env_doc.get("salt_b64"), "salt_b64")
    nonce = _b64u_decode(env_doc.get("nonce_b64"), "nonce_b64")
    ct = _b64u_decode(env_doc.get("ciphertext_b64"), "ciphertext_b64")
    tag = _b64u_decode(env_doc.get("tag_b64"), "tag_b64")
    if len(salt) < 16:
        raise Error("invalid_envelope", "envelope salt must be at least 16 bytes", 400)
    if len(nonce) != 12:
        raise Error("invalid_envelope", "envelope nonce must be 12 bytes", 400)
    if len(tag) != 16:
        raise Error("crypto_auth_failed", "envelope authentication tag must be 16 bytes", 403)

    kdf_name = env_doc.get("kdf")
    if kdf_name == "pbkdf2-hmac-sha256":
        if passphrase is None:
            raise Error("passphrase_required", "passphrase required to unlock PBKDF2 envelope", 401)
        aead_key = derive_key_pbkdf2(
            passphrase,
            salt=salt,
            purpose=expected_purpose,
            iterations=raw_iters,
        )
    elif kdf_name == "hkdf-sha256":
        if raw_iters != 0:
            raise Error("invalid_envelope", "hkdf-sha256 envelope iterations must be 0", 400)
        if master_key is None or not isinstance(master_key, (bytes, bytearray, memoryview)) or len(master_key) != 32:
            raise Error("master_key_required", "32-byte master key required to unlock envelope", 401)
        aead_key = hkdf_sha256(
            bytes(master_key),
            salt=salt,
            info=f"open-vgpu.aead.v1|{expected_purpose}".encode("utf-8"),
            length=32,
        )
    else:
        raise Error("invalid_envelope", f"unsupported KDF {kdf_name!r}", 400)

    aad_obj = {
        "iterations": raw_iters,
        "kdf": kdf_name,
        "purpose": expected_purpose,
        "schema": ENVELOPE_SCHEMA,
    }
    aad = json.dumps(aad_obj, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return aead_chacha20_poly1305_decrypt(aead_key, nonce, ct, tag, aad=aad)


seal_secret_envelope = seal_aead_envelope
open_secret_envelope = open_aead_envelope


def _scan_artifact_directory(directory: Path | str) -> list[dict[str, Any]]:
    base = Path(directory)
    if base.is_symlink():
        raise Error("unsafe_checkpoint_symlink", f"refusing symlinked checkpoint directory {base}", 400)
    if not base.exists() or not base.is_dir():
        raise Error("checkpoint_dir_not_found", f"checkpoint directory {base} does not exist", 400)

    def _on_walk_error(exc: OSError) -> None:
        raise Error("checkpoint_unreadable_entry", f"cannot scan checkpoint directory: {exc}", 403) from None

    entries: list[dict[str, Any]] = []
    for root, dirnames, filenames in os.walk(base, topdown=True, followlinks=False, onerror=_on_walk_error):
        root_p = Path(root)
        if root_p.is_symlink():
            raise Error("unsafe_checkpoint_symlink", f"refusing symlinked subdirectory {root_p}", 400)
        dirnames.sort()
        for dname in dirnames:
            dp = root_p / dname
            if dp.is_symlink():
                raise Error("unsafe_checkpoint_symlink", f"refusing symlinked subdirectory {dp}", 400)
        for fname in sorted(filenames):
            fp = root_p / fname
            if fp.is_symlink():
                raise Error("unsafe_checkpoint_symlink", f"refusing symlink in checkpoint: {fp}", 400)
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            try:
                fd = os.open(str(fp), flags)
            except OSError as exc:
                if exc.errno == errno.ELOOP:
                    raise Error("unsafe_checkpoint_symlink", f"refusing symlink in checkpoint: {fp}", 400) from None
                if exc.errno in {errno.EACCES, errno.EPERM}:
                    raise Error("checkpoint_unreadable_entry", f"cannot read checkpoint file {fp}: {exc}", 403) from None
                raise
            h = hashlib.sha256()
            size = 0
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode):
                    raise Error("unsafe_checkpoint_file", f"non-regular file in checkpoint: {fp}", 400)
                while True:
                    chunk = os.read(fd, _CHUNK_BYTES)
                    if not chunk:
                        break
                    size += len(chunk)
                    h.update(chunk)
            finally:
                os.close(fd)
            entries.append({
                "relpath": fp.relative_to(base).as_posix(),
                "size": size,
                "sha256": h.hexdigest(),
            })
    entries.sort(key=lambda item: item["relpath"])
    return entries


def seal_artifact_manifest(
    directory: Path | str,
    *,
    master_key: bytes | None = None,
    passphrase: str | None = None,
    purpose: str = "checkpoint.seal.v1",
) -> dict[str, Any]:
    """Compute chunked `O_NOFOLLOW` SHA-256 digests of a directory and AEAD-seal the manifest."""
    files_meta = _scan_artifact_directory(directory)
    manifest = {
        "schema": SEAL_SCHEMA,
        "created_at": int(time.time()),
        "file_count": len(files_meta),
        "files": files_meta,
    }
    raw = json.dumps(manifest, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return seal_aead_envelope(
        raw,
        purpose=purpose,
        master_key=master_key,
        passphrase=passphrase,
    )


def verify_artifact_manifest(
    directory: Path | str,
    seal_doc: dict[str, Any],
    *,
    master_key: bytes | None = None,
    passphrase: str | None = None,
    purpose: str = "checkpoint.seal.v1",
) -> dict[str, Any]:
    """Verify AEAD seal authenticity and confirm all directory files match size and SHA-256."""
    raw = open_aead_envelope(
        seal_doc,
        expected_purpose=purpose,
        master_key=master_key,
        passphrase=passphrase,
    )
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise Error("invalid_envelope", f"corrupt sealed checkpoint manifest JSON: {exc}", 400) from None
    if not isinstance(manifest, dict) or manifest.get("schema") != SEAL_SCHEMA:
        raise Error("invalid_envelope", "unsupported sealed checkpoint manifest schema", 400)
    expected_list = manifest.get("files")
    if not isinstance(expected_list, list):
        raise Error("invalid_envelope", "sealed checkpoint manifest files must be a list", 400)

    expected_map: dict[str, tuple[int, str]] = {}
    for entry in expected_list:
        if (
            not isinstance(entry, dict)
            or not isinstance(entry.get("relpath"), str)
            or isinstance(entry.get("size"), bool)
            or not isinstance(entry.get("size"), int)
            or not isinstance(entry.get("sha256"), str)
        ):
            raise Error("invalid_envelope", "malformed file entry in checkpoint manifest", 400)
        expected_map[entry["relpath"]] = (entry["size"], entry["sha256"])

    actual_entries = _scan_artifact_directory(directory)
    actual_map = {e["relpath"]: (e["size"], e["sha256"]) for e in actual_entries}

    missing = sorted(rel for rel in expected_map if rel not in actual_map)
    extra = sorted(rel for rel in actual_map if rel not in expected_map)
    modified: list[str] = []
    for rel, (exp_size, exp_sha) in sorted(expected_map.items()):
        if rel not in actual_map:
            continue
        act_size, act_sha = actual_map[rel]
        if act_size != exp_size or not hmac.compare_digest(act_sha, exp_sha):
            modified.append(rel)

    if missing or extra or modified:
        reasons: list[str] = []
        if modified:
            reasons.append("modified=" + ",".join(modified))
        if missing:
            reasons.append("missing=" + ",".join(missing))
        if extra:
            reasons.append("extra=" + ",".join(extra))
        raise Error(
            "checkpoint_integrity_failed",
            "checkpoint verification failed (" + " ".join(reasons) + ")",
            403,
        )

    total_bytes = sum(sz for sz, _ in actual_map.values())
    return {
        "verified": True,
        "directory": str(Path(directory)),
        "file_count": len(actual_map),
        "total_bytes": total_bytes,
        "purpose": purpose,
    }
