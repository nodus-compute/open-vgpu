"""SQLite is the single host allocation authority, shared by local and connected paths."""
from __future__ import annotations

import errno
import json
import os
import sqlite3
import stat
import time
from contextlib import contextmanager
from pathlib import Path

from .crypto import ensure_secure_dir
from .errors import Error
from .model import canonical

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO meta VALUES('schema_version','1');
INSERT OR IGNORE INTO meta VALUES('next_generation','0');
INSERT OR IGNORE INTO meta VALUES('last_wall_time','0');
CREATE TABLE IF NOT EXISTS resources(
 id TEXT PRIMARY KEY, parent TEXT, kind TEXT NOT NULL, record TEXT NOT NULL,
 inventory_revision TEXT NOT NULL, observed_at REAL NOT NULL, present INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS leases(
 id TEXT PRIMARY KEY, generation INTEGER NOT NULL UNIQUE, owner TEXT NOT NULL,
 mode TEXT NOT NULL, state TEXT NOT NULL, resources TEXT NOT NULL,
 created_at REAL NOT NULL, updated_at REAL NOT NULL, expires_at REAL NOT NULL,
 request_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
 authorization TEXT, workload TEXT, runtime TEXT, cleanup TEXT, error TEXT, baseline TEXT,
 lease_revision INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS operations(
 request_key TEXT PRIMARY KEY, lease_id TEXT NOT NULL, generation INTEGER NOT NULL,
 action TEXT NOT NULL, request_hash TEXT NOT NULL, created_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS events(
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, occurred_at REAL NOT NULL,
 lease_id TEXT, generation INTEGER, action TEXT NOT NULL, detail TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bridge_policy(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), enabled INTEGER NOT NULL,
 policy_revision INTEGER NOT NULL, consent_reference TEXT NOT NULL,
 authorization_id TEXT NOT NULL, expires_at REAL NOT NULL, updated_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS partition_configurations(
 parent_uuid TEXT PRIMARY KEY, generation INTEGER NOT NULL, state TEXT NOT NULL,
 boot_id TEXT, binding TEXT, operation_id TEXT NOT NULL, error TEXT, updated_at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS partition_claims(
 platform_lease_id TEXT NOT NULL, platform_epoch INTEGER NOT NULL,
 request TEXT NOT NULL, request_hash TEXT NOT NULL, lease_id TEXT, generation INTEGER NOT NULL,
 retired INTEGER NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL,
 PRIMARY KEY(platform_lease_id,platform_epoch));
CREATE TABLE IF NOT EXISTS host_reservations(
 lease_id TEXT PRIMARY KEY REFERENCES leases(id), cpu_millis INTEGER NOT NULL,
 memory_bytes INTEGER NOT NULL, scratch_bytes INTEGER NOT NULL, enforcement TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS partition_policy_grants(
 node_id TEXT NOT NULL, host_epoch INTEGER NOT NULL, generation INTEGER NOT NULL,
 agreement TEXT NOT NULL, grant_payload TEXT, retired INTEGER NOT NULL,
 PRIMARY KEY(node_id,host_epoch,generation));
CREATE TABLE IF NOT EXISTS platform_claims(
 platform_lease_id TEXT NOT NULL, platform_epoch INTEGER NOT NULL,
 lease_id TEXT, generation INTEGER, policy_revision INTEGER,
 retired INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL, updated_at REAL NOT NULL,
 PRIMARY KEY(platform_lease_id,platform_epoch));
"""


class Store:
    def __init__(self, path: str | Path):
        self.fence = None
        expanded = Path(os.path.abspath(os.path.expanduser(str(path))))
        if expanded.is_symlink() or expanded.parent.is_symlink():
            raise Error("insecure_store_path", f"refusing symlinked SQLite store path {expanded}", 503)
        resolved_parent = expanded.parent.resolve()
        ensure_secure_dir(resolved_parent, mode=0o700, error_code="insecure_store_path")
        target = resolved_parent / expanded.name
        if target.is_symlink():
            raise Error("insecure_store_path", f"refusing symlinked SQLite store file {target}", 503)
        self.db_path = target
        self.path = str(target)
        self._precreate_and_harden_files()
        # A second process cannot observe partially initialized schema.
        for attempt in range(25):
            try:
                with self.connection() as db:
                    mode_row = db.execute("PRAGMA journal_mode").fetchone()
                    if not mode_row or str(mode_row[0]).lower() != "wal":
                        db.execute("PRAGMA journal_mode=WAL")
                    db.executescript(SCHEMA)
                    version = db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0]
                    if version not in {"1", "2", "3", "4", "5"}:
                        raise Error("schema_version", f"unsupported state schema {version}", 503)
                break
            except sqlite3.OperationalError as exc:
                msg = str(exc).lower()
                if attempt < 24 and any(tok in msg for tok in ("locked", "busy", "protocol")):
                    time.sleep(0.005 * (attempt + 1))
                    continue
                raise
        self._harden_existing_files()

    def _precreate_and_harden_files(self) -> None:
        if self.db_path.is_symlink() or self.db_path.parent.is_symlink():
            raise Error("insecure_store_path", f"refusing symlinked SQLite store path {self.path}", 503)
        self._harden_existing_files()
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        try:
            fd = os.open(self.path, flags, 0o600)
        except FileExistsError:
            self._harden_existing_files()
            return
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise Error("insecure_store_path", f"refusing symlinked SQLite store file {self.path}", 503) from None
            raise
        try:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise Error("insecure_store_path", f"SQLite store {self.path} must be a regular file", 503)
            os.fchmod(fd, 0o600)
        finally:
            os.close(fd)
        self._harden_existing_files()

    def _harden_existing_files(self) -> None:
        # Never open+close an already-open SQLite inode here because POSIX fcntl
        # drops all process record locks on an inode when any fd to it closes.
        for suffix in ("", "-wal", "-shm", "-journal"):
            candidate = Path(self.path + suffix)
            try:
                st = os.lstat(candidate)
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(st.st_mode):
                raise Error("insecure_store_path", f"refusing symlinked SQLite file {candidate}", 503)
            if not stat.S_ISREG(st.st_mode):
                raise Error("insecure_store_path", f"SQLite file {candidate} must be a regular file", 503)
            if (st.st_mode & 0o777) != 0o600:
                try:
                    os.chmod(candidate, 0o600)
                except FileNotFoundError:
                    continue

    @contextmanager
    def connection(self):
        self._harden_existing_files()
        db = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout=30000")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA synchronous=FULL")
        try:
            self._harden_existing_files()
            yield db
        finally:
            self._harden_existing_files()
            db.close()

    @contextmanager
    def transaction(self, now: float):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                last = float(db.execute("SELECT value FROM meta WHERE key='last_wall_time'").fetchone()[0])
                # Regressed clocks must not revive expired authorization or leases.
                if now + 1 < last:
                    raise Error("clock_regression", "host clock moved backwards, admissions are held", 503)
                db.execute("UPDATE meta SET value=? WHERE key='last_wall_time'", (str(max(now, last)),))
                if self.fence is not None:
                    self.fence.verify(db)
                elif db.execute("SELECT 1 FROM meta WHERE key='authority_fence'").fetchone():
                    raise Error("authority_fence_unavailable", "the independent authority registry is required", 503)
                yield db
                if self.fence is not None:
                    self.fence.advance(db)
                db.commit()
            except BaseException:
                db.rollback()
                raise

    @staticmethod
    def generation(db):
        current = int(db.execute("SELECT value FROM meta WHERE key='next_generation'").fetchone()[0]) + 1
        db.execute("UPDATE meta SET value=? WHERE key='next_generation'", (str(current),))
        return current

    @staticmethod
    def event(db, now, lease, action, detail):
        db.execute("INSERT INTO events(occurred_at,lease_id,generation,action,detail) VALUES(?,?,?,?,?)",
                   (now, lease.get("id"), lease.get("generation"), action, canonical(detail)))

    @staticmethod
    def lease(db, lease_id):
        row = db.execute("SELECT * FROM leases WHERE id=?", (lease_id,)).fetchone()
        if row is None:
            raise Error("lease_not_found", "lease does not exist", 404)
        return Store.decode(row)

    @staticmethod
    def decode(row):
        result = dict(row)
        for name in ("resources", "authorization", "workload", "runtime", "cleanup", "baseline"):
            if name in result and result[name] is not None:
                result[name] = json.loads(result[name])
        return result

    @staticmethod
    def update(db, lease, now, **fields):
        allowed = {"state", "expires_at", "authorization", "workload", "runtime", "cleanup", "error", "baseline"}
        if not set(fields) <= allowed:
            raise ValueError("unsupported lease field")
        values = {}
        for field, value in fields.items():
            values[field] = canonical(value) if field in {"authorization", "workload", "runtime", "cleanup", "baseline"} and value is not None else value
        values["updated_at"] = now
        sql = ",".join(f"{field}=?" for field in values)
        changed = db.execute(f"UPDATE leases SET {sql},lease_revision=lease_revision+1 WHERE id=? AND generation=? AND lease_revision=?",
                             (*values.values(), lease["id"], lease["generation"], lease["lease_revision"])).rowcount
        if changed != 1:
            raise Error("stale_revision", "lease changed concurrently")
        return Store.lease(db, lease["id"])
