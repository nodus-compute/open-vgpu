#!/usr/bin/env python3
"""Offline versioned installation, upgrade/rollback, and owned-file uninstall.

No driver/package downloads, system configuration changes, service starts,
database removal, or automatic lending. Run installed daemon as host operator.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import sqlite3
import subprocess
import sys
import time
import urllib.parse
import uuid
import venv
import zipfile


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


COMPATIBILITY_PROBE = """
import json, sys
try:
    try:
        from open_vgpu.store import Store
        from open_vgpu import service
    except ModuleNotFoundError:
        from nodus_dc.store import Store
        from nodus_dc import service
    Store(sys.argv[1])
    if sys.argv[2] == 'recovery':
        protocol = getattr(service, 'RECOVERY_UPGRADE_PROTOCOL', None)
        if type(protocol) is not int or protocol != 1:
            raise RuntimeError('candidate lacks recovery-upgrade protocol')
except Exception as error:
    print(json.dumps({'supported': False, 'error_type': type(error).__name__, 'code': getattr(error, 'code', None)}))
    sys.exit(1)
print(json.dumps({'supported': True}))
"""


def state_compatible(python, state, *, snapshot_timeout=10, require_recovery=False):
    """Open a consistent private copy with the actual candidate's Store code.

    The authoritative database is opened mode=ro, including its current WAL.
    Old releases need no new CLI command or inferred compatibility metadata.
    Any initialization/migration by candidate code affects only the disposable
    copy. Repeat this check after acquiring the ordinary installer locks.
    """
    database = state / "authority.sqlite3"
    if not database.exists():
        return
    with tempfile.TemporaryDirectory(prefix="nodus-state-compatibility-") as folder:
        snapshot = Path(folder) / "authority.sqlite3"
        deadline = time.monotonic() + snapshot_timeout
        def bounded_backup(_status, _remaining, _total):
            if time.monotonic() >= deadline:
                raise RuntimeError("current authority state snapshot timed out; activation refused")
        try:
            source = sqlite3.connect("file:" + urllib.parse.quote(str(database), safe="/") + "?mode=ro", uri=True, timeout=0.05)
            try:
                target = sqlite3.connect(snapshot)
                try:
                    source.execute("PRAGMA query_only=ON")
                    source.backup(target, pages=128, progress=bounded_backup, sleep=0.05)
                finally:
                    target.close()
            finally:
                source.close()
        except sqlite3.Error:
            raise RuntimeError("current authority state could not be read for compatibility; activation refused") from None
        try:
            result = subprocess.run([str(python), "-I", "-c", COMPATIBILITY_PROBE, str(snapshot),
                                     "recovery" if require_recovery else "normal"],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    text=True, timeout=30, check=False)
            supported = result.returncode == 0 and json.loads(result.stdout).get("supported") is True
        except (OSError, subprocess.TimeoutExpired, ValueError, AttributeError):
            supported = False
        if not supported:
            raise RuntimeError("candidate cannot open the current authority state or provide the required recovery protocol; active installation and state were not changed")


def validate_zip_members(archive, destination):
    """Reject ZipSlip traversal, absolute/backslash paths, and symlink archive entries before extract."""
    base = Path(destination).resolve()
    for info in archive.infolist():
        name = info.filename
        if not name or "\0" in name or "\\" in name or name.startswith("/"):
            raise RuntimeError(f"unsafe wheel archive path: {name!r}")
        rel = Path(name)
        if rel.is_absolute() or ".." in rel.parts or (rel.parts and ":" in rel.parts[0]):
            raise RuntimeError(f"unsafe wheel archive path: {name!r}")
        unix_mode = info.external_attr >> 16
        if unix_mode and stat.S_ISLNK(unix_mode):
            raise RuntimeError(f"refusing symlink entry in wheel archive: {name!r}")
        resolved_member = (base / rel).resolve()
        if resolved_member != base and not resolved_member.is_relative_to(base):
            raise RuntimeError(f"wheel archive entry escapes destination: {name!r}")


def _write_executable_atomic(dest, content_bytes, mode=0o755):
    dest = Path(dest)
    if dest.parent.is_symlink() or dest.is_symlink():
        raise RuntimeError(f"refusing symlink target: {dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.parent / f".{dest.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp, flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
        view = memoryview(content_bytes)
        written = 0
        while written < len(view):
            written += os.write(fd, view[written:])
        os.fsync(fd)
        os.fchmod(fd, mode)
    except BaseException:
        os.close(fd)
        tmp.unlink(missing_ok=True)
        raise
    os.close(fd)
    if dest.is_symlink():
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"refusing symlink target: {dest}")
    os.replace(tmp, dest)
    return dest


def install_shim_atomic(src_so, dest_so):
    """Atomically install libopenvgpu.so via an O_CREAT | O_EXCL | O_NOFOLLOW temp file."""
    src_p = Path(src_so)
    if src_p.is_symlink() or not src_p.is_file():
        raise RuntimeError(f"invalid shim source library: {src_p}")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(src_p, flags)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise RuntimeError(f"shim source must be a regular file: {src_p}")
        chunks = []
        while True:
            buf = os.read(fd, 1024 * 1024)
            if not buf:
                break
            chunks.append(buf)
        payload = b"".join(chunks)
    finally:
        os.close(fd)
    return _write_executable_atomic(dest_so, payload, mode=0o755)


def install_wheel_offline(destination, wheel):
    """Install a pure-Python wheel into destination venv, falling back cleanly if ensurepip is absent."""
    import importlib.util

    with zipfile.ZipFile(wheel) as precheck_zf:
        validate_zip_members(precheck_zf, destination)
    if importlib.util.find_spec("ensurepip") is not None:
        try:
            venv.EnvBuilder(with_pip=True).create(destination)
            subprocess.run([str(destination / "bin/python"), "-I", "-m", "pip", "install", "--no-index", "--no-deps",
                            "--disable-pip-version-check", str(wheel)], check=True,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, timeout=60)
            return
        except (subprocess.SubprocessError, OSError, SystemExit):
            pass
    # Clean-room Ubuntu/Debian images often omit python3-venv (ensurepip); unpack purelib wheel directly.
    import shutil
    if destination.exists():
        shutil.rmtree(destination)
    venv.EnvBuilder(with_pip=False).create(destination)
    python = destination / "bin/python"
    site_dir = Path(subprocess.check_output(
        [str(python), "-I", "-c", "import sysconfig; print(sysconfig.get_paths()['purelib'])"],
        text=True, timeout=15,
    ).strip())
    site_dir.mkdir(parents=True, exist_ok=True)
    entry_points_text = ""
    with zipfile.ZipFile(wheel) as zf:
        validate_zip_members(zf, site_dir)
        zf.extractall(site_dir)
        for name in zf.namelist():
            if name.endswith(".dist-info/entry_points.txt"):
                entry_points_text = zf.read(name).decode("utf-8")
    in_console = False
    for raw in entry_points_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            in_console = line == "[console_scripts]"
            continue
        if in_console and "=" in line:
            cmd_name, target = [x.strip() for x in line.split("=", 1)]
            if "/" in cmd_name or "\\" in cmd_name or cmd_name in {".", ".."}:
                raise RuntimeError(f"unsafe console_scripts entry point name: {cmd_name!r}")
            mod_name, func_name = [x.strip() for x in target.split(":", 1)]
            script_path = destination / "bin" / cmd_name
            script_body = (
                f"#!{python}\nimport sys\nfrom {mod_name} import {func_name}\n"
                f"if __name__ == '__main__':\n    sys.exit({func_name}())\n"
            ).encode("utf-8")
            _write_executable_atomic(script_path, script_body, mode=0o755)


def validate_wheel(wheel):
    if not wheel.is_file() or wheel.is_symlink() or wheel.suffix != ".whl":
        raise RuntimeError("supply the local wheel with --wheel")
    with zipfile.ZipFile(wheel) as archive:
        validate_zip_members(archive, wheel.parent / "_wheel_check")
        metadata = [n for n in archive.namelist() if n.endswith(".dist-info/METADATA")]
        if len(metadata) != 1:
            raise RuntimeError("wheel is not the expected product")
        meta_txt = archive.read(metadata[0]).decode("utf-8", errors="replace")
        if "Name: open-vgpu\n" not in meta_txt and "Name: nodus-datacenter\n" not in meta_txt:
            raise RuntimeError("wheel is not the expected product")


def read_manifest(prefix, state):
    marker = prefix / "installation.json"
    if not marker.exists():
        return None
    manifest = json.loads(marker.read_text())
    if manifest.get("product") not in {"open-vgpu", "nodus-datacenter"} or manifest.get("state_dir") != str(state):
        raise RuntimeError("installation ownership or state directory does not match")
    return manifest


def release_python(prefix, manifest, release):
    if release not in manifest["releases"]:
        raise RuntimeError("requested release is not owned by this installation")
    return owned_path(prefix, "releases/" + release + "/bin/python")


def preflight_candidate(args, prefix, state):
    """Reject incompatible targets before asking an operator to stop a daemon.

    Existing release interpreters are probed directly. A new wheel is installed
    offline into a private temporary venv, without altering the active prefix.
    This early read is advisory until rechecked under installer locks.
    """
    if args.action == "uninstall":
        return
    manifest = read_manifest(prefix, state)
    recovery = getattr(args, "recovery_upgrade", False)
    if recovery and (args.action != "install" or manifest is None):
        raise RuntimeError("recovery upgrade requires install into an existing owned installation")
    if args.action == "activate":
        if manifest is None:
            raise RuntimeError("a new install requires an empty dedicated prefix")
        state_compatible(release_python(prefix, manifest, args.release), state)
        return
    wheel = Path(args.wheel or "").resolve()
    validate_wheel(wheel)
    if not (state / "authority.sqlite3").exists():
        return
    release = digest(wheel)[:20]
    if manifest and release in manifest["releases"]:
        state_compatible(release_python(prefix, manifest, release), state, require_recovery=recovery)
        return
    with tempfile.TemporaryDirectory(prefix="nodus-wheel-compatibility-") as folder:
        probe = Path(folder) / "candidate"
        install_wheel_offline(probe, wheel)
        python = probe / "bin/python"
        state_compatible(python, state, require_recovery=recovery)


def lock_state(state, *, recovery_upgrade=False):
    if state.is_symlink():
        raise RuntimeError("state directory must not be a symlink")
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    handles = []
    try:
        for name in ("daemon.lock", "host.lock"):
            lock_p = state / name
            if lock_p.is_symlink():
                raise RuntimeError(f"refusing symlinked lock file: {lock_p}")
            fd = os.open(lock_p, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                os.close(fd)
                raise RuntimeError(f"lock path is not a regular file: {lock_p}")
            os.fchmod(fd, 0o600)
            handle = os.fdopen(fd, "a+")
            handles.append(handle)
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise RuntimeError("stop the daemon and active local commands before changing installation") from None
        database = state / "authority.sqlite3"
        held = []
        if database.exists():
            with sqlite3.connect(f"file:{database}?mode=ro", uri=True) as db:
                db.row_factory = sqlite3.Row
                held = list(db.execute("SELECT * FROM leases WHERE state != 'released'"))
                if held and not recovery_upgrade:
                    raise RuntimeError("held, draining or quarantined leases must be cleanly released first")
                if recovery_upgrade:
                    # Recovery installation cannot authorize native ownership or
                    # external work. This is the actual runtime predicate, plus its
                    # durable terminal-return journal, not a mode-only guess.
                    terminal = db.execute("SELECT 1 FROM meta WHERE key='terminal_native_handback'").fetchone()
                    for row in held:
                        runtime = json.loads(row["runtime"]) if row["runtime"] else {}
                        if (row["owner"] != "local" or row["state"] != "quarantined"
                                or row["mode"] not in {"exclusive_gpu", "exclusive_host", "hardware_partition", "gpu_configuration", "trusted_mps"}
                                or not isinstance(runtime, dict) or runtime.get("execution_kind") == "native_handoff" or terminal):
                            raise RuntimeError("recovery upgrade permits only quarantined local non-native allocations")
        if recovery_upgrade and not held:
            raise RuntimeError("recovery upgrade requires a quarantined allocation; use ordinary install")
    except BaseException:
        for handle in handles:
            handle.close()
        raise
    return handles


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def save_manifest(prefix, manifest):
    """Atomic durable state, never a shared fixed temporary filename."""
    temporary = prefix / (".installation-" + uuid.uuid4().hex + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "w") as stream:
            json.dump(manifest, stream, sort_keys=True, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, prefix / "installation.json")
        sync_directory(prefix)
    finally:
        temporary.unlink(missing_ok=True)


def _prefix_allows_bootstrap(prefix):
    """Allow an absent, empty, or pre-mounted lib-only prefix while rejecting foreign trees."""
    if prefix.is_symlink():
        return False
    if not prefix.exists():
        return True
    if not prefix.is_dir():
        return False
    entries = list(prefix.iterdir())
    if not entries:
        return True
    if len(entries) != 1 or entries[0].name != "lib":
        return False
    lib_dir = entries[0]
    if lib_dir.is_symlink() or not lib_dir.is_dir():
        return False
    for child in lib_dir.iterdir():
        if child.is_symlink() or not child.is_file():
            return False
        if child.name != "libopenvgpu.so":
            return False
    return True


def initialize_prefix(prefix, state):
    """The first visible nonempty prefix already contains its ownership marker."""
    if not _prefix_allows_bootstrap(prefix):
        raise RuntimeError("a new install requires an empty dedicated prefix")
    prefix.parent.mkdir(parents=True, exist_ok=True)
    manifest = {"product": "open-vgpu", "installation_id": str(uuid.uuid4()),
                "state_dir": str(state), "releases": {}, "retired_releases": {},
                "preserved_directories": [], "pending": None}
    if prefix.exists() and any(prefix.iterdir()):
        # Preserve an existing empty or pre-mounted lib directory in place.
        os.chmod(prefix, 0o755)
        save_manifest(prefix, manifest)
        sync_directory(prefix.parent)
        return manifest
    stage = Path(tempfile.mkdtemp(prefix="."+prefix.name+".bootstrap-", dir=prefix.parent))
    save_manifest(stage, manifest)
    # mkdtemp creates 0700, whereas wrappers under the prefix are meant for every user.
    os.chmod(stage, 0o755)
    try:
        # Atomic directory publication prevents a killed first install from leaving
        # an unowned nonempty prefix. An interrupted unpublished bootstrap is kept.
        os.replace(stage, prefix)
    except OSError:
        if not prefix.exists() or prefix.is_symlink() or any(prefix.iterdir()):
            raise
        (stage / "installation.json").unlink(missing_ok=True)
        stage.rmdir()
        os.chmod(prefix, 0o755)
        save_manifest(prefix, manifest)
    sync_directory(prefix.parent)
    return manifest


def owned_path(prefix, relative):
    path = Path(relative)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise RuntimeError("invalid ownership manifest path")
    result = prefix / path
    if not result.parent.resolve().is_relative_to(prefix):
        raise RuntimeError("owned path parent escaped the installation directory")
    return result


def preserve_pending(prefix, manifest):
    pending = manifest["pending"]
    source = owned_path(prefix, pending["source"])
    target = owned_path(prefix, pending["destination"])
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.exists() or source.is_symlink():
        if source.is_symlink() or not source.is_dir() or target.exists() or target.is_symlink():
            raise RuntimeError("cannot safely preserve an interrupted release directory")
        os.replace(source, target)
        sync_directory(source.parent)
        sync_directory(target.parent)
    elif not target.is_dir() or target.is_symlink():
        raise RuntimeError("interrupted release preservation has no verifiable source or target")
    preserved = manifest.setdefault("preserved_directories", [])
    if pending["destination"] not in preserved:
        preserved.append(pending["destination"])
    manifest.setdefault("retired_releases", {}).pop(pending.get("release"), None)
    manifest["pending"] = None
    save_manifest(prefix, manifest)


def preserve_release(prefix, manifest, release, reason):
    manifest["pending"] = {"kind": "preserve", "release": release, "source": "releases/"+release,
                           "destination": "preserved/"+reason+"-"+release+"-"+uuid.uuid4().hex}
    save_manifest(prefix, manifest)
    preserve_pending(prefix, manifest)


def finish_activation(prefix, manifest, *, compatibility_checked=False):
    pending = manifest["pending"]
    release = pending["release"]
    if release not in manifest["releases"] or not (prefix/"releases"/release).is_dir():
        raise RuntimeError("activation journal does not identify an installed release")
    if not compatibility_checked:
        state_compatible(release_python(prefix, manifest, release), Path(manifest["state_dir"]),
                         require_recovery=pending.get("recovery_upgrade") is True)
    expected = str(Path("releases") / release)
    current = prefix / "current"
    if current.exists() or current.is_symlink():
        if not current.is_symlink() or os.readlink(current) not in {str(Path("releases")/r) for r in manifest["releases"]}:
            raise RuntimeError("current is not an owned release link")
    temporary = owned_path(prefix, pending["temporary"])
    if temporary.exists() or temporary.is_symlink():
        if not temporary.is_symlink() or os.readlink(temporary) != expected:
            raise RuntimeError("activation staging path has unexpected contents")
    else:
        temporary.symlink_to(expected)
        sync_directory(prefix)
    os.replace(temporary, current)
    sync_directory(prefix)
    manifest["active_release"] = release
    manifest["pending"] = None
    save_manifest(prefix, manifest)


def activate(prefix, manifest, release, *, recovery_upgrade=False):
    # Installer locks are held: an earlier schema1 snapshot cannot authorize a
    # schema2 downgrade after an intervening connection opt-in.
    state_compatible(release_python(prefix, manifest, release), Path(manifest["state_dir"]),
                     require_recovery=recovery_upgrade)
    manifest["pending"] = {"kind": "activate", "release": release,
                           "temporary": ".current-" + uuid.uuid4().hex,
                           "previous_release": manifest.get("active_release"),
                           "recovery_upgrade": recovery_upgrade}
    save_manifest(prefix, manifest)
    finish_activation(prefix, manifest, compatibility_checked=True)


def finish_uninstall(prefix, manifest):
    # Remove exact manifest-owned files, never recursively delete unknown data.
    owned_directories = set()
    for release, entry in manifest["releases"].items():
        release_root = prefix / "releases" / release
        for relative in entry["files"]:
            path = owned_path(prefix, relative)
            parent = path.parent
            while parent.is_relative_to(release_root):
                owned_directories.add(parent)
                parent = parent.parent
            path.unlink(missing_ok=True)
    current = prefix / "current"
    if current.is_symlink() and os.readlink(current) in {str(Path("releases")/r) for r in manifest["releases"]}:
        current.unlink()
    directories = sorted(owned_directories, key=lambda p: len(p.parts), reverse=True)
    for directory in directories:
        if directory.is_symlink():
            continue
        try:
            directory.rmdir()
        except OSError:
            pass
    manifest.setdefault("retired_releases", {}).update({r: entry["wheel_sha256"] for r, entry in manifest["releases"].items()})
    manifest.update(releases={}, active_release=None, pending=None)
    # Keep ownership metadata so another install can preserve old untracked
    # leftovers before reusing a release path. State and unrelated files stay.
    save_manifest(prefix, manifest)


def recover_pending(prefix, manifest):
    pending = manifest.get("pending")
    if not pending:
        return
    kind = pending.get("kind")
    if kind == "install":
        release = pending["release"]
        destination = prefix / "releases" / release
        if destination.exists() or destination.is_symlink():
            preserve_release(prefix, manifest, release, "interrupted")
        else:
            manifest["pending"] = None
            save_manifest(prefix, manifest)
    elif kind == "preserve":
        preserve_pending(prefix, manifest)
    elif kind == "activate":
        finish_activation(prefix, manifest)
    elif kind == "uninstall":
        finish_uninstall(prefix, manifest)
    else:
        raise RuntimeError("unknown installation journal state")


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["install", "activate", "uninstall"])
    parser.add_argument("--prefix", required=True)
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--wheel")
    parser.add_argument("--release")
    parser.add_argument("--recovery-upgrade", action="store_true",
                        help="install a compatible recovery-capable wheel while only quarantined local non-native leases remain; never releases them")
    args = parser.parse_args(argv)
    if args.recovery_upgrade and args.action != "install":
        raise RuntimeError("--recovery-upgrade is available only for install")
    if sys.version_info < (3, 10):
        raise RuntimeError("Python 3.10 or newer is required")
    prefix, state = Path(args.prefix).resolve(), Path(args.state_dir).resolve()
    if prefix in {Path("/"), Path.home(), Path("/usr"), Path("/opt"), state} or prefix in state.parents or state in prefix.parents:
        raise RuntimeError("use dedicated, disjoint installation and persistent state directories")
    preflight_candidate(args, prefix, state)
    locks = lock_state(state, recovery_upgrade=args.recovery_upgrade)
    try:
        return install_locked(args, prefix, state)
    finally:
        for handle in locks:
            handle.close()


def install_locked(args, prefix, state):
    # Recheck the requested target before pending-install recovery or any prefix
    # mutation. A CLI connection opt-in may have committed after the early read.
    preflight_candidate(args, prefix, state)
    # Another installer may have completed between the early probe and locks.
    manifest = read_manifest(prefix, state)
    if manifest is None:
        if args.action != "install":
            raise RuntimeError("a new install requires an empty dedicated prefix")
        manifest = initialize_prefix(prefix, state)
    pending = manifest.get("pending") or {}
    if args.recovery_upgrade and pending.get("kind") == "uninstall":
        raise RuntimeError("recovery upgrade cannot resume an interrupted uninstall")
    if args.recovery_upgrade and pending.get("kind") == "activate" and not pending.get("recovery_upgrade"):
        raise RuntimeError("an earlier ordinary activation must be resolved after clean release")
    recover_pending(prefix, manifest)
    if args.action == "install":
        wheel = Path(args.wheel or "").resolve()
        validate_wheel(wheel)
        release = digest(wheel)[:20]
        destination = prefix / "releases" / release
        if release not in manifest["releases"]:
            if destination.exists() or destination.is_symlink():
                if release in manifest.get("retired_releases", {}):
                    preserve_release(prefix, manifest, release, "uninstalled")
                else:
                    raise RuntimeError("untracked release directory exists; it will not be deleted")
            manifest["pending"] = {"kind": "install", "release": release, "wheel_sha256": digest(wheel),
                                   "recovery_upgrade": args.recovery_upgrade}
            save_manifest(prefix, manifest)
            install_wheel_offline(destination, wheel)
            subprocess.run([str(destination / "bin/python"), "-I", "-m", "open_vgpu", "--version"], check=True, stdout=subprocess.DEVNULL)
            owned = [str(p.relative_to(prefix)) for p in destination.rglob("*") if p.is_file() or p.is_symlink()]
            manifest["releases"][release] = {"wheel_sha256": digest(wheel), "files": sorted(owned)}
            manifest["pending"] = None
            save_manifest(prefix, manifest)
    elif args.action == "activate":
        release = args.release
        if release not in manifest["releases"]:
            raise RuntimeError("requested release is not owned by this installation")
    else:
        manifest["pending"] = {"kind": "uninstall"}
        save_manifest(prefix, manifest)
        finish_uninstall(prefix, manifest)
        print(json.dumps({"uninstalled": True, "state_preserved": str(state), "untracked_files_preserved": str(prefix)}))
        return 0
    activate(prefix, manifest, release, recovery_upgrade=args.recovery_upgrade)
    print(json.dumps({"installed": True, "release": release, "executable": str(prefix / "current/bin/nodus-dc"),
                      "state_dir": str(state), "service_started": False,
                      "recovery_upgrade": args.recovery_upgrade,
                      "preserved_directories": manifest.get("preserved_directories", [])}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
