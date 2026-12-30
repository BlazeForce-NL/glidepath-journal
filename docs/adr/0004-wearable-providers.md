# ADR 0004: more than one watch brand

Status: accepted for implementation, 26 December 2026. Not live until the owner agrees.

## Context

GlidePath knew one watch. The owner wants Garmin next to Suunto, with parity in analyses and MCP, without counting anything twice and without a second MCP server. Some sixty places read the tables `activity`, `sleep_session`, `daily_wellness`, `wellness_hour`, `wellness_hr_sample` and `watch_sample`.

## Decision

- Every brand keeps its own rows in a base table (`*_all`). The old names become views with the rows that count. Existing queries stay correct without a change.
- One watch per day and night and one row per training. The choice is derived data and can always be worked out again.
- Values particular to a brand go to `wearable_metric` and `wearable_sample`, never into a shared column that suggests they are comparable.
- Garmin is read through its official Personal API from the server only, behind a flag that is off by default. The analyses do not know that service.

## Alternatives

- **A `provider` filter in every query.** One forgotten place counts steps or trainings double, silently.
- **Separate Garmin tables.** Every analysis needs a second path, and a third brand a third one.
- **Merging both into one row.** Loses the source, and mixes scales that differ per brand.
- **The unofficial web interface or a third-party MCP server.** Refused: against the terms, fragile and a second place with access to the account.

## Consequences

- The migration rebuilds six tables and `import_job` in one transaction. An older version cannot write to the result, so going back means restoring the backup from before the update.
- A new column needs a new view.
- Writes go to `*_all`. Writing to a view fails loudly.
- The FIT reader is the first runtime package, under Garmin's own licence. It is copied into the image on its own.
