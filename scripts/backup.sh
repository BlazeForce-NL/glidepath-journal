#!/usr/bin/env bash
# Encrypted backup of the Glidepath database and raw exports.
#
# Run on the VPS from the repository directory, e.g. daily via cron:
#   15 3 * * * cd /opt/glidepath && ./scripts/backup.sh >> /var/log/glidepath-backup.log 2>&1
#
# Requires `age` and AGE_RECIPIENT (an age public key whose private key is NOT on this server).
# BACKUP_DEST is a directory, ideally a mount or sync folder on another machine.
set -euo pipefail

: "${AGE_RECIPIENT:?set AGE_RECIPIENT to an age public key (age1...)}"
BACKUP_DEST="${BACKUP_DEST:-./backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
umask 077
mkdir -p "$BACKUP_DEST" data/backups

# 1. Consistent database copy while the app keeps running.
docker compose run --rm -T glidepath dist/cli.js backup "/data/backups/glidepath-$stamp.db" >/dev/null
mv "data/backups/glidepath-$stamp.db" "$work/glidepath.db"

# 2. Raw exports (immutable originals). Only a missing folder is skipped; a failed copy aborts.
if [ -d data/raw ]; then cp -a data/raw "$work/raw"; else mkdir -p "$work/raw"; fi

# 3. Verify integrity and that every referenced raw export is present with the right SHA-256
#    (review GP-026). Aborts before anything is archived.
cp "$work/glidepath.db" "data/backups/verify-$stamp.db"
docker compose run --rm -T glidepath dist/cli.js verify-backup "/data/backups/verify-$stamp.db" /data/raw
rm -f "data/backups/verify-$stamp.db"
(cd "$work/raw" && for f in *; do [ -f "$f" ] || continue; sha256sum "$f"; done) > "$work/raw.sha256"

# 4. Archive and encrypt (with the hash manifest); nothing unencrypted leaves this script.
tar -C "$work" -czf - glidepath.db raw raw.sha256 | age -r "$AGE_RECIPIENT" -o "$BACKUP_DEST/glidepath-$stamp.tar.gz.age"

# 5. Rotate only after this backup was written and is non-empty.
[ -s "$BACKUP_DEST/glidepath-$stamp.tar.gz.age" ] || { echo "backup archive missing or empty" >&2; exit 1; }
find "$BACKUP_DEST" -name 'glidepath-*.tar.gz.age' -mtime +"$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup ok: glidepath-$stamp.tar.gz.age"
