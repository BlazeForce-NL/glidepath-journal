# Deployment: Coolify + Cloudflare Access

An example setup for a server of your own. Replace `glidepath.example.com` with your domain. For a server without a public address, see [deployment.md](deployment.md).

## How it is protected

| Layer | What it does |
|---|---|
| Cloudflare Access | Login before any request reaches the server |
| App checks the Access JWT | Every request except `/healthz` and the MCP machine paths needs a valid token and an e-mail address on `GLIDEPATH_ALLOWED_EMAILS` |
| Fail closed | With `GLIDEPATH_REQUIRE_ACCESS=true` the container refuses to start without Access settings |
| Container | No host ports, read-only file system, no extra privileges |

## Setup

1. **DNS**: a proxied record for `glidepath.example.com` to your server. Use SSL mode Full (strict) once the server has a valid certificate.
2. **Cloudflare Access**: a self-hosted application for that host name, with a policy that allows only your own e-mail address. Add a public path override for `/.well-known/acme-challenge/*` when the server requests its certificate over HTTP. Copy the AUD tag.
3. **Coolify**: a resource from your copy of this repository, build pack Docker Compose, file `/docker-compose.coolify.yml`, port 3000.
4. **Environment**: `GLIDEPATH_CF_ACCESS_TEAM_DOMAIN`, `GLIDEPATH_CF_ACCESS_AUD` and `GLIDEPATH_ALLOWED_EMAILS`. The other settings are in `.env.example`. Mark passwords and keys as secret.
5. **Check**: a private window shows the login page, not the app. A request straight to the server address returns 403.

If your repository is public, switch off preview deployments for pull requests from others. They would run someone else's code on your server.

For optional OpenAI or Anthropic meal recognition, see [the runtime secrets and limits](maaltijdassistent.md#externe-ai-analyse).

## Backups

Coolify's own backups do not cover a SQLite file in an app volume. Run [backup-coolify.sh](../scripts/backup-coolify.sh) from cron on the host. The usage is at the top of the script. Create the `age` key on another machine and put only the public key on the server.

Keep a second copy on another machine. [offsite.py](../scripts/offsite.py) fetches the encrypted files over SSH and can test a restore. The app shows a warning when that copy becomes old. Test a restore yourself regularly.

## Updates

Migrations run at start. Make a backup before every update.
