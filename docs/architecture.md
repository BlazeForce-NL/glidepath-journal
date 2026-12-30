# Technical architecture

## Private research notebook

The [research notebook](research.md) has its own owner-bound tables, revision ledger, source-change counters and MCP connection grants. The UI and MCP share `src/research/notebook.ts`. Only the owner API may commit a proposal. A saved analysis is started by the owner or by an assistant with proposal access. The [source audit](source-audit.md) (`src/sources/`) reads Libre and Suunto tables and writes only its own three tables. Runs use existing health queries and store aggregate results and versioned references in the notebook.

## Personal health analysis

GlidePath uses one SQLite dossier and one configured owner for the analysis profile. Importers keep original source measurements. The app and `src/analytics/health` use the same event resolution, target settings, quarter-hour statistics, current trend, meal analysis, sleep blocks and sport analytics. `operations.ts` is the read-only service boundary. It projects only documented fields, with source references and evidence. The calculation modules do not import the MCP transport.

`src/mcp/health.ts` maps approved categories onto operations and enforces the query and response bounds. `src/mcp/server.ts` isolates the existing profiles from the new one. ChatGPT can also receive `glidepath.health` through a separate explicit choice on its fixed OAuth callback. It exposes the same read-only catalogue plus the weekly comparison. The profile can write only access metadata to the audit table. [Product-specific meal evidence](insulin-history.md) uses additive migration 30 and no new runtime dependency. See [security and definitions](health-mcp.md) and the [catalogue](health-mcp-catalog.md).

## Earlier architecture v0.2

Date: 2026-12-12 | Status: implemented for the first milestone

## Shape

One Node.js (TypeScript) process in one container on the own VPS:

- **Watches** (`src/wearables/`): rows per brand, the choice of what counts, and the server-side client for the official Garmin Personal API. See [wearables.md](wearables.md) and [ADR 0004](adr/0004-wearable-providers.md).
- **Importers** (`src/importers/`): LibreView CSV, Suunto workout JSON, and an optional LibreLinkUp poller ([ADR 0003](adr/0003-librelinkup-polling.md)). Run from the CLI on the server; there is no upload endpoint.
- **Database**: SQLite via the built-in `node:sqlite` module, file in the data volume. No separate database server, no external port. Enough for one user; revisit only if needed.
- **Raw store**: every imported file copied unchanged to `data/raw/<sha256>.<ext>` (mode 600). LibreLinkUp polls are the exception: the received measurement is kept in `source_record` only.
- **Web server** (`src/server.ts`): JSON API plus static pages (`public/`), plain JavaScript (ES modules, no build) and inline SVG, no external scripts or fonts (Inter and Sora are vendored, OFL).
- **App API** (`src/api.ts`, `/api/v1/`): dashboard, logbook, events, day overview, reference data and settings. Writes need the `X-Glidepath-Action: 1` header and a same-origin request (CSRF guard). Analytics live in `src/analytics/` (pure functions over readings and events), the opt-in dose helper in `src/dose.ts`.
- **Access**: bound to the VPN address. Optional HTTP Basic auth as a second layer. CSP and security headers, `Cache-Control: no-store`.
- **MCP endpoint** (`src/mcp/`, `src/oauth.ts`, optional): lets Claude read summaries and propose journal items, which the user confirms in the app. Own OAuth server; consent page behind Access. See [ADR 0002](adr/0002-mcp-server.md).
- **Backups**: `scripts/backup.sh` makes a consistent database copy (`VACUUM INTO`), adds the raw files and encrypts with `age` to a public key whose private key is not on the server.

Zero runtime dependencies; dev dependencies are TypeScript and Node types only.

## Data model (implemented)

| Table | Purpose |
|---|---|
| `import_job` | One row per import: file name, sha256, raw path, importer version, counts, report (line numbers and reasons, no values) |
| `source_record` | Every source row or workout header, unique per `(source_type, source_key)`; the basis for idempotency |
| `glucose_reading` | Historic and scan series kept separate; UTC, original local string, time zone, `offset_source = assumed`, DST resolution, mmol/L plus original value and unit |
| `activity` | Workout start (UTC, local, offset), duration, distance, ascent, device model and firmware; no serial number |
| `hr_sample` | bpm plus original value and unit (Hz), all samples kept including duplicate timestamps |

Added with the MCP endpoint (migration 2): `oauth_client`, `oauth_pending`, `oauth_code`, `oauth_token` (hashes only), `mcp_audit` (no values), `journal_proposal`, `journal_entry` (with `source` and `proposal_id` as provenance).

Migration 3 adds source type `librelinkup`, glucose series `llu` (explicit UTC from the factory timestamp, mg/dL kept as source value) and `connector_state`. Display and statistics merge `historic` and `llu`: LibreView wins, LibreLinkUp points within 8 minutes of a LibreView point are hidden.

Migration 5 (Excel logbook): `app_setting` (settings JSON, seed marker), `ingredient`, `meal`, `meal_item`, `insulin_type`, `factor` (seeded once from `seed/*.json`, then edited in the app) and `log_entry` (own logbook rows; optional unique link to one LibreView `source_record`; meal and insulin values snapshotted).

## Rules carried over from discovery

- LibreView: line 1 skipped (contains the account holder name), Dutch header detected, decimal comma, unit read from the header, unknown units and English exports (date order unverified) refused, record types other than 0 and 1 kept raw only.
- Idempotency: LibreView row key = sha256 of the full row; Suunto workout key = sha256 of serial, start and duration (the serial itself is not stored).
- DST: wall times that do not exist (spring) or occur twice (autumn) are converted with a documented rule and flagged per reading.
- Suunto HR: Hz times 60; implausible values (outside 20 to 250 bpm) dropped and counted.
- GPS and serial numbers stay in the raw file only.
- Calculations are deterministic code, never an LLM.

## Not built on purpose

PostgreSQL, a separate frontend framework, auth system, upload endpoint, CI pipeline. Add them when a real need appears.

## Integration uncertainties (unchanged)

- No supported real-time Libre API is assumed.
- Watch notifications are unverified.
- Weather is not built. It would need outbound HTTPS to Open-Meteo.
