# Glidepath

A self-hosted diabetes and sports journal for one person. It puts glucose, training, sleep, meals and insulin on one timeline, in Dutch and English, with mmol/L or mg/dL.

> **Glidepath is not a medical device.** It gives no insulin or treatment advice and does not replace your sensor's alarms or your care team. Sensor values can be late or wrong. Do not base treatment decisions on this app. It has not been clinically tested and comes without any warranty.

## What it does

- Glucose from a LibreView export, or automatically through LibreLinkUp
- Workouts, sleep and recovery from Suunto or Garmin
- One logbook for meals, insulin, exercise, feeling and notes
- Dashboard, day overview, report for an appointment, and glucose around exercise
- Meals with the Dutch NEVO food table, with an optional meal assistant
- An optional MCP connection for Claude, ChatGPT and Codex. New entries are proposals that you confirm yourself

The logbook contains a dose calculation that is blocked. Do not lift that block without an independent safety review.

## Try it with made-up data

You need Node.js 22.18 or newer.

```bash
npm ci
npm run build
node scripts/make-demo-data.ts
GLIDEPATH_DATA_DIR=./data/local/demo-db npm run cli -- import data/local/demo/*
GLIDEPATH_DATA_DIR=./data/local/demo-db npm start   # http://127.0.0.1:3000
```

## Run it yourself

The app holds health data, so never put it on the internet without a login in front of it.

- [Behind a VPN](docs/deployment.md)
- [Coolify with Cloudflare Access](docs/deployment-coolify.md)

Real health data goes in `data/local/` (ignored by git) or on your server. Never commit personal exports.

**LibreLinkUp** uses an unofficial interface. It can stop working at any time and may conflict with Abbott's terms. It is off by default. See [the explanation](docs/librelinkup.md).

## Documentation

- [Architecture](docs/architecture.md) · [Design standard](docs/design.md) · [Languages and devices](docs/ux-i18n.md)
- [Logbook health entries](docs/journal.md) · [Sport and glucose](docs/sport-glucose.md) · [Suunto](docs/suunto.md) · [Garmin](docs/garmin.md) · [Two watches](docs/wearables.md) · [Strength](docs/strength.md)
- [Meal assistant](docs/maaltijdassistent.md) · [NEVO](docs/nevo.md) · [Insulin and meals](docs/personal-insulin.md)
- [MCP](docs/mcp.md) · [Health tools](docs/health-mcp.md) · [Tool catalogue](docs/health-mcp-catalog.md)
- [Deleting data](docs/delete.md) · [How the in-app help works](docs/help-content.md)

Some documents are in Dutch.

## Develop

```bash
npm test             # synthetic data only
npm run typecheck
npm run test:ui      # needs Playwright browsers
```

## Licence

[AGPL-3.0](LICENSE), with an extra permission for the Garmin FIT SDK. Food data, fonts and other parts have their own terms: see [NOTICE](NOTICE.md).
