import { selectTypes } from "../src/insulin.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { importFile } from "../src/importers/index.ts";
import { DEFAULT_SETTINGS, getSettings, updateSettings, SettingsError, type Settings } from "../src/settings.ts";
import { computeDose } from "../src/dose.ts";
import { glucoseStats, percentile, dayPart, analyseEvents, MIN } from "../src/analytics/compute.ts";
import { classifyLibre, loadEvents, loadLibreEvents, type RawEvent } from "../src/analytics/events.ts";
import { buildDashboard, resolvePeriod } from "../src/analytics/dashboard.ts";
import { seedReference, listMeals, deleteIngredient, listIngredients, RefDataError } from "../src/reference.ts";
import { changeMealLink, getEntry, mealLinks, saveEntry, suggestMeal } from "../src/logbook.ts";
import { libreCsv, type Row } from "./helpers.ts";
import { createLogRemoval, logVersion } from "../src/moment-removal.ts";

const TZ = "Europe/Amsterdam";
const S: Settings = structuredClone(DEFAULT_SETTINGS);

function tmpDb(): { db: Db; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-log-"));
  return { db: openDb(join(dir, "t.db")), dir };
}

// ---------- settings ----------

test("settings: defaults, validation and persistence", () => {
  const { db, dir } = tmpDb();
  try {
    assert.equal(getSettings(db).high, 10);
    assert.equal(getSettings(db).dose.enabled, false);
    assert.throws(() => updateSettings(db, { low: 11 }), SettingsError);
    assert.throws(() => updateSettings(db, { fastingFrom: "08:00", fastingTo: "07:00" }), SettingsError);
    assert.throws(() => updateSettings(db, { bogus: 1 }), SettingsError);
    const bad = { ...S.dose, ratios: [{ from: "06:00", carbRatio: 10, correction: 2 }] };
    assert.throws(() => updateSettings(db, { dose: bad }), /00:00/);
    const order = { ...S.dose, ratios: [{ from: "00:00", carbRatio: 10, correction: 2 }, { from: "00:00", carbRatio: 8, correction: 2 }] };
    assert.throws(() => updateSettings(db, { dose: order }), /increasing/);
    updateSettings(db, { high: 9.5, bigRise: 3 });
    assert.equal(getSettings(db).high, 9.5);
    assert.equal(getSettings(db).bigRise, 3);
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- dose helper ----------

function doseSettings(): Settings {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.dose = {
    enabled: true, targetGlucose: 6, roundTo: 0.5, maxDose: 8, negativeCorrection: false,
    ratios: [{ from: "00:00", carbRatio: 10, correction: 2 }, { from: "11:00", carbRatio: 12, correction: 2.5 }],
  };
  return s;
}

test("dose: off by default and never a number below the low threshold", () => {
  const base = { minuteOfDay: 480, carbs: 40, enteredGlucose: 8, sensorGlucose: null, sensorLowest: null, recentBolus: [] };
  assert.equal(computeDose(DEFAULT_SETTINGS, base).status, "off");
  const r = computeDose(doseSettings(), { ...base, enteredGlucose: 3.5 });
  assert.equal(r.status, "below_low");
  assert.ok(!("units" in r));
  // A falling sensor trace counts too, even when the latest value or the average is above the threshold.
  assert.equal(computeDose(doseSettings(), { ...base, enteredGlucose: null, sensorGlucose: 4.2, sensorLowest: 3.6 }).status, "below_low");
  // A low threshold set below the hard floor does not lower the guard.
  const lowSet = doseSettings();
  lowSet.low = 3.0;
  assert.equal(computeDose(lowSet, { ...base, enteredGlucose: 3.5 }).status, "below_low");
  // Without any glucose value: no number.
  assert.equal(computeDose(doseSettings(), { ...base, enteredGlucose: null }).status, "needs_glucose");
});

test("dose: carbs / ratio + correction, rounded, time-of-day ratio", () => {
  const r = computeDose(doseSettings(), { minuteOfDay: 480, carbs: 45, enteredGlucose: 9, sensorGlucose: null, sensorLowest: null, recentBolus: [], carbsComplete: true });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  // 45/10 = 4.5, (9-6)/2 = 1.5 -> 6.0
  assert.equal(r.units, 6);
  assert.equal(r.carbRatio, 10);
  const lunch = computeDose(doseSettings(), { minuteOfDay: 12 * 60, carbs: 30, enteredGlucose: 5, sensorGlucose: null, sensorLowest: null, recentBolus: [], carbsComplete: true });
  assert.ok(lunch.status === "ok");
  // 30/12 = 2.5, negative correction ignored -> 2.5
  if (lunch.status === "ok") { assert.equal(lunch.units, 2.5); assert.equal(lunch.correctionPart, 0); }
});

test("dose: warns about recent insulin and sensor values, never subtracts; above max gives no number", () => {
  const r = computeDose(doseSettings(), { minuteOfDay: 480, carbs: 50, enteredGlucose: null, sensorGlucose: 10, sensorLowest: 9.6, recentBolus: [{ minutesAgo: 60, units: 3 }], carbsComplete: true });
  assert.ok(r.status === "ok");
  if (r.status !== "ok") return;
  assert.equal(r.units, 7); // 5 + 2
  assert.equal(r.glucoseSource, "sensor");
  assert.equal(r.warnings.length, 2);
  // 90/10 + 2 = 11 > max 8: blocked, no units field at all (GP-001).
  const over = computeDose(doseSettings(), { minuteOfDay: 480, carbs: 90, enteredGlucose: 10, sensorGlucose: null, sensorLowest: null, recentBolus: [], carbsComplete: true });
  assert.equal(over.status, "blocked");
  assert.ok(!("units" in over));
  const missing = structuredClone(doseSettings());
  missing.dose.targetGlucose = null;
  assert.equal(computeDose(missing, { minuteOfDay: 480, carbs: 10, enteredGlucose: 7, sensorGlucose: null, sensorLowest: null, recentBolus: [] }).status, "missing_settings");
});

// ---------- analytics ----------

test("stats match the Excel formulas", () => {
  const v = [3.5, 5, 7, 9, 11, 15];
  const g = glucoseStats(v, S);
  assert.equal(g.n, 6);
  assert.ok(Math.abs(g.mean! - 8.4166667) < 1e-6);
  assert.ok(Math.abs(g.inRange! - 3 / 6) < 1e-9);
  assert.ok(Math.abs(g.low + g.veryLow - 1 / 6) < 1e-9);
  assert.ok(Math.abs(g.gmiMmolMol! - (12.71 + 4.70587 * g.mean!)) < 1e-9);
  assert.equal(percentile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(percentile([1, 2, 3, 4], 0.25), 1.75); // PERCENTILE.INC
  assert.equal(glucoseStats([], S).mean, null);
});

test("day parts and Libre classification", () => {
  assert.equal(dayPart(4 * 60 + 59), "snack");
  assert.equal(dayPart(7 * 60), "breakfast");
  assert.equal(dayPart(12 * 60), "lunch");
  assert.equal(dayPart(15 * 60 + 30), "snack");
  assert.equal(dayPart(18 * 60), "dinner");
  assert.equal(classifyLibre("5", "Eiwitreep voor t sporten"), "meal");
  assert.equal(classifyLibre("6", "Oefening: Wandelen"), "exercise");
  assert.equal(classifyLibre("6", "Medicijn vergeten"), "note");
  assert.equal(classifyLibre("6", "Lunch gegeten"), "meal");
  assert.equal(classifyLibre("4", ""), "insulin");
});

test("event reaction: start, peak, after 2 h and overlap", () => {
  const t0 = Date.UTC(2026, 11, 10, 11, 0);
  const rs = [];
  for (let k = -2; k <= 12; k++) rs.push({ t: t0 + k * 15 * MIN, v: k <= 0 ? 6 : k === 4 ? 11 : 8 });
  const ev = (key: string, t: number): RawEvent => ({
    key, source: "log", t, kind: "meal", description: key, carbs: 30, bolus: null, basal: null, otherInsulin: null,
    exerciseMin: null, libreRecordId: null, logEntryId: null, loggedGlucose: null,
  });
  const [a, b] = analyseEvents([ev("a", t0), ev("b", t0 + 60 * MIN)], rs, S, TZ);
  assert.equal(a!.start, 6);
  assert.equal(a!.peak, 11);
  assert.equal(a!.rise, 5);
  // Meal b follows within the overlap time, so a is mixed too (review GP-013).
  assert.equal(a!.overlap, true);
  assert.equal(a!.assessment, "overlap");
  assert.equal(a!.after2h, 8);
  assert.equal(b!.overlap, true);
  assert.equal(b!.assessment, "overlap");
  const [solo] = analyseEvents([ev("solo", t0)], rs, S, TZ);
  assert.equal(solo!.assessment, "big_peak");
});

test("periods: week runs Monday to Sunday, last 14 ends on the anchor", () => {
  const w = resolvePeriod("week", "2026-12-16");
  assert.equal(w.start, "2026-12-14");
  assert.equal(w.end, "2026-12-21");
  const l = resolvePeriod("last14", "2026-12-16");
  assert.equal(l.start, "2026-12-03");
});

// ---------- reference data and logbook ----------

test("reference seed is idempotent and protects used ingredients", () => {
  const { db, dir } = tmpDb();
  try {
    seedReference(db);
    const n = listIngredients(db).length;
    seedReference(db);
    assert.equal(listIngredients(db).length, n);
    assert.ok(n > 300);
    const meals = listMeals(db);
    assert.ok(meals.length >= 10);
    const used = listIngredients(db).find((i) => i.usedInMeals > 0)!;
    assert.throws(() => deleteIngredient(db, used.id), RefDataError);
    const s = { ...getSettings(db), defaultMeals: { ...getSettings(db).defaultMeals, breakfast: "Ontbijt havermout" } };
    const breakfast = suggestMeal(meals, s, "", 7 * 60);
    assert.equal(breakfast?.name, "Ontbijt havermout");
    const named = suggestMeal(meals, s, `vandaag ${meals[0]!.name} gegeten`, 15 * 60 + 30);
    assert.equal(named?.id, meals[0]!.id);
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function syntheticDay(): Row[] {
  const rows: Row[] = [];
  for (let m = 6 * 60; m <= 16 * 60; m += 15) {
    const hh = String(Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    const v = m < 12 * 60 ? 6.5 : m < 13 * 60 ? 9.5 : 7.5;
    rows.push({ ts: `10-12-2026 ${hh}:${mm}`, type: 0, historic: v.toFixed(1).replace(".", ",") });
  }
  rows.push({ ts: "10-12-2026 12:00", type: 5, carbs: "40", note: "Lunch" });
  rows.push({ ts: "10-12-2026 12:00", type: 4, rapid: "4" });
  rows.push({ ts: "10-12-2026 14:00", type: 6, note: "Oefening: Wandelen" });
  return rows;
}

test("logbook entry linked to a Libre moment replaces Libre values, once", () => {
  const { db, dir } = tmpDb();
  try {
    seedReference(db);
    const f = join(dir, "lv.csv");
    writeFileSync(f, libreCsv(syntheticDay()));
    importFile(db, f, { rawDir: join(dir, "raw"), timeZone: TZ });
    const ctx = { db, tz: TZ, settings: getSettings(db, { low: 3.9, high: 10 }) };
    const before = buildDashboard(ctx, "day", "2026-12-10");
    assert.equal(before.totals.carbs, 40);
    assert.equal(before.meals.n, 1);
    assert.equal(before.exercise.n, 1);

    const food = db.prepare("SELECT id FROM source_record WHERE source_type = 'libreview_csv' AND record_kind = 'food'").get() as { id: number };
    saveEntry(db, null, { date: "2026-12-10", time: "12:00", carbsExtra: 55, libreRecordId: food.id, note: "x" }, TZ);
    assert.throws(() => saveEntry(db, null, { date: "2026-12-10", time: "12:00", carbsExtra: 1, libreRecordId: food.id }, TZ), (e: unknown) => e instanceof RefDataError && e.status === 409);
    const after = buildDashboard(ctx, "day", "2026-12-10");
    assert.equal(after.totals.carbs, 55);
    assert.equal(after.meals.n, 1);

    // Insulin on a linked entry replaces the Libre value, whatever its kind.
    const ins = db.prepare("SELECT id FROM source_record WHERE source_type = 'libreview_csv' AND record_kind = 'long_acting_insulin'").get() as { id: number } | undefined;
    const insRow = ins ?? (db.prepare("SELECT id FROM source_record WHERE source_type = 'libreview_csv' AND payload_json LIKE '%\"4\",%'").get() as { id: number });
    const other = (db.prepare("SELECT id FROM insulin_type WHERE use_kind = 'other'").get() as { id: number }).id;
    selectTypes(db,{ids:[other],revision:0});
    const beforeIns = buildDashboard(ctx, "day", "2026-12-10").totals.insulin;
    assert.equal(beforeIns, 4);
    // Date and time are pinned to the Libre moment, even when another day is sent.
    const id = saveEntry(db, null, { date: "2026-12-11", time: "00:05", insulinTypeId: other, insulinUnits: 4, libreRecordId: insRow.id }, TZ);
    const pinned = db.prepare("SELECT occurred_utc AS t FROM log_entry WHERE id = ?").get(id) as { t: number };
    assert.equal(pinned.t, Date.UTC(2026, 11, 10, 11, 0));
    assert.equal(buildDashboard(ctx, "day", "2026-12-10").totals.insulin, 4);

    // With Libre values switched off, nothing is prefilled from default meals.
    const off = { ...ctx, settings: { ...ctx.settings, includeLibreCarbsInsulin: false } };
    assert.equal(buildDashboard(off, "day", "2026-12-10").totals.carbs, 55);
    // The original Libre record is untouched.
    const raw = db.prepare("SELECT payload_json FROM source_record WHERE id = ?").get(food.id) as { payload_json: string };
    assert.match(raw.payload_json, /"40"/);
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const conflict = (e: unknown) => e instanceof RefDataError && e.status === 409;

test("meal link keeps the manual time, estimate and snapshot once, including across range boundaries and edits", () => {
  const { db, dir } = tmpDb();
  try {
    seedReference(db);
    const f = join(dir, "lv.csv");
    writeFileSync(f, libreCsv(syntheticDay()));
    const opt = { rawDir: join(dir, "raw"), timeZone: TZ };
    importFile(db, f, opt);
    const ctx = { db, tz: TZ, settings: getSettings(db) };
    const meal = listMeals(db).find((m) => m.unknownItems === 0 && m.carbs > 0)!;
    const input = { date: "2026-12-10", time: "11:52", mealId: meal.id, portion: 1.5, note: "test", glucose: 6.3 };
    const id = saveEntry(db, null, input, TZ);
    db.prepare("UPDATE log_entry SET meal_items_json = json_set(meal_items_json, '$[0].estimated', json('true')) WHERE id = ?").run(id);
    const entry = () => getEntry(db, id, TZ)!;
    const original = entry();
    const [food] = mealLinks(db, original, TZ);
    assert.equal(food!.note, "Lunch");
    assert.equal(food!.carbs, 40);
    const raw = () => loadLibreEvents(db, TZ);
    const sources = raw();
    const day = () => buildDashboard(ctx, "day", input.date);
    assert.equal(day().meals.n, 2);
    const link = { logEntryId: id, libreRecordId: food!.id, updatedAt: original.updatedAt, action: "merge" };
    changeMealLink(db, link, TZ);
    assert.throws(() => changeMealLink(db, link, TZ), conflict);
    assert.throws(() => saveEntry(db, id, input, TZ), conflict);
    importFile(db, f, opt);
    assert.deepEqual(entry(), { ...original, libreRecordId: food!.id, mergedLibreUtc: food!.t, updatedAt: entry().updatedAt });
    assert.equal(day().meals.n, 1);
    assert.equal(day().totals.carbs, original.carbsTotal);
    assert.equal(day().totals.insulin, 4);
    const meals = (from: number, to: number) => loadEvents(db, TZ, from, to, { includeLibre: true, insulinUse: () => null })
      .filter((e) => e.kind === "meal");
    assert.equal(meals(food!.t, food!.t + MIN).length, 0);
    const [event] = meals(original.occurredUtc, food!.t);
    assert.equal(event!.key, "log:" + id);
    assert.equal(event!.carbsQuality, "estimated");
    assert.equal(event!.carbs, original.carbsTotal);
    const edit = { ...input, libreRecordId: food!.id, note: "edited" };
    saveEntry(db, id, edit, TZ);
    assert.equal(entry().time, input.time);
    assert.deepEqual(entry().mealItems, original.mealItems);
    assert.throws(() => saveEntry(db, id, { ...edit, mealId: null }, TZ), conflict);
    changeMealLink(db, { ...link, action: "unlink", updatedAt: entry().updatedAt }, TZ);
    assert.deepEqual(entry(), { ...original, updatedAt: entry().updatedAt, note: edit.note });
    assert.throws(() => saveEntry(db, id, edit, TZ), conflict);
    assert.equal(day().meals.n, 2);
    assert.deepEqual(raw(), sources);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only explicit, current, same-day pairs with an unclaimed food record and no Libre insulin can merge", () => {
  const { db, dir } = tmpDb();
  try {
    const f = join(dir, "food.csv");
    writeFileSync(f, libreCsv([
      { ts: "09-12-2026 23:59", type: 5 }, { ts: "10-12-2026 00:01", type: 3, carbs: "5" },
      { ts: "10-12-2026 00:02", type: 5, rapid: "1" }, { ts: "10-12-2026 00:03", type: 5, longActing: "2" },
      { ts: "10-12-2026 00:04", type: 6, note: "Lunch" }, { ts: "10-12-2026 00:06", type: 5, note: "Tostie" },
      { ts: "10-12-2026 00:20", type: 5 }, { ts: "10-12-2026 00:21", type: 5 },
    ]));
    importFile(db, f, { rawDir: join(dir, "raw"), timeZone: TZ });
    const input = { date: "2026-12-10", time: "00:05", carbsExtra: 12, note: "Tosti" };
    const id = saveEntry(db, null, input, TZ, 100);
    const entry = getEntry(db, id, TZ)!;
    const options = mealLinks(db, entry, TZ);
    assert.deepEqual(options.map((s) => s.minute), [6, 20]);
    const merge = { logEntryId: id, action: "merge", updatedAt: 100, libreRecordId: options[0]!.id };
    for (const r of loadLibreEvents(db, TZ).filter((r) => !options.some((s) => s.id === r.id))) {
      assert.throws(() => changeMealLink(db, { ...merge, libreRecordId: r.id }, TZ), conflict);
    }
    const note = saveEntry(db, null, { ...input, carbsExtra: null }, TZ, 100);
    assert.throws(() => changeMealLink(db, { ...merge, logEntryId: note }, TZ), conflict);
    saveEntry(db, id, input, TZ, 101);
    assert.throws(() => changeMealLink(db, merge, TZ), conflict);
    const complement = saveEntry(db, null, { ...input, libreRecordId: merge.libreRecordId }, TZ, 100);
    assert.throws(() => changeMealLink(db, { ...merge, updatedAt: 101 }, TZ), conflict);
    assert.throws(() => changeMealLink(db, { ...merge, logEntryId: complement, action: "unlink" }, TZ), conflict);
    assert.equal(getEntry(db, complement, TZ)!.time, "00:06");
    assert.equal(getEntry(db, id, TZ)!.libreRecordId, null);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("logbook undo is short-lived, preserves the historical meal and cannot replace a reused id", () => {
  const { db, dir } = tmpDb();
  try {
    seedReference(db);
    const undo = createLogRemoval(db);
    const meal = listMeals(db).find(m => m.carbs > 0)!;
    const input = { date:"2026-12-10", time:"07:15", mealId:meal.id, portion:1.5, note:"Breakfast" };
    const id = saveEntry(db, null, input, TZ, 1000);
    const before = getEntry(db, id, TZ)!;
    const old = logVersion(db, id)!;
    assert.throws(() => undo.remove(id, {}, 2000), /moment_changed/);
    const a = undo.remove(id, old, 2000);
    assert.equal(getEntry(db, id, TZ), null);
    assert.throws(() => undo.restore(id, "wrong", 3000), /moment_changed/);
    assert.throws(() => undo.restore(id+1, a.undo, 3000), /moment_changed/);
    undo.restore(id, a.undo, 3000);
    assert.deepEqual(getEntry(db,id,TZ), { ...before, updatedAt:3000 });
    assert.throws(() => undo.restore(id, a.undo, 4000), /moment_changed/);
    assert.throws(() => undo.remove(id, old, 4000), /moment_changed/);
    const b = undo.remove(id, logVersion(db,id)!, 5000);
    const next=saveEntry(db,null,{...input,note:"Another entry"},TZ,6000);
    assert.ok(next>id);
    // Simulate a legacy writer that explicitly reuses an identifier.
    db.prepare("UPDATE log_entry SET id=? WHERE id=?").run(id,next);
    assert.throws(() => undo.restore(id,b.undo,7000), /moment_changed/);
    assert.equal(getEntry(db,id,TZ)?.note, "Another entry");
    const c = undo.remove(id, logVersion(db,id)!, 8000);
    assert.throws(() => undo.restore(id,c.undo,50000), /moment_changed/);
    const d = saveEntry(db,null,input,TZ,60000);
    const cleared = undo.remove(d,logVersion(db,d)!,62000);
    undo.clear();
    assert.throws(() => undo.restore(d,cleared.undo,63000), /moment_changed/);
  } finally { db.close(); rmSync(dir, {recursive:true,force:true}); }
});

// ---------- HTTP API ----------

test("API v1: reads work, writes need the action header and same origin", async () => {
  const { db, dir } = tmpDb();
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: TZ, authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, llu: null, access: null, mcp: null,
  };
  const app = createApp(db, cfg);
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  try {
    const ref = (await (await fetch(url("/api/v1/reference"))).json()) as { ingredients: unknown[] };
    assert.ok(ref.ingredients.length > 300);
    const dash = await fetch(url("/api/v1/dashboard?period=last14&date=2026-12-10"));
    assert.equal(dash.status, 200);
    assert.equal((await fetch(url("/api/v1/dashboard?period=nope"))).status, 400);

    const body = JSON.stringify({ date: "2026-12-10", time: "08:00", glucose: 6.4 });
    const noHeader = await fetch(url("/api/v1/logbook"), { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(noHeader.status, 403);
    const crossSite = await fetch(url("/api/v1/logbook"), {
      method: "POST", headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: "https://evil.example" }, body,
    });
    assert.equal(crossSite.status, 403);
    const ok = await fetch(url("/api/v1/logbook"), {
      method: "POST", headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: url("") }, body,
    });
    assert.equal(ok.status, 201);
    const invalid = await fetch(url("/api/v1/logbook"), {
      method: "POST", headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: url("") },
      body: JSON.stringify({ date: "2026-12-10", time: "08:00", glucose: 80 }),
    });
    assert.equal(invalid.status, 400);

    // Merge is an explicit, CSRF-protected write. A refreshed day still has a reversible link.
    const f = join(dir, "api-food.csv");
    writeFileSync(f, libreCsv([{ ts: "10-12-2026 12:08", type: 5, note: "Tostie" }]));
    importFile(db, f, { rawDir: cfg.rawDir, timeZone: TZ });
    const mealId = saveEntry(db, null, { date: "2026-12-10", time: "12:00", carbsExtra: 32, note: "Tosti" }, TZ);
    const readDay = async () => (await (await fetch(url("/api/v1/logbook?from=2026-12-10&to=2026-12-11"))).json() as {
      rows: { logEntryId: number | null; entry: { updatedAt: number }; mealLinks: { id: number; note: string }[] }[];
    }).rows;
    const initial = await readDay();
    const row = initial.find((r) => r.logEntryId === mealId)!;
    assert.equal(row.mealLinks[0]!.note, "Tostie");
    const request = (updatedAt: number, action: string, guarded = true) => fetch(url("/api/v1/logbook/meal-link"), {
      method: "POST", headers: { "Content-Type": "application/json", ...(guarded ? { "X-Glidepath-Action": "1" } : {}) },
      body: JSON.stringify({ action, updatedAt, logEntryId: mealId, libreRecordId: row.mealLinks[0]!.id }),
    });
    assert.equal((await request(row.entry.updatedAt, "merge", false)).status, 403);
    assert.equal((await request(row.entry.updatedAt, "merge")).status, 200);
    assert.equal((await request(row.entry.updatedAt, "merge")).status, 409);
    const merged = await readDay();
    assert.equal(merged.length, initial.length - 1);
    const single = merged.find((r) => r.logEntryId === mealId)!;
    assert.deepEqual(single.mealLinks, row.mealLinks);
    const path = `/api/v1/logbook/${mealId}/`;
    const write = (route:string, payload:unknown, guarded = true) => fetch(url(path+route), {
      method:"POST", headers:{ "Content-Type":"application/json", ...(guarded ? { "X-Glidepath-Action":"1" } : {}) },
      body:JSON.stringify(payload),
    });
    const version = { version:single.entry.updatedAt };
    assert.equal((await write("remove",version,false)).status,403);
    assert.equal((await write("remove",{version:row.entry.updatedAt})).status,409);
    const removed = await write("remove",version);
    assert.equal(removed.status,200);
    const { undo } = await removed.json() as { undo:string };
    const original = (await readDay()).find(r => !r.logEntryId);
    assert.ok(original);
    assert.equal((original as { editable?:unknown }).editable,undefined);
    assert.equal((await write("restore",{undo},false)).status,403);
    assert.equal((await write("restore",{undo})).status,200);
    assert.equal((await write("restore",{undo})).status,409);
    const again = (await readDay()).find(r => r.logEntryId===mealId)!;
    assert.deepEqual(again.mealLinks,row.mealLinks);
    assert.equal((await request(again.entry.updatedAt, "unlink")).status, 200);
    assert.equal((await readDay()).length, initial.length);

    assert.equal((await fetch(url("/js/main.js"))).status, 200);
    assert.equal((await fetch(url("/js/../package.json"))).status, 404);
    assert.equal((await fetch(url("/fonts/inter.woff2"))).headers.get("content-type"), "font/woff2");
    assert.match((await fetch(url("/"))).headers.get("content-security-policy") ?? "", /font-src 'self'/);
  } finally {
    server.close();
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
