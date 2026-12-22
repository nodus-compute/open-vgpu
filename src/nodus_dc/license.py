"""Cryptographic Ed25519 offline license verification & 3-tier Model A entitlement resolver.

Implements RFC 8032 Ed25519 verification in pure Python 3.10+ standard library (zero external deps):
  1. `open_vgpu_core` (Apache-2.0): 100% free & offline forever (static VRAM caps, MIG, K8s plugin).
  2. `nodus_fabric_free_sharing`: Nodus Fabric unlocked for free while idle-capacity sharing is active.
  3. `nodus_fabric_enterprise`: Offline Ed25519-signed commercial license (`nodus_lic_v1.<payload>.<sig>`)
     unlocking Nodus Fabric with ZERO idle-capacity sharing (air-gapped / enterprise fleets).
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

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
    """Verify an RFC 8032 Ed25519 signature."""
    if len(public_key) != 32 or len(signature) != 64:
        return False
    s_int = int.from_bytes(signature[32:], "little")
    if s_int >= _L:
        return False
    try:
        a_pt = _dec_point(public_key)
        r_pt = _dec_point(signature[:32])
    except ValueError:
        return False
    k = int.from_bytes(hashlib.sha512(signature[:32] + public_key + message).digest(), "little") % _L
    return _enc_point(_ed_mul(_B, s_int)) == _enc_point(_ed_add(r_pt, _ed_mul(a_pt, k)))


def _b64u_decode(s: str) -> bytes:
    pad = "=" * ((4 - (len(s) % 4)) % 4)
    return base64.urlsafe_b64decode(s + pad)


def _parse_iso_utc(ts: str) -> float:
    clean = ts.strip()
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

    if not isinstance(claims, dict) or claims.get("product") != "nodus_fabric_enterprise" or claims.get("version") != 1:
        raise Error("invalid_license_claims", "unsupported license product or schema version", 400)

    max_gpus = int(claims.get("max_gpus", 0))
    if max_gpus < 1:
        raise Error("invalid_license_claims", "max_gpus must be >= 1", 400)
    if gpu_count > max_gpus:
        raise Error(
            "license_gpu_limit_exceeded",
            f"host has {gpu_count} GPU(s), but license covers at most {max_gpus} GPU(s)",
            403,
        )

    exp_str = str(claims.get("expires_at", ""))
    try:
        exp_ts = _parse_iso_utc(exp_str)
    except Exception:
        raise Error("invalid_license_claims", f"invalid expires_at timestamp {exp_str!r}", 400) from None

    now = time.time() if now_unix is None else now_unix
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
        "license_id": claims.get("license_id", ""),
        "org_id": claims.get("org_id", ""),
        "customer": claims.get("customer", ""),
        "max_gpus": max_gpus,
        "expires_at": exp_str,
        "features": list(claims.get("features") or []),
        "require_idle_sharing": bool(claims.get("require_idle_sharing", False)),
    }


def activate_enterprise_license(
    state_dir: Path,
    token: str,
    *,
    dest_path: Path | None = None,
    now_unix: float | None = None,
    pubkey_hex: str = NODUS_ENTERPRISE_ROOT_PUBKEY_HEX,
) -> dict[str, Any]:
    """Verify and atomically persist an offline Nodus Fabric Enterprise license key."""
    verified = verify_enterprise_license(token, now_unix=now_unix, pubkey_hex=pubkey_hex)
    dest = Path(dest_path) if dest_path is not None else (state_dir / "enterprise-license.key")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp")
    tmp.write_text(token.strip() + "\n", encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, dest)
    return {**verified, "license_file": str(dest)}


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
    candidates = [state_dir / "enterprise-license.key", system_license_path]
    license_warning = None
    for cand in candidates:
        if cand.is_file():
            try:
                ver = verify_enterprise_license(
                    cand.read_text(encoding="utf-8"),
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

    share_file = state_dir / "share-state.json"
    connect_file = state_dir / "connect.json"
    if share_file.is_file() and connect_file.is_file():
        try:
            sh = json.loads(share_file.read_text(encoding="utf-8"))
            if sh.get("sharing_enabled") is True:
                return {
                    "tier": "nodus_fabric_free_sharing",
                    "fabric_unlocked": True,
                    "idle_sharing_required": True,
                    "features": ["green_contexts", "vmm_balloon", "zero_lateral_security", "idle_payouts"],
                }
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
