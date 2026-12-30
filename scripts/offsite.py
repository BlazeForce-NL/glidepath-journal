"""Pull immutable encrypted archives to a different machine. Python 3.11+, OpenSSH, age.
No plaintext files. Only successful backup and restore timestamps go back to Glidepath.
"""
import argparse
import datetime as dt
import hashlib
import io
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tarfile
import time

NAME = r"glidepath-(\d{8}T\d{6}Z)\.tar\.gz\.age"
OPTIONS = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=12"]
LIMIT = 256 * 1024 * 1024  # stop on unexpected archive sizes
WEEK = 7 * 86400 * 1000
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def restore(archive, identity, age):
    """Test a full restore without extracting paths or opening the live DB."""
    result = subprocess.run([age, "-d", "-i", identity, archive], stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=180, check=True, creationflags=NO_WINDOW)
    return verify(result.stdout)


def verify(payload):
    files, originals = {}, {}
    total = 0
    with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as tar:
        for member in tar:
            name = member.name
            if name == "raw" and member.isdir():
                continue
            total += member.size
            check(member.isfile() and 0 <= member.size <= LIMIT and total <= 2 * LIMIT,
                  "unexpected archive size or member")
            if name in ("glidepath.db", "raw.sha256"):
                check(name not in files, "duplicate member")
                files[name] = tar.extractfile(member).read()
            else:
                check(re.fullmatch(r"raw/[a-zA-Z0-9._-]+", name) and name[4:] not in originals,
                      "unexpected raw file")
                originals[name[4:]] = hashlib.file_digest(tar.extractfile(member), "sha256").hexdigest()
    db = sqlite3.connect(":memory:")
    try:
        # VACUUM INTO creates a stand-alone snapshot. SQLite in-memory databases use rollback mode.
        snapshot = files["glidepath.db"]
        check(snapshot[:16] == b"SQLite format 3\0" and snapshot[18:20] in (b"\x01\x01", b"\x02\x02"),
              "database header")
        db.deserialize(snapshot[:18] + b"\x01\x01" + snapshot[20:])
        db.execute("PRAGMA trusted_schema = OFF")
        db.execute("PRAGMA query_only = ON")
        check(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity")
        check(db.execute("PRAGMA foreign_key_check").fetchone() is None, "foreign key check")
        where = " WHERE raw_deleted_at IS NULL" if any(
            row[1] == "raw_deleted_at" for row in db.execute("PRAGMA table_info(import_job)")) else ""
        manifest = []
        for raw, digest in db.execute("SELECT DISTINCT raw_path, file_sha256 FROM import_job" + where):
            name = re.split(r"[/\\]", raw)[-1]
            check(originals.get(name) == digest, "raw file missing or changed")
            manifest.append(f"{digest}  {name}")
        # Archives predating the manifest can still be checked against the database.
        if "raw.sha256" in files:
            check(sorted(files["raw.sha256"].decode().splitlines()) == sorted(manifest), "manifest mismatch")
        # `activity` became a view on `activity_all` when a second watch brand was added.
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' OR (type='view' AND name='activity')")}
        check({"import_job", "glucose_reading", "activity", "log_entry"} <= tables, "missing tables")
        counts = {name: db.execute("SELECT count(*) FROM " + name).fetchone()[0]
                  for name in ("import_job", "glucose_reading", "activity", "log_entry", "meal", "feedback")
                  if name in tables}
        return dict(tables=len(tables), raw=len(manifest), **counts)
    finally:
        db.close()


def ssh(host, command, content=None):
    return subprocess.run(["ssh", *OPTIONS, host, command], input=content, capture_output=True,
                          text=True, timeout=120, check=True, creationflags=NO_WINDOW).stdout


def publish(host, container, status):
    # No key or owner data is ever sent. The container writes as its own application user.
    cmd = (f'c=$(docker ps --filter name=^{container} --format "{{{{.Names}}}}" | head -n1); '
           'test -n "$c" && docker exec -i "$c" sh -ec '
           "'umask 077; cd /data; f=$(mktemp .offsite.XXXXXX); cat > \"$f\"; mv \"$f\" offsite.json'")
    ssh(host, cmd, json.dumps(status))


def record(state, status):
    temp = state.with_suffix(".tmp")
    temp.write_text(json.dumps(status))
    temp.replace(state)


def sync(args):
    folder = args.folder
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    check(re.fullmatch(r"[a-zA-Z0-9][\w.-]*", args.host) and re.fullmatch(r"[\w-]+", args.container),
          "invalid SSH alias or container")
    listing = ssh(args.host, "cd ~/backups/glidepath && sha256sum glidepath-*.tar.gz.age")
    archives = {}
    for line in listing.splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  (" + NAME + ")", line)
        check(match, "unexpected listing")
        archives[match[2]] = match[1]
    check(archives, "empty remote")
    newest = max(archives)
    stamp = dt.datetime.strptime(newest, "glidepath-%Y%m%dT%H%M%SZ.tar.gz.age").replace(tzinfo=dt.timezone.utc)
    now = int(time.time() * 1000)
    check(stamp.timestamp() * 1000 <= now + 300000, "future archive")
    pulled = 0
    for name in sorted(archives, reverse=True):
        target = folder / name
        temp = folder / (name + ".part")
        check(not target.is_symlink() and not temp.is_symlink(), "invalid target")
        if not target.exists():
            subprocess.run(["scp", "-q", *OPTIONS, args.host + ":backups/glidepath/" + name, temp],
                           timeout=180, check=True, creationflags=NO_WINDOW)
        local = target if target.exists() else temp
        check(not local.is_symlink() and 0 < local.stat().st_size <= LIMIT, "invalid local archive")
        with local.open("rb") as stream:
            check(hashlib.file_digest(stream, "sha256").hexdigest() == archives[name], "archive changed")
        if local == temp:
            temp.rename(target)
            pulled += 1
    state = folder / "verification.json"
    previous = json.loads(state.read_text()) if state.exists() else {}
    status = {"archiveAt": int(stamp.timestamp() * 1000), "copiedAt": now,
              "restoredAt": previous.get("restoredAt"), "restoreOk": previous.get("restoreOk", False)}
    if args.test_restore or not status["restoreOk"] or now - (status["restoredAt"] or 0) >= WEEK:
        try:
            print("Restore verified", newest, restore(folder / newest, args.identity, args.age))
        except Exception:
            status["restoreOk"] = False
            record(state, status)
            publish(args.host, args.container, status)
            raise
        status.update(restoredAt=now, restoreOk=True)
    record(state, status)
    publish(args.host, args.container, status)
    print("Encrypted archives verified", len(archives), "new", pulled, "latest", newest)
    check(now - status["archiveAt"] <= 48 * 3600000, "source older than 48 hours")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True)
    parser.add_argument("--container", required=True)
    parser.add_argument("--folder", type=Path, required=True)
    parser.add_argument("--identity", type=Path, required=True)
    parser.add_argument("--age", default="age")
    parser.add_argument("--test-restore", action="store_true")
    options = parser.parse_args()
    try:
        sync(options)
    except Exception as error:
        print("Offsite check failed", type(error).__name__,
              str(error) if type(error) is ValueError else "", file=sys.stderr)
        sys.exit(1)
