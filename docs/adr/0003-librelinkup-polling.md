# ADR 0003: Get glucose automatically through LibreLinkUp

- Status: **proposed** (2026-12-13), option chosen by the user; goes live once the follower account exists and the env vars are set
- Date: 2026-12-13
- Decision owner: the maintainer

## Context

The user does not want to export LibreView CSVs and Suunto JSONs by hand on a phone. An MCP connection (ADR 0002) does not help here: Claude on the phone has no access to Libre or Suunto data.

Options checked on 2026-12-13:

| Source | Automatic? | Status |
|---|---|---|
| LibreView CSV | No | Official, complete, the reference. Manual export. |
| LibreLinkUp follower API | Yes, about the last 12 hours per call | **Unofficial.** Used by Nightscout uploaders and several open-source clients. |
| Suunto Cloud API | Yes (webhooks for workouts) | Only for companies; the FAQ says it is not for personal use. |
| Apple Health | Only through a native app or Shortcut | Did not hold Libre glucose or workouts in our test. |

## Decision

Poll the LibreLinkUp follower API from the server every minute by default with a **dedicated follower account** that only follows the user.

- Graph endpoint gives about 12 hours of history plus the current value, so some missing data can be filled after an outage. Minute-level detail may be lost.
- Each measurement becomes a `source_record` keyed on its UTC factory timestamp (idempotent) and a `glucose_reading` with series `llu`, `offset_source = explicit`, the mg/dL value as source value.
- Each poll with new readings stores only new, allowlisted measurement fields in `raw/<sha256>.llu.json`, plus an `import_job` of type `librelinkup`.
- Historic LibreView readings have priority. Reports use at most one supplementary reading per 15-minute bucket where historic readings are absent within 15 minutes. Today can also show the latest minute readings after the last CSV point.
- The [reference client](https://github.com/timoschlueter/nightscout-librelink-up/blob/bff2317f5cc0db4a1a40971bbf601c87ab0e856d/src/index.ts) informed the protocol review. GlidePath uses its own client with restricted regions, one pinned connection, short-lived in-memory sessions, bounded retries and no Nightscout forwarding. No third-party code or package was added.
- Failures (wrong password, terms to accept, rate limit, API change) go to `connector_state` and the imports panel; backoff up to 6 hours and `Retry-After` is respected. The password never appears in logs or state.
- Workouts: unchanged (Suunto JSON upload). No automatic source fits a personal project now.

## Consequences

- **Can break without warning.** Abbott can change headers, versions or block the API. The app keeps working with CSV imports; the panel shows the error.
- **Terms.** Using the follower API from a server is not what Abbott intends. It is the user's own data and a read-only follower, but it is a grey area. Decide for yourself whether you accept this.
- **Secrets on the server.** The UI stores credentials with authenticated encryption and a key on a separate persistent volume. Existing deployments may use Coolify secrets instead. See the [runbook](../librelinkup.md). Use a unique password and an account that only follows the user; it cannot change anything on the sensor or in the Libre app.
- **Data quality.** LibreLinkUp values are the same sensor but can differ slightly from the LibreView export in timing and smoothing. Statistics from LibreLinkUp-only periods are marked by the series and are less authoritative than LibreView. The LibreView report remains the reference for clinical figures.
- **No alarms.** Polling every 15 minutes is far too slow and unreliable for alarms. The Libre app stays responsible for alarms.

## Not done

- Writing to LibreLinkUp (logbook) is never done.
- The logbook endpoint (14 days of events) is not imported.
