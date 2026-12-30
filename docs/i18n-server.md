# Server-side language and glucose unit

The app is bilingual: Dutch (`nl`, the original) and British English (`en`, en-GB). Glucose can be shown in
mmol/L or mg/dL. This page covers the server (`src/`); the client has its own catalogs under `public/i18n/`.

## Settings

`GET/PUT /api/v1/settings` (and `settings` in the dashboard and logbook responses) carry two new fields:

| field         | values            | default  |
|---------------|-------------------|----------|
| `language`    | `"nl"` \| `"en"`  | `"nl"`   |
| `glucoseUnit` | `"mmol"` \| `"mgdl"` | `"mmol"` |

Other values are refused with 400 (`SettingsError`). The unit is display only: every stored value, every
threshold in the settings (`veryLow`, `low`, `tightHigh`, `high`, `veryHigh`, `bigRise`, dose target and
correction) and every number in API responses stays in mmol/L. A client in mg/dL mode converts at the edge,
both ways.

`defaultMeals` keys are now `breakfast`, `lunch`, `dinner` (were `Ontbijt`, `Lunch`, `Avondeten`).

## Neutral codes

Data values are codes; the client translates them.

- Event `kind`: `meal`, `insulin`, `exercise`, `note`, `measurement`.
- Event `assessment`: `big_peak`, `moderate_rise`, `calm`, `overlap`, `insufficient` (meals);
  `drop_and_rise`, `clear_drop`, `rise`, `little_change`, `insufficient` (exercise); or `null`.
- Event `exclusion`: `{ code, params } | null` with `same_workout` `{}`, `no_start` `{}`,
  `few_readings` `{ n, minutes }`, `overlap` `{ hours }`. `exclusionText` holds the same reason as text in the
  user's language.
- Event `dayPart` and dashboard `meals.byPart[].part`: `breakfast`, `lunch`, `dinner`, `snack`.
- Workout `glucose.incompleteCode`: `no_start`, `no_end`, `no_readings_during` or `null`
  (`glucose.incomplete` is the same as text).

Keyword classification of Libre notes uses Dutch and English words at the same time, whatever the
language setting, so switching language never reclassifies history. A keyword must start a word; the short
English words `run`, `ate`, `ride` must also end one (else "rundvlees" would be exercise).

## Text: `tr()`

`src/i18n.ts` exports `tr(lang, key, params)`. Catalogs are `src/i18n/nl.ts` (source of truth, typed keys)
and `src/i18n/en.ts` (`Record<MessageKey, string>`). `test/i18n.test.ts` checks that both have the same keys
and the same `{placeholders}`. Values are formatted before they go into `tr()`; catalogs hold no logic.

Language and unit come from the stored settings and are passed explicitly (`ctx.settings`, or a `lang`
argument for lower-level functions such as `listWorkouts`, `sportLabel`, `inventory`). There is no
module-level language state.

Translated: dashboard `insights` and `quality.gmiReason`, sport `insights`, sport labels (`label`,
`sportLabel`), event `exclusionText`, generated parts of event descriptions ("beweging", "EH", "insuline",
"(eten, geen notitie)", workout summary); the user's own text is never translated. Also the dose helper
reasons and warnings, the Data screen (inventory labels, outside copies, re-import policy, delete preview,
delete result reasons, export note). MCP tool output uses the stored language where it contains such text;
tool descriptions and field names stay English.

## Formatting and units

Helpers in `src/i18n.ts`, all taking language (and unit):

- numbers per locale `nl-NL` / `en-GB` (`fmtNum`, `fmtFixed`), percentages (`fmtPct`), signed changes with a
  real minus sign (`fmtSigned`), day-month (`18-12` / `18/12`);
- `fmtGlucose(v, unit, lang)`: an absolute value; mmol/L with one decimal, mg/dL as an integer;
- `fmtGlucoseDelta(v, unit, lang, signed)`: a difference (rise, drop, SD);
- `toMgdl`, `fromMgdl`, `glucoseUnitLabel`, `fmtGmi`.

Conversion uses 18.016 mg/dL per mmol/L, except the consensus thresholds, which map to their published
values in both directions: 3.0 ↔ 54, 3.9 ↔ 70, 7.8 ↔ 140, 10.0 ↔ 180, 13.9 ↔ 250. Differences convert
with the factor only (a rise of 7.8 mmol/L is 141 mg/dL). GMI: in mg/dL mode show the percentage first, in
mmol/L mode mmol/mol first (`fmtGmi`); the API returns both numbers as before.

## Still Dutch only

- Validation error messages (`SettingsError`, `RefDataError`, `ApiError`, e.g. "… moet tussen … liggen",
  "Vul je gewicht in (kg)", journal and logbook input errors). Follow-up: codes plus `tr()`.
- Logbook `moment` values (`MOMENTS`: "Nuchter", "Voor ontbijt", …) are stored in `log_entry.moment` as Dutch
  words. Follow-up: neutral codes plus a migration.
- Dashboard `source` / `previous.source` value `"logboek"` (with `"sensor"`, `"none"`).
- Data screen `category` values (`gezondheid`, `bron`, `referentie`, `assistent`, `toegang`).
- Reference data seeded from the Excel (ingredients, meals, insulin types, factors) and NEVO.
- The OAuth consent page and its scope descriptions (server-rendered HTML, `src/server.ts`, `src/oauth.ts`).
- Import reports (rejection reasons are English or Dutch as before).

## Migration notes

- Nothing persisted used the old event kinds, assessments, day parts or exclusion texts: they are computed
  on every request, so no database migration is needed.
- `defaultMeals` in the stored settings JSON (`app_setting.settings`) may still have the old keys. They are
  mapped on read (`getSettings`) and accepted on write (`updateSettings`); the next save writes only the new
  keys. A new key stored next to an old one wins.
- Existing installations get `language: "nl"` and `glucoseUnit: "mmol"` by default, so nothing changes until
  the user switches.
- `GET /i18n/<nl|en>/<name>.json` serves client catalogs from `public/i18n/`; the path pattern refuses
  anything else (no traversal, no other languages or file types).
