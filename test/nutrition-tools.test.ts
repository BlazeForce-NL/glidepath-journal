/** Product library, quality and correction batches over MCP (docs/nutrition-quality.md). Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { localStartUtc } from "../src/analytics/time.ts";
import { openDb } from "../src/db.ts";
import { decideFoodProposal } from "../src/food-proposal.ts";
import { getEntry, listEntries, saveEntry } from "../src/logbook.ts";
import { foodTools } from "../src/mcp/food-tools.ts";
import { nutritionTools } from "../src/mcp/nutrition-tools.ts";
import { ToolInputError, type ToolContext } from "../src/mcp/tools.ts";
import { batchFromFindings, decideItems, openBatch } from "../src/nutrition-batch.ts";
import { audit } from "../src/nutrition-quality.ts";
import { deleteIngredient, listIngredients, listMeals, saveIngredient, saveMeal, seedReference } from "../src/reference.ts";

const tz = "Europe/Amsterdam", now = localStartUtc("2026-12-08", tz, 20 * 60), DAY = 86_400_000;
const tools = [...foodTools("glidepath.read", "glidepath.propose"), ...nutritionTools("glidepath.read", "glidepath.propose")];

function setup(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  seedReference(db, now - 30 * DAY);
  const ctx = { db, cfg: { timeZone: tz }, clientId: "test", now: () => now } as unknown as ToolContext;
  const call = (name: string, args: Record<string, unknown> = {}) => tools.find((x) => x.name === name)!.run(args, ctx).result as any;
  const own = (id: number) => listIngredients(db).find((i) => i.id === id)!;
  return { db, call, own };
}
const refused = (fn: () => unknown, words: RegExp) => assert.throws(fn, (e: Error) => e instanceof ToolInputError && words.test(e.message));

test("the whole library comes back page by page, once each, and says when it is not complete", (t) => {
  const { db, call } = setup(t), all = listIngredients(db);
  const seen: number[] = [];
  let cursor: number | null = 0, pages = 0;
  while (cursor !== null) {
    const p: any = call("get_product_library", { cursor, limit: 200 });
    assert.equal(p.total, all.length - (pages ? 1 : 0));
    assert.equal(p.complete, false);
    assert.ok(Buffer.byteLength(JSON.stringify(p)) < 48_000);
    seen.push(...p.products.map((x: any) => x.ingredientId));
    // A product that disappears between two pages does not shift the next one.
    if (pages++ === 0) deleteIngredient(db, p.products.find((x: any) => !x.usedInRecipes).ingredientId);
    cursor = p.nextCursor;
  }
  assert.ok(pages > 1);
  assert.deepEqual(seen, all.map((i) => i.id).sort((a, b) => a - b));
  const left = all.length - 1;
  const rice = call("get_product_library", { query: "witte rijst (gekookt)" });
  assert.deepEqual([rice.matching, rice.complete, rice.nextCursor], [1, true, null]);
  assert.deepEqual(rice.products[0].per100g, { carbsG: 28 });
  assert.ok(rice.products[0].missing.includes("fat"));
  assert.equal(call("get_product_library", { status: "review" }).products.every((p: any) => p.carbsSource === null), true);
  assert.equal(call("get_product_library", { nevo: "linked" }).matching, 0);
  assert.equal(call("get_product_library", { validated_before: "2026-12-01", limit: 1 }).matching, left);
  refused(() => call("get_product_library", { offset: 5 }), /unknown argument/);
  // The older check against NEVO no longer stops at 200 without saying so.
  const first = call("search_nevo", { check_own: true });
  assert.deepEqual([first.notFollowing.length, first.notFollowingTotal, first.complete], [200, left, false]);
  assert.equal(call("search_nevo", { check_own: true, cursor: first.nextCursor }).notFollowing.length, left - 200);
});

test("details give every value with its source, candidates and findings", (t) => {
  const { db, call, own } = setup(t), rice = listIngredients(db).find((i) => i.name === "Witte rijst (gekookt)")!;
  const d = call("get_product_details", { ingredient_id: rice.id });
  assert.deepEqual([d.nutrients.carbsG.source, d.nevo.confidence, d.nevo.candidates[0].carbsDifferenceG], ["unknown", "high", 4.2]);
  assert.equal(d.findings[0].canPropose, true);
  assert.ok(d.recipes.length > 0);
  const p = call("propose_product", { name: "Testreep", brand: "Testmerk", nutrition: { source: "manufacturer", reference: "https://example.org/reep", basis: "serving", basis_g: 40, kj: 670, carbs_g: 20, protein_g: 4 } });
  const id = decideFoodProposal(db, tz, p.proposalId, true, now).id!;
  assert.equal(own(id).carbsPer100g, 50);
  const x = call("get_product_details", { ingredient_id: id });
  assert.deepEqual(x.nutrients.carbsG, { value: 50, source: "manufacturer", reference: "https://example.org/reep", verifiedAt: x.nutrients.carbsG.verifiedAt, asPrinted: { value: 20, basis: "serving", grams: 40 } });
  assert.equal(x.nutrients.fatG, undefined);
  refused(() => call("propose_product", { name: "A", nutrition: { source: "estimate", carbs_g: 1 } }), /package or manufacturer/);
  refused(() => call("propose_product", { name: "A", nutrition: { source: "manufacturer", carbs_g: 1 } }), /https link/);
  refused(() => call("propose_product", { name: "A", nutrition: { source: "package", basis: "100ml", carbs_g: 1 } }), /weight in grams of 100 ml/);
});

test("an assistant prepares, checks and drops a batch, but has no way to accept one", (t) => {
  const { db, call, own } = setup(t);
  assert.equal(tools.some((x) => /apply|accept|approve/.test(x.name)), false);
  const q = call("get_nutrition_data_quality", { rule: "nevo_suggestion", confidence: "high", limit: 3 });
  assert.equal(q.list.length, 3);
  assert.ok(q.nextCursor);
  assert.notEqual(call("get_nutrition_data_quality", { rule: "nevo_suggestion", confidence: "high", limit: 3, cursor: q.nextCursor }).list[0].key, q.list[0].key);
  const keys = q.list.map((f: any) => f.key), made = call("prepare_nutrition_correction_batch", { title: "Eerste drie", finding_keys: [...keys, "0".repeat(20)] });
  assert.deepEqual([made.added, made.noLongerFound], [3, ["0".repeat(20)]]);
  const product = own(q.list[0].entity.ingredientId);
  assert.equal(product.nevo, undefined);
  refused(() => call("prepare_nutrition_correction_batch", { title: "Nog eens", finding_keys: keys }), /already in an open batch/);
  saveIngredient(db, product.id, { name: product.name, carbsPer100g: 1 }, now + 1);
  const v = call("validate_nutrition_correction_batch", { batch_id: made.batchId });
  assert.deepEqual([v.ready, v.notReady.length, v.notReady[0].title], [2, 1, product.name]);
  const b = call("get_nutrition_correction_batch", { batch_id: made.batchId, limit: 1 });
  assert.deepEqual([b.items.length, b.matching, typeof b.nextCursor], [1, 3, "number"]);
  assert.equal(call("discard_nutrition_correction_batch", { batch_id: made.batchId }).discarded, 3);
  assert.equal(call("discard_nutrition_correction_batch", { batch_id: made.batchId }).discarded, 0);
  refused(() => call("discard_nutrition_correction_batch", { batch_id: openBatch(db, "Van mij", "owner", now) }), /prepared by an assistant/);
  refused(() => call("get_nutrition_correction_batch", { batch_id: 999 }), /batch not found/);
  // Own corrections in a batch, next to each other.
  const empty = call("prepare_nutrition_correction_batch", { title: "Etiketten" });
  const item = call("propose_product", { ingredient_id: product.id, nutrition: { source: "package", carbs_g: 12, fat_g: 0 }, batch_id: empty.batchId });
  assert.equal(item.batchId, empty.batchId);
  refused(() => call("propose_product", { ingredient_id: product.id, portion_g: 10, batch_id: empty.batchId }), /already in an open batch/);
  assert.equal(call("list_logged_meals").pendingProposals.length, 0);
  assert.equal(decideItems(db, tz, empty.batchId, [item.proposalId], true, now + 2).done, 1);
  assert.equal(own(product.id).carbsPer100g, 12);
});

test("a bowl of soup is worked out from the volume of the pan, or asked for", (t) => {
  const { db, call } = setup(t), item = (name: string, grams: number) => ({ ingredientId: listIngredients(db).find((i) => i.name === name)!.id, grams });
  const soup = saveMeal(db, null, { name: "Bruine bonensoep", items: [item("Bruine bonen (gekookt)", 200), item("Rookworst", 50)], recipe: { servings: 4 } }, now - DAY);
  refused(() => call("propose_meal", { occurred_at: "2026-12-08T18:30", recipe_id: soup, eaten_ml: 400 }), /yield_ml/);
  decideFoodProposal(db, tz, call("propose_recipe", { recipe_id: soup, yield_ml: 1600 }).proposalId, true, now);
  assert.equal(listMeals(db).find((m) => m.id === soup)!.recipe!.yieldMl, 1600);
  const p = call("propose_meal", { occurred_at: "2026-12-08T18:30", recipe_id: soup, eaten_ml: 400 });
  const total = p.preview.ingredients.reduce((s: number, i: any) => s + i.grams, 0);
  assert.equal(total, 250);
  refused(() => call("propose_meal", { occurred_at: "2026-12-08T18:30", recipe_id: soup, eaten_ml: 400, portion: 1 }), /use one of/);
  // Weight of bone and peel does not count.
  const chicken = call("propose_meal", { occurred_at: "2026-12-08T12:30", name: "Kippenpoot", items: [{ ingredient_id: item("Kipfilet", 1).ingredientId, grams: 200, waste_g: 80, estimated: false }] });
  assert.equal(chicken.preview.ingredients[0].grams, 120);
});

test("logged meals show how far their numbers can be trusted, also after a correction", (t) => {
  const { db, call } = setup(t), rice = listIngredients(db).find((i) => i.name === "Witte rijst (gekookt)")!;
  const recipe = saveMeal(db, null, { name: "Rijst", items: [{ ingredientId: rice.id, grams: 100 }] }, now - 3 * DAY);
  const id = saveEntry(db, null, { date: "2026-12-08", time: "12:00", mealId: recipe, portion: 1 }, tz, now - DAY / 4);
  assert.deepEqual(call("list_logged_meals").meals[0].dataQuality.level, "partial");
  const fix = (rule: string) => { const { batchId, added } = batchFromFindings(db, tz, rule, audit(db, tz, "nl", now + DAY).filter((f) => f.rule === rule && f.entity.id === (f.entity.type === "meal" ? id : rice.id)), "owner", now); return decideItems(db, tz, batchId, added, true, now + 5); };
  assert.equal(fix("nevo_suggestion").done, 1);
  assert.equal(getEntry(db, id, tz)!.carbsTotal, 28);
  assert.equal(fix("meal_outdated_value").done, 1);
  const [meal] = call("list_logged_meals", { quality: "verified" }).meals;
  assert.deepEqual([meal.carbsG, meal.dataQuality.corrected, meal.dataQuality.verifiedCarbsPercent], [32.2, 1, 100]);
  assert.equal(listEntries(db, 0, now * 2, tz).length, 1);
});
