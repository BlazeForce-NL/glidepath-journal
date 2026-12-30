# Deployment runbook (VPS behind a VPN)

Glidepath runs as one container on your own VPS. It is reachable only over the VPN (Tailscale or WireGuard). There is no public port and no public login page.

## 1. Prerequisites on the VPS

- Docker with the Compose plugin.
- Tailscale (or WireGuard) installed and logged in. Note the VPN address: `tailscale ip -4` (e.g. `100.x.y.z`).
- `age` for encrypted backups (`apt install age`).
- Firewall: no inbound rule for the Glidepath port on the public interface. Compose binds only to `BIND_ADDR`, but keep the firewall as a second line.

## 2. Install

```bash
sudo mkdir -p /opt/glidepath && sudo chown "$USER" /opt/glidepath
git clone <url-of-this-repository> /opt/glidepath
cd /opt/glidepath
cp .env.example .env
chmod 600 .env
# edit .env: BIND_ADDR = VPN address, GLIDEPATH_AUTH_PASSWORD = openssl rand -base64 24
mkdir -p data/inbox && chmod 700 data
sudo chown -R 1000:1000 data   # container runs as user "node" (uid 1000)
docker compose up -d --build
docker compose ps               # should show "healthy" after a minute
```

Open `http://<VPN address>:3000` on the iPhone (Tailscale app connected). Add it to the home screen via Share, "Add to Home Screen".

Optional: Tailscale Serve gives HTTPS on the tailnet name without opening ports. In that case set `BIND_ADDR=127.0.0.1` and run `tailscale serve --bg 3000`.

## 3. Import exports

Copy exports to the server (they stay out of git), then import:

```bash
scp LibreView.csv workout.json vps:/opt/glidepath/data/inbox/
docker compose run --rm glidepath dist/cli.js import /data/inbox/LibreView.csv /data/inbox/workout.json
```

The output shows counts only (new, duplicate, rejected rows with line numbers). Re-importing the same or an overlapping export adds nothing. The original file is copied to `data/raw/<sha256>` (mode 600). You can delete it from `data/inbox` afterwards.

First real import, acceptance check: pick an event you know (e.g. the start of a workout) and confirm that glucose and heart rate line up as you remember. LibreView times are converted from an assumed Europe/Amsterdam zone.

## 4. Backups

```bash
age-keygen -o glidepath-backup.key    # do this on your laptop, NOT on the VPS; keep the key safe
# put the public key (age1...) in the VPS crontab environment:
crontab -e
#   AGE_RECIPIENT=age1...
#   BACKUP_DEST=/mnt/offsite/glidepath
#   15 3 * * * cd /opt/glidepath && ./scripts/backup.sh >> /var/log/glidepath-backup.log 2>&1
```

`BACKUP_DEST` should be on another machine (a synced folder or mounted storage). The archive contains the database and the raw exports, encrypted with age.

## 5. Restore test (do this once, then every few months)

```bash
mkdir /tmp/restore && cd /tmp/restore
age -d -i glidepath-backup.key /path/to/glidepath-<stamp>.tar.gz.age | tar -xzf -
mkdir -p data && mv glidepath.db raw data/
docker run --rm -v "$PWD/data:/data" glidepath:local dist/cli.js stats
```

The counts should match `docker compose run --rm glidepath dist/cli.js stats` on the live server. Delete `/tmp/restore` afterwards.

## 6. Updates

```bash
cd /opt/glidepath && git pull && docker compose up -d --build
```

Migrations run automatically on start. Take a backup before pulling a version with schema changes.

## What the app does not do

- No public exposure. The upload endpoint only exists behind auth (see deployment-coolify.md); the CLI import keeps working.
- No health values in logs: request logs contain method, path, status and duration only.
- No treatment or insulin advice, no alarms. The Libre app and its alarms stay leading.
