"""Pure-stdlib security posture audit for open-vgpu hosts, containers, and Kubernetes manifests.

Inspects libopenvgpu.so file integrity and /etc/ld.so.preload, dynamic loader environment hygiene,
state directory and secret vault permissions, NVIDIA Container Toolkit CVE baseline, process privilege
and seccomp boundaries, high-risk lateral-movement host exposures, Kubernetes workload YAML/JSON
manifests (including Ray, vLLM, SGLang, Triton, Ollama, SkyPilot, HAMi, and MPS CVE/exploit vectors),
and the 3-tier isolation boundary between Apache-2.0 open-vgpu and Nodus Fabric.
"""
from __future__ import annotations

import json
import os
import posixpath
import re
import shutil
import stat
import subprocess
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .license import resolve_entitlement
from .vgpu_oss import (
    DANGEROUS_LOADER_ENV_PREFIXES,
    DANGEROUS_LOADER_ENV_VARS,
    _shim_src_dir,
    sanitize_ld_library_path,
)

FORBIDDEN_CONTAINER_HOST_PATHS = (
    "/var/run/docker.sock",
    "/run/containerd/containerd.sock",
    "/dev/infiniband",
    "/dev/rdma_cm",
    "/dev/mem",
    "/dev/kmem",
)

DANGEROUS_K8S_HOSTPATHS = (
    "/var/run/docker.sock",
    "/run/docker.sock",
    "/run/containerd",
    "/var/run/containerd",
    "/dev/infiniband",
    "/dev/rdma",
    "/dev/rdma_cm",
    "/dev/mem",
    "/dev/kmem",
    "/dev/kvm",
    "/root",
    "/etc/shadow",
    "/etc/kubernetes",
    "/etc/nodus",
    "/var/lib/nodus",
    "/etc/ld.so.preload",
    "/etc/ld.so.cache",
    "/etc/cdi",
    "/var/lib/kubelet",
    "/proc",
    "/sys",
    "/tmp/vgpu",
    "/tmp/vgpulock",
    "/usr/local/vgpu/containers",
    "/tmp/nvidia-mps",
    "/var/log/nvidia-mps",
)

# Raw GPU device nodes on the host. A pod that hostPath-mounts any of these
# reaches the node's GPUs directly and bypasses CDI / Device Plugin assignment
# (and the open-vgpu shim), so they are treated as container-escape paths.
GPU_DEVICE_HOSTPATH_PREFIXES = (
    "/dev/nvidiactl",
    "/dev/nvidia-uvm",
    "/dev/nvidia-uvm-tools",
    "/dev/nvidia-modeset",
    "/dev/nvidia-caps",
    "/dev/dri",
    "/dev/kfd",
)
_GPU_DEVICE_NODE_RE = re.compile(r"^/dev/nvidia[0-9]+$")

SHADOW_MOUNT_TARGETS = frozenset({
    "/etc/ld.so.preload",
    "/etc/ld.so.cache",
    "/opt/open-vgpu",
    "/opt/open-vgpu/lib",
    "/etc/cdi",
    "/var/lib/kubelet",
    "/tmp/vgpu",
    "/tmp/vgpulock",
    "/usr/local/vgpu/containers",
    "/tmp/nvidia-mps",
    "/var/log/nvidia-mps",
})

TRUSTED_SHIM_PATHS = frozenset({"/opt/open-vgpu/lib/libopenvgpu.so"})

MANIFEST_LOADER_HIJACK_VARS = frozenset({
    "LD_AUDIT",
    "CUDA_INJECTION64_PATH",
    "CUDA_INJECTION32_PATH",
    "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE",
    "CUDA_MPS_PIPE_DIRECTORY",
    "CUDA_MPS_LOG_DIRECTORY",
    "CUDA_MPS_ACTIVE_THREAD_PERCENTAGE",
    "CUDA_MPS_PINNED_DEVICE_MEM_LIMIT",
})

DANGEROUS_LINUX_CAPABILITIES = frozenset({
    "ALL",
    "SYS_ADMIN",
    "SYS_PTRACE",
    "SYS_MODULE",
    "SYS_RAWIO",
    "NET_ADMIN",
    "NET_RAW",
    "DAC_READ_SEARCH",
    "DAC_OVERRIDE",
    "BPF",
})

RESTRICTED_STATE_FILES = (
    "bootstrap-token",
    "bridge.token",
    "local.token",
    "nodusd.env",
    "connect.json",
    "platform-auth.json",
    "fleet_link.json",
    "share-state.json",
    "enterprise-license.key",
    ".master.key",
    "authority.sqlite3",
    "authority.sqlite3-wal",
    "authority.sqlite3-shm",
)

_INT_RE = re.compile(r"^-?[0-9]+$")
_FLOAT_RE = re.compile(r"^-?[0-9]+\.[0-9]+$")
_SEMVER_RE = re.compile(r"v?([0-9]+)\.([0-9]+)(?:\.([0-9]+))?")
_HEX40_RE = re.compile(r"^[0-9a-fA-F]{40}$")


def _strip_yaml_comment(line: str) -> str:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or line[idx - 1].isspace():
                return line[:idx].rstrip()
    return line.rstrip()


def _detect_yaml_anchor_or_alias(uncommented_line: str) -> str | None:
    """Detect unquoted YAML anchors (&name), aliases (*name), or merge keys (<<:)."""
    in_single = False
    in_double = False
    escaped = False
    n = len(uncommented_line)
    idx = 0
    while idx < n:
        ch = uncommented_line[idx]
        if escaped:
            escaped = False
            idx += 1
            continue
        if ch == "\\" and in_double:
            escaped = True
            idx += 1
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            idx += 1
            continue
        if ch == '"' and not in_single:
            in_double = not in_double
            idx += 1
            continue
        if not in_single and not in_double:
            if uncommented_line.startswith("<<:", idx) and (idx == 0 or uncommented_line[idx - 1].isspace()):
                return "<<:"
            if ch in {"&", "*"} and (idx == 0 or uncommented_line[idx - 1] in " \t:[{,"):
                if idx + 1 < n and (uncommented_line[idx + 1].isalnum() or uncommented_line[idx + 1] in "_-"):
                    end = idx + 1
                    while end < n and (uncommented_line[end].isalnum() or uncommented_line[end] in "_-"):
                        end += 1
                    return uncommented_line[idx:end]
        idx += 1
    return None


def _split_top_level(text: str, sep: str = ",") -> list[str]:
    parts: list[str] = []
    cur: list[str] = []
    depth_brace = 0
    depth_bracket = 0
    in_single = False
    in_double = False
    escaped = False
    for ch in text:
        if escaped:
            cur.append(ch)
            escaped = False
            continue
        if ch == "\\" and in_double:
            cur.append(ch)
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            cur.append(ch)
            continue
        if ch == '"' and not in_single:
            in_double = not in_double
            cur.append(ch)
            continue
        if not in_single and not in_double:
            if ch == "{":
                depth_brace += 1
            elif ch == "}":
                depth_brace = max(0, depth_brace - 1)
            elif ch == "[":
                depth_bracket += 1
            elif ch == "]":
                depth_bracket = max(0, depth_bracket - 1)
            elif ch == sep and depth_brace == 0 and depth_bracket == 0:
                parts.append("".join(cur).strip())
                cur = []
                continue
        cur.append(ch)
    tail = "".join(cur).strip()
    if tail:
        parts.append(tail)
    return parts


def _split_key_value(text: str) -> tuple[str, str] | None:
    in_single = False
    in_double = False
    escaped = False
    depth = 0
    for idx, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and in_double:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif not in_single and not in_double:
            if ch in "{[":
                depth += 1
            elif ch in "}]":
                depth = max(0, depth - 1)
            elif ch == ":" and depth == 0:
                if idx + 1 == len(text) or text[idx + 1].isspace():
                    key = _unquote(text[:idx].strip())
                    val = text[idx + 1 :].strip()
                    return key, val
    return None


def _unquote(raw: str) -> str:
    if len(raw) >= 2 and ((raw[0] == '"' and raw[-1] == '"') or (raw[0] == "'" and raw[-1] == "'")):
        inner = raw[1:-1]
        if raw[0] == '"':
            return inner.replace('\\"', '"').replace("\\\\", "\\")
        return inner.replace("''", "'")
    return raw


def _parse_scalar(raw: str) -> Any:
    s = raw.strip()
    if not s:
        return None
    if len(s) >= 2 and ((s[0] == '"' and s[-1] == '"') or (s[0] == "'" and s[-1] == "'")):
        return _unquote(s)
    low = s.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    if low in {"null", "~"}:
        return None
    if _INT_RE.match(s):
        return int(s)
    if _FLOAT_RE.match(s):
        return float(s)
    return s


def _parse_flow_or_scalar(raw: str) -> Any:
    s = raw.strip()
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1].strip()
        if not inner:
            return {}
        out: dict[str, Any] = {}
        for item in _split_top_level(inner, ","):
            kv = _split_key_value(item)
            if kv is not None:
                k, v = kv
                out[k] = _parse_flow_or_scalar(v)
        return out
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1].strip()
        if not inner:
            return []
        return [_parse_flow_or_scalar(part) for part in _split_top_level(inner, ",")]
    return _parse_scalar(s)


def _preprocess_yaml_doc(doc_lines: list[str]) -> list[tuple[int, str]]:
    tokens: list[tuple[int, str]] = []
    idx = 0
    while idx < len(doc_lines):
        raw = doc_lines[idx].expandtabs(2)
        stripped = _strip_yaml_comment(raw)
        if not stripped.strip():
            idx += 1
            continue
        indent = len(stripped) - len(stripped.lstrip(" "))
        content = stripped.lstrip(" ")
        alias_tok = _detect_yaml_anchor_or_alias(content)
        if alias_tok is not None:
            raise ValueError(
                f"unsupported_yaml_alias: YAML anchor or alias {alias_tok!r} rejected fail-closed"
            )
        kv = _split_key_value(content)
        if kv is not None and kv[1] in {"|", "|-", "|+", ">", ">-", ">+"}:
            key = kv[0]
            block_lines: list[str] = []
            idx += 1
            while idx < len(doc_lines):
                nxt_raw = doc_lines[idx].expandtabs(2)
                if not nxt_raw.strip():
                    block_lines.append("")
                    idx += 1
                    continue
                nxt_indent = len(nxt_raw) - len(nxt_raw.lstrip(" "))
                if nxt_indent <= indent:
                    break
                block_lines.append(nxt_raw.strip())
                idx += 1
            joined = "\n".join(block_lines).strip()
            tokens.append((indent, f"{json.dumps(key)}: {json.dumps(joined)}"))
            continue
        tokens.append((indent, content))
        idx += 1
    return tokens


def _parse_yaml_tokens(tokens: list[tuple[int, str]], idx: int, base_indent: int) -> tuple[Any, int]:
    if idx >= len(tokens):
        return None, idx
    indent, content = tokens[idx]
    if indent < base_indent:
        return None, idx
    if content == "-" or content.startswith("- "):
        return _parse_yaml_seq(tokens, idx, indent)
    return _parse_yaml_map(tokens, idx, indent)


def _parse_yaml_seq(tokens: list[tuple[int, str]], idx: int, seq_indent: int) -> tuple[list[Any], int]:
    items: list[Any] = []
    while idx < len(tokens):
        indent, content = tokens[idx]
        if indent != seq_indent or not (content == "-" or content.startswith("- ")):
            break
        after_dash = content[1:]
        rest = after_dash.lstrip(" ")
        idx += 1
        if not rest:
            if idx < len(tokens) and tokens[idx][0] > seq_indent:
                val, idx = _parse_yaml_tokens(tokens, idx, tokens[idx][0])
                items.append(val)
            else:
                items.append(None)
            continue
        if (rest.startswith("{") and rest.endswith("}")) or (rest.startswith("[") and rest.endswith("]")):
            items.append(_parse_flow_or_scalar(rest))
            continue
        kv = _split_key_value(rest)
        if kv is None:
            items.append(_parse_flow_or_scalar(rest))
            continue
        spaces = len(after_dash) - len(rest)
        item_indent = seq_indent + 1 + spaces
        sub_tokens: list[tuple[int, str]] = [(item_indent, rest)]
        while idx < len(tokens) and tokens[idx][0] >= item_indent:
            if tokens[idx][0] == seq_indent and (tokens[idx][1] == "-" or tokens[idx][1].startswith("- ")):
                break
            sub_tokens.append(tokens[idx])
            idx += 1
        mapped, _ = _parse_yaml_map(sub_tokens, 0, item_indent)
        items.append(mapped)
    return items, idx


def _parse_yaml_map(tokens: list[tuple[int, str]], idx: int, map_indent: int) -> tuple[dict[str, Any], int]:
    out: dict[str, Any] = {}
    while idx < len(tokens):
        indent, content = tokens[idx]
        if indent < map_indent:
            break
        if indent > map_indent:
            idx += 1
            continue
        if content == "-" or content.startswith("- "):
            break
        kv = _split_key_value(content)
        if kv is None:
            idx += 1
            continue
        key, val_raw = kv
        idx += 1
        if val_raw:
            out[key] = _parse_flow_or_scalar(val_raw)
        else:
            if idx < len(tokens) and tokens[idx][0] > map_indent:
                child, idx = _parse_yaml_tokens(tokens, idx, tokens[idx][0])
                out[key] = child
            elif idx < len(tokens) and tokens[idx][0] == map_indent and (
                tokens[idx][1] == "-" or tokens[idx][1].startswith("- ")
            ):
                child, idx = _parse_yaml_seq(tokens, idx, map_indent)
                out[key] = child
            else:
                out[key] = None
    return out, idx


def parse_k8s_manifests(raw_text: str) -> list[dict[str, Any]]:
    """Parse single- or multi-document Kubernetes YAML or JSON using pure Python stdlib."""
    stripped = raw_text.lstrip()
    if not stripped:
        return []
    if stripped[0] in "{[":
        loaded = json.loads(stripped)
        if isinstance(loaded, dict):
            return [loaded]
        if isinstance(loaded, list):
            return [d for d in loaded if isinstance(d, dict)]
        raise ValueError("manifest JSON root must be an object or array")

    docs_lines: list[list[str]] = [[]]
    for line in raw_text.splitlines():
        clean = _strip_yaml_comment(line).strip()
        if clean == "---":
            docs_lines.append([])
            continue
        if clean == "...":
            docs_lines.append([])
            continue
        docs_lines[-1].append(line)

    parsed_docs: list[dict[str, Any]] = []
    for dlines in docs_lines:
        tokens = _preprocess_yaml_doc(dlines)
        if not tokens:
            continue
        doc, _ = _parse_yaml_tokens(tokens, 0, tokens[0][0])
        if isinstance(doc, dict):
            parsed_docs.append(doc)
        elif isinstance(doc, list):
            parsed_docs.extend(item for item in doc if isinstance(item, dict))
    return parsed_docs


def _resolve_candidate_shim(state_dir: Path, shim_path: Path | None) -> tuple[Path | None, bool]:
    if shim_path is not None:
        return Path(shim_path), True
    candidates = (
        Path("/opt/open-vgpu/lib/libopenvgpu.so"),
        state_dir / "bin" / "libopenvgpu.so",
        state_dir / "shim" / "libopenvgpu.so",
        _shim_src_dir() / "build" / "libopenvgpu.so",
    )
    for cand in candidates:
        if cand.is_symlink() or os.path.lexists(cand):
            return cand, False
    return None, False


def _is_verified_shim_file(path: Path, *, trusted_uids: set[int] | None = None) -> tuple[bool, list[str]]:
    issues: list[str] = []
    allowed_uids = {0, os.geteuid()} if trusted_uids is None else trusted_uids
    if not path.is_absolute():
        issues.append(f"shim path {path} is not absolute")
    if path.is_symlink():
        issues.append(f"shim file {path} is a symlink")
    elif not os.path.lexists(path):
        issues.append(f"shim file {path} does not exist")
    else:
        st = os.lstat(path)
        if not stat.S_ISREG(st.st_mode):
            issues.append(f"shim path {path} is not a regular file")
        if st.st_uid not in allowed_uids:
            issues.append(f"shim file {path} is owned by unexpected UID {st.st_uid}")
        if st.st_mode & 0o020:
            issues.append(f"shim file {path} is group-writable (mode {oct(st.st_mode & 0o777)})")
        if st.st_mode & 0o002:
            issues.append(f"shim file {path} is world-writable (mode {oct(st.st_mode & 0o777)})")

    parent = path.parent
    if parent.is_symlink():
        issues.append(f"shim parent directory {parent} is a symlink")
    elif os.path.lexists(parent):
        pst = os.lstat(parent)
        if pst.st_uid not in allowed_uids:
            issues.append(f"shim parent directory {parent} is owned by unexpected UID {pst.st_uid}")
        if pst.st_mode & 0o020:
            issues.append(f"shim parent directory {parent} is group-writable (mode {oct(pst.st_mode & 0o777)})")
        if pst.st_mode & 0o002:
            issues.append(f"shim parent directory {parent} is world-writable (mode {oct(pst.st_mode & 0o777)})")
    return len(issues) == 0, issues


def _inspect_etc_ld_so_preload(preload_file: Path, *, trusted_uids: set[int]) -> list[str]:
    issues: list[str] = []
    if preload_file.is_symlink():
        return [f"{preload_file} is a symlink"]
    if not os.path.lexists(preload_file):
        return []
    st = os.lstat(preload_file)
    if not stat.S_ISREG(st.st_mode):
        return [f"{preload_file} is not a regular file"]
    if st.st_uid not in trusted_uids:
        issues.append(f"{preload_file} is owned by unexpected UID {st.st_uid}")
    if st.st_mode & 0o022:
        issues.append(f"{preload_file} is group or world writable ({oct(st.st_mode & 0o777)})")
    try:
        raw = preload_file.read_text(encoding="utf-8", errors="strict")
    except OSError as exc:
        issues.append(f"cannot read {preload_file}: {exc}")
        return issues
    for line in raw.splitlines():
        clean = line.split("#", 1)[0].strip()
        if not clean:
            continue
        for entry in clean.split():
            ep = Path(entry)
            ok, _ = _is_verified_shim_file(ep, trusted_uids=trusted_uids)
            if not (ep.name == "libopenvgpu.so" and ok):
                issues.append(f"{preload_file} loads unverified library {entry!r}")
    return issues


def _check_shim_integrity(
    state_dir: Path,
    shim_path: Path | None,
    *,
    fs_root: Path | None = None,
    ld_preload_file: Path | None = None,
    trusted_uids: set[int] | None = None,
) -> dict[str, Any]:
    allowed_uids = {0, os.geteuid()} if trusted_uids is None else trusted_uids
    etc_preload = (
        Path(ld_preload_file)
        if ld_preload_file is not None
        else ((Path(fs_root) / "etc" / "ld.so.preload") if fs_root is not None else Path("/etc/ld.so.preload"))
    )
    preload_issues = _inspect_etc_ld_so_preload(etc_preload, trusted_uids=allowed_uids)

    cand, explicit = _resolve_candidate_shim(state_dir, shim_path)
    if cand is None:
        if preload_issues:
            return {
                "id": "shim_integrity",
                "status": "FAIL",
                "message": ", ".join(preload_issues),
                "details": {"present": False, "issues": preload_issues},
            }
        return {
            "id": "shim_integrity",
            "status": "PASS",
            "message": "no prebuilt libopenvgpu.so present yet, runtime builds or mounts it on demand",
            "details": {"present": False},
        }
    if explicit and not cand.is_symlink() and not os.path.lexists(cand):
        return {
            "id": "shim_integrity",
            "status": "FAIL",
            "message": f"specified shim {cand} does not exist",
            "details": {"present": False, "path": str(cand)},
        }
    ok, issues = _is_verified_shim_file(cand, trusted_uids=allowed_uids)
    all_issues = [*issues, *preload_issues]
    if not ok or preload_issues:
        return {
            "id": "shim_integrity",
            "status": "FAIL",
            "message": ", ".join(all_issues),
            "details": {"present": True, "path": str(cand), "issues": all_issues},
        }
    mode_oct = oct(os.lstat(cand).st_mode & 0o777)
    return {
        "id": "shim_integrity",
        "status": "PASS",
        "message": f"verified {cand} ({mode_oct}) and parent directory ownership/mode",
        "details": {"present": True, "path": str(cand), "mode": mode_oct},
    }


def _check_loader_env_hygiene(
    environ: Mapping[str, str],
    verified_shim: Path | None,
    *,
    trusted_uids: set[int] | None = None,
) -> dict[str, Any]:
    allowed_uids = {0, os.geteuid()} if trusted_uids is None else trusted_uids
    flagged: list[str] = []
    seen_vars: set[str] = set()
    for var in DANGEROUS_LOADER_ENV_VARS:
        if environ.get(var, "").strip() and var not in seen_vars:
            flagged.append(var)
            seen_vars.add(var)
    for key, val in environ.items():
        if key not in seen_vars and key.startswith(DANGEROUS_LOADER_ENV_PREFIXES) and str(val).strip():
            flagged.append(key)
            seen_vars.add(key)

    unverified_preload: list[str] = []
    raw_preload = environ.get("LD_PRELOAD", "").strip()
    if raw_preload:
        for entry in [tok for tok in re.split(r"[:\s]+", raw_preload) if tok]:
            ep = Path(entry)
            is_openvgpu_name = ep.name == "libopenvgpu.so" or (verified_shim is not None and ep == verified_shim)
            ok, _ = _is_verified_shim_file(ep, trusted_uids=allowed_uids)
            if not (is_openvgpu_name and ok):
                unverified_preload.append(entry)

    unsafe_lib_dirs: list[str] = []
    raw_ld_lib = environ.get("LD_LIBRARY_PATH", "")
    if raw_ld_lib:
        _, unsafe_lib_dirs = sanitize_ld_library_path(raw_ld_lib)

    if flagged or unverified_preload or unsafe_lib_dirs:
        parts: list[str] = []
        if flagged:
            parts.append("dangerous loader hijack variables set: " + ", ".join(flagged))
        if unverified_preload:
            parts.append("unverified LD_PRELOAD entries: " + ", ".join(unverified_preload))
        if unsafe_lib_dirs:
            parts.append("unsafe LD_LIBRARY_PATH directories: " + ", ".join(unsafe_lib_dirs))
        return {
            "id": "loader_env_hygiene",
            "status": "FAIL",
            "message": ", ".join(parts),
            "details": {
                "flagged_vars": flagged,
                "unverified_ld_preload": unverified_preload,
                "unsafe_ld_library_path": unsafe_lib_dirs,
            },
        }
    return {
        "id": "loader_env_hygiene",
        "status": "PASS",
        "message": "loader environment is clean of LD_AUDIT, CUDA_INJECTION*_PATH, sanitizer/CU_HOOK overrides, and unverified LD_PRELOAD entries",
        "details": {"flagged_vars": [], "unverified_ld_preload": [], "unsafe_ld_library_path": []},
    }


def _check_state_dir_permissions(
    state_dir: Path,
    *,
    trusted_uids: set[int] | None = None,
) -> dict[str, Any]:
    allowed_uids = {0, os.geteuid()} if trusted_uids is None else trusted_uids
    dir_targets = (
        state_dir,
        state_dir / "slices",
    )
    ledger_targets = (
        state_dir / "slices" / "ledger.json",
        state_dir / "slices" / "ledger.lock",
    )
    restricted_targets = tuple(state_dir / rel for rel in RESTRICTED_STATE_FILES)

    failures: list[str] = []
    warnings: list[str] = []
    checked: list[str] = []

    for p in (*dir_targets, *ledger_targets):
        if p.is_symlink():
            failures.append(f"{p} is a symlink")
            checked.append(str(p))
            continue
        if not os.path.lexists(p):
            continue
        checked.append(str(p))
        st = os.lstat(p)
        mode = st.st_mode & 0o777
        if st.st_uid not in allowed_uids:
            failures.append(f"{p} is owned by unexpected UID {st.st_uid}")
        if mode & 0o002:
            failures.append(f"{p} is world-writable ({oct(mode)})")
        elif mode & 0o020:
            warnings.append(f"{p} is group-writable ({oct(mode)})")
        elif p.name in {"ledger.json", "ledger.lock"} and (mode & 0o077):
            warnings.append(f"{p} exposes group or world read bits ({oct(mode)}), expected 0o600")

    for sp in restricted_targets:
        if sp.is_symlink():
            failures.append(f"{sp} is a symlink")
            checked.append(str(sp))
            continue
        if not os.path.lexists(sp):
            continue
        checked.append(str(sp))
        st = os.lstat(sp)
        mode = st.st_mode & 0o777
        if not stat.S_ISREG(st.st_mode):
            failures.append(f"{sp} is not a regular file")
        elif st.st_uid not in allowed_uids:
            failures.append(f"{sp} is owned by unexpected UID {st.st_uid}")
        elif mode & 0o077:
            failures.append(f"{sp} exposes group or world permissions ({oct(mode)}), expected 0600 or 0400")

    if failures:
        return {
            "id": "state_dir_permissions",
            "status": "FAIL",
            "message": ", ".join(failures + warnings),
            "details": {"checked": checked, "failures": failures, "warnings": warnings},
        }
    if warnings:
        return {
            "id": "state_dir_permissions",
            "status": "WARN",
            "message": ", ".join(warnings),
            "details": {"checked": checked, "failures": [], "warnings": warnings},
        }
    return {
        "id": "state_dir_permissions",
        "status": "PASS",
        "message": f"state directory {state_dir}, secret vault files, and slice ledger have safe non-symlink modes",
        "details": {"checked": checked, "failures": [], "warnings": []},
    }


def _parse_version_tuple(raw: str) -> tuple[int, int, int] | None:
    m = _SEMVER_RE.search(raw or "")
    if not m:
        return None
    return int(m.group(1)), int(m.group(2)), int(m.group(3) or 0)


def _check_nvidia_ctk_cve_baseline(*, nvidia_ctk_version: str | None = None, probe_host: bool = True) -> dict[str, Any]:
    raw_ver = nvidia_ctk_version
    if raw_ver is None and probe_host:
        for bin_name in ("nvidia-ctk", "nvidia-container-cli"):
            exe = shutil.which(bin_name)
            if not exe:
                continue
            try:
                proc = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=1.5)
                out = (proc.stdout or "") + "\n" + (proc.stderr or "")
                if _parse_version_tuple(out) is not None:
                    raw_ver = out.strip().splitlines()[0]
                    break
            except Exception:
                continue

    if not raw_ver:
        return {
            "id": "nvidia_ctk_cve_baseline",
            "status": "PASS",
            "message": "no local nvidia-ctk binary detected on host (prefer CDI v0.6.0 specs or nvidia-container-toolkit >= 1.17.8 on GPU nodes)",
            "details": {"present": False, "min_safe_version": "1.17.8", "cves_detected": []},
        }

    parsed = _parse_version_tuple(raw_ver)
    if parsed is None:
        return {
            "id": "nvidia_ctk_cve_baseline",
            "status": "WARN",
            "message": f"could not parse nvidia-ctk version from {raw_ver!r}, verify >= 1.17.8 for CVE-2025-23266",
            "details": {"present": True, "raw_version": raw_ver, "min_safe_version": "1.17.8", "cves_detected": []},
        }

    if parsed < (1, 17, 8):
        ver_s = f"{parsed[0]}.{parsed[1]}.{parsed[2]}"
        cves_structured = [
            {
                "cve_id": "CVE-2025-23266",
                "cvss": 9.0,
                "cisa_kev": False,
                "component": "nvidia-container-toolkit",
                "detected_version": ver_s,
                "fixed_version": "1.17.8",
                "summary": "NVIDIAScape OCI createContainer hook inherits container LD_PRELOAD as host root",
                "remediation": "Upgrade nvidia-container-toolkit to >= 1.17.8 and attach vGPU slices via CDI v0.6.0",
            },
            {
                "cve_id": "CVE-2025-23267",
                "cvss": 8.5,
                "cisa_kev": False,
                "component": "nvidia-container-toolkit",
                "detected_version": ver_s,
                "fixed_version": "1.17.8",
                "summary": "update-ldcache hook follows untrusted container symlinks as host root",
                "remediation": "Upgrade nvidia-container-toolkit to >= 1.17.8 and enable CDI mode",
            },
        ]
        if parsed < (1, 17, 4):
            cves_structured.append(
                {
                    "cve_id": "CVE-2025-23359",
                    "cvss": 8.3,
                    "cisa_kev": False,
                    "component": "libnvidia-container",
                    "detected_version": ver_s,
                    "fixed_version": "1.17.4",
                    "summary": "TOCTOU symlink mount race exposing arbitrary host filesystem paths inside GPU containers",
                    "remediation": "Upgrade nvidia-container-toolkit to >= 1.17.8 and enable CDI mode",
                }
            )
        if parsed < (1, 16, 2):
            cves_structured.append(
                {
                    "cve_id": "CVE-2024-0132",
                    "cvss": 9.0,
                    "cisa_kev": False,
                    "component": "libnvidia-container",
                    "detected_version": ver_s,
                    "fixed_version": "1.16.2",
                    "summary": "Default-mode TOCTOU mount race allowing full host root takeover from crafted GPU images",
                    "remediation": "Upgrade nvidia-container-toolkit to >= 1.17.8 and enable CDI mode",
                }
            )
        return {
            "id": "nvidia_ctk_cve_baseline",
            "status": "FAIL",
            "message": (
                f"nvidia-container-toolkit {ver_s} is vulnerable to CVE-2025-23266 (NVIDIAScape LD_PRELOAD root hook escape), "
                "CVE-2025-23267, CVE-2025-23359, and CVE-2024-0132, upgrade to >= 1.17.8 and attach slices via CDI v0.6.0"
            ),
            "details": {
                "present": True,
                "version": ver_s,
                "min_safe_version": "1.17.8",
                "cves": [item["cve_id"] for item in cves_structured],
                "cves_detected": cves_structured,
            },
        }

    ver_s = f"{parsed[0]}.{parsed[1]}.{parsed[2]}"
    return {
        "id": "nvidia_ctk_cve_baseline",
        "status": "PASS",
        "message": f"nvidia-container-toolkit {ver_s} meets >= 1.17.8 baseline for CVE-2025-23266 (NVIDIAScape)",
        "details": {"present": True, "version": ver_s, "min_safe_version": "1.17.8", "cves_detected": []},
    }


def _check_runc_cve_baseline(*, runc_version: str | None = None, probe_host: bool = True) -> dict[str, Any]:
    raw_ver = runc_version
    if raw_ver is None and probe_host:
        exe = shutil.which("runc")
        if exe:
            try:
                proc = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=1.5)
                out = (proc.stdout or "") + "\n" + (proc.stderr or "")
                for line in out.splitlines():
                    if "runc" in line.lower() and _parse_version_tuple(line) is not None:
                        raw_ver = line.strip()
                        break
                if raw_ver is None and _parse_version_tuple(out) is not None:
                    raw_ver = out.strip().splitlines()[0]
            except Exception:
                raw_ver = None

    if not raw_ver:
        return {
            "id": "runc_cve_baseline",
            "status": "PASS",
            "message": "no local runc binary detected on host (ensure GPU worker nodes run runc >= 1.2.8 or >= 1.3.3, or gVisor runsc)",
            "details": {"present": False, "min_safe_version": "1.2.8 / 1.3.3", "cves_detected": []},
        }

    parsed = _parse_version_tuple(raw_ver)
    if parsed is None:
        return {
            "id": "runc_cve_baseline",
            "status": "WARN",
            "message": f"could not parse runc version from {raw_ver!r}, verify >= 1.2.8 or >= 1.3.3 for CVE-2025-52565",
            "details": {"present": True, "raw_version": raw_ver, "min_safe_version": "1.2.8 / 1.3.3", "cves_detected": []},
        }

    ver_s = f"{parsed[0]}.{parsed[1]}.{parsed[2]}"
    vuln_nov_2025 = parsed < (1, 2, 8) or (parsed[0] == 1 and parsed[1] == 3 and parsed[2] < 3)
    if vuln_nov_2025:
        cves_structured = [
            {
                "cve_id": "CVE-2025-52565",
                "cvss": 8.4,
                "cisa_kev": False,
                "component": "runc",
                "detected_version": ver_s,
                "fixed_version": "1.2.8 / 1.3.3",
                "summary": "/dev/pts console bind-mount race allowing writes to host procfs core_pattern for root breakout",
                "remediation": "Upgrade runc to >= 1.2.8 or >= 1.3.3, and isolate untrusted GPU pods with Nodus Fabric gVisor runsc",
            },
            {
                "cve_id": "CVE-2025-31133",
                "cvss": 7.3,
                "cisa_kev": False,
                "component": "runc",
                "detected_version": ver_s,
                "fixed_version": "1.2.8 / 1.3.3",
                "summary": "maskedPaths /dev/null inode verification race enabling arbitrary host path bind-mounts",
                "remediation": "Upgrade runc to >= 1.2.8 or >= 1.3.3",
            },
            {
                "cve_id": "CVE-2025-52881",
                "cvss": 7.3,
                "cisa_kev": False,
                "component": "runc",
                "detected_version": ver_s,
                "fixed_version": "1.2.8 / 1.3.3",
                "summary": "Shared-mount LSM label write redirection to arbitrary host procfs targets",
                "remediation": "Upgrade runc to >= 1.2.8 or >= 1.3.3",
            },
        ]
        if parsed < (1, 1, 12):
            cves_structured.append(
                {
                    "cve_id": "CVE-2024-21626",
                    "cvss": 8.6,
                    "cisa_kev": True,
                    "component": "runc",
                    "detected_version": ver_s,
                    "fixed_version": "1.1.12",
                    "summary": "Leaky Vessels file-descriptor leak permitting WORKDIR /proc/self/fd host filesystem escape",
                    "remediation": "Upgrade runc immediately to >= 1.2.8 or >= 1.3.3",
                }
            )
        cve_ids = [item["cve_id"] for item in cves_structured]
        return {
            "id": "runc_cve_baseline",
            "status": "FAIL",
            "message": (
                f"runc {ver_s} is vulnerable to container escape CVEs ({', '.join(cve_ids)}), "
                "upgrade to runc >= 1.2.8 or >= 1.3.3"
            ),
            "details": {
                "present": True,
                "version": ver_s,
                "min_safe_version": "1.2.8 / 1.3.3",
                "cves": cve_ids,
                "cves_detected": cves_structured,
            },
        }

    return {
        "id": "runc_cve_baseline",
        "status": "PASS",
        "message": f"runc {ver_s} meets >= 1.2.8 / >= 1.3.3 baseline against CVE-2025-52565 and CVE-2024-21626",
        "details": {"present": True, "version": ver_s, "min_safe_version": "1.2.8 / 1.3.3", "cves_detected": []},
    }


def _check_process_privilege_boundary(
    *,
    euid: int | None = None,
    proc_status_path: Path | None = None,
) -> dict[str, Any]:
    uid = os.geteuid() if euid is None else euid
    status_path = Path("/proc/self/status") if proc_status_path is None else Path(proc_status_path)
    warnings: list[str] = []
    details: dict[str, Any] = {"euid": uid, "proc_status_present": False}

    if uid == 0:
        warnings.append("running as root UID 0, run GPU workloads as a non-root UID to constrain escape blast radius")

    if status_path.is_file():
        details["proc_status_present"] = True
        no_new_privs: int | None = None
        seccomp_mode: int | None = None
        for line in status_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("NoNewPrivs:"):
                raw_v = line.split(":", 1)[1].strip()
                if raw_v.isdigit():
                    no_new_privs = int(raw_v)
            elif line.startswith("Seccomp:"):
                raw_v = line.split(":", 1)[1].strip()
                if raw_v.isdigit():
                    seccomp_mode = int(raw_v)
        details["no_new_privs"] = no_new_privs
        details["seccomp"] = seccomp_mode
        if no_new_privs != 1:
            warnings.append(f"NoNewPrivs is {no_new_privs} instead of 1 (set allowPrivilegeEscalation: false)")
        if seccomp_mode != 2:
            warnings.append(f"Seccomp mode is {seccomp_mode} instead of 2 filter mode (enable RuntimeDefault seccompProfile)")

    if warnings:
        return {
            "id": "process_privilege_boundary",
            "status": "WARN",
            "message": ", ".join(warnings),
            "details": details,
        }
    return {
        "id": "process_privilege_boundary",
        "status": "PASS",
        "message": f"non-root UID {uid} with expected privilege boundary posture",
        "details": details,
    }


def _check_forbidden_host_exposures(
    *,
    fs_root: Path | None = None,
    environ: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    root = Path("/") if fs_root is None else Path(fs_root)
    env = os.environ if environ is None else environ
    in_container = (
        os.path.lexists(root / ".dockerenv")
        or os.path.lexists(root / "run" / ".containerenv")
        or (fs_root is None and bool(env.get("KUBERNETES_SERVICE_HOST")))
    )

    present: list[str] = []
    for rel in FORBIDDEN_CONTAINER_HOST_PATHS:
        mapped = root / rel.lstrip("/")
        if os.path.lexists(mapped):
            present.append(rel)

    if in_container and present:
        return {
            "id": "forbidden_host_exposures",
            "status": "FAIL",
            "message": "forbidden lateral-movement host paths exposed inside container: " + ", ".join(present),
            "details": {"in_container": True, "exposed_paths": present},
        }
    if in_container:
        return {
            "id": "forbidden_host_exposures",
            "status": "PASS",
            "message": "container context is free of host runtime sockets, raw memory devices, and RDMA/InfiniBand fabrics",
            "details": {"in_container": True, "exposed_paths": []},
        }
    msg = (
        "host context detected (keep " + ", ".join(present) + " unmounted from GPU workload containers)"
        if present
        else "host context detected with zero high-risk sockets or RDMA/raw-memory device nodes exposed"
    )
    return {
        "id": "forbidden_host_exposures",
        "status": "PASS",
        "message": msg,
        "details": {"in_container": False, "host_paths_present": present},
    }


def _coerce_positive_int(val: Any, default: int = 1) -> int:
    if isinstance(val, bool):
        return default
    if isinstance(val, int) and val > 0:
        return val
    if isinstance(val, str) and val.strip().isdigit():
        parsed = int(val.strip())
        return parsed if parsed > 0 else default
    return default


def _merge_pod_template(
    label: str,
    outer_meta: dict[str, Any],
    tpl: Any,
    *,
    replicas: int = 1,
) -> tuple[str, dict[str, Any], dict[str, Any]] | None:
    if not isinstance(tpl, dict):
        return None
    tmeta = tpl.get("metadata") if isinstance(tpl.get("metadata"), dict) else {}
    tspec = tpl.get("spec") if isinstance(tpl.get("spec"), dict) else {}
    if not tspec and isinstance(tpl.get("containers"), list):
        tspec = tpl
    if not tspec:
        return None
    merged_meta = {**outer_meta, **tmeta, "_openvgpu_replicas": max(1, int(replicas))}
    if isinstance(outer_meta.get("annotations"), dict) or isinstance(tmeta.get("annotations"), dict):
        merged_meta["annotations"] = {
            **(outer_meta.get("annotations") if isinstance(outer_meta.get("annotations"), dict) else {}),
            **(tmeta.get("annotations") if isinstance(tmeta.get("annotations"), dict) else {}),
        }
    if isinstance(outer_meta.get("labels"), dict) or isinstance(tmeta.get("labels"), dict):
        merged_meta["labels"] = {
            **(outer_meta.get("labels") if isinstance(outer_meta.get("labels"), dict) else {}),
            **(tmeta.get("labels") if isinstance(tmeta.get("labels"), dict) else {}),
        }
    return label, merged_meta, tspec


def _extract_ray_cluster_templates(
    prefix: str,
    meta: dict[str, Any],
    cspec: dict[str, Any],
) -> list[tuple[str, dict[str, Any], dict[str, Any]]]:
    out: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
    head = cspec.get("headGroupSpec")
    if isinstance(head, dict):
        item = _merge_pod_template(f"{prefix}/head", meta, head.get("template"), replicas=1)
        if item is not None:
            out.append(item)
    workers = cspec.get("workerGroupSpecs")
    if isinstance(workers, list):
        for idx, wg in enumerate(workers):
            if isinstance(wg, dict):
                gname = str(wg.get("groupName") or f"worker-{idx}")
                w_reps = _coerce_positive_int(wg.get("replicas"), 1)
                item = _merge_pod_template(f"{prefix}/{gname}", meta, wg.get("template"), replicas=w_reps)
                if item is not None:
                    out.append(item)
    return out


def _extract_pod_specs(docs: list[dict[str, Any]]) -> list[tuple[str, dict[str, Any], dict[str, Any]]]:
    extracted: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
    for doc in docs:
        kind = str(doc.get("kind") or "").strip()
        meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
        name = str(meta.get("name") or meta.get("generateName") or kind or "unnamed")
        spec = doc.get("spec") if isinstance(doc.get("spec"), dict) else {}
        if kind == "List" and isinstance(doc.get("items"), list):
            extracted.extend(_extract_pod_specs([d for d in doc["items"] if isinstance(d, dict)]))
        elif kind == "Pod":
            extracted.append((f"Pod/{name}", {**meta, "_openvgpu_replicas": 1}, spec))
        elif kind in {"Deployment", "DaemonSet", "StatefulSet", "ReplicaSet", "Job", "Notebook"}:
            reps = _coerce_positive_int(spec.get("replicas") or spec.get("parallelism"), 1)
            item = _merge_pod_template(f"{kind}/{name}", meta, spec.get("template"), replicas=reps)
            if item is not None:
                extracted.append(item)
        elif kind == "CronJob":
            jt = spec.get("jobTemplate") if isinstance(spec.get("jobTemplate"), dict) else {}
            jspec = jt.get("spec") if isinstance(jt.get("spec"), dict) else {}
            reps = _coerce_positive_int(jspec.get("parallelism"), 1)
            item = _merge_pod_template(f"CronJob/{name}", meta, jspec.get("template"), replicas=reps)
            if item is not None:
                extracted.append(item)
        elif kind == "RayCluster":
            extracted.extend(_extract_ray_cluster_templates(f"RayCluster/{name}", meta, spec))
        elif kind == "RayJob":
            rcs = spec.get("rayClusterSpec") if isinstance(spec.get("rayClusterSpec"), dict) else {}
            extracted.extend(_extract_ray_cluster_templates(f"RayJob/{name}", meta, rcs))
            sub_item = _merge_pod_template(f"RayJob/{name}/submitter", meta, spec.get("submitterPodTemplate"), replicas=1)
            if sub_item is not None:
                extracted.append(sub_item)
        elif kind == "RayService":
            rcc = spec.get("rayClusterConfig") if isinstance(spec.get("rayClusterConfig"), dict) else {}
            extracted.extend(_extract_ray_cluster_templates(f"RayService/{name}", meta, rcc))
        elif kind in {"PyTorchJob", "TFJob", "MPIJob", "XGBoostJob", "PaddleJob"}:
            reps = None
            for rk in ("pytorchReplicaSpecs", "tfReplicaSpecs", "mpiReplicaSpecs", "xgbReplicaSpecs", "paddleReplicaSpecs", "replicaSpecs"):
                if isinstance(spec.get(rk), dict):
                    reps = spec.get(rk)
                    break
            if isinstance(reps, dict):
                for rname, rspec in reps.items():
                    if isinstance(rspec, dict):
                        r_cnt = _coerce_positive_int(rspec.get("replicas"), 1)
                        item = _merge_pod_template(f"{kind}/{name}/{rname}", meta, rspec.get("template"), replicas=r_cnt)
                        if item is not None:
                            extracted.append(item)
        elif kind == "InferenceService":
            for comp in ("predictor", "transformer", "explainer"):
                cspec = spec.get(comp)
                if isinstance(cspec, dict):
                    r_cnt = _coerce_positive_int(cspec.get("minReplicas"), 1)
                    item = _merge_pod_template(f"InferenceService/{name}/{comp}", meta, cspec, replicas=r_cnt)
                    if item is not None:
                        extracted.append(item)
        elif kind == "LeaderWorkerSet":
            lwt = spec.get("leaderWorkerTemplate") if isinstance(spec.get("leaderWorkerTemplate"), dict) else {}
            lws_reps = _coerce_positive_int(spec.get("replicas"), 1)
            lws_size = _coerce_positive_int(lwt.get("size"), 1)
            for rname in ("leaderTemplate", "workerTemplate"):
                eff_reps = lws_reps if rname == "leaderTemplate" else max(1, lws_reps * max(1, lws_size - 1))
                item = _merge_pod_template(f"LeaderWorkerSet/{name}/{rname}", meta, lwt.get(rname), replicas=eff_reps)
                if item is not None:
                    extracted.append(item)
        elif kind == "VolcanoJob" or (kind == "Job" and isinstance(spec.get("tasks"), list)):
            tasks = spec.get("tasks") if isinstance(spec.get("tasks"), list) else []
            for idx, task in enumerate(tasks):
                if isinstance(task, dict):
                    tname = str(task.get("name") or f"task-{idx}")
                    t_reps = _coerce_positive_int(task.get("replicas"), 1)
                    item = _merge_pod_template(f"{kind}/{name}/{tname}", meta, task.get("template"), replicas=t_reps)
                    if item is not None:
                        extracted.append(item)
    return extracted


def _is_dangerous_k8s_hostpath(raw_path: str) -> bool:
    p = posixpath.normpath("/" + raw_path.strip().lstrip("/"))
    if p == "/":
        return True
    for bad in DANGEROUS_K8S_HOSTPATHS:
        if p == bad or p.startswith(bad + "/"):
            return True
    return False


def _is_gpu_device_hostpath(raw_path: str) -> bool:
    """True when ``raw_path`` names a raw GPU device node (``/dev/nvidia*``, ``/dev/dri``, ``/dev/kfd``)."""
    p = posixpath.normpath("/" + raw_path.strip().lstrip("/"))
    if _GPU_DEVICE_NODE_RE.match(p):
        return True
    return any(p == prefix or p.startswith(prefix + "/") for prefix in GPU_DEVICE_HOSTPATH_PREFIXES)


def _inspect_vulnerable_image_cves(image: str) -> tuple[str | None, list[dict[str, Any]]]:
    """Inspect container image tag (when not digest-only) against verified 2024-2026 GPU stack CVEs."""
    raw = (image or "").strip()
    if not raw:
        return None, []
    no_digest = raw.split("@", 1)[0]
    last_slash = no_digest.rfind("/")
    name_and_tag = no_digest[last_slash + 1 :]
    if ":" not in name_and_tag:
        return None, []
    repo_part, tag = no_digest.rsplit(":", 1)
    repo_low = repo_part.lower()
    ver = _parse_version_tuple(tag)
    if ver is None:
        return None, []
    ver_s = f"{ver[0]}.{ver[1]}.{ver[2]}"

    if ("sglang" in repo_low) and ver < (0, 5, 10):
        return (
            f"image {raw!r} uses SGLang < 0.5.10 vulnerable to CVE-2026-3059 and CVE-2026-3060 (ZeroMQ pickle RCE)",
            [
                {
                    "cve_id": "CVE-2026-3059",
                    "cvss": 9.8,
                    "cisa_kev": False,
                    "component": "SGLang",
                    "detected_version": ver_s,
                    "fixed_version": "0.5.10",
                    "summary": "Unauthenticated ZeroMQ multimodal broker deserializes untrusted pickle frames for RCE",
                    "remediation": "Upgrade SGLang image to >= v0.5.10 and isolate ZeroMQ IPC/TCP sockets",
                },
                {
                    "cve_id": "CVE-2026-3060",
                    "cvss": 9.8,
                    "cisa_kev": False,
                    "component": "SGLang",
                    "detected_version": ver_s,
                    "fixed_version": "0.5.10",
                    "summary": "Unauthenticated pickle deserialization RCE in SGLang Encoder Parallel Disaggregation transport",
                    "remediation": "Upgrade SGLang image to >= v0.5.10",
                },
            ],
        )
    if ("vllm" in repo_low) and ver < (0, 8, 0):
        return (
            f"image {raw!r} uses vLLM < 0.8.0 vulnerable to CVE-2025-29783, CVE-2025-47277, and CVE-2025-30165 (ZeroMQ/TCPStore pickle RCE)",
            [
                {
                    "cve_id": "CVE-2025-29783",
                    "cvss": 9.8,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.8.5",
                    "summary": "Unsafe ZeroMQ pickle deserialization in vLLM Mooncake distributed KV-cache integration",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
                {
                    "cve_id": "CVE-2025-47277",
                    "cvss": 9.8,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.8.5",
                    "summary": "PyNcclPipe KV-cache transfer exposes unauthenticated PyTorch TCPStore pickle deserialization RCE",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
                {
                    "cve_id": "CVE-2025-30165",
                    "cvss": 8.0,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.8.5",
                    "summary": "V0 multi-node ZeroMQ SUB socket deserializes unauthenticated pickle payloads",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
            ],
        )
    if ("vllm" in repo_low) and ver < (0, 8, 5):
        return (
            f"image {raw!r} uses vLLM < 0.8.5 vulnerable to CVE-2025-47277 (PyNcclPipe TCPStore pickle RCE), CVE-2025-30165, and CVE-2025-30202",
            [
                {
                    "cve_id": "CVE-2025-47277",
                    "cvss": 9.8,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.8.5",
                    "summary": "PyNcclPipe KV-cache transfer exposes unauthenticated PyTorch TCPStore pickle deserialization RCE",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
                {
                    "cve_id": "CVE-2025-30165",
                    "cvss": 8.0,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.8.5",
                    "summary": "V0 multi-node ZeroMQ SUB socket deserializes unauthenticated pickle payloads",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
                {
                    "cve_id": "CVE-2025-30202",
                    "cvss": 7.5,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.8.5",
                    "summary": "Primary node ZeroMQ XPUB binds 0.0.0.0 leaking internal scheduling state and allowing DoS",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
            ],
        )
    if ("vllm" in repo_low) and ver < (0, 9, 0):
        return (
            f"image {raw!r} uses vLLM < 0.9.0 vulnerable to CVE-2025-48942 and CVE-2025-48943 (guided-decoding crash and ReDoS)",
            [
                {
                    "cve_id": "CVE-2025-48942",
                    "cvss": 6.5,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.9.0",
                    "summary": "Malformed guided-decoding json_schema payload crashes the entire vLLM serving process",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
                {
                    "cve_id": "CVE-2025-48943",
                    "cvss": 6.5,
                    "cisa_kev": False,
                    "component": "vLLM",
                    "detected_version": ver_s,
                    "fixed_version": "0.9.0",
                    "summary": "Regular-expression denial of service on /v1/completions guided decoding",
                    "remediation": "Upgrade vLLM image to >= v0.9.0",
                },
            ],
        )
    if ("tritonserver" in repo_low) and (ver[0], ver[1]) < (25, 8):
        return (
            f"image {raw!r} uses Triton Inference Server < 25.08 vulnerable to "
            "CVE-2025-23311, CVE-2025-23310, CVE-2025-23316, CVE-2025-23319, and CVE-2025-23320",
            [
                {
                    "cve_id": "CVE-2025-23311",
                    "cvss": 9.8,
                    "cisa_kev": False,
                    "component": "NVIDIA Triton Inference Server",
                    "detected_version": f"{ver[0]}.{ver[1]:02d}",
                    "fixed_version": "25.08",
                    "summary": "Unauthenticated HTTP stack buffer overflow enabling remote code execution",
                    "remediation": "Upgrade nvcr.io/nvidia/tritonserver to >= 25.08-py3",
                },
                {
                    "cve_id": "CVE-2025-23319",
                    "cvss": 8.1,
                    "cisa_kev": False,
                    "component": "NVIDIA Triton Inference Server",
                    "detected_version": f"{ver[0]}.{ver[1]:02d}",
                    "fixed_version": "25.08",
                    "summary": "Python backend shared-memory IPC out-of-bounds write chainable with CVE-2025-23320",
                    "remediation": "Upgrade nvcr.io/nvidia/tritonserver to >= 25.08-py3",
                },
                {
                    "cve_id": "CVE-2025-23316",
                    "cvss": 7.5,
                    "cisa_kev": False,
                    "component": "NVIDIA Triton Inference Server",
                    "detected_version": f"{ver[0]}.{ver[1]:02d}",
                    "fixed_version": "25.08",
                    "summary": "Python backend model-name injection allowing remote code execution",
                    "remediation": "Upgrade nvcr.io/nvidia/tritonserver to >= 25.08-py3",
                },
            ],
        )
    if (repo_low.endswith("ollama") or "/ollama" in repo_low) and ver < (0, 1, 34):
        return (
            f"image {raw!r} uses Ollama < 0.1.34 vulnerable to CVE-2024-37032 (Probllama) and CVE-2024-7773 (/etc/ld.so.preload zip traversal RCE)",
            [
                {
                    "cve_id": "CVE-2024-37032",
                    "cvss": 9.1,
                    "cisa_kev": False,
                    "component": "Ollama",
                    "detected_version": ver_s,
                    "fixed_version": "0.5.12",
                    "summary": "Probllama /api/pull digest path traversal enabling arbitrary file overwrite and RCE",
                    "remediation": "Upgrade Ollama to >= 0.5.12 and bind OLLAMA_HOST to 127.0.0.1",
                },
                {
                    "cve_id": "CVE-2024-7773",
                    "cvss": 8.8,
                    "cisa_kev": False,
                    "component": "Ollama",
                    "detected_version": ver_s,
                    "fixed_version": "0.5.12",
                    "summary": "Zip archive extraction path traversal writing /etc/ld.so.preload for root RCE",
                    "remediation": "Upgrade Ollama to >= 0.5.12",
                },
            ],
        )
    if (repo_low.endswith("ollama") or "/ollama" in repo_low) and ver <= (0, 1, 37):
        return (
            f"image {raw!r} uses Ollama <= 0.1.37 vulnerable to CVE-2024-7773 (/etc/ld.so.preload zip traversal root RCE)",
            [
                {
                    "cve_id": "CVE-2024-7773",
                    "cvss": 8.8,
                    "cisa_kev": False,
                    "component": "Ollama",
                    "detected_version": ver_s,
                    "fixed_version": "0.5.12",
                    "summary": "Zip archive extraction path traversal writing /etc/ld.so.preload for root RCE",
                    "remediation": "Upgrade Ollama to >= 0.5.12 and bind OLLAMA_HOST to 127.0.0.1",
                }
            ],
        )
    if (repo_low.endswith("ollama") or "/ollama" in repo_low) and ver <= (0, 5, 11):
        return (
            f"image {raw!r} uses Ollama <= 0.5.11 vulnerable to CVE-2025-1975 (malformed manifest denial of service)",
            [
                {
                    "cve_id": "CVE-2025-1975",
                    "cvss": 6.5,
                    "cisa_kev": False,
                    "component": "Ollama",
                    "detected_version": ver_s,
                    "fixed_version": "0.5.12",
                    "summary": "Malformed model manifest handling triggers serving denial of service",
                    "remediation": "Upgrade Ollama to >= 0.5.12",
                }
            ],
        )
    if (repo_low == "ray" or repo_low.endswith("/ray") or "rayproject/ray" in repo_low) and ver < (2, 52, 0):
        return (
            f"image {raw!r} uses Ray < 2.52.0 vulnerable to CVE-2025-62593 (CISA KEV browser/DNS-rebinding Ray Jobs RCE)",
            [
                {
                    "cve_id": "CVE-2025-62593",
                    "cvss": 9.4,
                    "cisa_kev": True,
                    "component": "Ray",
                    "detected_version": ver_s,
                    "fixed_version": "2.52.0",
                    "summary": "CISA KEV browser/DNS-rebinding request validation bypass on Ray Dashboard/Jobs API enabling 1-click RCE",
                    "remediation": "Upgrade rayproject/ray to >= 2.52.0 and enforce RAY_AUTH_MODE=token",
                }
            ],
        )
    if (repo_low == "pytorch" or repo_low.endswith("/pytorch") or "pytorch/pytorch" in repo_low) and ver < (2, 6, 0):
        return (
            f"image {raw!r} uses PyTorch < 2.6.0 vulnerable to CVE-2025-32434 (torch.load weights_only=True RCE bypass)",
            [
                {
                    "cve_id": "CVE-2025-32434",
                    "cvss": 9.3,
                    "cisa_kev": False,
                    "component": "PyTorch",
                    "detected_version": ver_s,
                    "fixed_version": "2.6.0",
                    "summary": "Deserialization bypass in torch.load achieving arbitrary code execution even with weights_only=True",
                    "remediation": "Upgrade PyTorch image to >= 2.6.0 and load checkpoints strictly from safetensors",
                }
            ],
        )
    if ("skypilot" in repo_low) and ver < (0, 13, 1):
        return (
            f"image {raw!r} uses SkyPilot < 0.13.1 vulnerable to CVE-2026-75481 (service-account admin escalation)",
            [
                {
                    "cve_id": "CVE-2026-75481",
                    "cvss": 8.1,
                    "cisa_kev": False,
                    "component": "SkyPilot",
                    "detected_version": ver_s,
                    "fixed_version": "0.13.1",
                    "summary": "Improper privilege validation permits service-account escalation to workspace administrator",
                    "remediation": "Upgrade SkyPilot image to >= 0.13.1",
                }
            ],
        )
    return None, []


def _check_vulnerable_image_cve(image: str) -> str | None:
    """Inspect container image tag (when not digest-only) against verified GPU stack CVEs."""
    msg, _ = _inspect_vulnerable_image_cves(image)
    return msg


def _extract_flag_value(tokens: list[str], flag: str) -> str | None:
    prefix = flag + "="
    for idx, tok in enumerate(tokens):
        if tok.startswith(prefix):
            return tok[len(prefix) :].strip()
        if tok == flag and idx + 1 < len(tokens):
            return tokens[idx + 1].strip()
    return None


def _collect_external_service_selectors(docs: list[dict[str, Any]]) -> list[tuple[dict[str, str], set[int]]]:
    exposed: list[tuple[dict[str, str], set[int]]] = []
    for doc in docs:
        if str(doc.get("kind") or "").strip() != "Service":
            continue
        spec = doc.get("spec") if isinstance(doc.get("spec"), dict) else {}
        svc_type = str(spec.get("type") or "ClusterIP").strip()
        has_ext_ips = bool(spec.get("externalIPs"))
        if svc_type not in {"LoadBalancer", "NodePort"} and not has_ext_ips:
            continue
        sel = spec.get("selector") if isinstance(spec.get("selector"), dict) else {}
        clean_sel = {str(k): str(v) for k, v in sel.items() if k is not None and v is not None}
        ports: set[int] = set()
        for p in (spec.get("ports") if isinstance(spec.get("ports"), list) else []):
            if isinstance(p, dict):
                for pk in ("port", "targetPort"):
                    if isinstance(p.get(pk), int):
                        ports.add(int(p[pk]))
        if clean_sel:
            exposed.append((clean_sel, ports))
    return exposed


def _pod_matches_external_service(
    pod_labels: dict[str, Any],
    external_services: list[tuple[dict[str, str], set[int]]],
    port: int | None = None,
) -> bool:
    for sel, ports in external_services:
        if all(str(pod_labels.get(k)) == v for k, v in sel.items()):
            if port is None or not ports or port in ports:
                return True
    return False


def _audit_k8s_manifest(manifest_path: Path | None) -> dict[str, Any]:
    if manifest_path is None:
        return {
            "id": "k8s_manifest_posture",
            "status": "INFO",
            "message": "no --manifest supplied, pass --manifest <pod-or-deployment.yaml> to audit Kubernetes workload posture",
            "details": {"skipped": True, "failures": [], "warnings": []},
        }
    mp = Path(manifest_path)
    if not mp.is_file():
        return {
            "id": "k8s_manifest_posture",
            "status": "FAIL",
            "message": f"manifest file {mp} not found",
            "details": {"skipped": False, "path": str(mp), "failures": [f"manifest {mp} not found"], "warnings": []},
        }
    try:
        docs = parse_k8s_manifests(mp.read_text(encoding="utf-8"))
    except Exception as exc:
        return {
            "id": "k8s_manifest_posture",
            "status": "FAIL",
            "message": f"failed to parse manifest {mp}: {exc}",
            "details": {"skipped": False, "path": str(mp), "failures": [str(exc)], "warnings": []},
        }

    workloads = _extract_pod_specs(docs)
    if not workloads:
        return {
            "id": "k8s_manifest_posture",
            "status": "WARN",
            "message": f"no Pod, Deployment, DaemonSet, StatefulSet, Job, or ML CRD specs found in {mp}",
            "details": {"skipped": False, "path": str(mp), "failures": [], "warnings": ["no workload pod specs found"]},
        }

    external_services = _collect_external_service_selectors(docs)
    failures: list[str] = []
    warnings: list[str] = []
    cves_detected: list[dict[str, Any]] = []
    whole_nvidia_gpus_requested = 0
    fractional_openvgpu_slices_requested = 0
    fractional_hami_slices_requested = 0
    fractional_gpumem_mb_total = 0
    workload_gpu_profiles: list[dict[str, Any]] = []

    def _record_cve(entry: dict[str, Any], *, target: str) -> None:
        item = {**entry, "target": target}
        key = (item.get("cve_id"), item.get("target"))
        if not any((x.get("cve_id"), x.get("target")) == key for x in cves_detected):
            cves_detected.append(item)

    for label, meta, pspec in workloads:
        replicas = _coerce_positive_int(meta.get("_openvgpu_replicas"), 1)
        annotations = meta.get("annotations") if isinstance(meta.get("annotations"), dict) else {}
        pod_labels = meta.get("labels") if isinstance(meta.get("labels"), dict) else {}
        hardened = str(annotations.get("open-vgpu.nodus.ai/hardened", "")).strip().lower() == "true"

        if pspec.get("hostNetwork") is True:
            failures.append(f"{label} sets hostNetwork: true")
        if pspec.get("hostPID") is True:
            failures.append(f"{label} sets hostPID: true")
        if pspec.get("hostIPC") is True:
            failures.append(f"{label} sets hostIPC: true")
        if str(pspec.get("schedulerName") or "").strip() == "hami-scheduler":
            warnings.append(f"{label} sets legacy schedulerName: hami-scheduler")

        has_openvgpu_shim = False
        has_legacy_hami_lib = False
        hostpath_volume_names: set[str] = set()
        volumes = pspec.get("volumes") if isinstance(pspec.get("volumes"), list) else []
        for vol in volumes:
            if not isinstance(vol, dict):
                continue
            vname = str(vol.get("name") or "")
            hp = vol.get("hostPath")
            if isinstance(hp, dict):
                if vname:
                    hostpath_volume_names.add(vname)
                hp_path = str(hp.get("path") or "").strip()
                if hp_path:
                    if _is_dangerous_k8s_hostpath(hp_path):
                        failures.append(f"{label} mounts dangerous hostPath {hp_path}")
                    if _is_gpu_device_hostpath(hp_path):
                        failures.append(
                            f"{label} mounts raw GPU device hostPath {hp_path} "
                            "(bypasses CDI/Device Plugin assignment and the open-vgpu shim)"
                        )
                    if "libopenvgpu.so" in hp_path:
                        has_openvgpu_shim = True
                    if hp_path.endswith("/libvgpu.so") or hp_path == "libvgpu.so":
                        has_legacy_hami_lib = True

        pod_sc = pspec.get("securityContext") if isinstance(pspec.get("securityContext"), dict) else {}
        pod_seccomp_dict = pod_sc.get("seccompProfile") if isinstance(pod_sc.get("seccompProfile"), dict) else {}
        pod_seccomp = pod_seccomp_dict.get("type")
        if pod_sc.get("runAsUser") == 0 or pod_sc.get("runAsNonRoot") is False:
            failures.append(f"{label} pod securityContext explicitly runs as root UID 0")

        init_containers = pspec.get("initContainers") if isinstance(pspec.get("initContainers"), list) else []
        app_containers = pspec.get("containers") if isinstance(pspec.get("containers"), list) else []
        eph_containers = pspec.get("ephemeralContainers") if isinstance(pspec.get("ephemeralContainers"), list) else []
        role_containers: list[tuple[str, dict[str, Any]]] = [
            *(("initContainer", c) for c in init_containers if isinstance(c, dict)),
            *(("container", c) for c in app_containers if isinstance(c, dict)),
            *(("ephemeralContainer", c) for c in eph_containers if isinstance(c, dict)),
        ]

        uses_hami_gpumem = any(
            k in annotations for k in ("nvidia.com/gpumem", "nvidia.com/gpumem-percentage", "hami.io/vgpu")
        )
        uses_openvgpu_annot = any(
            str(k).startswith(("open-vgpu.ai/", "open-vgpu.nodus.ai/")) and str(k) != "open-vgpu.nodus.ai/hardened"
            for k in annotations
        )
        uses_openvgpu = uses_openvgpu_annot
        uses_whole_nvidia_gpu = False

        for role, c in role_containers:
            res = c.get("resources") if isinstance(c.get("resources"), dict) else {}
            c_whole_gpu = 0
            c_openvgpu_slices = 0
            c_hami_slices = 0
            c_gpumem_mb = 0
            c_sm_pct = 0
            for bucket_name in ("limits", "requests"):
                bucket = res.get(bucket_name) if isinstance(res.get(bucket_name), dict) else {}
                for rk, rv in bucket.items():
                    rk_s = str(rk)
                    if rk_s in {"nvidia.com/gpumem", "nvidia.com/gpumem-percentage", "nvidia.com/vgpu", "hami.io/vgpu"}:
                        uses_hami_gpumem = True
                    if rk_s.startswith("open-vgpu.ai/"):
                        uses_openvgpu = True
                    if rk_s == "nvidia.com/gpu":
                        uses_whole_nvidia_gpu = True
                    if bucket_name == "limits" or (bucket_name == "requests" and rk_s not in (res.get("limits") or {})):
                        if rk_s == "nvidia.com/gpu":
                            c_whole_gpu = max(c_whole_gpu, _coerce_positive_int(rv, 0))
                        elif rk_s == "open-vgpu.ai/gpu":
                            c_openvgpu_slices = max(c_openvgpu_slices, _coerce_positive_int(rv, 0))
                        elif rk_s in {"nvidia.com/vgpu", "hami.io/vgpu"}:
                            c_hami_slices = max(c_hami_slices, _coerce_positive_int(rv, 0))
                        elif rk_s in {"open-vgpu.ai/gpumem", "nvidia.com/gpumem"}:
                            c_gpumem_mb = max(c_gpumem_mb, _coerce_positive_int(rv, 0))
                        elif rk_s in {"open-vgpu.ai/gpucores", "nvidia.com/gpucores"}:
                            c_sm_pct = max(c_sm_pct, _coerce_positive_int(rv, 0))
            if role == "container" and (c_whole_gpu or c_openvgpu_slices or c_hami_slices or c_gpumem_mb):
                whole_nvidia_gpus_requested += c_whole_gpu * replicas
                fractional_openvgpu_slices_requested += c_openvgpu_slices * replicas
                fractional_hami_slices_requested += c_hami_slices * replicas
                fractional_gpumem_mb_total += c_gpumem_mb * replicas
                workload_gpu_profiles.append(
                    {
                        "workload": label,
                        "container": str(c.get("name") or "unnamed"),
                        "image": str(c.get("image") or "").strip(),
                        "replicas": replicas,
                        "whole_nvidia_gpus_per_replica": c_whole_gpu,
                        "whole_nvidia_gpus_total": c_whole_gpu * replicas,
                        "openvgpu_slices_total": c_openvgpu_slices * replicas,
                        "hami_slices_total": c_hami_slices * replicas,
                        "gpumem_mb_per_replica": c_gpumem_mb,
                        "sm_pct_per_replica": c_sm_pct,
                        "allocation_mode": (
                            "whole_gpu_exclusive"
                            if c_whole_gpu > 0 and not (c_openvgpu_slices or c_hami_slices or c_gpumem_mb)
                            else ("fractional_openvgpu" if (c_openvgpu_slices or uses_openvgpu) else "fractional_hami")
                        ),
                    }
                )

        if uses_whole_nvidia_gpu and (uses_openvgpu or uses_hami_gpumem):
            failures.append(
                f"{label} mixes fractional GPU quota (open-vgpu.ai/* or gpumem) with whole-card nvidia.com/gpu (split-brain uncapped allocation)"
            )

        is_interactive_or_sky = label.startswith("Notebook/") or "skypilot" in label.lower()

        for role, c in role_containers:
            cname = str(c.get("name") or "unnamed")
            qualified = f"{cname}" if role == "container" else f"{role}:{cname}"
            image = str(c.get("image") or "").strip()
            cve_issue, img_cves = _inspect_vulnerable_image_cves(image)
            if cve_issue:
                failures.append(f"{label} container {qualified} {cve_issue}")
                for item in img_cves:
                    _record_cve(item, target=f"{label}/{qualified}")
            if "skypilot" in image.lower() or "jupyter" in image.lower():
                is_interactive_or_sky = True

            if role == "initContainer" and str(c.get("restartPolicy") or "") == "Always":
                c_res = c.get("resources") if isinstance(c.get("resources"), dict) else {}
                c_lim = c_res.get("limits") if isinstance(c_res.get("limits"), dict) else {}
                if any(str(k).startswith(("nvidia.com/", "open-vgpu.ai/")) for k in c_lim):
                    warnings.append(f"{label} native sidecar {qualified} holds a persistent GPU resource across pod lifetime")

            sc = c.get("securityContext") if isinstance(c.get("securityContext"), dict) else {}
            if sc.get("privileged") is True:
                failures.append(f"{label} container {qualified} sets privileged: true")
            if sc.get("runAsUser") == 0 or sc.get("runAsNonRoot") is False:
                failures.append(f"{label} container {qualified} explicitly runs as root UID 0")
            if sc.get("allowPrivilegeEscalation") is not False:
                if hardened:
                    failures.append(f"{label} hardened container {qualified} is missing allowPrivilegeEscalation: false")
                else:
                    warnings.append(f"{label} container {qualified} is missing allowPrivilegeEscalation: false")
            if sc.get("readOnlyRootFilesystem") is not True:
                warnings.append(f"{label} container {qualified} is missing readOnlyRootFilesystem: true")
            c_seccomp_dict = sc.get("seccompProfile") if isinstance(sc.get("seccompProfile"), dict) else {}
            eff_seccomp = c_seccomp_dict.get("type") or pod_seccomp
            if eff_seccomp == "Unconfined":
                failures.append(f"{label} container {qualified} sets seccompProfile: Unconfined")
            elif eff_seccomp not in {"RuntimeDefault", "Localhost"}:
                warnings.append(f"{label} container {qualified} is missing seccompProfile RuntimeDefault")

            caps = sc.get("capabilities") if isinstance(sc.get("capabilities"), dict) else {}
            cap_add = caps.get("add") if isinstance(caps.get("add"), list) else []
            for added in cap_add:
                cap_name = str(added or "").strip().upper().removeprefix("CAP_")
                if cap_name in DANGEROUS_LINUX_CAPABILITIES:
                    failures.append(f"{label} container {qualified} adds dangerous capability {cap_name}")

            envs = c.get("env") if isinstance(c.get("env"), list) else []
            env_map: dict[str, str] = {}
            for ev in envs:
                if not isinstance(ev, dict):
                    continue
                ev_name = str(ev.get("name") or "").strip()
                ev_val = str(ev.get("value") or "")
                env_map[ev_name] = ev_val
                if "libopenvgpu.so" in ev_val:
                    has_openvgpu_shim = True
                if ev_val.endswith("/libvgpu.so") or ev_val == "libvgpu.so":
                    has_legacy_hami_lib = True

                if ev_name in MANIFEST_LOADER_HIJACK_VARS or ev_name.startswith(DANGEROUS_LOADER_ENV_PREFIXES):
                    failures.append(f"{label} container {qualified} sets dangerous loader or MPS variable {ev_name}")
                elif ev_name == "LD_PRELOAD" and ev_val.strip() not in TRUSTED_SHIM_PATHS:
                    failures.append(f"{label} container {qualified} overrides LD_PRELOAD={ev_val!r}")
                elif uses_openvgpu and (
                    ev_name.startswith("VGPU_MEM_LIMIT")
                    or ev_name.startswith("CUDA_DEVICE_MEMORY_LIMIT")
                    or ev_name == "VGPU_RESERVE"
                ):
                    failures.append(
                        f"{label} container {qualified} hardcodes {ev_name} in pod env (overrides Device Plugin quota)"
                    )
                elif (uses_openvgpu or uses_hami_gpumem) and ev_name == "NVIDIA_VISIBLE_DEVICES" and ev_val.strip().lower() == "all":
                    failures.append(
                        f"{label} container {qualified} sets NVIDIA_VISIBLE_DEVICES=all on a fractional GPU pod"
                    )
                elif ev_name == "LD_LIBRARY_PATH":
                    _, bad_segs = sanitize_ld_library_path(ev_val)
                    if bad_segs:
                        failures.append(
                            f"{label} container {qualified} points LD_LIBRARY_PATH to unsafe path(s): {', '.join(bad_segs)}"
                        )

            env_from = c.get("envFrom") if isinstance(c.get("envFrom"), list) else []
            if env_from and (uses_openvgpu or hardened):
                ef_msg = (
                    f"{label} container {qualified} uses envFrom which can smuggle LD_AUDIT or override "
                    "kubelet Device Plugin LD_PRELOAD and VGPU_MEM_LIMIT_MB"
                )
                if hardened:
                    failures.append(ef_msg)
                else:
                    warnings.append(ef_msg)

            mounts = c.get("volumeMounts") if isinstance(c.get("volumeMounts"), list) else []
            has_shared_host_ipc_mount = False
            for vm in mounts:
                if not isinstance(vm, dict):
                    continue
                mp_raw = str(vm.get("mountPath") or "").strip()
                if not mp_raw:
                    continue
                if "libopenvgpu.so" in mp_raw:
                    has_openvgpu_shim = True
                if mp_raw.endswith("/libvgpu.so"):
                    has_legacy_hami_lib = True
                vname = str(vm.get("name") or "")
                mp_norm = posixpath.normpath("/" + mp_raw.lstrip("/"))
                if vname in hostpath_volume_names and mp_norm in {"/tmp", "/dev/shm"}:
                    has_shared_host_ipc_mount = True
                if mp_norm in SHADOW_MOUNT_TARGETS or mp_norm.startswith("/opt/open-vgpu/"):
                    if mp_norm == "/opt/open-vgpu/lib/libopenvgpu.so" and vm.get("readOnly") is True:
                        continue
                    failures.append(f"{label} container {qualified} mounts protected path {mp_norm}")

            argv_tokens = [
                *(str(x) for x in (c.get("command") if isinstance(c.get("command"), list) else [])),
                *(str(x) for x in (c.get("args") if isinstance(c.get("args"), list) else [])),
            ]
            cmd_str = " ".join(argv_tokens)
            container_ports: list[int] = []
            has_host_port = False
            for p_entry in (c.get("ports") if isinstance(c.get("ports"), list) else []):
                if isinstance(p_entry, dict):
                    if isinstance(p_entry.get("containerPort"), int):
                        container_ports.append(int(p_entry["containerPort"]))
                    if isinstance(p_entry.get("hostPort"), int) and int(p_entry["hostPort"]) > 0:
                        has_host_port = True

            if 22 in container_ports:
                is_interactive_or_sky = True
                warnings.append(f"{label} container {qualified} exposes SSH port 22")

            # Ray ShadowRay (CVE-2023-48022) & unencrypted GCS/Raylet gRPC checks
            is_ray = (
                label.startswith(("RayCluster/", "RayJob/", "RayService/"))
                or "ray start" in cmd_str
                or "rayproject/" in image.lower()
                or 8265 in container_ports
                or 10001 in container_ports
            )
            if is_ray:
                dash_exposed = (
                    8265 in container_ports
                    or 10001 in container_ports
                    or "--dashboard-host=0.0.0.0" in cmd_str
                    or "--dashboard-host 0.0.0.0" in cmd_str
                    or _pod_matches_external_service(pod_labels, external_services, 8265)
                )
                if dash_exposed and env_map.get("RAY_AUTH_MODE") != "token":
                    failures.append(
                        f"{label} container {qualified} exposes Ray Dashboard/Jobs API (:8265/:10001) without "
                        "RAY_AUTH_MODE=token (CVE-2023-48022 ShadowRay RCE)"
                    )
                    _record_cve(
                        {
                            "cve_id": "CVE-2023-48022",
                            "cvss": 9.8,
                            "cisa_kev": False,
                            "component": "Ray Dashboard / Jobs API",
                            "detected_version": "unauthenticated :8265",
                            "fixed_version": "RAY_AUTH_MODE=token + Ray >= 2.52.0",
                            "summary": "ShadowRay unauthenticated Ray Jobs API allows arbitrary Python and shell execution across all GPU workers",
                            "remediation": "Set RAY_AUTH_MODE=token, restrict :8265/:10001 to loopback or internal ingress, and run Ray >= 2.52.0",
                        },
                        target=f"{label}/{qualified}",
                    )
                if env_map.get("RAY_USE_TLS") == "0":
                    failures.append(f"{label} container {qualified} explicitly disables Ray internal gRPC TLS (RAY_USE_TLS=0)")
                elif (6379 in container_ports or 10001 in container_ports) and env_map.get("RAY_USE_TLS") != "1":
                    warnings.append(f"{label} container {qualified} exposes Ray GCS/Client without RAY_USE_TLS=1")

            # Ollama unauthenticated 0.0.0.0:11434 / CVE-2024-28224 check
            ollama_host = env_map.get("OLLAMA_HOST", "").strip()
            is_ollama = "ollama" in image.lower() or 11434 in container_ports or bool(ollama_host)
            if is_ollama:
                if (
                    ollama_host.startswith(("0.0.0.0", ":", "[::]"))
                    or has_host_port
                    or _pod_matches_external_service(pod_labels, external_services, 11434)
                ):
                    failures.append(
                        f"{label} container {qualified} exposes unauthenticated Ollama API on 0.0.0.0/external port 11434 "
                        "(CVE-2024-28224 / unauthorized model pull and SSRF)"
                    )
                    _record_cve(
                        {
                            "cve_id": "CVE-2024-28224",
                            "cvss": 8.1,
                            "cisa_kev": False,
                            "component": "Ollama HTTP API",
                            "detected_version": "0.0.0.0:11434",
                            "fixed_version": "OLLAMA_HOST=127.0.0.1:11434",
                            "summary": "Unauthenticated Ollama API exposed on 0.0.0.0:11434 permits DNS-rebinding model exfiltration and SSRF",
                            "remediation": "Bind OLLAMA_HOST to 127.0.0.1:11434 behind an authenticated gateway",
                        },
                        target=f"{label}/{qualified}",
                    )

            # vLLM & SGLang ZeroMQ pickle IPC, PyNcclPipe TCPStore, torch profiler, --trust-remote-code, and external exposure checks
            is_llm_engine = any(
                tok in cmd_str for tok in ("vllm ", "vllm.entrypoints", "sglang.launch_server")
            ) or any(tok in image.lower() for tok in ("vllm", "sglang"))
            if is_llm_engine:
                if ("ipc://" in cmd_str and (has_shared_host_ipc_mount or pspec.get("hostIPC") is True)) or (
                    "tcp://0.0.0.0" in cmd_str
                ):
                    failures.append(
                        f"{label} container {qualified} exposes unauthenticated ZeroMQ distributed pickle socket "
                        "(CVE-2025-30165 / CVE-2026-3059 RCE class)"
                    )
                    _record_cve(
                        {
                            "cve_id": "CVE-2025-30165",
                            "cvss": 8.0,
                            "cisa_kev": False,
                            "component": "vLLM / SGLang ZeroMQ IPC",
                            "detected_version": "shared ZeroMQ socket",
                            "fixed_version": "vLLM >= 0.9.0 / SGLang >= 0.5.10 + private emptyDir",
                            "summary": "Exposed ZeroMQ distributed pickle socket permits remote or cross-pod arbitrary code execution",
                            "remediation": "Remove hostIPC/hostPath /tmp mounts and bind ZeroMQ sockets strictly inside pod-private namespaces",
                        },
                        target=f"{label}/{qualified}",
                    )
                if "pyncclpipe" in cmd_str.lower() or (
                    "--kv-transfer-config" in cmd_str and (29500 in container_ports or pspec.get("hostNetwork") is True)
                ):
                    failures.append(
                        f"{label} container {qualified} exposes PyNcclPipe / PyTorch TCPStore KV-transfer port without isolation "
                        "(CVE-2025-47277 pickle deserialization RCE)"
                    )
                    _record_cve(
                        {
                            "cve_id": "CVE-2025-47277",
                            "cvss": 9.8,
                            "cisa_kev": False,
                            "component": "vLLM PyNcclPipe / TCPStore",
                            "detected_version": "PyNcclPipe KV-transfer",
                            "fixed_version": "vLLM >= 0.8.5 + netns micro-segmentation",
                            "summary": "Unauthenticated PyTorch TCPStore KV-cache socket accepts arbitrary pickle payloads for instant RCE",
                            "remediation": "Upgrade to vLLM >= 0.9.0 and enforce Nodus Fabric per-slice netns + nftables isolation",
                        },
                        target=f"{label}/{qualified}",
                    )
                if env_map.get("VLLM_TORCH_PROFILER_DIR") or env_map.get("SGLANG_TORCH_PROFILER_DIR"):
                    failures.append(
                        f"{label} container {qualified} enables network-triggerable torch profiler trace directory"
                    )
                if "--trust-remote-code" in argv_tokens or "--trust-remote-code=true" in cmd_str.lower():
                    rev = _extract_flag_value(argv_tokens, "--revision")
                    if not rev or not _HEX40_RE.match(rev):
                        trc_msg = (
                            f"{label} container {qualified} enables --trust-remote-code without a pinned 40-char "
                            "commit SHA --revision (CWE-94 dynamic auto_map RCE)"
                        )
                        if hardened:
                            failures.append(trc_msg)
                        else:
                            warnings.append(trc_msg)
                ext_llm = has_host_port or _pod_matches_external_service(pod_labels, external_services)
                if ext_llm and "--api-key" not in cmd_str and not env_map.get("VLLM_API_KEY") and not env_map.get("SGLANG_API_KEY"):
                    warnings.append(
                        f"{label} container {qualified} exposes vLLM/SGLang via external Service/hostPort without --api-key"
                    )

        if is_interactive_or_sky and pspec.get("automountServiceAccountToken") is not False:
            sa_msg = f"{label} interactive Notebook/SkyPilot/SSH pod does not set automountServiceAccountToken: false"
            if hardened:
                failures.append(sa_msg)
            else:
                warnings.append(sa_msg)

        if has_legacy_hami_lib or (uses_hami_gpumem and not (uses_openvgpu or has_openvgpu_shim)):
            warnings.append(
                f"{label} uses legacy HAMi libvgpu.so or nvidia.com/gpumem without open-vgpu virtualized cuMemGetInfo protection. "
                "Drop-in migration hint: enable the open-vgpu mutating webhook (which accepts unmodified nvidia.com/gpumem pods) "
                "or request open-vgpu.ai/gpu to enforce 3-door CUDA + NVML memory virtualization"
            )

    if failures:
        status = "FAIL"
        msg = ", ".join(failures)
    elif warnings:
        status = "WARN"
        msg = ", ".join(warnings)
    else:
        status = "PASS"
        msg = f"audited {len(workloads)} Kubernetes workload spec(s) in {mp} with hardened security posture"

    return {
        "id": "k8s_manifest_posture",
        "status": status,
        "message": msg,
        "details": {
            "skipped": False,
            "path": str(mp),
            "workloads_audited": len(workloads),
            "failures": failures,
            "warnings": warnings,
            "cves_detected": cves_detected,
            "gpu_resource_summary": {
                "whole_nvidia_gpus_requested": whole_nvidia_gpus_requested,
                "fractional_openvgpu_slices_requested": fractional_openvgpu_slices_requested,
                "fractional_hami_slices_requested": fractional_hami_slices_requested,
                "fractional_gpumem_mb_total": fractional_gpumem_mb_total,
                "workloads": workload_gpu_profiles,
            },
        },
    }


def _check_isolation_tier_boundary(state_dir: Path) -> dict[str, Any]:
    ent = resolve_entitlement(state_dir)
    raw_tier = ent.get("tier", "open_vgpu_core")
    if raw_tier == "open_vgpu_core":
        active_tier = "same_org_software"
    else:
        active_tier = str(raw_tier)
    return {
        "id": "isolation_tier_boundary",
        "status": "PASS",
        "message": (
            f"active tier is {active_tier} (Apache-2.0 open-vgpu userspace LD_PRELOAD cap when on same_org_software). "
            "Note: statically linked binaries can issue direct /dev/nvidia* ioctls to bypass userspace shims, "
            "so cross-org or untrusted multi-tenant isolation requires Nodus Fabric (gVisor runsc+nvproxy or KVM microVM, "
            "netns+nftables zero-lateral firewall, verified HBM scrubbing, and CC=ON via open-vgpu share on)"
        ),
        "details": {
            "active_tier": active_tier,
            "entitlement": ent,
            "tiers": {
                "same_org_software": (
                    "Apache-2.0 open-vgpu enforces per-device VRAM caps across CUDA Driver, Runtime, and NVML APIs "
                    "for trusted single-organization workloads and Kubernetes fractional pods"
                ),
                "hardened_single_org_k8s": (
                    "open-vgpu paired with non-root containers, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, "
                    "RuntimeDefault seccomp, and zero host socket or RDMA mounts"
                ),
                "cross_org_multitenant_fabric": (
                    "Nodus Fabric enforces kernel and hardware isolation against static ioctl bypasses using "
                    "gVisor runsc+nvproxy or KVM microVMs, netns+nftables zero-lateral-movement firewalling, "
                    "verified HBM zeroization between tenants, and NVIDIA Confidential Computing (CC=ON)"
                ),
            },
            "userspace_ld_preload_bypass_note": (
                "userspace LD_PRELOAD interposition can be bypassed by static binaries invoking raw /dev/nvidia* ioctls"
            ),
            "upgrade_command": "open-vgpu share on",
        },
    }


def run_security_audit(
    *,
    state_dir: Path,
    shim_path: Path | None = None,
    manifest_path: Path | None = None,
    environ: Mapping[str, str] | None = None,
    euid: int | None = None,
    proc_status_path: Path | None = None,
    fs_root: Path | None = None,
    ld_preload_file: Path | None = None,
    nvidia_ctk_version: str | None = None,
    runc_version: str | None = None,
) -> dict[str, Any]:
    """Run all open-vgpu host, container, CVE baseline, and Kubernetes manifest security checks."""
    st_dir = Path(state_dir)
    env = os.environ if environ is None else environ
    trusted_uids = {0, os.geteuid()}
    if euid is not None:
        trusted_uids.add(euid)

    shim_check = _check_shim_integrity(
        st_dir,
        shim_path,
        fs_root=fs_root,
        ld_preload_file=ld_preload_file,
        trusted_uids=trusted_uids,
    )
    verified_shim: Path | None = None
    if shim_check["status"] == "PASS" and shim_check["details"].get("present"):
        verified_shim = Path(shim_check["details"]["path"])

    checks = [
        shim_check,
        _check_loader_env_hygiene(env, verified_shim, trusted_uids=trusted_uids),
        _check_state_dir_permissions(st_dir, trusted_uids=trusted_uids),
        _check_nvidia_ctk_cve_baseline(
            nvidia_ctk_version=nvidia_ctk_version,
            probe_host=(fs_root is None),
        ),
        _check_runc_cve_baseline(
            runc_version=runc_version,
            probe_host=(fs_root is None),
        ),
        _check_process_privilege_boundary(euid=euid, proc_status_path=proc_status_path),
        _check_forbidden_host_exposures(fs_root=fs_root, environ=env),
        _audit_k8s_manifest(manifest_path),
        _check_isolation_tier_boundary(st_dir),
    ]

    pass_count = sum(1 for c in checks if c["status"] == "PASS")
    warn_count = sum(1 for c in checks if c["status"] == "WARN")
    fail_count = sum(1 for c in checks if c["status"] == "FAIL")
    info_count = sum(1 for c in checks if c["status"] == "INFO")

    if fail_count > 0:
        overall = "FAIL"
    elif warn_count > 0:
        overall = "WARN"
    else:
        overall = "PASS"

    return {
        "ok": fail_count == 0,
        "strict_ok": fail_count == 0 and warn_count == 0,
        "status": overall,
        "state_dir": str(st_dir),
        "summary": {
            "pass_count": pass_count,
            "warn_count": warn_count,
            "fail_count": fail_count,
            "info_count": info_count,
        },
        "checks": checks,
        "checks_by_id": {c["id"]: c for c in checks},
    }


def format_security_audit_report(report: dict[str, Any]) -> str:
    """Format a human-readable summary of `run_security_audit()`."""
    lines = [
        f"open-vgpu security-audit: {report['status']} "
        f"(pass={report['summary']['pass_count']} warn={report['summary']['warn_count']} "
        f"fail={report['summary']['fail_count']} info={report['summary']['info_count']})"
    ]
    for chk in report["checks"]:
        lines.append(f"  [{chk['status']}] {chk['id']}: {chk['message']}")
    fin = report.get("financial_model")
    risk = report.get("risk_model")
    if isinstance(fin, dict) and isinstance(risk, dict):
        oss = fin.get("oss_consolidation") or {}
        fab = fin.get("fabric_unlock") or {}
        lines.append(
            f"  [FINOPS] {fin.get('gpu_count')}x {fin.get('primary_gpu_model')} ({fin.get('cloud_profile')}, {fin.get('pricing_term')}): "
            f"${int(fin.get('annual_stranded_burn_usd', 0)):,}/yr stranded ({fin.get('stranded_capacity_pct')}%) | "
            f"open-vgpu saves ${int(oss.get('annual_savings_usd', 0)):,}/yr | "
            f"Nodus Fabric unlocks ${int(fab.get('total_annual_savings_usd', 0)):,}/yr"
        )
        lines.append(
            f"  [CISO] Grade {risk.get('letter_grade')} ({risk.get('score_0_100')}/100) | "
            f"{risk.get('cves_detected_count', 0)} CVE(s) | "
            f"expected annual AI breach exposure ${int(risk.get('expected_annual_loss_usd', 0)):,}/yr "
            f"(-> ${int(risk.get('residual_loss_nodus_fabric_usd', 0)):,}/yr with Nodus Fabric + NodusSeal)"
        )
    return "\n".join(lines)
