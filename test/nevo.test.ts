import { test } from "node:test";
import assert from "node:assert/strict";
import { backup, DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MIGRATIONS, openDb } from "../src/db.ts";
import { NEVO, nevoFood, loadNevo, readNevo, searchNevo } from "../src/nevo.ts";
import { createNevoIngredient, listIngredients, listMeals, saveMeal, updateIngredient, deleteIngredient, deleteMeal, seedReference } from "../src/reference.ts";
import { getEntry, saveEntry } from "../src/logbook.ts";
import { exportData } from "../src/privacy.ts";
import { parseCsv } from "../src/lib/csv.ts";

const tz = "Europe/Amsterdam";
const adoption = (code: number) => ({ code, name: `Test ${code}`, unit: "g", confirmed: true, version: NEVO.version });

test("NEVO release: validate file, units, traces and nullable fields, preserving existing CSV defaults", () => {
  assert.deepEqual(parseCsv('a|"b|c"|1,2', "|")[0]!.fields, ["a", "b|c", "1,2"]);
  assert.deepEqual(parseCsv('a,"b,c",d')[0]!.fields, ["a", "b,c", "d"]);
  assert.throws(() => readNevo(Buffer.from("different release")), /NEVO/);
  const rows = readNevo();
  assert.equal(rows.length, 2328);
  assert.equal(new Set(rows.map((f) => f.code)).size, rows.length);
  assert.equal(rows.filter((f) => f.unit === "ml").length, 53);
  assert.equal(rows.filter((f) => f.per100.fibre === null).length, 7);
  assert.equal(rows.filter((f) => f.per100.polyols === null).length, 50);
  assert.equal(rows.filter((f) => f.per100.sugars === null).length, 1);
  assert.equal(rows.filter((f) => f.per100.carbs === 0).length, 290);
  assert.equal(rows.filter((f) => f.traces.includes("CHO")).length, 2);
  assert.equal(rows.find((f) => f.code === 2532)!.per100.carbs, 61);
  assert.equal(rows.find((f) => f.code === 2532)!.per100.polyols, 53);
});

test("NEVO search: at least 22 of 23 pilot choices in the top five, all eight clear candidates", () => {
  const db = openDb(":memory:");
  try {
    const clear: Record<string, number> = {
      "Havermout (droog)": 213, Banaan: 151, "Witte rijst (gekookt)": 658, Olijfolie: 601,
      "Kwark mager": 305, Aardbeien: 148, Honing: 443, "Pastinaak (gekookt)": 3128,
    };
    const check: Record<string, number> = {
      "Melk halfvol": 286, "Blauwe bessen": 152, Volkorenbrood: 246, "Kaas (48+)": 513, Appel: 875,
      "Pasta (gekookt)": 659, Rundergehakt: 1405, Ui: 63, Wortel: 71, Kipfilet: 1392, Broccoli: 920,
      Pindakaas: 455, Ei: 84, "Stamppot boerenkool": 1483, Prei: 562,
    };
    const missing = (pairs: Record<string, number>) => Object.entries(pairs)
      .filter(([q, code]) => !searchNevo(db, q).foods.slice(0, 5).some((food) => food.code === code));
    assert.deepEqual(missing(clear), []);
    const misses = missing(check);
    assert.ok(misses.length <= 1, JSON.stringify(misses));
    assert.equal(searchNevo(db, " 658 ").foods[0]?.per100.carbs, 32.2);
    assert.equal(searchNevo(db, "rijst witte rauw").foods[0]?.code, 5);
    assert.equal(searchNevo(db, "gekookte witte rijst").foods[0]?.code, 658);
    assert.equal(searchNevo(db, "melk halfvol").foods[0]?.code, 286);
    assert.equal(searchNevo(db, "kwark mager").foods[0]?.code, 305);
    assert.equal(searchNevo(db, "bosbessen").foods[0]?.code, 155);
    assert.equal(searchNevo(db, "ei").foods.length, 20);
    assert.equal(searchNevo(db, "").foods.length, 0);
    assert.equal(searchNevo(db, "a".repeat(121)).foods.length, 0);
    assert.equal(searchNevo(db, "rundvlees <5 g vet rauw gem").foods[0]?.code, 1663);
    assert.equal(searchNevo(db, "rundvlees >5 g vet rauw gem").foods[0]?.code, 1664);
  } finally { db.close(); }
});

test("NEVO indexing is idempotent and adoption is atomic, explicit, gram-only and authoritative", () => {
  const db = openDb(":memory:");
  try {
    seedReference(db);
    const before = exportData(db, tz, null, 1);
    loadNevo(db);
    loadNevo(db);
    assert.equal(db.prepare("SELECT count(*) n FROM temp.nevo_food").get()!.n, 2328);
    assert.deepEqual(exportData(db, tz, null, 1), before);
    for (const bad of [{ confirmed: false }, { unit: "ml" }, { version: "other" }, { code: 3129 }, { code: -1 }, { name: "Banaan" }, { portionG: 0 }]) {
      assert.throws(() => createNevoIngredient(db, { ...adoption(658), ...bad }));
    }
    assert.deepEqual(exportData(db, tz, null, 1), before);
    const id = createNevoIngredient(db, { ...adoption(658), carbsPer100g: 1, portionG: "180,0" });
    const copy = listIngredients(db).find((row) => row.id === id)!;
    assert.equal(copy.carbsPer100g, 32.2);
    assert.equal(copy.carbsPerPortion, 57.96);
    assert.equal(copy.nevo!.food.code, 658);
    assert.throws(() => createNevoIngredient(db, adoption(658)), /naam/);
    deleteIngredient(db, id);
    assert.equal(exportData(db, tz, null).tables.ingredient_source!.length, 0);
  } finally { db.close(); }
});

test("NEVO porties, immutable source snapshot, edits, export, backup and restore without catalogue", async () => {
  const db = openDb(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "gp-nevo-"));
  try {
    const byCode = (code: number) => createNevoIngredient(db, adoption(code), 123);
    const recipe = (name: string, rows: [number, number][]) =>
      saveMeal(db, null, { name, items: rows.map(([code, grams]) => ({ ingredientId: byCode(code), grams })) });
    recipe("Ontbijt", [[213, 50], [286, 200], [151, 120], [152, 50]]);
    recipe("Kwark", [[305, 150], [148, 100], [443, 10]]);
    const mealId = recipe("Rijst", [[658, 180], [1392, 120], [920, 200], [601, 10]]);
    assert.deepEqual(Object.fromEntries(listMeals(db).map((m) => [m.name, m.carbs])), { Ontbijt: 68.5, Kwark: 18.8, Rijst: 59.6 });
    const entry = { date: "2026-12-12", time: "12:00", mealId, portion: 0.5, carbsExtra: 5 };
    const id = saveEntry(db, null, entry, tz);
    const saved = getEntry(db, id, tz)!;
    assert.equal(saved.carbsTotal, 34.8);
    assert.equal(saved.mealItems![0]!.nevo!.food.per100.carbs, 32.2);
    const rice = listIngredients(db).find((x) => x.nevo?.food.code === 658)!;
    updateIngredient(db, rice.id, { ...rice, carbsPer100g: 28 });
    assert.equal(listMeals(db).find((m) => m.id === mealId)!.items[0]!.nevo!.carbsEdited, true);
    saveEntry(db, id, { ...entry, note: "note only" }, tz);
    assert.deepEqual(getEntry(db, id, tz)!.mealItems, saved.mealItems);
    deleteMeal(db, mealId);
    deleteIngredient(db, rice.id);
    assert.deepEqual(getEntry(db, id, tz)!.mealItems, saved.mealItems);
    const data = exportData(db, tz, { from: "2026-12-12", to: "2026-12-13" });
    assert.equal(data.tables.ingredient_source!.length, 0, "deleted meal keeps its saved snapshot, no unrelated sources");
    assert.equal(exportData(db, tz, null).tables.ingredient_source!.length, 10);
    assert.ok(JSON.stringify(data.tables.log_entry).includes("Rijst"));
    assert.ok(!("nevo_food" in data.tables));
    assert.equal(data.nevo.attribution, NEVO.attribution);
    const path = join(dir, "restored.db");
    await backup(db, path);
    const restored = openDb(path);
    try {
      assert.deepEqual(getEntry(restored, id, tz)!.mealItems, saved.mealItems);
      assert.equal(restored.prepare("SELECT 1 FROM sqlite_master WHERE name='nevo_food'").get(), undefined);
      assert.equal(nevoFood(restored, 658)!.per100.carbs, 32.2);
    } finally { restored.close(); }
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("upgrading a pre-NEVO database preserves existing meals, edited ingredients and saved snapshots", () => {
  const dir = mkdtempSync(join(tmpdir(), "gp-upgrade-"));
  const file = join(dir, "previous.db");
  try {
    const old = new DatabaseSync(file);
    try {
      old.exec("PRAGMA foreign_keys=OFF; CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
      const previous = MIGRATIONS.findIndex((sql) => sql.includes("CREATE TABLE ingredient_source"));
      assert.ok(previous > 0);
      MIGRATIONS.slice(0, previous).forEach((sql, i) => {
        old.exec(sql);
        old.prepare("INSERT INTO schema_migration VALUES (?, 1)").run(i + 1);
      });
      seedReference(old);
      old.exec("UPDATE ingredient SET carbs_per_100g=17 WHERE name='Banaan'");
      old.exec("INSERT INTO log_entry (occurred_utc, time_zone, meal_id, meal_name, carbs_meal_g, meal_items_json, created_at, updated_at) VALUES (10, 'Europe/Amsterdam', 1, 'Eerder', 17, '[{\"ingredient\":\"Banaan\",\"unit\":\"g\",\"amount\":100,\"carbsPer100\":17,\"carbs\":17}]', 1, 1)");
    } finally { old.close(); }
    const before = new DatabaseSync(file, { readOnly: true });
    const data = (db: DatabaseSync) => ["ingredient", "meal", "meal_item", "log_entry"].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all());
    const rows = data(before);
    // The new favorite flag defaults to off. Compare every preexisting field as before.
    for (const meal of rows[1]!) meal.favorite = 0;
    // No brand, barcode or merge is made up for existing products.
    for (const food of rows[0]!) { food.brand = null; food.barcode = null; food.merged_into = null; }
    // No implicit merges or timestamp changes during a schema upgrade.
    for (const entry of rows[3]!) { entry.merged_libre_utc = null; entry.nutrition_purpose = null; }
    before.close();
    const upgraded = openDb(file);
    try {
      assert.equal(seedReference(upgraded).seeded, false);
      loadNevo(upgraded);
      assert.deepEqual(data(upgraded), rows);
      assert.equal(upgraded.prepare("SELECT COUNT(*) n FROM ingredient_source").get()!.n, 0);
    } finally { upgraded.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
