/**
 * Regression tests for GP-031 (inventory, export, delete preview) and GP-030 (nutrition snapshots),
 * review 2026-12-17. The preview must describe every copy without changing anything. Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { importFile } from "../src/importers/index.ts";
import { getEntry, saveEntry } from "../src/logbook.ts";
import { createIngredient, saveMeal, updateIngredient } from "../src/reference.ts";
import { deletePreview, exportData, inventory, parseRange } from "../src/privacy.ts";
import { isDate } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const TZ = "Europe/Amsterdam";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-privacy-"));
  const db = openDb(join(dir, "t.db"));
  const rows: Row[] = [];
  for (const day of ["10", "11", "12"]) {
    for (let h = 8; h < 12; h++) rows.push({ ts: `${day}-12-2026 ${String(h).padStart(2, "0")}:00`, type: 0, historic: "6,5" });
  }
  rows.push({ ts: "11-12-2026 12:30", type: 5, carbs: "45" });
  const csv = join(dir, "libre.csv");
  writeFileSync(csv, libreCsv(rows));
  importFile(db, csv, { rawDir: join(dir, "raw"), timeZone: TZ });
  db.prepare("INSERT INTO oauth_client (client_id, client_name, redirect_uris, created_at) VALUES ('c1', 'test', '[]', 0)").run();
  saveEntry(db, null, { date: "2026-12-11", time: "09:00", glucose: 7.2, note: "testnotitie" }, TZ);
  return { db, dir, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test("GP-031 inventory lists every store, raw files and outside copies", () => {
  const { db, dir, done } = setup();
  try {
    const inv = inventory(db, join(dir, "raw"));
    const g = inv.tables.find((t) => t.table === "glucose_reading")!;
    assert.equal(g.rows, 12);
    assert.ok(g.firstUtc! < g.lastUtc!);
    assert.equal(inv.tables.find((t) => t.table === "oauth_client")!.inExport, false);
    assert.equal(inv.rawFiles.count, 1);
    assert.ok(inv.rawFiles.bytes > 0);
    assert.ok(inv.outsideCopies.some((s) => s.startsWith("Back-ups")));
    assert.match(inv.reimportPolicy, /onthoudt Glidepath de periode/);
  } finally {
    done();
  }
});

test("GP-031 delete preview counts the period and changes nothing (T83)", () => {
  const { db, done } = setup();
  try {
    const before = (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const p = deletePreview(db, TZ, { from: "2026-12-11", to: "2026-12-12" });
    const after = (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    assert.equal(after, before);
    assert.equal(p.changesNothing, true);
    assert.equal(p.rows.find((r) => r.table === "glucose_reading")!.rows, 4);
    assert.equal(p.rows.find((r) => r.table === "log_entry")!.rows, 1);
    assert.equal(p.sourceRecords, 5, "4 sensor values and the Libre food row");
    assert.equal(p.importJobs.length, 1);
    assert.equal(p.importJobs[0]!.alsoOutsideRange, true, "the CSV also holds 10 and 12 December");
    assert.ok(!p.importJobs[0]!.rawFile.includes("/"), "only the file name, not the server path");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM glucose_reading").get() as { n: number }).n, 12);
  } finally {
    done();
  }
});

test("GP-031 export is readable JSON without access secrets and honours a period", () => {
  const { db, done } = setup();
  try {
    const all = exportData(db, TZ, null);
    assert.equal(all.format, "glidepath-export");
    assert.equal(all.tables.glucose_reading!.length, 12);
    assert.ok(!("oauth_client" in all.tables) && !("oauth_token" in all.tables));
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(all)));
    const day = exportData(db, TZ, { from: "2026-12-11", to: "2026-12-12" });
    assert.equal(day.tables.glucose_reading!.length, 4);
    assert.equal(day.tables.source_record!.length, 5);
    assert.equal(day.tables.log_entry!.length, 1);
    assert.ok(day.tables.ingredient, "reference data stays with a period export");
    assert.throws(() => parseRange("2026-12-12", "2026-12-11", isDate), RangeError);
    assert.equal(parseRange(null, null, isDate), null);
  } finally {
    done();
  }
});

// GP-030 first step: composition and sport phase stay as logged (T81, T82).
test("GP-030 meal composition and sport phase stay historically the same", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-nutrition-"));
  const db = openDb(join(dir, "t.db"));
  try {
    const drink = createIngredient(db, { name: "Sportdrank test", carbsPer100g: 6 });
    const bar = createIngredient(db, { name: "Reep test", carbsPer100g: null });
    const meal = saveMeal(db, null, { name: "Voor de rit", items: [{ ingredientId: drink, grams: 250 }, { ingredientId: bar, grams: 40 }] });
    const id = saveEntry(db, null, { date: "2026-12-11", time: "09:00", mealId: meal, sportPhase: "before" }, TZ);
    const e1 = getEntry(db, id, TZ)!;
    assert.equal(e1.sportPhase, "before");
    assert.equal(e1.carbsComplete, false, "the bar has no carbs value, so 15 g is a lower bound");
    assert.deepEqual(e1.mealItems, [
      { ingredient: "Sportdrank test", amount: 250, unit: "g", carbsPer100: 6, carbs: 15 },
      { ingredient: "Reep test", amount: 40, unit: "g", carbsPer100: null, carbs: null },
    ]);
    // Catalogue changes after the fact: composition and recipe.
    updateIngredient(db, drink, { name: "Sportdrank test", carbsPer100g: 8 });
    saveMeal(db, meal, { name: "Voor de rit", items: [{ ingredientId: drink, grams: 500 }] });
    saveEntry(db, id, { date: "2026-12-11", time: "09:00", mealId: meal, sportPhase: "during", note: "aangepast" }, TZ);
    const e2 = getEntry(db, id, TZ)!;
    assert.deepEqual(e2.mealItems, e1.mealItems);
    assert.equal(e2.carbsMeal, 15);
    assert.equal(e2.sportPhase, "during");
    assert.throws(() => saveEntry(db, null, { date: "2026-12-11", time: "10:00", note: "x", sportPhase: "warmup" }, TZ), /sportPhase/);
    const plain = saveEntry(db, null, { date: "2026-12-11", time: "11:00", note: "geen fase" }, TZ);
    assert.equal(getEntry(db, plain, TZ)!.sportPhase, null, "unknown stays null");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GP-048: an extract follows only referenced recipes, photos and settings require opt in", () => {
  const { db, done } = setup();
  try {
    const meal = (name: string) => {
      const ingredientId = createIngredient(db, { name, carbsPer100g: 5 });
      const id = saveMeal(db, null, { name, items: [{ ingredientId, grams: 100 }] });
      db.prepare("INSERT INTO recipe_details(meal_id,servings,yield_g,photo) VALUES(?,1,100,?)").run(id, "image-"+name);
      return id;
    };
    meal("Unrelated");
    const mealId = meal("Relevant");
    const range = { from: "2026-12-11", to: "2026-12-12" };
    assert.deepEqual(exportData(db, TZ, range).tables.meal, []);
    saveEntry(db, null, { date: range.from, time: "16:00", mealId }, TZ);
    const plain = exportData(db, TZ, range);
    assert.equal(plain.tables.ingredient!.length, 1);
    assert.equal(plain.tables.recipe_details!.length, 1);
    assert.doesNotMatch(JSON.stringify(plain), /image-|Unrelated|app_setting/);
    const extra = exportData(db, TZ, range, 1, "nl", { photos: true, settings: true });
    assert.match(JSON.stringify(extra), /image-Relevant/);
    assert.doesNotMatch(JSON.stringify(extra), /Unrelated/);
    assert.ok(extra.tables.app_setting);
    assert.match(JSON.stringify(exportData(db, TZ, null)), /image-Unrelated/);
  } finally { done(); }
});
