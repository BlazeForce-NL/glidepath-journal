# Food through MCP

An assistant can look up food and propose meals, recipes and products. The owner confirms each proposal in the app. Code: `src/food-proposal.ts` (plan, preview, write), `src/mcp/food-tools.ts` (tools), `public/js/views/food-proposals.js` (the full preview) and `public/js/views/proposal-inbox.js` (the card on Vandaag and in Gegevens).

| Tool | What it does |
| --- | --- |
| `search_food` | Own recipes with ingredients and nutrition per portion, own products, NEVO products with weights per piece or spoon |
| `search_nevo` | The complete RIVM NEVO table: search, open by code, browse by group or nutrient, all 137 nutrient columns, and a check of the own library against NEVO |
| `list_logged_meals` | Logged meals with a ref for corrections, and open food proposals |
| `propose_meal` | New meal, or a correction of a logged one: ingredients, grams, portion, time, note |
| `propose_recipe` | New recipe, a change, or a variant next to the original (`variant_of`) |
| `propose_product` | New product, label values for all nutrients per 100 g, 100 ml or serving with their source, brand, barcode, a product that follows a NEVO food from now on (`nevo_code`), or a merge of duplicates (`merge_into`) |

The complete product list, the quality check and correction batches have their own tools: [nutrition-quality.md](nutrition-quality.md).

Claude uses its existing read and propose scopes. ChatGPT gets the tools within the separate permission to save (`Sport > Coach`). Refresh the tool list in the client after an update.

## How it went down, and meals that count together

Code: `src/meal-rating.ts`, `public/js/views/meal-rating.js`, ranking in `src/trials.ts` (`mealCards`), screen Proeven.

- A rating belongs to one logged meal: good, ok or bad, with optional complaints from a fixed list. Today asks about the last meal only, from 1.5 to 16 hours after eating, and not about food during sport or for a low. It can also be set in the logbook.
- The ranking shows glucose and ratings as two separate orders. Glucose keeps its rule of three usable times. Every rating counts, also when the glucose of that time is not usable. The order uses (good - bad) / (rated + 2), so one rating weighs little.
- The owner can count recipes as one meal. Look-alikes (at least 60% the same products by weight, and about the same carbs) are only suggested. A refusal is remembered, and a variant made through an assistant is not suggested with its original. Recipes and logged meals stay as they are. A card warns when the carbs within it differ a lot.
- An assistant proposes a rating with `propose_meal` (`rating`) and a group with `propose_recipe` (`count_with`). A newer rating by the owner makes an open proposal on that meal stale. `get_meal_ranking` returns ratings; complaints need the symptoms permission.
- One-off meals without a recipe can be rated but are not in the ranking.

## NEVO is the source of truth

- Instructions and tool descriptions tell the assistant to take nutritional values from NEVO, never from memory, a recipe site or another table.
- A carb value of its own is refused unless `from_label` is true: a packaged product with a label the user gave or showed. The label then leads, because NEVO holds averages. The server cannot see whether there really was a label, so the owner checks it in the preview.
- A new product without a label is refused when NEVO has a food with exactly that name or synonym. The error names the code.
- `nevoDiffers` marks a product that is linked to NEVO with an edited value, or that has exactly the name of one NEVO food in grams and another value. The preview in the app shows the same. Less certain matches are left to the user.
- Nothing is rewritten on its own. `propose_product` with `nevo_code` links an own product after the owner accepts; carbs and other nutrients then come from NEVO. Recipes with that product follow, logged meals do not.
- The dose helper gives no result for meals with NEVO products, so linking a product also has that effect. The preview says so.
- Foods that NEVO lists per 100 ml can be read, not used in grams.

## Rules

- Nothing changes until the owner accepts. Preview and write come from the same plan. A proposal is applied at most once.
- If the meal, recipe or product was edited after the proposal, accepting is refused (409). The proposal can only be discarded.
- The assistant sends product ids and grams. Carb values come from NEVO or the library. Only a packaged product can carry a label value.
- Every amount counts as estimated unless the assistant marks it as weighed or named by the user. Estimated amounts stay marked, and the dose helper does not calculate with them.
- A one-off meal is stored with its own ingredients and does not fill the recipe list, unless `save_as_recipe` is set.
- Correcting a logged meal never changes the recipe. Changing a recipe or product never changes logged meals.
- The time of a line that also holds insulin, exercise or a Libre record cannot be moved. Names, notes and reasons about insulin or doses are refused.
- `before_json` keeps the row as it was before an accepted change, `preview_json` what the owner saw. A correction can be taken back in Voedingsdata when it came from a batch, as long as the row was not edited since.
- Protein, fat, fibre, sugars, salt and energy are known for NEVO products and for products with label values. A sum that misses products is marked partial (`≥` in the app).

Not possible: deleting, changing meals that only exist in the LibreView import, and photos.

## Privacy

Proposals are part of the export. Meal proposals are removed with the deleted period; recipe and product proposals belong to the lists and stay. The audit log keeps ids and dates, no names or notes.
