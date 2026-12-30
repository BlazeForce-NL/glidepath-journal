# Nutrition data quality and bulk management

Epic by the owner (2026-12-23), fitted to the existing architecture. Goal: a reliable, traceable product library, so wrong nutritional values do not affect later analysis. The screen is **Bibliotheek → Voedingsdata** (`#/voedingsdata`).

One engine serves the app, the MCP server and the scheduled check. It only reads. Every change goes through the food proposals that already existed ([food-mcp.md](food-mcp.md)), so preview, approval, stale checks and undo work the same for one correction and for two hundred.

| Part | Code |
| --- | --- |
| Values and their source | `src/nutrients.ts`, `src/reference.ts` |
| NEVO matching | `src/nevo-match.ts` |
| Rules, findings, score | `src/nutrition-quality.ts` |
| Batches, undo, audits | `src/nutrition-batch.ts` |
| MCP tools | `src/mcp/nutrition-tools.ts`, `src/mcp/food-tools.ts` |
| API and screen | `src/api.ts` (`nutrition`), `public/js/views/nutrition-quality.js` |

## User stories

| Story | How it works here |
| --- | --- |
| US-01 Complete library (P0) | `get_product_library`: cursor on product id, `total`, `matching`, `complete`, filters. `get_product_details` by id. A page never ends silently |
| US-02 Sources (P0) | Eight nutrients, each with source, reference, version and date. Entered per 100 g, 100 ml or serving; the last two need a weight in grams |
| US-03 Validation (P0) | The rules below. Findings hold id, rule, current and recommended value, reason, evidence, confidence and impact |
| US-04 NEVO matching (P1) | Name, synonyms and preparation. More than one plausible food with another value is never "certain" |
| US-05 Bulk corrections (P0) | A batch is a named group of food proposals. Approval only in the signed-in app |
| US-06 Recipes (P1) | Missing ingredients, whole pan as one portion, yield in grams and ml, waste (`waste_g`), recipes that differ from the logged meals |
| US-07 History (P0) | `meal_revision` keeps every earlier version of the food part of a meal, with date, reason, source and author |
| US-08 Duplicates (P1) | Merge into a chosen product. The old name stays as an alias, recipes move along, logged meals keep their snapshot |
| US-09 Dashboard (P1) | Totals, score, findings with links, waiting batches, last check |
| US-10 AI coaching (P1) | `dataQuality` per meal in the meal tools, `minQuality` in the meal comparison, limitations in the report |
| US-11 Audits (P2) | Hourly timer: changes once a day, everything once a week. Can be switched off in Instellingen |

Differences from the proposal in the Epic:

- "Mark derived analyses as outdated" and "recalculate" need no step of their own. Analyses are worked out from the logbook on every request, so an approved correction counts at once. `meal_outdated_value` points to meals that still use an older product value.
- The notice about new findings is on Vandaag and in Voedingsdata. There are no push messages.
- One owner per installation, so data isolation means: signed-in app or an MCP connection with the right permission. There is no tool that approves a batch.
- There are no stored recipe totals that can be out of date. A recipe follows its products.

## Rules

| Products | Recipes | Logged meals |
| --- | --- | --- |
| `missing_carbs`, `nevo_suggestion`, `nevo_edited`, `nevo_outdated`, `raw_cooked`, `per_serving`, `kj_as_kcal`, `energy_mismatch`, `impossible_values`, `source_difference`, `branded_generic`, `portion_weight`, `duplicate_exact`, `duplicate_possible`, `no_source`, `label_missing`, `missing_nutrients` | `recipe_empty`, `recipe_missing_carbs`, `recipe_ingredient_missing`, `recipe_portion_weight`, `recipe_yield`, `recipe_low_carb`, `recipe_differs_from_meals` | `meal_missing_carbs`, `meal_weight`, `meal_outdated_value` |

- Unknown is never zero. A nutrient without a value has no row, and a sum that misses one is marked partial.
- A checked label comes before NEVO, because NEVO holds averages. Such a difference is reported, not corrected.
- A finding carries a proposal only when the rule can work out the new value. The others need a choice by the owner.
- The key of a finding depends on its evidence. A finding that was dismissed or rejected stays away until the values change.
- The energy check leaves room for fibre, polyols and rounding.
- The score weighs completeness, source and findings. A verified label counts as much as NEVO, so it is not the share of NEVO links.
- The dose helper gives no result for meals with NEVO products. Linking has that effect too, and the batch says so.

## Batches

- At most 250 corrections per batch and 8 waiting batches. One open correction per product, recipe or meal.
- Every item is applied in its own transaction and reported as applied, failed or skipped. One failure leaves the others alone. Repeating a request skips what was already decided.
- An item whose target changed since is outdated and cannot be applied.
- Accepted items keep the old and new values as they were shown. Undo is possible while the target was not edited again. Undoing a meal adds a revision, it does not remove one.
- Corrections touch food columns only. Insulin and medication are never part of a proposal, a revision or an undo.

## API

All under `/api/v1/nutrition`, behind the normal sign-in. Writes need the action header and the same origin.

| Request | Result |
| --- | --- |
| `GET /` | Overview, findings, batches, notice |
| `GET /batches/:id` | Batch with every item |
| `POST /batches` `{title, keys}` | New batch from findings |
| `POST /batches/:id` `{action, ids}` | `apply`, `reject` or `undo` the items, or `discard` the rest of the batch |
| `POST /findings` `{key, dismissed}` | Set aside or bring back |
| `POST /audit` | Full check now |
| `POST /seen` | Notice was read |
| `GET /revisions/:entry` | Earlier versions of a logged meal |

## MCP

Read: `get_product_library`, `get_product_details`, `get_nutrition_data_quality`, `get_nutrition_correction_batch`, `validate_nutrition_correction_batch`. Propose: `prepare_nutrition_correction_batch`, `discard_nutrition_correction_batch`, and `batch_id` in the three propose tools. Existing tools keep their names and fields; new input is optional. Refresh the tool list in the client after the update.

## Release notes and migration

- Database version 39 adds columns and tables. Existing rows keep their values, and no product, recipe or meal is changed.
- The migration runs at start-up. Make a [backup](deployment-coolify.md#backups) first. To go back, restore the backup together with the previous version of the app.
- The first scheduled check runs within an hour after the start and prepares at most one batch. Nothing is applied.
- Saturated fat and salt of products that already follow NEVO are read from the same NEVO release.

## Tests

`test/nutrition-quality.test.ts` (rules, matching, batches, history, the 400 ml bowl of soup), `test/nutrition-tools.test.ts` (MCP), `test/nutrition-api.test.ts` (HTTP, sign-in, repeated requests) and `scripts/synthetic-nutrition-quality.mjs` (browser, phone and desktop). All data is synthetic. The regression cases follow the mistakes named in the Epic; the real meals are not in this repository.
