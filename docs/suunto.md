# Suunto data via the Suunto connector

The existing assistant bridge can pass data from `suunto.mcp.visin.ch` to `import_suunto_data`. The owner can also connect GlidePath directly to that third-party connector in Settings. Both paths use the same importer. Hourly retrieval is off until the owner grants a separate authorization. It runs on the server while GlidePath is closed.

With a second watch brand, Suunto rows keep their own `provider`; see [wearables.md](wearables.md). The table names below are views, the rows are in the tables with `_all`.

## Hourly sync

The public HTTPS origin, one approved owner and a persistent key directory outside the data volume are required. The server uses the configured `GLIDEPATH_LLU_KEY_DIR` with a separate `suunto.key`. Exclude this directory from data exports. After a restore without the key, reconnect. The callback at `/suunto/callback` stays behind the normal access controls. Redact query strings in any upstream request logs.

The owner starts a browser-bound OAuth code exchange with PKCE. The server registers a public client with the fixed provider and stores renewable credentials in `suunto.enc`. Only six read methods are called. No route or location stream is requested. Position fields are discarded. No model analyzes the data in transit. A failed account or time zone check pauses imports. The service requests the provider's general Suunto scope. Set read-only access on the provider's account page for an additional restriction.

Sync starts immediately, then hourly. The scheduler retries ordinary errors after 15 minutes, honors rate limiting and uses a database lease across releases. Each sync overlaps yesterday and today and can catch up seven dates after an interruption. Raw heart rate requests span at most two dates. A missing measurement remains missing. The dashboard distinguishes provider success and observation time. After a longer interruption use the historical import below. The monitoring endpoint considers a connected hourly sync late at two hours.

Confirm a successful transfer and raw samples using Settings and `get_suunto_sync_status.hourlySync` before retiring any separate bridge task. Disconnecting removes local access, attempts revocation and preserves imported history. If revocation cannot be confirmed, check [connected apps](https://suunto.mcp.visin.ch/account).

## What is stored

| Suunto connector tool | Glidepath section | Table |
| --- | --- | --- |
| `suunto_get_workout` (with samples) or a `suunto_list_workouts` item | `workouts` | `activity` (summary columns, `details_json` with zones, laps, fitness, weather), `hr_sample`, `activity_stream` |
| `suunto_daily_activity` `days` | `daily_activity` | `daily_wellness` (steps, kcal) |
| `suunto_activity_samples` day / hour `points` | `activity_days` / `activity_hours` | `daily_wellness` / `wellness_hour` (24/7 HR, SpO2, HRV) |
| `suunto_activity_samples` raw `points` with `hr_avg` | `activity_samples` | `wellness_hr_sample` (UTC time and average, minimum and maximum heart rate) |
| `suunto_activity_samples` raw with steps or kcal | `movement_samples` | `watch_sample` by UTC and kind, even when heart rate is missing |
| `suunto_recovery` raw | `recovery_samples` | `watch_sample` with resources and watch state code |
| `suunto_recovery` day / hour `points` | `recovery_days` / `recovery_hours` | `daily_wellness` / `wellness_hour` (resources, stress counts) |
| `suunto_sleep` `sleeps` | `sleeps` | `sleep_session` (one row per sleep period; the app combines a split night per wake-up date) |

Not stored: GPS positions and the `location` stream, device serial numbers, Suunto exercise ids. They are removed before anything is written, including the raw copy. Routes and POIs are not imported, and Glidepath never calls the Suunto write tools.

## Provenance and duplicates

- Every `import_suunto_data` call (or uploaded bundle) is an `import_job` of type `suunto_api`; the sanitised payload is kept as `DATA_DIR/raw/<sha256>.suunto.json`.
- Workouts are keyed by `workout_key`, sleeps by bedtime start. Re-sending is safe. A later call without details (a list item) does not erase details sent earlier.
- A workout that already came in as a Suunto app JSON (start within 2 minutes) is enriched instead of duplicated, and keeps its 1-second heart rate. The other way round works too: a JSON imported after the sync merges into the synced workout.
- Day and hour rows are refreshed in place, because today's values keep growing; fields that a call does not send stay as they were. `import_job_id` points to the job that last wrote the row.

## In the app

- **Sport & glucose** (`#/sport-glucose`) shows the glucose and heart rate timeline above the existing analysis. Night selects the wake-up date, Day a local calendar day and Training one session with an hour before and two hours after. The sleep strip preserves separate registrations, including naps. Sleep stages cannot be placed on the time axis without their timestamps.
- For the timeline, include `activity_samples` in each sync. Fetch `suunto_activity_samples` with `resolution=raw`, maximum two days at a time, and pass the points with `hr_avg` present and `samples=1`. These individual points stay separate from the hourly and daily summaries. A later sync can correct the same UTC instant without creating a duplicate. Only timing and validated heart rate fields are kept from these raw points, including in the protected copy.
- **Sport & herstel** (`#/sport`) has four tabs over one period (day, 7, 28, 90 days, 6 months or custom). See [fitness.md](fitness.md) for the calculations.
  - Training: totals, all workouts with glucose at start/end/change/lowest within 6 h/2 h after, training vs time in range, per-sport glucose change, sport nutrition and descriptive comparisons.
  - Voortgang (`tab=progress`): fitness, fatigue, form, change in fitness and VO2max.
  - Herstel (`tab=recovery`): recovery status, sleep, HRV, training fatigue, feeling, sleep vs lowest glucose, daily resources and stress.
  - Dagelijks (`tab=daily`): heart rate, steps, calories burned next to calories logged, and the per-day table.
- Workouts are "Beweging" moments in Momenten, the dashboard and the logbook. Their minutes count in the day overview unless the user logged exercise minutes themselves within an hour of the start.
- Dashboard: tiles for workouts, steps, sleep and recovery, and a per-day chart of training and sleep.
- Trainingen: workouts named by sport; `#/trainingen?id=<activity id>` opens one directly (old `/trainingen?id=` links still work).

Comparisons only describe the user's own data and say so. No advice.

## MCP tools

- `get_suunto_sync_status` (read): what is already there, and the workout keys of the last N days.
- `import_suunto_data` (new scope `glidepath.import`): stores any of the sections above. Existing connections must reconnect once to get the new scope.
- `get_sport_and_recovery` (read): per day and per workout, with glucose, for up to 92 days.
- `list_activities` now also returns sport, energy, heart rate, training effect and feeling.

`/mcp` accepts bodies up to 4 MB, enough for a workout with 1000 points per stream.

## Detail refresh

The built-in hourly job uses `suunto_get_workout` for activities that still need details. It requests up to 1000 points per available stream. Longer recordings are sampled by the provider. A session with recorded heart rate may still need other streams. Existing denser heart-rate series from Suunto JSON keep priority. Sleep updates retain omitted optional fields. See [coaching](coaching.md) for the read tools and a bounded operator refresh. The scheduled job does not require the user to run an external assistant.

## Optional sync via the legacy importer

Needs both connectors (Suunto and Glidepath) in the scheduled task. Prompt used:

> Sync my Suunto data into Glidepath. 1) `get_suunto_sync_status` with days 7. 2) `suunto_list_workouts` from 3 days ago to today; for each workout whose key is not in recentWorkouts (or lacks expected details), call `suunto_get_workout` with samples heart_rate, altitude, speed, cadence, power, temperature, pace, distance and max_points = min(1000, max(10, duration_s)), and pass the results to `import_suunto_data` as `workouts` (a few per call). 3) `suunto_daily_activity`, `suunto_recovery` (day), `suunto_activity_samples` (day) and `suunto_sleep` for the last 3 days, and `suunto_activity_samples` and `suunto_recovery` with resolution hour for yesterday and today; pass them unchanged to `import_suunto_data`. 4) Get `suunto_activity_samples` with resolution raw for yesterday and today and send the points with `hr_avg` present as `activity_samples` in `import_suunto_data`. Include samples with `steps` or `energy_kcal` as `movement_samples` and raw `suunto_recovery` points as `recovery_samples`. Never request `location`. Never use the Suunto route or POI tools. Report counts only, no health values.

## Bundle upload

When the Glidepath connector is not available, the same data can be uploaded at Gegevens as a JSON file `{"format": "glidepath-suunto-bundle/1", "workouts": [...], "sleeps": [...], ...}`. It goes through the same importer.

## Limits and caveats

- Values come from the watch (estimates, not medical measurements). Suunto light/REM sleep is not reported for every watch; then only deep sleep is shown.
- The Suunto connector is a third party between Suunto and Claude: the user's Suunto token sits on their server. Glidepath itself holds no Suunto credentials.
- Everything Claude passes on goes through the conversation (and therefore to Anthropic). The sync only reports counts back.
