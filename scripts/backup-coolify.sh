#!/usr/bin/env bash
# Encrypted backup of Glidepath running under Coolify. Run on the VPS host as
# root (or a user in the docker group), e.g. daily via cron:
#   15 3 * * * GLIDEPATH_CONTAINER=glidepath-<uuid> AGE_RECIPIENT=age1... BACKUP_DEST=/mnt/offsite/glidepath /opt/glidepath-backup/backup-coolify.sh >> /var/log/glidepath-backup.log 2>&1
#
# GLIDEPATH_CONTAINER: name prefix of the container (Coolify: glidepath-<resource uuid>).
# AGE_RECIPIENT: age public key whose private key is NOT on this server.
# BACKUP_DEST: ideally a mount or sync folder on another machine.
set -euo pipefail

: "${GLIDEPATH_CONTAINER:?set GLIDEPATH_CONTAINER (docker ps --format '{{.Names}}' | grep glidepath)}"
: "${AGE_RECIPIENT:?set AGE_RECIPIENT to an age public key (age1...)}"
BACKUP_DEST="${BACKUP_DEST:-/var/backups/glidepath}"
KEEP_DAYS="${KEEP_DAYS:-30}"

container="$(docker ps --filter "name=^${GLIDEPATH_CONTAINER}" --format '{{.Names}}' | head -n1)"
[ -n "$container" ] || { echo "no running container matching $GLIDEPATH_CONTAINER" >&2; exit 1; }

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
work="$(mktemp -d)"
partial="$BACKUP_DEST/.glidepath-$stamp.$$.partial"
trap 'rm -rf "$work"; rm -f "$partial"; docker exec "$container" rm -f "/data/backups/glidepath-$stamp.db" "/data/backups/glidepath-$stamp.sha256" >/dev/null 2>&1 || true' EXIT
umask 077
mkdir -p "$BACKUP_DEST"

# 1. Consistent database copy while the app keeps running (VACUUM INTO).
docker exec "$container" node --disable-warning=ExperimentalWarning dist/cli.js backup "/data/backups/glidepath-$stamp.db" >/dev/null
docker cp "$container:/data/backups/glidepath-$stamp.db" "$work/glidepath.db" >/dev/null

# 2. Verify the copy inside the container: integrity and every referenced raw export present with
#    the right SHA-256 (review GP-026). Writes a sha256sum manifest next to the copy.
docker exec "$container" node --disable-warning=ExperimentalWarning dist/cli.js verify-backup \
  "/data/backups/glidepath-$stamp.db" /data/raw "/data/backups/glidepath-$stamp.sha256"
docker cp "$container:/data/backups/glidepath-$stamp.sha256" "$work/raw.sha256" >/dev/null
docker exec "$container" rm -f "/data/backups/glidepath-$stamp.sha256" >/dev/null 2>&1 || true

# 3. Raw exports (immutable originals). A missing folder is fine only when nothing references it;
#    a failed copy aborts the backup instead of silently finishing without the originals.
mkdir -p "$work/raw"
if docker exec "$container" test -d /data/raw; then
  docker cp "$container:/data/raw/." "$work/raw/" >/dev/null
fi
# Check the copied files on this host against the manifest before anything is archived.
if [ -s "$work/raw.sha256" ]; then
  (cd "$work/raw" && sha256sum --quiet -c "$work/raw.sha256")
fi

# 4. Archive and encrypt (with the hash manifest); nothing unencrypted leaves this script.
tar -C "$work" -czf - glidepath.db raw raw.sha256 | age -r "$AGE_RECIPIENT" -o "$partial"

# 5. Rotate only after this backup was written and is non-empty.
[ -s "$partial" ] || { echo "backup archive missing or empty" >&2; exit 1; }
# A remote reader must never see a partially written archive.
mv "$partial" "$BACKUP_DEST/glidepath-$stamp.tar.gz.age"
find "$BACKUP_DEST" -name 'glidepath-*.tar.gz.age' -mtime +"$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup ok: glidepath-$stamp.tar.gz.age"
