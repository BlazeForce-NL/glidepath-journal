/** Quality engine, corrections in bulk, history and undo (docs/nutrition-quality.md). Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { localStartUtc } from "../src/analytics/time.ts";
import { openDb } from "../src/db.ts";
import { decideFoodProposal } from "../src/food-proposal.ts";
import { nl } from "../src/i18n/nl.ts";
import { getEntry, mealRevisions, saveEntry } from "../src/logbook.ts";
import { addToBatch, auditTick, auditNotice, batchFromFindings, decideItems, discardBatch, getBatch, listBatches, openBatch, runAudit, undoItems } from "../src/nutrition-batch.ts";
import { audit, dismissed, mealQuality, namedVolume, productQuality, qualityOverview, RULES, setDismissed, type Finding } from "../src/nutrition-quality.ts";
import { matchNevo, preparationOf } from "../src/nevo-match.ts";
import { facts, parseLabel } from "../src/nutrients.ts";
import { createIngredient, createNevoIngredient, listIngredients, listMeals, saveIngredient, saveMeal, seedReference } from "../src/reference.ts";
import { NEVO } from "../src/nevo.ts";
import { deleteRange, exportData } from "../src/privacy.ts";

const tz = "Europe/Amsterdam", now = localStartUtc("2026-12-08", tz, 12 * 60), DAY = 86_400_000;
const label = (values: object, more: object = {}) => ({ basis: "100g", source: "package", ...values, ...more });

function setup(t: TestContext, seed = false) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  if (seed) seedReference(db, now - 30 * DAY);
  const product = (name: string, carbsPer100g: number | null, o: Record<string, unknown> = {}, at = now - 10 * DAY) => saveIngredient(db, null, { name, carbsPer100g, ...o }, at);
  const check = () => audit(db, tz, "nl", now);
  const of = (rule: string, list = check()): Finding[] => list.filter((f) => f.rule === rule);
  const own = (id: number) => listIngredients(db).find((i) => i.id === id)!;
  const log = (o: Record<string, unknown>, at = now - 2 * DAY) => saveEntry(db, null, { date: "2026-12-06", time: "18:30", ...o }, tz, at);
  return { db, product, check, of, own, log };
}

test("NEVO suggestions use the name and the preparation, and stay modest when they are not sure", (t) => {
  const { db } = setup(t);
  const rice = matchNevo(db, { name: "Witte rijst (gekookt)", carbsPer100g: 28 });
  assert.deepEqual([rice.candidates[0]!.name, rice.candidates[0]!.per100.carbs, rice.confidence, rice.ambiguous], ["Rijst witte gekookt", 32.2, "high", null]);
  assert.equal(matchNevo(db, { name: "Witte rijst rauw", carbsPer100g: 78 }).candidates[0]!.name, "Rijst witte rauw");
  // Without a preparation the raw and the cooked value are both possible.
  const open = matchNevo(db, { name: "Quinoa", carbsPer100g: null });
  assert.equal(open.ambiguous, "preparation");
  assert.notEqual(open.confidence, "high");
  assert.ok(open.candidates.length >= 2);
  for (const [name, expected] of [["Bananen", "Banaan"], ["Magere kwark", "Kwark magere"], ["Kikkererwten gekookt", "Erwten kikker- gekookt"]] as const)
    assert.equal(matchNevo(db, { name, carbsPer100g: null }).candidates[0]?.name, expected, name);
  // A packaged product has a label of its own.
  assert.deepEqual(matchNevo(db, { name: "Pindakaas", brand: "Testmerk", carbsPer100g: 12 }).candidates, []);
  assert.deepEqual(["Aardappel gebakken", "Broccoli gestoomd", "Frites gefrituurd", "Zilvervliesrijst droog", "Banaan"].map(preparationOf), ["baked", "steamed", "fried", "dry", null]);
});

test("a nutritional value keeps its source, and a missing one is never zero", (t) => {
  const { own, product, of } = setup(t);
  const id = product("Testreep", null, { brand: "Testmerk", label: label({ kj: 1046, carbs: 50, protein: 10 }, { basis: "serving", basisGrams: 50, reference: "https://example.org/reep" }) });
  const f = facts(own(id));
  assert.equal(own(id).carbsPer100g, 100);
  assert.deepEqual([f.carbs?.value, f.carbs?.source, f.protein?.value, f.kcal?.value, f.protein?.printed], [100, "package", 20, 500, { value: 10, basis: "serving", grams: 50 }]);
  assert.equal(f.fat, undefined);
  assert.deepEqual(productQuality(own(id)).missing, ["sugars", "fat", "saturatedFat", "fibre", "salt"]);
  assert.match(of("missing_nutrients")[0]!.reason, /onbekend, niet als nul/);
  for (const [raw, words] of [
    [label({ kcal: 1500 }), /kJ/], [label({ carbs: 20 }, { basis: "100ml" }), /weight in grams of 100 ml/], [label({ kcal: 100, kj: 100 }), /do not belong together/],
    [label({ carbs: 60 }, { basis: "serving", basisGrams: 30 }), /more than 100 g/], [label({}), /at least one/], [label({ carbs: -1 }), /from 0/], [label({ carbs: 1 }, { source: "nevo" }), /source must/],
  ] as const) assert.throws(() => parseLabel(raw), words);
});

test("wrong units, portions, preparations and impossible values are found with a reason", (t) => {
  const { product, of } = setup(t);
  product("Testkoek", 60, { brand: "Testmerk", label: label({ kcal: 840, protein: 1, fat: 1, fibre: 0, carbs: 48 }) });
  const kj = of("kj_as_kcal")[0]!;
  assert.deepEqual([kj.severity, kj.recommended, kj.confidence], ["error", "200.8 kcal", "high"]);
  product("Vreemde koek", 20, { brand: "Testmerk", label: label({ carbs: 20, sugars: 40, fat: 5, protein: 5 }) });
  assert.match(of("impossible_values")[0]!.current!, /sugars 40 g > carbs 20 g/);
  // Fibre and sweeteners explain a difference; a gap beyond that does not.
  product("Zoete drop", 80, { brand: "Testmerk", label: label({ kcal: 230, carbs: 80, sugars: 1, protein: 0, fat: 0 }) });
  product("Lichte koek", 60, { brand: "Testmerk", label: label({ kcal: 100, carbs: 60, sugars: 60, protein: 5, fat: 10 }) });
  assert.deepEqual(of("energy_mismatch").map((f) => f.entity.name), ["Lichte koek"]);
  product("Zoete aardappel (gekookt)", 19.7);
  const raw = of("raw_cooked")[0]!;
  assert.deepEqual([raw.entity.name, raw.recommended], ["Zoete aardappel (gekookt)", "12.3 g"]);
  product("Banaan", 26, { portionG: 130, portionLabel: "1 stuk" });
  assert.equal(of("per_serving")[0]!.recommended, "20 g");
  product("Jam", 60, { portionG: 300, portionLabel: "1 eetlepel" });
  assert.equal(of("portion_weight").length, 1);
});

test("a checked label stays next to NEVO, a packaged product on an average is reported", (t) => {
  const { db, product, of, own, check } = setup(t);
  const id = product("Pindakaas", 20, { label: label({ carbs: 20 }) });
  assert.equal(of("source_difference")[0]!.proposal, null);
  assert.equal(check().some((f) => f.entity.id === id && f.proposal), false);
  createNevoIngredient(db, { confirmed: true, unit: "g", version: NEVO.version, code: matchNevo(db, { name: "Banaan", carbsPer100g: null }).candidates[0]!.code, name: "Testmerk banaan" }, now);
  const linked = listIngredients(db).find((i) => i.name === "Testmerk banaan")!;
  saveIngredient(db, linked.id, { ...linked, brand: "Testmerk" }, now);
  assert.equal(of("branded_generic")[0]!.entity.name, "Testmerk banaan");
  db.prepare("UPDATE ingredient_source SET version = '2023/8.0'").run();
  const old = of("nevo_outdated")[0]!;
  assert.match(old.reason, /2023\/8\.0/);
  assert.deepEqual((old.proposal!.payload as { nevo: number }).nevo, own(linked.id).nevo!.food.code);
});

test("duplicates: same product yes, other brand, preparation or value no; merging keeps names, recipes and history", (t) => {
  const { db, product, of, own, log } = setup(t);
  const a = product("Magere kwark", 4), b = product("Kwark mager", 4);
  product("Kwark mager merk", 4, { brand: "Testmerk" }); product("Aardappel rauw", 17); product("Aardappel gekookt", 17); product("Kwark volle", 4);
  const recipe = saveMeal(db, null, { name: "Bakje", items: [{ ingredientId: a, grams: 100 }] }, now - 9 * DAY);
  saveMeal(db, null, { name: "Kom", items: [{ ingredientId: b, grams: 200 }] }, now - 9 * DAY);
  saveMeal(db, null, { name: "Kom 2", items: [{ ingredientId: b, grams: 210 }] }, now - 9 * DAY);
  const meal = log({ mealId: recipe });
  const found = [...of("duplicate_exact"), ...of("duplicate_possible")];
  assert.deepEqual(found.map((f) => [f.entity.name, (f.proposal!.payload as { mergeInto: number }).mergeInto]), [["Magere kwark", b]]);
  const { batchId } = batchFromFindings(db, tz, "Dubbel", found, "owner", now), [item] = getBatch(db, tz, batchId, now).list;
  decideItems(db, tz, batchId, [item!.id], true, now + 1);
  assert.deepEqual(own(b).aliases, ["Magere kwark"]);
  assert.equal(own(a), undefined);
  assert.equal(listMeals(db).find((m) => m.id === recipe)!.items[0]!.ingredient, "Kwark mager");
  assert.equal(getEntry(db, meal, tz)!.mealItems![0]!.ingredient, "Magere kwark");
  assert.equal(undoItems(db, batchId, null, now + 2).done, 1);
  assert.equal(listMeals(db).find((m) => m.id === recipe)!.items[0]!.ingredientId, a);
  assert.equal(own(b).aliases, undefined);
});

test("regression: a 400 ml bowl of bean soup is never a portion of more than 1.6 kg", (t) => {
  const { db, product, of, log } = setup(t);
  assert.deepEqual(["kom 400 ml", "0,4 liter soep", "4 dl", "zonder maat"].map(namedVolume), [400, 400, 400, null]);
  const beans = product("Bruine bonen (gekookt)", 15), broth = product("Bouillon", 0.5), bacon = product("Spek", 0);
  const items = [{ ingredientId: beans, grams: 800 }, { ingredientId: broth, grams: 750 }, { ingredientId: bacon, grams: 100 }];
  const pan = saveMeal(db, null, { name: "Zelfgemaakte bruine bonensoep", items, recipe: { servings: 1, yieldMl: 1600 } }, now - 9 * DAY);
  const insulinTypeId = Number(db.prepare("INSERT INTO insulin_type (name, use_kind, origin, created_at, updated_at) VALUES ('Test', 'bolus', 'user', 1, 1)").run().lastInsertRowid);
  db.prepare("INSERT INTO insulin_choice (type_id) VALUES (?)").run(insulinTypeId);
  const meal = log({ mealId: pan, portion: 1, note: "Kom van 400 ml" });
  // An injection on the same line must come out exactly as it went in.
  db.prepare("UPDATE log_entry SET insulin_units = 4, insulin_type_id = ?, insulin_name = 'Test', insulin_use = 'bolus' WHERE id = ?").run(insulinTypeId, meal);
  assert.equal(getEntry(db, meal, tz)!.carbsTotal, 123.8);
  const wrong = of("meal_weight")[0]!;
  assert.deepEqual([wrong.severity, wrong.confidence, wrong.current], ["error", "high", "1650 g"]);
  assert.equal((wrong.proposal!.payload as { portion: number }).portion, 0.25);
  // The recipe itself holds a whole pan as one portion.
  assert.equal(of("recipe_portion_weight")[0]!.severity, "error");
  const { batchId } = batchFromFindings(db, tz, "Soep", [wrong], "owner", now);
  assert.equal(decideItems(db, tz, batchId, getBatch(db, tz, batchId, now).list.map((i) => i.id), true, now + 1).done, 1);
  const e = getEntry(db, meal, tz)!;
  assert.deepEqual([e.portion, e.carbsTotal, e.insulinUnits, e.note], [0.25, 31, 4, "Kom van 400 ml"]);
  assert.ok(e.mealItems!.reduce((s, i) => s + i.amount * e.portion!, 0) < 600);
  // The meal as first logged stays readable, with who and when.
  const [first] = mealRevisions(db, meal);
  assert.deepEqual([first!.revision, first!.before.carbs, first!.before.portion, first!.source, first!.author], [1, 123.8, 1, "proposal", "owner"]);
  assert.doesNotMatch(String(db.prepare("SELECT before_json AS b FROM meal_revision").get()!.b), /insulin/i);
  assert.equal(of("meal_weight").length, 0);
  assert.equal(undoItems(db, batchId, null, now + 2).done, 1);
  assert.deepEqual([getEntry(db, meal, tz)!.carbsTotal, getEntry(db, meal, tz)!.insulinUnits, mealRevisions(db, meal).length], [123.8, 4, 2]);

  // With a number of portions the amounts are divided over them.
  const four = saveMeal(db, null, { name: "Bonensoep 400 ml", items, recipe: { servings: 4 } }, now - 9 * DAY);
  const fix = of("recipe_portion_weight").find((f) => f.entity.id === four)!;
  assert.deepEqual([fix.confidence, fix.recommended], ["high", "413 g"]);
  assert.equal((fix.proposal!.payload as { items: { grams: number }[] }).items[0]!.grams, 200);
});

test("recipes: named ingredients, low carb names and what the meals show; suggestions only", (t) => {
  const { db, product, of } = setup(t);
  const bread = product("Volkorenbrood", 40), cheese = product("Kaas", 0), cucumber = product("Komkommer", 1.3);
  saveMeal(db, null, { name: "Broodje rookworst zonder ui", items: [{ ingredientId: bread, grams: 60 }], recipe: { servings: 1, preparation: "Besmeer met honing." } }, now - 9 * DAY);
  assert.deepEqual(of("recipe_ingredient_missing").map((f) => [f.current, f.confidence, f.proposal]), [["rookworst", "medium", null], ["honing", "low", null]]);
  const lunch = saveMeal(db, null, { name: "Koolhydraatarme lunch", items: [{ ingredientId: bread, grams: 100 }, { ingredientId: cheese, grams: 30 }] }, now - 9 * DAY);
  assert.match(of("recipe_low_carb")[0]!.current!, /Volkorenbrood 40 g/);
  for (const [i, date] of ["2026-12-04", "2026-12-05", "2026-12-06"].entries()) {
    const id = saveEntry(db, null, { date, time: "12:30", mealId: lunch, portion: 1 }, tz, now - (4 - i) * DAY);
    const e = getEntry(db, id, tz)!, items = [{ ...e.mealItems![0]!, amount: 60, carbs: 24 }, e.mealItems![1]!, { ingredient: "Komkommer", amount: 50, unit: "g" as const, carbsPer100: 1.3, carbs: 0.65 }];
    saveEntry(db, id, { date, time: "12:30", portion: 1, mealId: lunch }, tz, now - (4 - i) * DAY, { name: e.mealName!, items });
  }
  const f = of("recipe_differs_from_meals")[0]!;
  assert.deepEqual((f.proposal!.payload as { items: { ingredientId: number; grams: number }[] }).items.map((i) => [i.ingredientId, i.grams]), [[bread, 60], [cheese, 30], [cucumber, 50]]);
  assert.equal(listMeals(db).find((m) => m.id === lunch)!.items[0]!.grams, 100);
});

test("a corrected product changes logged meals only through an accepted proposal", (t) => {
  const { db, product, of, log } = setup(t);
  const rice = product("Testrijst", 28), recipe = saveMeal(db, null, { name: "Rijst", items: [{ ingredientId: rice, grams: 200 }] }, now - 9 * DAY);
  const meal = log({ mealId: recipe, portion: 1.5, extraCarbs: null });
  assert.equal(of("meal_outdated_value").length, 0);
  saveIngredient(db, rice, { name: "Testrijst", label: label({ carbs: 32.2 }) }, now - DAY);
  assert.equal(getEntry(db, meal, tz)!.carbsTotal, 84);
  const f = of("meal_outdated_value")[0]!;
  assert.deepEqual([f.current, f.recommended, f.confidence], ["84 g", "96.6 g", "high"]);
  const { batchId } = batchFromFindings(db, tz, "Rijst", [f], "owner", now);
  decideItems(db, tz, batchId, [getBatch(db, tz, batchId, now).list[0]!.id], true, now);
  assert.equal(getEntry(db, meal, tz)!.carbsTotal, 96.6);
  assert.equal(of("meal_outdated_value").length, 0);
  const q = mealQuality(db, getEntry(db, meal, tz)!);
  assert.deepEqual([q.level, q.verifiedCarbsPercent, q.revisions, q.correctedAt, q.carbsComplete], ["verified", 100, 1, now, true]);
  assert.ok(q.missingNutrients.includes("fat"));
});

test("a batch applies item by item: stale ones fail, the rest goes on, and a second time changes nothing", (t) => {
  const { db, product, of, own } = setup(t);
  const a = product("Banaan", 23), b = product("Aardbeien", 7), c = product("Avocado", 4.5);
  const { batchId, added } = batchFromFindings(db, tz, "NEVO", of("nevo_suggestion"), "mcp:test", now);
  assert.equal(added.length, 3);
  assert.equal(own(a).carbsPer100g, 23);
  // One open proposal per product, also over batches.
  const extra = addToBatch(db, tz, openBatch(db, "Nog een", "mcp:test", now), [{ proposal: { kind: "product", targetId: a, occurredUtc: null, payload: { portionG: 100 }, reason: null }, confidence: null, findingKey: null }], "mcp:test", now);
  assert.deepEqual([extra.added.length, extra.skipped[0]!.reason], [0, "already in an open batch"]);
  saveIngredient(db, b, { name: "Aardbeien", carbsPer100g: 6 }, now + 1);
  const view = getBatch(db, tz, batchId, now + 1), item = (id: number) => view.list.find((i) => i.targetId === id)!;
  assert.deepEqual([item(a).status, item(b).status, item(b).title], ["pending", "outdated", "Aardbeien"]);
  const first = decideItems(db, tz, batchId, [item(a).id, item(b).id, 9999], true, now + 2);
  assert.deepEqual([first.done, first.failed, first.list.map((r) => r.result)], [1, 2, ["applied", "failed", "failed"]]);
  assert.deepEqual([own(a).carbsPer100g, own(b).carbsPer100g, own(c).carbsPer100g], [20, 6, 4.5]);
  assert.deepEqual(decideItems(db, tz, batchId, [item(a).id], true, now + 3).list, [{ id: item(a).id, result: "skipped" }]);
  assert.match(getBatch(db, tz, batchId, now).list.find((i) => i.targetId === b)!.error!, /changed since/);
  // Saying no to one is remembered; dropping the batch is not a no.
  decideItems(db, tz, batchId, [item(c).id], false, now + 3);
  assert.equal(dismissed(db).size, 1);
  assert.equal(discardBatch(db, tz, batchId, now + 4).done, 1);
  assert.equal(dismissed(db).size, 1);
  // Undo gives back the exact product, unless it was edited after the correction.
  assert.equal(undoItems(db, batchId, null, now + 5).done, 1);
  assert.deepEqual([own(a).carbsPer100g, own(a).nevo], [23, undefined]);
  assert.equal(undoItems(db, batchId, null, now + 6).done, 0);
  assert.equal(listBatches(db)[0]!.undone + listBatches(db)[1]!.undone, 1);
});

test("undo refuses when the product was edited after the correction", (t) => {
  const { db, product, of, own } = setup(t);
  const a = product("Banaan", 23), { batchId, added } = batchFromFindings(db, tz, "NEVO", of("nevo_suggestion"), "owner", now);
  decideItems(db, tz, batchId, added, true, now + 1);
  saveIngredient(db, a, { name: "Banaan", carbsPer100g: 21 }, now + 2);
  assert.match(undoItems(db, batchId, null, now + 3).list[0]!.error!, /changed again/);
  assert.equal(own(a).carbsPer100g, 21);
});

test("the scheduled check groups what is new, never applies it and does not repeat itself", (t) => {
  const { db, product, own } = setup(t);
  const a = product("Banaan", 26);
  assert.equal(auditTick(db, tz, "nl", false, now), null);
  const first = auditTick(db, tz, "nl", true, now)!;
  assert.deepEqual([first.scope, first.newFindings, own(a).carbsPer100g], ["full", 1, 26]);
  assert.deepEqual(auditNotice(db), { newFindings: 1, batchId: first.batchId });
  assert.equal(auditTick(db, tz, "nl", true, now + 3_600_000), null);
  const item = getBatch(db, tz, first.batchId!, now).list[0]!;
  decideItems(db, tz, first.batchId!, [item.id], false, now + 1);
  // Nothing changed: no new run. A changed product is new evidence, and only that is checked.
  assert.equal(auditTick(db, tz, "nl", true, now + DAY + 1), null);
  saveIngredient(db, a, { name: "Banaan", carbsPer100g: 30 }, now + DAY);
  const next = auditTick(db, tz, "nl", true, now + DAY + 2)!;
  assert.deepEqual([next.scope, next.checked, next.newFindings], ["changed", 1, 1]);
  const again = runAudit(db, tz, "nl", "schedule", "full", now + 2 * DAY)!;
  assert.deepEqual([again.newFindings, again.batchId], [0, null]);
});

test("every rule has a text, and a dismissed finding can be brought back", (t) => {
  const { db, check, product } = setup(t);
  for (const r of RULES) assert.ok(Object.keys(nl).some((k) => k === `quality.${r}` || k.startsWith(`quality.${r}.`)), r);
  product("Banaan", null);
  const f = check()[0]!;
  assert.doesNotMatch(f.reason, /^quality\.|\{/);
  setDismissed(db, f.key, true, now);
  assert.ok(dismissed(db).has(f.key));
  setDismissed(db, f.key, false, now);
  assert.ok(!dismissed(db).has(f.key));
});

test("the standard list: no false alarms, all texts complete, and totals that add up", (t) => {
  const { db, check } = setup(t, true);
  const all = check();
  assert.ok(all.every((f) => !/\{|^quality\./.test(f.reason)), all.find((f) => /\{|^quality\./.test(f.reason))?.reason);
  assert.equal(new Set(all.map((f) => f.key)).size, all.length);
  assert.equal(all.filter((f) => f.severity === "error").length, 1);
  const o = qualityOverview(db, all);
  assert.equal(o.products, listIngredients(db).length);
  assert.equal(o.verified, 0);
  assert.ok(o.score! < 60);
});

test("history leaves with a deleted period, and the export names the source of every value", (t) => {
  const { db, product, log } = setup(t);
  const p = product("Testrijst", 28, { label: label({ carbs: 28, protein: 3 }) }), recipe = saveMeal(db, null, { name: "Rijst", items: [{ ingredientId: p, grams: 200 }] }, now - 9 * DAY);
  const id = log({ mealId: recipe });
  saveEntry(db, id, { date: "2026-12-06", time: "18:30", mealId: recipe, portion: 2 }, tz, now);
  const range = { from: "2026-12-06", to: "2026-12-07" }, x = exportData(db, tz, range);
  assert.equal(x.tables.meal_revision!.length, 1);
  assert.deepEqual((x.tables.ingredient_nutrient as { source: string }[]).map((r) => r.source), ["package", "package"]);
  deleteRange(db, tz, "/nonexistent", range, now);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meal_revision").get()!.n, 0);
});
