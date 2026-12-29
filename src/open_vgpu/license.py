"""Cryptographic Ed25519 offline license verification & 3-tier Model A entitlement resolver.

Implements RFC 8032 Ed25519 verification in pure Python 3.10+ standard library (zero external deps):
  1. `open_vgpu_core` (Apache-2.0): 100% free & offline forever (static VRAM caps, MIG, K8s plugin).
  2. `nodus_fabric_free_sharing`: Nodus Fabric unlocked for free while idle-capacity sharing is active.
  3. `nodus_fabric_enterprise`: Offline Ed25519-signed commercial license (`nodus_lic_v1.<payload>.<sig>`)
     unlocking Nodus Fabric with ZERO idle-capacity sharing (air-gapped / enterprise fleets).
"""
from __future__ import annotations

import base64
import errno
import hashlib
import hmac
import json
import os
import stat
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .crypto import atomic_write_0600
from .errors import Error

# Official Nodus Compute Offline Enterprise Licensing Ed25519 Root Public Key (32 bytes, hex).
NODUS_ENTERPRISE_ROOT_PUBKEY_HEX = "efbdf06be3c26e008afc1678813378870c50e7841f1b3e495d539e3048bd1f6c"
LICENSE_PREFIX = "nodus_lic_v1"
GRACE_PERIOD_SECONDS = 14 * 86400
DEFAULT_SYSTEM_LICENSE_PATH = Path("/etc/nodus/enterprise-license.key")

# --- RFC 8032 Pure-Stdlib Ed25519 Curve Parameters ---
_P = (1 << 255) - 19
_L = (1 << 252) + 27742317777372353535851937790883648493
_D = (-121665 * pow(121666, _P - 2, _P)) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if x % 2 != 0:
        x = _P - x
    return x


_BY = (4 * pow(5, _P - 2, _P)) % _P
_BX = _xrecover(_BY)
_B = (_BX % _P, _BY % _P, 1, (_BX * _BY) % _P)


def _ed_add(pt1: tuple[int, int, int, int], pt2: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    x1, y1, z1, t1 = pt1
    x2, y2, z2, t2 = pt2
    a = (y1 - x1) * (y2 - x2) % _P
    b = (y1 + x1) * (y2 + x2) % _P
    c = (2 * t1 * t2 * _D) % _P
    dd = (2 * z1 * z2) % _P
    e = (b - a) % _P
    f = (dd - c) % _P
    g = (dd + c) % _P
    h = (b + a) % _P
    return ((e * f) % _P, (g * h) % _P, (f * g) % _P, (e * h) % _P)


def _ed_mul(pt: tuple[int, int, int, int], scalar: int) -> tuple[int, int, int, int]:
    res = (0, 1, 1, 0)
    cur = pt
    n = scalar
    while n > 0:
        if n & 1:
            res = _ed_add(res, cur)
        cur = _ed_add(cur, cur)
        n >>= 1
    return res


def _enc_point(pt: tuple[int, int, int, int]) -> bytes:
    x, y, z, _ = pt
    zi = pow(z, _P - 2, _P)
    xp = (x * zi) % _P
    yp = (y * zi) % _P
    return (yp | ((xp & 1) << 255)).to_bytes(32, "little")


_IDENTITY_ENC = _enc_point((0, 1, 1, 0))


def _dec_point(raw: bytes) -> tuple[int, int, int, int]:
    if len(raw) != 32:
        raise ValueError("invalid Ed25519 point length")
    n = int.from_bytes(raw, "little")
    y = n & ((1 << 255) - 1)
    xbit = (n >> 255) & 1
    if y >= _P:
        raise ValueError("Ed25519 y coordinate out of range")
    xx = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if (x * x - xx) % _P != 0:
        raise ValueError("point not on Ed25519 curve")
    if x == 0 and xbit == 1:
        raise ValueError("invalid x=0 sign bit")
    if (x & 1) != xbit:
        x = _P - x
    return (x, y, 1, (x * y) % _P)


def ed25519_verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    """Verify an RFC 8032 Ed25519 signature, rejecting torsion public keys in constant time."""
    if not isinstance(public_key, (bytes, bytearray)) or not isinstance(signature, (bytes, bytearray)):
        return False
    if len(public_key) != 32 or len(signature) != 64:
        return False
    s_int = int.from_bytes(signature[32:], "little")
    if s_int >= _L:
        return False
    try:
        a_pt = _dec_point(bytes(public_key))
        r_pt = _dec_point(bytes(signature[:32]))
    except ValueError:
        return False
    # Reject small-order torsion public keys ([8]A == neutral identity point).
    if hmac.compare_digest(_enc_point(_ed_mul(a_pt, 8)), _IDENTITY_ENC):
        return False
    k = int.from_bytes(hashlib.sha512(bytes(signature[:32]) + bytes(public_key) + bytes(message)).digest(), "little") % _L
    lhs = _enc_point(_ed_mul(_B, s_int))
    rhs = _enc_point(_ed_add(r_pt, _ed_mul(a_pt, k)))
    return hmac.compare_digest(lhs, rhs)


def _b64u_decode(s: str) -> bytes:
    pad = "=" * ((4 - (len(s) % 4)) % 4)
    return base64.urlsafe_b64decode(s + pad)


def _parse_iso_utc(ts: str) -> float:
    clean = ts.strip()
    if not clean:
        raise ValueError("empty timestamp")
    if clean.endswith("Z"):
        clean = clean[:-1] + "+00:00"
    dt = datetime.fromisoformat(clean)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def verify_enterprise_license(
    token: str,
    *,
    now_unix: float | None = None,
    gpu_count: int = 0,
    pubkey_hex: str = NODUS_ENTERPRISE_ROOT_PUBKEY_HEX,
) -> dict[str, Any]:
    """Cryptographically verify an offline Nodus Fabric Enterprise license token."""
    if not isinstance(token, str):
        raise Error("invalid_license_format", "license token must be a string", 400)
    if isinstance(gpu_count, bool) or not isinstance(gpu_count, int) or gpu_count < 0:
        raise Error("invalid_license_claims", "gpu_count must be a non-negative integer", 400)

    raw = token.strip()
    parts = raw.split(".")
    if len(parts) != 3 or parts[0] != LICENSE_PREFIX:
        raise Error("invalid_license_format", f"license must start with '{LICENSE_PREFIX}.<payload>.<signature>'", 400)

    try:
        payload_bytes = _b64u_decode(parts[1])
        sig_bytes = _b64u_decode(parts[2])
        pub_bytes = bytes.fromhex(pubkey_hex)
    except Exception as exc:
        raise Error("invalid_license_encoding", f"corrupt base64url/hex encoding: {exc}", 400) from None

    signed_message = f"{parts[0]}.{parts[1]}".encode("ascii")
    if not ed25519_verify(pub_bytes, signed_message, sig_bytes):
        raise Error("invalid_license_signature", "Ed25519 signature verification failed", 403)

    try:
        claims = json.loads(payload_bytes.decode("utf-8"))
    except Exception as exc:
        raise Error("invalid_license_payload", f"invalid JSON claims: {exc}", 400) from None

    if not isinstance(claims, dict):
        raise Error("invalid_license_claims", "license claims must be a JSON object", 400)
    raw_version = claims.get("version")
    if (
        claims.get("product") != "nodus_fabric_enterprise"
        or isinstance(raw_version, bool)
        or not isinstance(raw_version, int)
        or raw_version != 1
    ):
        raise Error("invalid_license_claims", "unsupported license product or schema version", 400)

    raw_max = claims.get("max_gpus")
    if isinstance(raw_max, bool) or not isinstance(raw_max, int) or raw_max < 1:
        raise Error("invalid_license_claims", "max_gpus must be an integer >= 1", 400)
    max_gpus = raw_max
    if gpu_count > max_gpus:
        raise Error(
            "license_gpu_limit_exceeded",
            f"host has {gpu_count} GPU(s), but license covers at most {max_gpus} GPU(s)",
            403,
        )

    for str_field in ("license_id", "org_id", "customer"):
        val = claims.get(str_field)
        if val is not None and not isinstance(val, str):
            raise Error("invalid_license_claims", f"{str_field} must be a string", 400)

    raw_features = claims.get("features")
    if raw_features is not None:
        if not isinstance(raw_features, list) or any(not isinstance(f, str) for f in raw_features):
            raise Error("invalid_license_claims", "features must be a list of strings", 400)

    raw_idle = claims.get("require_idle_sharing", False)
    if not isinstance(raw_idle, bool):
        raise Error("invalid_license_claims", "require_idle_sharing must be a boolean", 400)

    raw_exp = claims.get("expires_at")
    if not isinstance(raw_exp, str) or not raw_exp.strip():
        raise Error("invalid_license_claims", "expires_at must be an ISO-8601 timestamp string", 400)
    exp_str = raw_exp.strip()
    try:
        exp_ts = _parse_iso_utc(exp_str)
    except Exception:
        raise Error("invalid_license_claims", f"invalid expires_at timestamp {exp_str!r}", 400) from None

    now = time.time() if now_unix is None else float(now_unix)
    for opt_ts_field in ("issued_at", "not_before"):
        raw_opt_ts = claims.get(opt_ts_field)
        if raw_opt_ts is not None:
            if not isinstance(raw_opt_ts, str):
                raise Error("invalid_license_claims", f"{opt_ts_field} must be an ISO-8601 string", 400)
            try:
                parsed_opt_ts = _parse_iso_utc(raw_opt_ts)
            except Exception:
                raise Error("invalid_license_claims", f"invalid {opt_ts_field} timestamp", 400) from None
            if opt_ts_field == "not_before" and now + 300 < parsed_opt_ts:
                raise Error("invalid_license_claims", "license is not yet valid (not_before in future)", 400)

    in_grace = False
    if now > exp_ts:
        if now <= exp_ts + GRACE_PERIOD_SECONDS:
            in_grace = True
        else:
            raise Error("license_expired", f"enterprise license expired at {exp_str}", 403)

    return {
        "valid": True,
        "in_grace_period": in_grace,
        "tier": "nodus_fabric_enterprise",
        "license_id": claims.get("license_id") or "",
        "org_id": claims.get("org_id") or "",
        "customer": claims.get("customer") or "",
        "max_gpus": max_gpus,
        "expires_at": exp_str,
        "features": list(raw_features or []),
        "require_idle_sharing": raw_idle,
    }


def activate_enterprise_license(
    state_dir: Path,
    token: str,
    *,
    dest_path: Path | None = None,
    now_unix: float | None = None,
    pubkey_hex: str = NODUS_ENTERPRISE_ROOT_PUBKEY_HEX,
) -> dict[str, Any]:
    """Verify and atomically persist a 0600 offline Nodus Fabric Enterprise license key."""
    verified = verify_enterprise_license(token, now_unix=now_unix, pubkey_hex=pubkey_hex)
    dest = Path(dest_path) if dest_path is not None else (Path(state_dir) / "enterprise-license.key")
    atomic_write_0600(
        dest,
        (token.strip() + "\n").encode("utf-8"),
        secure_parent=(dest_path is None),
        error_code="insecure_license_file",
    )
    return {**verified, "license_file": str(dest)}


def _read_owned_regular_text(path: Path, max_bytes: int = 65536) -> str | None:
    try:
        if path.is_symlink():
            return None
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(str(path), flags)
    except OSError as exc:
        if exc.errno in {errno.ENOENT, errno.ELOOP}:
            return None
        return None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            return None
        if info.st_uid not in {0, os.geteuid()}:
            return None
        if stat.S_IMODE(info.st_mode) & 0o022:
            return None
        return os.read(fd, max_bytes).decode("utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    finally:
        os.close(fd)


def resolve_entitlement(
    state_dir: Path,
    *,
    gpu_count: int = 0,
    now_unix: float | None = None,
    system_license_path: Path = DEFAULT_SYSTEM_LICENSE_PATH,
    pubkey_hex: str = NODUS_ENTERPRISE_ROOT_PUBKEY_HEX,
) -> dict[str, Any]:
    """Determine active Model A tier (`nodus_fabric_enterprise` | `nodus_fabric_free_sharing` | `open_vgpu_core`).

    Never crashes running workloads: an expired or absent Fabric entitlement degrades cleanly to `open_vgpu_core`.
    """
    st_dir = Path(state_dir)
    candidates = [st_dir / "enterprise-license.key", Path(system_license_path)]
    license_warning = None
    for cand in candidates:
        lic_text = _read_owned_regular_text(cand)
        if lic_text is not None:
            try:
                ver = verify_enterprise_license(
                    lic_text,
                    now_unix=now_unix,
                    gpu_count=gpu_count,
                    pubkey_hex=pubkey_hex,
                )
                return {
                    "tier": "nodus_fabric_enterprise",
                    "fabric_unlocked": True,
                    "idle_sharing_required": False,
                    "license": ver,
                    "license_file": str(cand),
                }
            except Error as exc:
                license_warning = f"{exc.code}: {exc}"

    share_raw = _read_owned_regular_text(st_dir / "share-state.json")
    connect_raw = _read_owned_regular_text(st_dir / "connect.json")
    if share_raw is not None and connect_raw is not None:
        try:
            sh = json.loads(share_raw)
            conn = json.loads(connect_raw)
            if isinstance(sh, dict) and isinstance(conn, dict) and sh.get("sharing_enabled") is True:
                from .extension import probe_extension
                ext = probe_extension()
                runtime_verified = bool(ext.get("installed") and ext.get("healthy"))
                result: dict[str, Any] = {
                    "tier": "nodus_fabric_free_sharing",
                    "fabric_unlocked": True,
                    "fabric_runtime_verified": runtime_verified,
                    "idle_sharing_required": True,
                    "features": ["green_contexts", "vmm_balloon", "zero_lateral_security", "idle_payouts"],
                }
                if not runtime_verified:
                    result["runtime_note"] = "local share configuration present, Nodus Fabric socket not currently active"
                return result
        except Exception:
            pass

    out: dict[str, Any] = {
        "tier": "open_vgpu_core",
        "license_spdx": "Apache-2.0",
        "fabric_unlocked": False,
        "idle_sharing_required": False,
        "features": ["static_vram_slicing", "hami_env_compat", "k8s_device_plugin", "hardware_mig"],
        "upgrade_options": {
            "free_idle_sharing": "open-vgpu share on --token nodus_et_...",
            "commercial_enterprise": "open-vgpu license activate --file /etc/nodus/enterprise-license.key (mailto:enterprise@nodus-compute.ai)",
        },
    }
    if license_warning:
        out["license_warning"] = license_warning
    return out


def resolve_tier(
    state_dir: Path,
    *,
    gpu_count: int = 0,
    now_unix: float | None = None,
    system_license_path: Path = DEFAULT_SYSTEM_LICENSE_PATH,
    pubkey_hex: str = NODUS_ENTERPRISE_ROOT_PUBKEY_HEX,
) -> str:
    """Resolve short canonical tier identifier ('oss' | 'fabric_shared' | 'fabric_enterprise')."""
    ent = resolve_entitlement(
        Path(state_dir),
        gpu_count=gpu_count,
        now_unix=now_unix,
        system_license_path=system_license_path,
        pubkey_hex=pubkey_hex,
    )
    raw = ent.get("tier", "open_vgpu_core")
    if raw == "nodus_fabric_enterprise":
        return "fabric_enterprise"
    if raw == "nodus_fabric_free_sharing":
        return "fabric_shared"
    return "oss"
