import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { mealCatalogue } from "../src/nevo.ts";
import { createAssistedMeal, listMeals } from "../src/reference.ts";

const client = (name: string) => import(`../public/js/${name}.js`);
const { plateRegions, cellArea, detectPlate, estimateGrams } = await client("food-plate");
const { catalogue, parseMeal, mergePlate } = await client("food-text");
const ranked = (code: number, score = 0.30, runner = 0) => [{ code, score }, { code: runner, score: 0.28 }];
const background = () => Array.from({ length: 21 }, () => ranked(0));
const areas = Array(16).fill(0.04);

test("Plate coordinates stay inside the photo and overlapping crops count each patch only once", () => {
  for (const [w, h] of [[960, 720], [720, 960], [400, 400]]) {
    const views = plateRegions(w, h);
    assert.equal(views.length, 21);
    assert.deepEqual(views[0], [0, 0, w, h]);
    for (const [x, y, width, height] of views.slice(1)) {
      assert.ok(x >= 0 && y >= 0 && x + width <= w! + 0.001 && y + height <= h! + 0.001);
    }
  }
  const rgba = new Uint8ClampedArray(224 * 224 * 4).fill(255);
  assert.equal(cellArea(rgba, 5), 0);
  for (let i = 0; i < rgba.length; i += 4) rgba[i] = 45;
  assert.equal(cellArea(rgba, 5), 1 / 16);
  const sum = areas.reduce((total, _, i) => total + cellArea(rgba, i), 0);
  assert.ok(Math.abs(sum - Math.PI / 4) < 0.01);
});

test("Distinct regions yield ingredients, not separate rows for each crop or preparation", () => {
  const r = background();
  for (const i of [1, 2, 17]) r[i] = ranked(658);
  for (const i of [3, 4, 18]) r[i] = ranked(920);
  for (const i of [9, 10, 19]) r[i] = ranked(1392);
  r[13] = ranked(1633, 0.297, 1392);
  r[16] = ranked(60, 0.281);
  const { items, choices } = detectPlate(r, areas);
  assert.deepEqual(items.map((i: { code: number }) => i.code), [658, 920, 1392]);
  assert.equal(items[2].area, 0.12);
  assert.deepEqual(choices.find((v: { code: number }) => v.code === 60), { code: 60, cell: 15, area: 0.04 });
  assert.equal(detectPlate(background(), areas).items.length, 0);
  assert.equal(detectPlate(r, Array(16).fill(0)).items.length, 0);
  r[0] = ranked(5432, 0.32);
  assert.deepEqual(detectPlate(r, areas).items.map((i: { code: number }) => i.code), [5432]);
});

test("A larger visible area or plate increases the estimate and explicit portions win", () => {
  const db = openDb(":memory:");
  try {
    const index = catalogue(mealCatalogue(db).foods);
    const byCode = new Map<number, unknown>(index.map((food: { code: number }) => [food.code, food]));
    const rice = byCode.get(658);
    assert.equal(estimateGrams(rice, Math.PI / 16, 26), 180);
    assert.equal(estimateGrams(rice, Math.PI / 32, 26), 90);
    assert.ok(estimateGrams(rice, Math.PI / 16, 22) < 180);
    assert.equal(estimateGrams(rice, 0, 26), null);
    assert.equal(estimateGrams(rice, 0.1, 100), null);
    const detected = [658, 920, 1633].map((code, cell) => ({ code, area: Math.PI / 16, cell }));
    const rows = parseMeal("120 g rijst, broccoli, 80 g kipfilet, 10 g olijfolie", index);
    mergePlate(rows, detected, byCode, 26);
    assert.deepEqual(rows.map((r: { grams: number }) => r.grams), [120, 100, 80, 10]);
    assert.equal(rows[1].estimated, true);
    assert.equal(rows[1].measure, undefined);
    // The same photo detections can be reused with a new plate size and description.
    const updated = parseMeal("150 g rijst", index);
    mergePlate(updated, detected, byCode, 22);
    assert.deepEqual(updated.map((r: { grams: number }) => r.grams), [150, 70, 95]);
    assert.equal(rows[1].grams, 100);
    const volumes = parseMeal("250 ml rijst", index);
    mergePlate(volumes, detected, byCode, 26);
    assert.equal(volumes[0].grams, undefined);
    const fruit: { grams: number; measure: number }[] = [];
    mergePlate(fruit, [{ code: 151, area: 0.4 }], byCode, 26);
    assert.equal(fruit[0]!.grams, 130);
    assert.ok(fruit[0]!.measure >= 0);
  } finally { db.close(); }
});

test("Multi-product photo drafts require confirmation and save only the reviewed weights", () => {
  const db = openDb(":memory:");
  try {
    const { foods, version } = mealCatalogue(db);
    const byCode = new Map(foods.map((food) => [food.code, food]));
    const rows: { grams: number; food: { code: number } }[] = [];
    mergePlate(rows, [658, 920, 1633].map((code, cell) => ({ code, cell, area: 0.15 })), byCode, 26);
    assert.equal(rows.length, 3);
    assert.ok(rows.every((r) => r.grams > 0));
    rows[0]!.grams = 110;
    const request = { name: "Testbord", version, items: rows.map((r) => ({ code: r.food.code, grams: r.grams })) };
    assert.throws(() => createAssistedMeal(db, request));
    assert.equal(listMeals(db).length, 0);
    createAssistedMeal(db, { ...request, confirmed: true });
    const [meal] = listMeals(db);
    assert.equal(meal!.items.length, 3);
    assert.equal(meal!.items[0]!.grams, 110);
    assert.equal(meal!.carbs, Math.round(rows.reduce((total, row) =>
      total + byCode.get(row.food.code)!.per100.carbs * row.grams / 100, 0) * 10) / 10);
  } finally { db.close(); }
});
