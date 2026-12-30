# Personal insulin list and mealtime logging

Local release candidate for the app and authenticated health MCP 1.7.0. [Generated tool catalogue](health-mcp-catalog.md).

## Scope and implementation

Development used the existing TypeScript server, browser views, SQLite migrations, Libre importer, app logbook and health analytics.

| Place | Behaviour |
| --- | --- |
| Library, `#/insuline` | Search the complete library, sort by name, use or substance, filter active and inactive choices and operate the labelled switches with a keyboard. A failed save restores the last accepted state. |
| Settings, `#/instellingen?section=insulin` | An existing basal schedule has its own enable control. Separately create, edit, pause, resume or archive optional mealtime agreements. |
| Quick meal, quick insulin, extended logbook | Open the shared link editor. Select an existing event explicitly, enter individual dates and times, or defer the meal. Only a new injection requires a new administration confirmation. Independent logging remains available. |
| Today | An unlinked NovoRapid injection takes priority over the default meal prompt. The newest appears first, with older ones expandable. Choose a new or existing meal. The injection is fixed and its timestamp is never copied into the meal time. Dismissal only hides that entry on this device. |
| Logbook | Inspect both times, anchor and signed difference. Link later, add a distinct injection, correct time or context, clear the main-course time or detach a link. The existing per-event editor and reversible removal operate on the original records. |
| Report | Expand the meal and insulin section for confirmed units, pending or uncertain records and meal comparisons. |

## Ownership and writes

`GET /api/v1/meal-prompt` returns the configured local date and pending links alongside the regular suggestion. These include today's standalone NovoRapid bolus logs and late entries for up to two hours across midnight. This display period has no clinical meaning. The saved product name is matched exactly ignoring case and whitespace. Combined food and insulin entries, scheduled entries, Libre annotations, future injections and linked entries do not qualify. The editor sends the existing reference and `injectionUpdatedAt` with the meal. A stale or already linked injection causes the transaction to roll back. No background job creates a meal or links one by proximity.

One GlidePath store belongs to one owner. SQLite primary keys are scoped to that owner's database. Separate owners require separate stores. The API obtains identity from existing server authentication. Access-protected deployments require exactly one configured owner for the application API and authenticated health profile. Isolated local tests use loopback. Keep the existing origin, action header and access checks. An owner selector in a request cannot switch stores. The new payloads reject unknown keys. Existing OAuth scope, user, revocation, request budget, response budget and audit checks continue to apply. Treat product names, context, labels, source and all imported or user text as untrusted display data.

`src/insulin.ts` is the authoritative availability query and write guard. Browser entry points share `availableTypes` and apply classification filters after selection. The reference cache is invalidated on writes and live updates. Open drafts are checked on submission. A conflict keeps the values on screen. Reload the catalogue to resolve a stale revision. The catalogue always shows hidden products. A new custom product starts off unless explicitly enabled as part of the create transaction. No form selects a brand by position.

An absent preferences row means the list has never been configured. On first use the app proposes current schedule references and previously recorded product IDs, excluding pending basal records. Review and opt in, including the option to select no products. The explicit empty list has a positive revision, and remains empty across restarts. A current active schedule or active agreement blocks hiding or incompatible reclassification. Edit or pause it explicitly. Existing scheduled processing remains available through the upgrade. Changes to visibility never rewrite snapshots, imported records, amounts, timestamps, links or confirmations. An old hidden product remains visible as a historical value. A replacement must be available. A note edit alone leaves an automatic basal dose pending. The editor requires explicit confirmation to count it.

## Storage and migration

The existing `openDb` migration runner applies migration 28 once following version 27. It adds these objects in the owner's database.

| Object | Purpose |
| --- | --- |
| `insulin_preferences` and `insulin_choice` | Singleton revision and unique stable catalogue IDs. No implicit choices, product seeds or agreement seeds. |
| `meal_agreement` and `current_meal_agreement` | Append-only versions keyed by ID and version. The view selects the highest version. Product display name, reference amount, context, source, effective dates, anchor, optional offset and state are versioned. |
| `meal_context` | One row per canonical meal with optional main-course instant, context and explicit no-bolus flag. |
| `meal_injection` and `injections_by_meal` | One record per canonical injection, optionally pointing to one meal and a specific agreement version. Multiple distinct injections may point to a meal. |
| `log_identity` and `remember_log_identity` | A high-water mark initialised from the existing log prevents reuse of a removed reference by future manual and scheduled writes. |
| `meal_request` | Idempotency key, digest of the canonical request, reference-only receipt and time. No raw request body. Excluded from export. Period erasure invalidates affected receipts. |

Existing `log_entry` rows hold actual event times, zone, names, use classifications, quantities and meal snapshots. The link never creates an extra dose. New events use the configured zone and are stored as UTC instants. Main course uses the meal's clock context. The API rejects invalid, future, skipped and ambiguous local wall times for the linked workflow. There is no DST fold picker. Keep separate dates for midnight crossings. A main course cannot precede first food. The signed difference in elapsed minutes is `(anchorUtc - injectionUtc) / 60000`. Positive means injection before the anchor. An absent anchor gives `null`. A planned offset never substitutes for an actual time.

Settings, catalogue choices and version history are reference data. The privacy inventory and export filters include link metadata with the corresponding logs. Removing a meal detaches its injections. Removing a dose leaves the meal intact. Undo restores the previous relationship if still available. Unlinking preserves both canonical events and the injection's historical agreement. Legacy single-time records are left unchanged with unknown separate timing. Source-only Libre and combined legacy rows cannot be selected as independent manual injections. The shared editor offers standalone logbook entries around a chosen search date, including the previous and following local day.

### Operational steps for a future release

1. Check the exact release, one-owner configuration, schema version and free space. Pause writers. Capture a consistent, access-protected SQLite backup using SQLite backup facilities, or checkpoint and close every connection before making a cold copy. Preserve the matching app, configuration and source files. A live database file alone can omit WAL contents.
2. Run the new build on an isolated copy first. Check `SELECT MAX(version) FROM schema_migration`, `PRAGMA integrity_check` and `PRAGMA foreign_key_check`. Expect 28, `ok` and no foreign-key rows. Compare log counts, basal states, source IDs, classifications and snapshots with the backup. Reopen to check idempotence.
3. On a separately authorised rollout use the existing startup migration, repeat the checks and review the proposed list. Do not preselect products on the owner's behalf.
4. To roll back, stop writers and retain the upgraded store separately, including outstanding WAL state. Restore the verified pre-upgrade snapshot to a fresh path with the matching previous application and configuration. Verify version 27 and repeat integrity and record checks before reopening. Isolate and reconcile any records created after cutover before resuming writes. A snapshot rollback alone would lose those later changes. There is no destructive in-place downgrade.

## Application API examples

All data below are synthetic. Replace IDs, versions, dates and request keys with values from an isolated fixture. The app uses its existing authenticated session and same-origin JSON writes with `Content-Type: application/json` and `X-Glidepath-Action: 1`.

`GET /api/v1/reference` returns the complete `insulins` list, `insulinList` with `configured`, `revision` and `enabled`, and latest `mealAgreements`. Suppose products 41 and 42 are Test Product Q (bolus) and Test Product R (basal). Use the observed revision in `PUT /api/v1/insulin-list`.

```json
{"revision":0,"ids":[41,42]}
```

An explicit empty selection sends `ids: []` with the current revision. `POST /api/v1/insulins` accepts the existing catalogue fields. Include `enabledForEntry: true` and the current `revision` for explicit opt-in. The independent `useKind` values are `basal`, `bolus`, `mix` and `other`.

Create a reference with `POST /api/v1/meal-agreements`. Omitting `maximum` makes it equal to `minimum`. A range uses both values. Units must be positive, at most 100, with up to two decimals. The optional offset accepts a whole number from 0 to 1440 or `null`. The effective start and optional last day are inclusive. An active selection must cover the injection's local date.

```json
{"label":"Synthetic A","context":"Group X","typeId":41,"minimum":1.25,
 "anchor":"food","minutesBefore":12,"effectiveFrom":"2025-01-01","effectiveUntil":null,"source":"fixture"}
```

The result includes `id`, `version`, `optional: true` and `prescriptionVerified: false`. Submit the full edited reference with its current `id` and `version` to append a revision. Pause or archive via the same endpoint using only `{"id":1,"version":1,"status":"paused"}` or `status: "archived"`. Resume a paused item by submitting a full revision. Archived items retain history. For a main-course reference with unknown timing use `"anchor":"main","minutesBefore":null`. The UI leaves actual units blank and confirmation unchecked. A different actual amount is accepted. No agreement schedules an administration or creates an adherence obligation.

`POST /api/v1/meal-insulin` creates both records in one transaction. This example uses a free meal label. An existing recipe uses `mealId` and `portion` instead of `label`.

```json
{"key":"synthetic-pair-0001",
 "meal":{"date":"2025-01-05","time":"12:00","label":"Test meal","carbsExtra":23},
 "injection":{"date":"2025-01-05","time":"11:45","insulinTypeId":41,"insulinUnits":1.75,"confirmed":true},
 "agreement":{"id":1,"version":1}}
```

Example receipt with HTTP 201 and a measured difference of +15 minutes on subsequent reads.

```json
{"mealRef":"log:1","injectionRef":"log:2","linked":true}
```

For an injection first, send the injection alone. The receipt contains a null `mealRef`. When the meal is recorded, use that injection reference. A meal first can be saved with only `meal`, then linked by `mealRef` and `injectionRef` or a new `injection`. An explicit `noBolus: true` is distinct from unknown. Avoid sending both an object and its reference. These are separate examples using the same POST route.

```json
{"key":"synthetic-shot-0002","anchor":"main","context":"Group Y",
 "injection":{"date":"2025-01-05","time":"18:50","insulinTypeId":41,"insulinUnits":1.5,"confirmed":true}}
```

```json
{"key":"synthetic-link-0003","injectionRef":"log:3",
 "meal":{"date":"2025-01-05","time":"18:30","label":"Test meal B"},
 "main":{"date":"2025-01-05","time":"19:00"}}
```

The second example returns +10 minutes relative to the main course on read. Send `main: null` with `mealRef` to clear the main-course instant. Omission retains it. Detach independently with a new key.

```json
{"key":"synthetic-undo-0004","action":"unlink","mealRef":"log:4","injectionRef":"log:3"}
```

The key accepts 16–96 letters, digits, underscores or hyphens. Retry the identical operation with the same key for the original receipt. Changing a value requires a fresh key. A conflicting key, unavailable type, reused link, outdated version or matching manual instant, product and amount returns HTTP 409. Errors roll back the entire operation. `GET /api/v1/meal-insulin?date=2025-01-05` lists candidates and existing link information. `GET /api/v1/meal-insulin-report?from=2025-01-05&to=2025-01-06` returns `totals` and `groups`.

For the optional, separately confirmed [product-specific meal baseline](insulin-history.md), use migration 30 and health MCP 1.8.0. The original implementation below describes the earlier release.

## Health MCP 1.7.0

Use `tools/list` and `get_capabilities` on the existing authenticated transport. The versioned catalogue adds `insulinReadOnly`, `mealAgreements` and `mealComparisonModes`. The generated [inputs, permissions and row schemas](health-mcp-catalog.md) are derived from the registry and synthetic fixtures. Health responses use `structuredContent.data` with the existing envelope, time zone, as-of time, limitations and `nextCursor`. Default limit 100, maximum 500, with the existing byte cap and query-period limits. Follow the returned cursor with an unchanged query. Calendar dates refer to the configured zone. Intervals include start and exclude end. Instants use ISO 8601 UTC strings. The current catalogue has null interval bounds.

| Tool | Read behaviour |
| --- | --- |
| `get_insulin_types` | Requires `insulin:read`. Returns `id`, `name`, `useKind` and `enabledForEntry`. Pass `enabledOnly: true` for entry choices. |
| `get_meal_insulin_agreements` | Requires insulin, medication and nutrition reads. Versions whose effective dates overlap the query include `currentVersion`, state, source, anchor, nullable minutes, reference range and verification flag. An earlier version may have an active historical state. Check `currentVersion`, status and dates together. |
| `get_medication_schedule` and `get_medication_adherence` | Basal schedule and planned medication keep their existing meaning. The companion tool holds optional references. When insulin records exist, adherence adds a separately typed `period_insulin_totals` row. Exclude that row from all scheduled-day counts. A day without records does not create missed optional doses. |
| `get_insulin_history` | Product ID when known, historical name, stable ref, source, status, basal, bolus, other, planned units, review and confirmation flags. Nutrition permission permits linked `timing` including agreement version. Hidden history remains readable. |
| `get_meal_details` and `get_meal_history` | Original meal fields plus `linkedInsulin` when insulin access is granted. A link can resolve an out-of-window counterpart. Only in-window administrations count in totals. |
| `get_health_timeline` | Include both `meals` and `insulin` to see timing metadata. A reference nested in a meal is a pointer to the canonical dose. Count only administration rows. |
| `get_meal_glucose_response` and `compare_meal_responses` | Choose `mode: "context"` on the comparison tool for the same grouping as the app. Existing dashboard and exact modes remain available. |
| `get_healthcare_summary` and health period reports | `insulinTotals` includes confirmed basal, bolus, other, linked meal bolus, optional uses, pending, review, uncertainty and missing-class indicators. The healthcare overview previews up to five groups. Use the paged comparison for all groups. |
| `get_glidepath_weekly_summary` | Only a full health connection adds these aggregates to the two weekly objects. Existing week-only and demo grants keep the original response and do not gain insulin access. |
| `get_workout_details` and `get_daily_coaching_context` | With insulin access, `recentBolus` uses the six hours through the earlier of the requested cutoff and server time. Cutoff is workout start or end of the briefing day. Returns confirmed observations, elapsed whole minutes, latest age, generation time and uncertainty. This is a lookback window for recorded facts. |

Sample `tools/call` parameters, sent as separate authenticated requests.

```json
{"name":"get_insulin_types","arguments":{"enabledOnly":true,"limit":20}}
```
```json
{"name":"get_health_timeline","arguments":{"start":"2025-01-05T11:30:00+01:00","end":"2025-01-05T12:30:00+01:00","include":["meals","insulin"]}}
```
```json
{"name":"compare_meal_responses","arguments":{"start":"2025-01-05","end":"2025-01-06","mode":"context","hours":2}}
```

Selected fields from a synthetic history row for the first example, with the surrounding envelope omitted.

```json
{"ref":"log:2","productId":41,"unit":"EH","bolus":1.75,"confirmed":true,
 "timing":{"mealRef":"log:1","agreementVersion":1,"injectedAt":"2025-01-05T10:45:00.000Z",
 "foodAt":"2025-01-05T11:00:00.000Z","anchor":"food","mainAt":null,"leadMinutes":15}}
```

The medication and catalogue surfaces are read-only through MCP. The older journal proposal path for untyped insulin is retired to prevent bypassing selection and explicit confirmation. Existing insulin proposal records can be rejected. Record new insulin in the app. Coaching writes do not acquire medication or library permissions. This work adds no active-insulin calculation, treatment recommendation, exercise clearance or dosing automation. The link editor never calls the existing optional calculator.

## Shared comparison definitions

- `src/analytics/health/records.ts` resolves canonical events. Pending basal amounts remain `plannedUnits`. Unverified sources and unresolved review candidates are separate from definitive counts. The existing Libre importer retains source IDs and exact-import deduplication. An existing explicit Libre complement uses its canonical record. Distinct imported and manual records of the same basal or bolus amount within ten minutes of one another are flagged for review when Libre is included. A confirmed scheduled basal entry and a separate Libre basal record within four hours are flagged even when the amounts differ. The app preserves the original times and previous source links. Only pending schedule placeholders can be superseded automatically. Both competing observations remain visible. Review counts refer to rows, so one competing pair can contribute two. These checks cannot decide which injection took place.
- Totals use confirmed administrations by instant. An attached agreement counts as an optional use. Linked meal bolus is a subset of bolus. Neither links nor plans add units. Missing classes in the health report are null with explicit missing flags. Existing numeric dashboard totals represent sums over confirmed records, including zero for an empty sum. The pending amount and uncertainty are separate.
- `src/analytics/health/responses.ts` measures glucose from actual first food, irrespective of the selected injection anchor. It uses the dashboard's latest resolved quarter-hour reading within 20 minutes before or at the start as baseline. Peak, time to peak and rise use resolved detailed observations. The standard window is two hours. MCP also accepts one, three, four or six hours. The first subsequent meal or the current observation cutoff truncates the window.
- Group keys include recipe or normalised label, portion, stored ingredients, extras, context and recorded bolus status. An unnamed meal without a recipe keeps its own reference. `linked` means a recorded link, `none` requires explicit user input and `unknown` includes absent information. Review candidates cannot establish a confirmed group. Show registered and eligible counts separately. Carbohydrate coverage excludes untouched suggestions and lower bounds.
- Eligibility requires a baseline, a complete window, at least 80% of relative 15-minute slots, a maximum gap of 20 minutes including edges and a single observation run. The existing run rule splits minute data at gaps over six minutes and lower-frequency history over 20 minutes. Exclude unverified, overlapping, explicitly excluded and unresolved linked records. Show observed coverage and flags for exercise and subsequent food. Report medians from eligible records only. Examples are capped at five meals and five references per example.
- For each of +1, +2, +3 and +4 hours choose the closest original resolved observation within ten minutes, preferring the earlier sample on a tie. Never read beyond now or into the next meal. Each hour has its own sample count. No interpolation. A missing sample stays null. Low episodes are observed excursions below the configured lower threshold within four hours, split by a return to range or a gap over 20 minutes. Zero requires adequate complete four-hour evidence. Partial observations can only establish a positive lower bound. Review the complete-window count with the episode count.
- These are descriptive associations. Differences in portions, missing measurements, activity, subsequent meals and incomplete source histories limit comparability. A timing difference says nothing about whether an administration was appropriate.
