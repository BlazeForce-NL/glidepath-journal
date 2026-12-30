/** Meals, recipes and products an assistant proposes over MCP, and what accepting them stores. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { decideFoodProposal, foodProposals, pendingFoodCount } from "../src/food-proposal.ts";
import { getEntry, listEntries, saveEntry } from "../src/logbook.ts";
import { foodTools } from "../src/mcp/food-tools.ts";
import { ToolInputError, type ToolContext } from "../src/mcp/tools.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { createIngredient, deleteMeal, listIngredients, listMeals, saveMeal, seedReference, updateIngredient } from "../src/reference.ts";
import { localStartUtc } from "../src/analytics/time.ts";

const tz = "Europe/Amsterdam", now = localStartUtc("2026-12-08", tz, 20 * 60);
const tools = foodTools("glidepath.read", "glidepath.propose");

function setup(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  seedReference(db);
  const rice = createIngredient(db, { name: "Testrijst", carbsPer100g: 30 }, now), beans = createIngredient(db, { name: "Testbonen", carbsPer100g: 15 }, now);
  const chili = saveMeal(db, null, { name: "Testchili", items: [{ ingredientId: rice, grams: 200 }, { ingredientId: beans, grams: 100 }], recipe: { servings: 4, preparation: "Roeren" } }, now);
  const ctx = { db, cfg: { timeZone: tz }, clientId: "test", now: () => now } as unknown as ToolContext;
  const call = (name: string, args: Record<string, unknown> = {}) => tools.find((x) => x.name === name)!.run(args, ctx).result as any;
  const accept = (id: number, yes = true) => decideFoodProposal(db, tz, id, yes, now + 1000);
  const recipe = (name: string) => listMeals(db).find((m) => m.name === name)!;
  const log = (o: Record<string, unknown> = {}) => saveEntry(db, null, { date: "2026-12-08", time: "18:30", mealId: chili, portion: 1.5, ...o }, tz, now);
  return { db, rice, beans, chili, call, accept, recipe, log };
}
const refused = (fn: () => unknown, words: RegExp) => assert.throws(fn, (e: Error) => e instanceof ToolInputError && words.test(e.message));

test("a proposed meal counts only after the owner accepts it, and only once", (t) => {
  const { db, chili, call, accept } = setup(t);
  const p = call("propose_meal", { occurred_at: "2026-12-08T18:30", recipe_id: chili, portion: 1.5, note: "Lekker" });
  assert.equal(p.status, "pending");
  assert.equal(p.preview.carbsG, 112.5);
  assert.equal(listEntries(db, 0, now * 2, tz).length, 0);
  assert.equal(pendingFoodCount(db), 1);
  const { id } = accept(p.proposalId), e = getEntry(db, id!, tz)!;
  assert.deepEqual([e.mealId, e.portion, e.carbsTotal, e.time, e.note, e.carbsComplete], [chili, 1.5, 112.5, "18:30", "Lekker", true]);
  assert.throws(() => accept(p.proposalId), /not pending/);
  assert.equal(listEntries(db, 0, now * 2, tz).length, 1);
  const again = call("propose_meal", { occurred_at: "2026-12-08T18:50", recipe_id: chili });
  assert.equal(again.alreadyLoggedAroundThisTime[0].ref, `log:${id}`);
  accept(again.proposalId, false);
  assert.equal(listEntries(db, 0, now * 2, tz).length, 1);
});

test("a one-off meal keeps its own ingredients, marks guesses and leaves the recipe list alone", (t) => {
  const { db, rice, call, accept } = setup(t), recipes = listMeals(db).length, products = listIngredients(db).length;
  const nevo = call("search_food", { query: "kwark mager" }).nevo[0];
  const p = call("propose_meal", { occurred_at: "2026-12-08T12:00", name: "Losse lunch", items: [
    { ingredient_id: rice, grams: 100, estimated: false }, { nevo_code: nevo.nevoCode, grams: 200 }, { product: "Testreep", carbs_per_100g: 50, from_label: true, grams: 40, estimated: false }, { product: "Onbekend", grams: 10 }] });
  assert.equal(p.preview.carbsAreLowerBound, true);
  const e = getEntry(db, accept(p.proposalId).id!, tz)!;
  assert.equal(e.mealId, null);
  assert.equal(e.mealName, "Losse lunch");
  assert.equal(e.carbsComplete, false);
  assert.equal(e.carbsTotal, Math.round((30 + 2 * nevo.carbsPer100g + 20) * 10) / 10);
  assert.deepEqual(e.mealItems!.map((i) => i.estimated === true), [false, true, false, true]);
  assert.equal(e.mealItems![1]!.nevo!.food.code, nevo.nevoCode);
  assert.deepEqual([listMeals(db).length, listIngredients(db).length], [recipes, products]);
  const both = call("propose_meal", { occurred_at: "2026-12-08T13:00", name: "Bewaarde lunch", save_as_recipe: true, items: [{ ingredient_id: rice, grams: 100 }] });
  const saved = getEntry(db, accept(both.proposalId).id!, tz)!, meal = listMeals(db).find((m) => m.name === "Bewaarde lunch")!;
  assert.equal(saved.mealId, meal.id);
  assert.equal(meal.recipe!.estimated, true);
});

test("a correction changes one logged meal, keeps the rest of the line and never the recipe", (t) => {
  const { db, call, accept, recipe, log } = setup(t);
  const id = log({ glucose: 6.1, factorId: 1, note: "Eigen notitie" });
  const shown = call("list_logged_meals").meals[0];
  assert.deepEqual(shown.ingredients, [{ ingredient: "Testrijst", grams: 300 }, { ingredient: "Testbonen", grams: 150 }]);
  const p = call("propose_meal", { entry: shown.ref, adjust: [{ ingredient: "Testrijst", grams: 150, estimated: false }, { ingredient: "Testbonen", grams: 0 }], add: [{ product: "Kaas", carbs_per_100g: 0, from_label: true, grams: 30, estimated: false }] });
  assert.deepEqual([p.preview.carbsWasG, p.preview.carbsG], [112.5, 45]);
  const [view] = foodProposals(db, tz, now);
  assert.deepEqual(view!.preview!.lines.map((l) => [l.name, l.change, l.was, l.grams]), [["Testrijst", "amount", 300, 150], ["Kaas", "added", null, 30], ["Testbonen", "removed", 150, 0]]);
  accept(p.proposalId);
  const e = getEntry(db, id, tz)!;
  assert.deepEqual([e.carbsTotal, e.portion, e.glucose, e.factorId, e.note, e.time], [45, 1, 6.1, 1, "Eigen notitie", "18:30"]);
  assert.equal(recipe("Testchili").carbs, 75);
  const smaller = call("propose_meal", { entry: shown.ref, portion: 0.5, occurred_at: "2026-12-08T18:00" });
  accept(smaller.proposalId);
  const after = getEntry(db, id, tz)!;
  assert.deepEqual([after.carbsTotal, after.time, after.mealItems!.length], [22.5, "18:00", 2]);
  const kept = JSON.parse(String(db.prepare("SELECT before_json b FROM food_proposal WHERE id=?").get(p.proposalId)!.b));
  assert.equal(kept.carbsTotal, 112.5);
});

test("an edit in the app after the proposal wins", (t) => {
  const { db, rice, chili, call, accept, log } = setup(t);
  const id = log(), entry = `log:${id}`;
  const meal = call("propose_meal", { entry, portion: 1 }), rec = call("propose_recipe", { recipe_id: chili, name: "Andere naam" }), product = call("propose_product", { ingredient_id: rice, carbs_per_100g: 28, from_label: true });
  const fresh = call("propose_meal", { occurred_at: "2026-12-08T12:00", recipe_id: chili });
  saveEntry(db, id, { date: "2026-12-08", time: "18:30", mealId: chili, portion: 2 }, tz, now + 5);
  updateIngredient(db, rice, { name: "Testrijst", carbsPer100g: 31 }, now + 5);
  deleteMeal(db, chili);
  for (const p of [meal, rec, product, fresh]) {
    assert.equal(foodProposals(db, tz, now).find((x) => x.id === p.proposalId)!.preview, null);
    assert.throws(() => accept(p.proposalId), (e: { status?: number }) => e.status === 409);
    accept(p.proposalId, false);
  }
  assert.equal(getEntry(db, id, tz)!.portion, 2);
  assert.equal(listIngredients(db).find((i) => i.id === rice)!.carbsPer100g, 31);
  assert.equal(pendingFoodCount(db), 0);
});

test("a new recipe is divided into portions, and changes keep what was not named", (t) => {
  const { db, rice, beans, chili, call, accept, recipe, log } = setup(t);
  const logged = log();
  const p = call("propose_recipe", { name: "Pan soep", servings: 4, amounts_for: "whole_recipe", source: "https://example.com/soep", items: [{ ingredient_id: beans, grams: 400, estimated: false }, { product: "Bouillonpoeder", carbs_per_100g: 20, from_label: true, grams: 20, estimated: false }] });
  accept(p.proposalId);
  const soup = recipe("Pan soep");
  assert.deepEqual(soup.items.map((i) => [i.ingredient, i.grams]), [["Testbonen", 100], ["Bouillonpoeder", 5]]);
  assert.deepEqual([soup.carbs, soup.recipe!.servings, soup.recipe!.source, soup.recipe!.estimated], [16, 4, "https://example.com/soep", undefined]);
  // The same pan in eight portions, with more rice.
  accept(call("propose_recipe", { recipe_id: chili, servings: 8, amounts_for: "whole_recipe", adjust: [{ ingredient: "Testrijst", grams: 1200, estimated: false }] }).proposalId);
  const changed = recipe("Testchili");
  assert.deepEqual(changed.items.map((i) => [i.ingredientId, i.grams]), [[rice, 150], [beans, 50]]);
  assert.deepEqual([changed.recipe!.servings, changed.recipe!.preparation], [8, "Roeren"]);
  assert.equal(getEntry(db, logged, tz)!.carbsTotal, 112.5);
});

test("a healthier variant becomes a second recipe and is compared with the original", (t) => {
  const { chili, call, accept, recipe } = setup(t);
  const nevo = call("search_food", { query: "bloemkool gekookt" }).nevo[0];
  assert.ok(nevo.per100g.fibreG > 0);
  const p = call("propose_recipe", { variant_of: chili, name: "Testchili met bloemkool", amounts_for: "portion", adjust: [{ ingredient: "Testrijst", grams: 80 }], add: [{ nevo_code: nevo.nevoCode, grams: 150 }], reason: "Minder koolhydraten, meer groente" });
  assert.equal(p.preview.action, "variant");
  assert.equal(p.preview.variantOf, "Testchili");
  assert.equal(p.preview.carbsWasG, 75);
  assert.equal(p.preview.nutrition.partial, true, "rice and beans have no NEVO data");
  accept(p.proposalId);
  assert.equal(recipe("Testchili").carbs, 75);
  const v = recipe("Testchili met bloemkool");
  assert.deepEqual([v.items.length, v.recipe!.servings, v.recipe!.estimated], [3, 4, true]);
  refused(() => call("propose_recipe", { variant_of: chili, name: "Testchili", amounts_for: "portion", adjust: [{ ingredient: "Testrijst", grams: 80 }] }), /already exists/);
  refused(() => call("propose_recipe", { variant_of: chili, name: "Zonder verschil" }), /variant needs/);
});

test("a product can be added and corrected", (t) => {
  const { db, rice, call, accept, recipe } = setup(t);
  accept(call("propose_product", { name: "Proteinereep test", carbs_per_100g: 22, from_label: true, portion_g: 55, portion_label: "1 reep" }).proposalId);
  assert.equal(listIngredients(db).find((i) => i.name === "Proteinereep test")!.carbsPerPortion, 12.1);
  const p = call("propose_product", { ingredient_id: rice, carbs_per_100g: 28, from_label: true });
  assert.equal(foodProposals(db, tz, now)[0]!.preview!.usedInMeals, 1);
  accept(p.proposalId);
  assert.equal(recipe("Testchili").carbs, 71);
});

test("treatment, unclear input and moves of an insulin line are refused", (t) => {
  const { db, rice, chili, call, log } = setup(t);
  const at = "2026-12-08T18:30", items = [{ ingredient_id: rice, grams: 100 }];
  refused(() => call("propose_meal", { occurred_at: at, recipe_id: chili, note: "bolus 6 EH" }), /insulin/);
  refused(() => call("propose_meal", { occurred_at: "2026-12-08", recipe_id: chili }), /date and a time/);
  refused(() => call("propose_meal", { occurred_at: "2026-12-10T18:30", recipe_id: chili }), /future/);
  refused(() => call("propose_meal", { occurred_at: at, name: "x", items, portion: 2 }), /complete list/);
  refused(() => call("propose_meal", { occurred_at: at, name: "x", items: [{ ingredient_id: 999999, grams: 5 }] }), /no longer exists/);
  refused(() => call("propose_meal", { occurred_at: at, name: "x", items: [{ grams: 5 }] }), /exactly one/);
  refused(() => call("propose_meal", { occurred_at: at, name: "x", items, insulin_units: 4 }), /unknown argument/);
  refused(() => call("propose_recipe", { name: "x", servings: 2, items }), /amounts_for/);
  refused(() => call("propose_recipe", { name: "x", servings: 2, items, amounts_for: "portion", source: "http://example.com" }), /https/);
  refused(() => call("propose_recipe", { recipe_id: chili, name: "Testchili" }), /nothing would change/);
  const type = Number(db.prepare("SELECT id FROM insulin_type WHERE use_kind='bolus' LIMIT 1").get()!.id);
  db.prepare("UPDATE log_entry SET insulin_type_id=?, insulin_name='x', insulin_use='bolus', insulin_units=4 WHERE id=?").run(type, log());
  const ref = call("list_logged_meals").meals[0].ref;
  refused(() => call("propose_meal", { entry: ref, occurred_at: "2026-12-08T17:00" }), /insulin, exercise/);
  assert.equal(pendingFoodCount(db), 0);
});

test("proposals follow the export and the deletion of a period", (t) => {
  const { db, chili, call } = setup(t);
  call("propose_meal", { occurred_at: "2026-12-08T18:30", recipe_id: chili });
  call("propose_product", { name: "Blijft", carbs_per_100g: 1, from_label: true });
  assert.match(JSON.stringify(exportData(db, tz, null, now)), /food_proposal/);
  deleteRange(db, tz, "/tmp", { from: "2026-12-08", to: "2026-12-09" }, now);
  assert.equal(pendingFoodCount(db), 1);
});

test("the whole NEVO table can be searched, opened and browsed", (t) => {
  const { call } = setup(t), nevo = (args = {}) => call("search_nevo", args);
  assert.equal(nevo().groups.reduce((n: number, g: { foods: number }) => n + g.foods, 0), 2328);
  assert.match(nevo().source, /RIVM/);
  const [rice] = nevo({ nevo_codes: [658] }).foods;
  assert.deepEqual([rice.nevoCode, rice.unit, rice.per100.carbsG], [658, "g", 32.2]);
  assert.equal(typeof rice.per100.potassiumMg, "number");
  const all = nevo({ nevo_codes: [658], all_nutrients: true }).foods[0].per100;
  assert.equal(all["CHO (g)"], 32.2);
  assert.ok(Object.keys(all).length > Object.keys(rice.per100).length);
  assert.equal(nevo({ nevo_codes: [3129] }).foods[0].unit, "ml");
  const fibre = nevo({ group: "Groente", sort_by: "fibreG", max_carbs_per_100g: 5, limit: 25 }).foods;
  assert.equal(fibre.length, 25);
  assert.ok(fibre.every((f: any, i: number) => f.group === "Groente" && f.per100.carbsG <= 5 && (i === 0 || f.per100.fibreG <= fibre[i - 1].per100.fibreG)));
  const low = nevo({ query: "brood", sort_by: "sodiumMg", ascending: true }).foods;
  assert.ok(low.length > 1 && low[0].per100.sodiumMg <= low.at(-1).per100.sodiumMg);
  refused(() => nevo({ nevo_codes: [999999] }), /unknown nevo_code/);
  refused(() => nevo({ group: "Bestaat niet" }), /unknown group/);
  refused(() => nevo({ query: "brood", all_nutrients: true }), /only goes with/);
});

test("NEVO decides unless there is a label, and an own product can start to follow it", (t) => {
  const { db, call, accept } = setup(t), at = "2026-12-08T12:00";
  const [food] = call("search_nevo", { nevo_codes: [658] }).foods, name = food.name as string;
  const meal = (item: object) => call("propose_meal", { occurred_at: at, name: "Lunch", items: [{ grams: 100, ...item }] });
  refused(() => meal({ product: "Rijst", carbs_per_100g: 25 }), /from_label/);
  refused(() => meal({ product: name }), /nevo_code 658/);
  refused(() => call("propose_product", { name, portion_g: 100 }), /nevo_code 658/);
  refused(() => call("propose_product", { name: "Rijst", carbs_per_100g: 25 }), /from_label/);
  refused(() => call("propose_product", { name: "Rijst", nevo_code: 658, carbs_per_100g: 25 }), /leave carbs_per_100g/);
  refused(() => call("propose_product", { name: "Drank", nevo_code: 3129 }), /per 100 ml/);

  const id = createIngredient(db, { name, carbsPer100g: 25 }, now), recipe = saveMeal(db, null, { name: "Rijstbak", items: [{ ingredientId: id, grams: 100 }] }, now);
  const own = () => call("search_food", { query: name }).ownProducts.find((x: any) => x.ingredientId === id);
  assert.equal(own().nevoDiffers.nevoCode, 658);
  assert.ok(call("search_nevo", { check_own: true, cursor: id - 1 }).notFollowing.some((x: any) => x.ingredientId === id && x.nevoDiffers.carbsPer100g === 32.2));
  const p = meal({ ingredient_id: id });
  assert.deepEqual([p.preview.nevoDiffers[0].carbsPer100g, p.preview.nevoDiffers[0].nevoCarbsPer100g], [25, 32.2]);
  const entry = accept(p.proposalId).id!;

  const link = call("propose_product", { ingredient_id: id, nevo_code: 658 });
  assert.equal(listIngredients(db).find((i) => i.id === id)!.carbsPer100g, 25);
  accept(link.proposalId);
  const after = listIngredients(db).find((i) => i.id === id)!;
  assert.deepEqual([after.carbsPer100g, after.nevo!.food.code, after.nevo!.carbsEdited, after.usedInMeals], [32.2, 658, false, 1]);
  assert.equal(listMeals(db).find((m) => m.id === recipe)!.carbs, 32.2);
  assert.equal(getEntry(db, entry, tz)!.carbsTotal, 25);
  assert.equal(own().followsNevoCode, 658);
  refused(() => call("propose_product", { ingredient_id: id, nevo_code: 658 }), /nothing would change/);

  const same = createIngredient(db, { name: "Mijn rijst", carbsPer100g: 32.2 }, now);
  accept(call("propose_product", { ingredient_id: same, nevo_code: 658 }).proposalId);
  assert.equal(listIngredients(db).find((i) => i.id === same)!.nevo!.food.code, 658);
  accept(call("propose_product", { name: "Verse rijst", nevo_code: 658 }).proposalId);
  assert.equal(listIngredients(db).find((i) => i.name === "Verse rijst")!.nevo!.food.code, 658);
});
