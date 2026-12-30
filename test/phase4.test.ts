import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { importFile } from "../src/importers/index.ts";
import { libreCsv } from "./helpers.ts";
import { NEVO, readNevo, searchNevo } from "../src/nevo.ts";
import { measuresFor, PORTIE, readPortions } from "../src/portions.ts";
import { createIngredient, createNevoIngredient, listIngredients, listMeals, saveMeal, updateIngredient } from "../src/reference.ts";
import { saveEntry } from "../src/logbook.ts";
import { MIN } from "../src/analytics/compute.ts";
import { matchIntake, sportNutrition } from "../src/analytics/nutrition.ts";
import { buildSport } from "../src/analytics/sport.ts";
import { getSettings } from "../src/settings.ts";

const tz = "Europe/Amsterdam";
const date = "2026-12-10";
const rice = { code: 658, name: "Rijst", unit: "g", confirmed: true, version: NEVO.version };
const spoon = { index: 1, count: 1.5, release: PORTIE.version };

function fixture(t: TestContext, times = ["2026-12-10T12:00:00+01:00"], end?: string) {
  const dir = mkdtempSync(join(tmpdir(), "gp-nutrition-"));
  const db = openDb(":memory:");
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const opts = { rawDir: join(dir, "raw"), timeZone: tz, fileName: "test" };
  const workouts = times.map((start, i) => ({
    workout_key: String(i + 1).repeat(24), sport: "Running", activity_id: 1, start, duration_s: 3600, distance: 5,
    ...(end ? { end } : {}),
  }));
  assert.equal(importSuuntoData(db, { workouts }, opts).rowsRejected, 0);
  const analyze = (from = date, to = "2026-12-11", includeLibre = true) => {
    const ctx = { db, tz, settings: { ...getSettings(db), includeLibreCarbsInsulin: includeLibre } };
    return sportNutrition(ctx, buildSport(ctx, from, to).workouts);
  };
  return { db, analyze, dir, opts };
}

test("Portie-online release matches NEVO, excludes ml and uses edible banana weights", () => {
  assert.throws(() => readPortions(Buffer.from("{}")), /Portie-online/);
  const foods = readNevo();
  const lists = foods.map((f) => measuresFor(f.code, NEVO.version));
  assert.equal(lists.filter((ms) => ms.length).length, 1876);
  assert.equal(lists.flat().length, 6231);
  assert.ok(lists.flat().every((m) => m.grams > 0 && m.grams <= 2000));
  assert.ok(foods.filter((f) => f.unit === "ml").every((f) => !measuresFor(f.code, NEVO.version).length));
  assert.deepEqual(measuresFor(658, "old"), []);
  assert.deepEqual(measuresFor(151, NEVO.version).map((m) => m.grams).sort(), [100, 130, 165]);
  assert.equal(measuresFor(246, NEVO.version).find((m) => m.label === "snee")?.grams, 35);
});

test("Decimal counts, source checks, gram overrides and preserved meal weights", (t) => {
  const { db } = fixture(t);
  const search = searchNevo(db, "658");
  assert.equal(search.foods[0]!.measures![1]!.grams, 60);
  assert.equal(search.portie.version, PORTIE.version);
  for (const change of [{ count: 1 }, { count: -1 }, { count: "1.5" }, { index: 8 }, { release: "old" }]) {
    assert.throws(() => createNevoIngredient(db, { ...rice, measure: { ...spoon, ...change }, portionG: 90 }));
  }
  const ingredientId = createNevoIngredient(db, { ...rice, measure: spoon, portionG: 90 });
  const ingredient = listIngredients(db).find((i) => i.id === ingredientId)!;
  assert.equal(ingredient.nevo!.food.savedMeasure!.count, 1.5);
  assert.equal(ingredient.portionG, 90);
  assert.equal(ingredient.carbsPerPortion, 28.98);
  const meal = { name: "Rijst", items: [{ ingredientId, grams: 180, measure: { ...spoon, count: 3 } }] };
  const id = saveMeal(db, null, meal);
  assert.throws(() => saveMeal(db, id, { ...meal, items: [{ ingredientId, grams: 180, measure: spoon }] }));
  updateIngredient(db, ingredientId, { ...ingredient, portionG: 150 });
  assert.equal(listMeals(db)[0]!.items[0]!.grams, 180);
  assert.equal(listMeals(db)[0]!.carbs, 58);
  saveMeal(db, id, { ...meal, items: [{ ingredientId, grams: 100 }] });
  assert.equal(listMeals(db)[0]!.carbs, 32.2);
});

test("Half-open windows, compatible manual choice and deterministic overlap", () => {
  const a = { id: 1, startUtc: 0, endUtc: 60 * MIN };
  const b = { id: 2, startUtc: 90 * MIN, endUtc: 120 * MIN };
  const hit = (minutes: number) => matchIntake([a], minutes * MIN, null);
  assert.equal(hit(-121), undefined);
  assert.equal(hit(-120)?.phase, "before");
  assert.equal(hit(0)?.phase, "during");
  assert.equal(hit(60)?.phase, "after");
  assert.equal(hit(180), undefined);
  assert.equal(matchIntake([b, a], 75 * MIN, null)?.w.id, a.id);
  assert.equal(matchIntake([b, a], 80 * MIN, null)?.w.id, b.id);
  assert.equal(matchIntake([b, a], 95 * MIN, null)?.w.id, b.id);
  assert.equal(matchIntake([b, a], 95 * MIN, "after")?.w.id, a.id);
  assert.equal(matchIntake([a], 30 * MIN, "after"), undefined);
});

test("Nutrition uses the frozen recipe, one portion multiplier and elapsed time including pauses", (t) => {
  const { db, analyze } = fixture(t, undefined, "2026-12-10T13:30:00+01:00");
  const ingredientId = createNevoIngredient(db, rice);
  const mealId = saveMeal(db, null, { name: "Rijst", items: [{ ingredientId, grams: 180 }] });
  saveEntry(db, null, { date, time: "10:00", mealId, sportPhase: "before" }, tz);
  saveEntry(db, null, { date, time: "13:15", mealId, portion: 0.5, carbsExtra: 5 }, tz);
  updateIngredient(db, ingredientId, { ...listIngredients(db)[0], carbsPer100g: 20 });
  saveEntry(db, null, { date, time: "13:30", mealId }, tz);
  saveEntry(db, null, { date, time: "14:00", carbsExtra: 3, sportPhase: "before" }, tz);
  const result = analyze();
  assert.equal(result.conflicts, 1);
  const w = result.training[0]!;
  assert.equal(w.total.count, 3);
  assert.deepEqual(w.before.protein, { value: 5.8, partial: false });
  assert.equal(w.entries[0]!.marked, true);
  assert.deepEqual(w.during.carbs, { value: 34, partial: false });
  assert.deepEqual(w.during.kcal, { value: 131.4, partial: true });
  assert.deepEqual(w.during.protein, { value: 2.9, partial: true });
  assert.equal(w.carbsPerHour, 22.7);
  assert.equal(w.after.carbs.value, 36);
  assert.equal(w.after.protein.value, null);
});

test("An absent or unknown intake is not zero and incomplete KH never yields an hourly rate", (t) => {
  const { db, analyze } = fixture(t);
  const session = () => analyze().training[0]!;
  assert.equal(session().total.count, 0);
  assert.equal(session().carbsPerHour, null);
  const ingredientId = createIngredient(db, { name: "Onbekend" });
  const mealId = saveMeal(db, null, { name: "Maaltijd", items: [{ ingredientId, grams: 80 }] });
  saveEntry(db, null, { date, time: "12:02", mealId }, tz);
  assert.deepEqual(session().during.carbs, { value: null, partial: true });
  saveEntry(db, null, { date, time: "12:20", carbsExtra: 12 }, tz);
  assert.deepEqual(session().during.carbs, { value: 12, partial: true });
  assert.equal(session().carbsPerHour, null);
  assert.equal(analyze().bySport[0]!.withRate, 0);
});

test("Cross-midnight assignment is independent of the selected period and medians count sessions once", (t) => {
  const { db, analyze } = fixture(t, ["2026-12-09T23:30:00+01:00", "2026-12-10T01:00:00+01:00"]);
  saveEntry(db, null, { date, time: "00:20", carbsExtra: 20 }, tz);
  saveEntry(db, null, { date, time: "00:50", carbsExtra: 8 }, tz);
  saveEntry(db, null, { date, time: "01:00", carbsExtra: 30 }, tz);
  const result = analyze("2026-12-09");
  assert.equal(result.training.reduce((n, w) => n + w.total.count, 0), 3);
  assert.deepEqual(result.bySport[0], { label: "Hardlopen", count: 2, logged: 2, withRate: 2, medianRate: 25 });
  const selected = analyze().training[0]!;
  assert.equal(selected.before.carbs.value, 8);
  assert.equal(selected.during.carbs.value, 30);
  assert.deepEqual(result.training.find((w) => w.id === selected.id), selected);
});

test("Libre inclusion setting, unverified values and linked log replacements", (t) => {
  const { db, dir, opts, analyze } = fixture(t);
  const path = join(dir, "libre.csv");
  writeFileSync(path, libreCsv([
    { ts: "10-12-2026 12:10", type: 5, carbs: "30" },
    { ts: "10-12-2026 12:15", type: 3, carbs: "12" },
  ]));
  importFile(db, path, opts);
  assert.equal(analyze().unverified, 1);
  assert.equal(analyze().training[0]!.carbsPerHour, 30);
  assert.equal(analyze(date, "2026-12-11", false).training[0]!.total.count, 0);
  const libreRecordId = db.prepare("SELECT id FROM source_record WHERE source_type = 'libreview_csv' ORDER BY id LIMIT 1").get()!.id;
  saveEntry(db, null, { date, time: "12:10", libreRecordId, carbsExtra: 26 }, tz);
  const w = analyze().training[0]!;
  assert.equal(w.total.count, 1);
  assert.equal(w.carbsPerHour, 26);
  assert.equal(analyze(date, "2026-12-11", false).training[0]!.carbsPerHour, 26);
});
