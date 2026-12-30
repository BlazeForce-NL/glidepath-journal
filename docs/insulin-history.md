# Product-specific meal history · health MCP 1.8.0

## Release scope

The application is the TypeScript and SQLite implementation on `claude/project-thread-rchxlj`, reviewed at `9c22559`. The implementation is local on `feature/product-meal-baseline`. Nothing in this release requires a change to an assistant's tasks or consent. No declaration, product selection, health record, first dose or personal calendar date is seeded.

The library at `#/insuline` and the meal agreement section at `#/instellingen?section=insulin` open the same owner-only dialog. In Dutch, use **Gebruikshistorie → In bezit sinds → Eerder gebruik vastleggen → Bekijk eerst de maaltijden**. A possession date can be saved on its own. It can suggest an exclusive end for an assertion. A date picker never confirms anything. Confirming requires a separate unchecked box with the product, dates and zone. Editing an input discards that preview. The current declaration shows its version, contradictions, correction and revocation actions. A hidden catalogue product remains available for review.

Use **Logboek** to filter on reported historical membership. An excluded candidate can still be inspected. Under **Inzichten → Maaltijden** select a product and the separate baseline dates. The app suggests up to 90 days preceding the latest declared end, clipped to its start. The report dates are shown explicitly and follow the period controls above. An owner may select a different baseline of 1–400 days. A separate opt-in dropdown selects the post-meal window.

## Architecture and access

| Boundary | Code and behaviour |
| --- | --- |
| Store | `src/db.ts` migration 30, `src/insulin-history.ts`. Append-only revisions, stable catalogue IDs, captured local days and UTC instants. `current_insulin_use` selects the latest revision. Previous rows are superseded. Only a current `confirmed` row applies. Revocations are audit records. |
| Identity | One authenticated owner per dossier, from the existing verified application identity or configured basic login. On the health transport the approved OAuth subject must match the single configured Access owner. The request cannot select an owner. Unauthenticated local installations cannot manage evidence. Keep separate owners in separate databases. |
| Sources | `src/analytics/events.ts`, `src/meal-insulin.ts`, `src/insulin.ts` and `src/analytics/health/records.ts`. Existing event identities, link index, confirmed-dose rules and snapshots remain authoritative. A versioned agreement is independent of observed injections and non-use. |
| Resolver | `src/analytics/health/exposure.ts` indexes the dossier once per request, including links, conflicts and out-of-report doses. `src/analytics/health/baseline.ts` calls the existing meal response service for analysis. Preview visits occupied calendar months across the entire proposed interval, including late imports. |
| Caching | No persisted meal classifications. The resolver refreshes imported events before reading them, even if row count and maximum ID have not changed. The live feed observes declaration revisions, links, log and journal changes and imports. Browser reference data is invalidated on save and on live events. Preview is advisory. Readers resolve current evidence even if it changed after preview. |
| Privacy | `src/api.ts` requires the existing write header and origin checks. Private text is limited to 500 characters. The generic export omits the private revision table. Requests, hashes, owner IDs and notes are absent from MCP projections. The audit log records tool activity without the product queries. No insulin write tool exists. Existing scope, rate, byte, revocation and pagination rules apply. Treat product and meal labels as untrusted text. |
| Clients | `public/js/views/insulin-history.js` supplies the dialog, badges, filters and comparison. `src/mcp/health.ts`, `src/mcp/chatgpt.ts` and `src/analytics/health/operations.ts` expose the same calculations. The [generated catalogue](health-mcp-catalog.md) and `tools/list` describe nested types. `scripts/health-schemas.mjs` also generates the full weekly projection separately from the 74 health row shapes. |

## Storage and owner API

Calendar dates use `YYYY-MM-DD` in the configured IANA zone at confirmation. Both the zone and resolved boundaries are stored. Inclusion is by the actual meal start in `[startUtc,endUtc)`. A null start has no lower bound. The acquisition day is entirely outside a declaration ending that day. Adjacent declarations are allowed. A skipped day, overlap, future assertion, wrong zone, invalid product or stale version fails validation. An explicit, later correction creates a new revision in the then-current zone. Changing the profile alone cannot move a stored instant.

All examples below are synthetic. Resolve `productId` from `GET /api/v1/reference` or MCP `get_insulin_types`, including inactive products. Fetch `GET /api/v1/insulin-history?productId=<id>` for the owner's history, first recorded dose, zone, dates, records for review and private text. `historyAvailable` and `historyProducts` in the reference response control discovery. The new endpoints are protected by existing app authentication. The following examples use the app's same-origin helpers, which add the required action header. Never execute examples against a live dossier.

```js
const uri = "/api/v1/insulin-history";
const state = await get(uri + "?productId=" + productId);
const candidate = {
  productId, revision: 0, timeZone: state.timeZone,
  possessionDate: "2025-01-06", start: null, end: "2025-01-06",
  privateNote: null
};
const preview = await send("POST", uri, { ...candidate, action: "preview" });
// A save request is constructed only after explicit user confirmation.
// Reuse this exact object and key when retrying the same request.
const confirmedRequest = {
  ...candidate, action: "confirm", confirmed: true, key: crypto.randomUUID()
};
```

- A possession-only POST uses `action: "possession"`, a key and a possession date, with no assertion or interval. A product can have only one active first acquisition date. Use the existing ID and revision to convert that row into a declaration.
- A successful save returns `{id,revision}`. Correction supplies that pair with the reviewed replacement parameters and a new key. Revocation sends only `{action:"revoke",productId,id,revision,key}`. Reusing the same key with changed content, a conflicting possession date, an overlapping period or editing an obsolete revision returns HTTP 409. A repeat with identical input returns the same receipt. No new dose, link or health event is written.
- `GET /api/v1/meal-baseline?productId=<id>&from=2025-02-05&to=2025-02-06&hours=2` returns individual assessments. Add `&baselineStart=2025-01-05&baselineEnd=2025-01-06` for the separate comparison. End dates are exclusive at the API boundary. The UI converts its inclusive last day.

## Product evidence and eligibility

- Only a confirmed injection of known identity linked to a meal, or an explicitly recorded combined legacy event, can establish `confirmed_used`. A link can cross midnight. A nearby timestamp does not create one. `firstRecorded` is derived independently over all recorded history. Neither first record nor possession, availability, an agreement or missing doses establish absence.
- A current, undisputed assertion establishes `confirmed_not_used` for that product only. The `historical_baseline` label does not exclude other insulin. Explicit meal-level no bolus is a separate `explicit_none` cohort for a bolus product outside declared history. A meal covered by both counts once. The existing `linkedInsulin.bolusStatus` and `uncertain` remain unchanged.
- A selected product injection inside a declared period, even unlinked, suspends that period. An unresolved duplicate or uncertain selected administration also holds it for review. Pending automatic basal entries are not administrations. The declaration, confirmed injection, references and reasons remain inspectable. A linked injection outside the cutoff contradicting a covered meal excludes that meal only. Correct the declaration or review the source separately. No reconciliation action edits an injection.
- An unidentified product from an import or a journal is never resolved by name guessing. Another bolus or an ambiguous product around the meal excludes that comparison. The inspection interval starts three hours before food and ends at the requested window end. Basal insulin is context. The most recent confirmed basal record within 36 hours supplies a context reference, never an estimate of active insulin. A recorded change, different paired basal amount or product, medication, exercise, subsequent food and illness are annotated when observable. Absence of a flag is not proof of absence.
- `productExposure` includes the product, evidence, status, cohort, declaration reference, revision, review flag and exclusion reasons. Meal history/detail describe membership without requiring glucose access. The response and comparison additionally state product eligibility. A missing measurement is null. A repeated local clock time, an unverified source, a crossing window, overlapping meals, inadequate or disconnected readings and unresolved dose evidence exclude observations from the strict analysis. A known meal start may retain descriptive membership even if the window crosses the cutoff.

## Consumer contract

Refresh discovery with `tools/list` and `get_capabilities`. Look for `productHistory`, `insulinReadOnly` and `mealComparisonModes`. Both nutrition and insulin reads are required for product evidence. Analytical commands retain their existing category requirements. If symptom access is missing, illness is marked unavailable. Current weekly-only and demo credentials cannot opt into this product query. Existing full Claude and ChatGPT read profiles share these projections. No credentials or extra write grants are required.

```js
// Each read uses tools/call. Get all pages with the same arguments.
const range = { productId, start: "2025-01-05", end: "2025-01-06" };
const evidence = await read("get_insulin_use_history", range);
const meals = await read("get_meal_history", range);
const one = await read("get_meal_details", { ...range, id: meals.data[0].ref });
const response = await read("get_meal_glucose_response", { ...range, hours: 2 });
const comparison = await read("compare_meal_responses", {
  mode: "product", productId, hours: 2, limit: 50,
  baselineStart: range.start, baselineEnd: range.end,
  start: "2025-02-05", end: "2025-02-06"
});
const discussion = await read("get_healthcare_summary", range);
const weeks = await read("get_glidepath_weekly_summary", { productId });
```

`get_insulin_use_history` returns a product row with `firstRecorded` and `firstInWindow`, then current declarations overlapping the query, acquisition metadata and conflict rows. Use `state`, `needsReview` and `suspended` before interpreting an assertion. Corrections can change results on the next call. The healthcare report exposes `meals.productCohorts`. Full weekly reports expose `latest.productCohorts` and `previous.productCohorts`. These use individual report periods and two-hour observations. Their `insulinTotals` still reflect confirmed administration timestamps only. Omitting `productId` preserves legacy output. Dashboard, exact and context modes keep their old inputs.

Both comparison ranges are mandatory, independently bounded by `calendarMaxDays` (default 90 each). MCP accepts local dates or ISO timestamps with offsets. Follow `nextCursor` until null. The default is 100 rows, maximum 500 and 48,000 bytes for the result. Long histories require separate bounded calls. Do not combine independent page medians or count the same exposed meal across repeated pair searches.

| Row | Meaning |
| --- | --- |
| `summary` | Both intervals, product, requested hours, applied low threshold, registered, eligible and excluded counts, evidence counts, review and missing glucose, separate historical, exposed, explicit-none and unknown counts. The union deduplicates meal references. Only historical observations in the baseline interval and exposed observations in the report interval qualify. Exclusion reasons may overlap. |
| `group` | Separate snapshots and contexts. Descriptive statistics are separated from paired observations. Median and sample count per metric, total observed low episodes and number of usable observation windows. `pairedRiseDifference` is the median of within-pair differences in peak rise, exposed minus baseline. With no pairs it is null. |
| `meal` | Meal reference, actual time, local date, portion, recorded carbohydrates, category, context, place, assessment, eligibility and reasons, missing attributes, flags, coverage, measurements and references. `matchRef` and `matchStatus` distinguish a pair from an eligible observation without a suitable counterpart. |

Observations reuse the last resolved reading within 20 minutes before or at first food. Peak, rise and low episodes are observed over 1, 2, 3, 4 or 6 elapsed hours, stopped at subsequent food or the latest available time. Coverage is the fraction of occupied 15-minute slots. Strict comparisons require the full elapsed window, at least 80% slot coverage, a connected run and a maximum gap of 20 minutes. Hourly values use the closest reading within ten minutes of hours 1–4 up to the requested horizon, never beyond that horizon or at later food. No interpolation is used.

Matching is deliberately conservative. A candidate needs a meal or recipe snapshot, known context or unambiguous recorded workplace, recorded carbohydrates and portion. Match keys include recipe or normalized name, ingredient snapshot, meal category, normalized context, workplace, sport phase, nutrition purpose, recorded illness and activity. Unknown place is never assigned to the office. The tolerances are 10% of the larger portion, 5 g carbohydrates, 1 mmol/L starting glucose and 90 minutes of circular clock time. In chronological order each exposed meal takes the closest unused candidate by summed normalized distances. This greedy choice is deterministic and is not a statistical model. Missing context can prevent pairing despite a usable sensor window. Changes in treatment or behaviour may still confound the results. Differences are observations only. There is no dose recommendation, causal estimate or active insulin calculation.

## Migration and rollback

1. Stop writers and make a consistent, encrypted SQLite backup including committed WAL content. Retain the matching earlier application image. Keep the backup private because it includes the complete dossier.
2. Run the new application on an isolated copy. `openDb` applies the next migration once. Check `SELECT MAX(version) FROM schema_migration` (30), `PRAGMA integrity_check` (ok), `PRAGMA foreign_key_check` (no rows) and an initially empty `insulin_use_history`. Compare source rows, links and confirmed dose totals before and after. Reopen to check idempotence.
3. For an application rollback, stop writers and snapshot the current store first. The prior version's migration runner skips newer versions. Prefer leaving the additive table and view intact and using the previous image after testing a copy. Evidence and referential constraints remain in storage while the old UI cannot manage them. Avoid removing catalogue products while rolled back.
4. For a full schema restore use the prior backup with the matching build in a separate location. Verify it and reconcile all writes since that snapshot before switching. Restoring blindly could discard new meals and declarations. Never drop the history table as a routine rollback. Only a disposable database was migrated twice and restored during verification.


