/**
 * Regression tests for the safety and data-integrity findings of the review of 2026-12-17
 * (review of 2026-12-17, findings GP-001 to GP-005, GP-024, GP-025). Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { importFile } from "../src/importers/index.ts";
import { DEFAULT_SETTINGS, updateSettings, getSettings } from "../src/settings.ts";
import { computeDose } from "../src/dose.ts";
import { loadEvents } from "../src/analytics/events.ts";
import { insulinUseLookup, loadRange } from "../src/analytics/dashboard.ts";
import { NEVO } from "../src/nevo.ts";
import { seedReference, createIngredient, saveMeal, updateIngredient, deleteMeal } from "../src/reference.ts";
import { getEntry, recentBolus, saveEntry } from "../src/logbook.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { verifyBackup } from "../src/backup.ts";
import { libreCsv, type Row } from "./helpers.ts";

const TZ = "Europe/Amsterdam";

function tmpDb(): { db: Db; dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-review-"));
  const db = openDb(join(dir, "t.db"));
  return { db, dir, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function importCsv(db: Db, dir: string, rows: Row[]): void {
  const p = join(dir, `libre-${Math.random().toString(36).slice(2)}.csv`);
  writeFileSync(p, libreCsv(rows));
  importFile(db, p, { rawDir: join(dir, "raw"), timeZone: TZ });
}

const DOSE = {
  enabled: true, targetGlucose: 6, roundTo: 0.5, maxDose: 8, negativeCorrection: false,
  ratios: [{ from: "00:00", carbRatio: 10, correction: 2 }],
};

async function withServer(db: Db, dir: string, fn: (post: (p: string, b: unknown) => Promise<Response>, url: (p: string) => string) => Promise<void>) {
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: TZ, authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, llu: null, access: null, mcp: null,
  };
  const app = createApp(db, cfg);
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const post = (p: string, b: unknown) =>
    fetch(url(p), { method: "POST", headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: url("") }, body: JSON.stringify(b) });
  try {
    await fn(post, url);
  } finally {
    server.close();
  }
}

// ---------- GP-001 / GP-025: dose input, max and transport ----------

test("GP-001 T01/T02/T03: invalid glucose is refused before computing, above max gives no number, off stays off", async () => {
  const { db, dir, done } = tmpDb();
  try {
    seedReference(db);
    await withServer(db, dir, async (post) => {
      // T03: off by default -> no number.
      const off = await (await post("/api/v1/logbook/dose", { date: "2026-12-10", time: "08:00", glucose: 8, carbs: 40, carbsComplete: true })).json() as Record<string, unknown>;
      assert.equal(off.status, "off");
      updateSettings(db, { dose: DOSE });
      // T01: 100 as mmol/L is out of the logbook range: 400, no numeric fields.
      const r1 = await post("/api/v1/logbook/dose", { date: "2026-12-10", time: "08:00", glucose: 100, carbs: 40, carbsComplete: true });
      assert.equal(r1.status, 400);
      assert.ok(!("units" in ((await r1.json()) as object)));
      // Text that is not a number is refused, not treated as empty.
      assert.equal((await post("/api/v1/logbook/dose", { date: "2026-12-10", time: "08:00", glucose: "7g" })).status, 400);
    });
    // T02: above the max dose -> blocked without units.
    const over = computeDose(getSettings(db), { minuteOfDay: 480, carbs: 90, enteredGlucose: 10, sensorGlucose: null, sensorLowest: null, recentBolus: [], carbsComplete: true });
    assert.equal(over.status, "blocked");
    assert.ok(!("units" in over));
  } finally {
    done();
  }
});

test("GP-025 T72: the dose preview is POST only; glucose never travels in a URL", async () => {
  const { db, dir, done } = tmpDb();
  try {
    await withServer(db, dir, async (_post, url) => {
      const r = await fetch(url("/api/v1/logbook/dose?date=2026-12-10&time=08:00&glucose=5.5"));
      assert.equal(r.status, 405);
      // Cross-origin POST is refused like every other write.
      const cross = await fetch(url("/api/v1/logbook/dose"), {
        method: "POST", headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: "https://evil.example" }, body: "{}",
      });
      assert.equal(cross.status, 403);
    });
  } finally {
    done();
  }
});

test("dose: only for a moment close to now; carbs must be confirmed; unverified Libre insulin blocks", () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  s.dose = { ...DOSE };
  const base = { minuteOfDay: 480, carbs: 40, enteredGlucose: 8, sensorGlucose: null, sensorLowest: null, recentBolus: [], carbsComplete: true };
  assert.equal(computeDose(s, base).status, "ok");
  assert.equal(computeDose(s, { ...base, minutesFromNow: 240 }).status, "blocked");
  assert.equal(computeDose(s, { ...base, minutesFromNow: -90 }).status, "blocked");
  assert.equal(computeDose(s, { ...base, carbsComplete: false }).status, "blocked");
  assert.equal(computeDose(s, { ...base, carbsComplete: undefined }).status, "blocked");
  // Correction only (no carbs) does not need a carbs confirmation.
  assert.equal(computeDose(s, { ...base, carbs: 0, carbsComplete: false, enteredGlucose: 10 }).status, "ok");
  assert.equal(computeDose(s, { ...base, uncertainInsulin: 1 }).status, "blocked");
});

// ---------- GP-002: midnight window and same-minute bolus ----------

test("GP-002 T04: a low value just after midnight is seen for a moment at 23:59", async () => {
  const { db, dir, done } = tmpDb();
  try {
    importCsv(db, dir, [
      { ts: "10-12-2026 23:55", type: 0, historic: "7,0" },
      { ts: "11-12-2026 00:01", type: 0, historic: "3,2" },
    ]);
    updateSettings(db, { dose: DOSE });
    await withServer(db, dir, async (post) => {
      const d = await (await post("/api/v1/logbook/dose", { date: "2026-12-10", time: "23:59", glucose: 7, carbs: 20, carbsComplete: true })).json() as Record<string, unknown>;
      assert.equal(d.status, "below_low");
      assert.equal(d.glucose, 3.2);
      assert.ok(!("units" in d));
    });
  } finally {
    done();
  }
});

test("GP-002 T05: a bolus in the same minute stays visible as recent insulin", () => {
  const t = Date.UTC(2026, 11, 10, 7, 0);
  const s = structuredClone(DEFAULT_SETTINGS);
  const r = recentBolus(t, s, [{ t, bolus: 4 }, { t: t - 30 * 60_000, bolus: 2 }, { t: t + 60_000, bolus: 9 }]);
  assert.deepEqual(r, [{ minutesAgo: 0, units: 4 }, { minutesAgo: 30, units: 2 }]);
});

// ---------- GP-003: Libre rows with seconds and type 3 ----------

test("GP-003 T07/T08: Libre rows with seconds appear once; type 3 is shown as unverified", () => {
  const { db, dir, done } = tmpDb();
  try {
    seedReference(db);
    importCsv(db, dir, [
      { ts: "10-12-2026 08:00:15", type: 4, longActing: "12" },
      { ts: "10-12-2026 12:30:45", type: 5, carbs: "45", note: "lunch" },
      { ts: "10-12-2026 18:00", type: 3, rapid: "5", carbs: "60" },
    ]);
    const from = localStartUtc("2026-12-10", TZ);
    const ev = loadEvents(db, TZ, from, from + 86_400_000, { includeLibre: true, insulinUse: insulinUseLookup(db) });
    assert.equal(ev.filter((e) => e.source === "libre").length, 3);
    const basal = ev.find((e) => e.basal === 12);
    assert.ok(basal);
    assert.equal(ev.filter((e) => e.carbs === 45).length, 1);
    const t3 = ev.find((e) => e.unverified);
    assert.ok(t3, "type 3 row is loaded and flagged");
    assert.equal(t3.bolus, 5);
  } finally {
    done();
  }
});

// ---------- GP-004 / GP-005: snapshots and carbs quality ----------

test("GP-004 T10/T11: editing a note keeps the meal snapshot, also after the meal is deleted", () => {
  const { db, done } = tmpDb();
  try {
    const ing = createIngredient(db, { name: "Testbrood", carbsPer100g: 20 });
    const meal = saveMeal(db, null, { name: "Testmaaltijd", items: [{ ingredientId: ing, grams: 100 }] });
    const id = saveEntry(db, null, { date: "2026-12-10", time: "08:00", mealId: meal }, TZ);
    assert.equal(getEntry(db, id, TZ)!.carbsTotal, 20);
    updateIngredient(db, ing, { name: "Testbrood", carbsPer100g: 50 });
    saveEntry(db, id, { date: "2026-12-10", time: "08:00", mealId: meal, note: "alleen notitie" }, TZ);
    assert.equal(getEntry(db, id, TZ)!.carbsTotal, 20, "note edit must not rewrite the snapshot");
    // Explicit refresh takes the new catalogue value.
    saveEntry(db, id, { date: "2026-12-10", time: "08:00", mealId: meal, refreshSnapshot: true }, TZ);
    assert.equal(getEntry(db, id, TZ)!.carbsTotal, 50);
    // T11: delete the meal, then edit the note: the snapshot stays.
    deleteMeal(db, meal);
    saveEntry(db, id, { date: "2026-12-10", time: "08:00", mealId: null, note: "na verwijderen" }, TZ);
    const e = getEntry(db, id, TZ)!;
    assert.equal(e.mealName, "Testmaaltijd");
    assert.equal(e.carbsTotal, 50);
  } finally {
    done();
  }
});

test("GP-005 T13/T14: unknown carbs give a lower bound, a suggestion is not confirmed", () => {
  const { db, done } = tmpDb();
  try {
    const known = createIngredient(db, { name: "Bekend", carbsPer100g: 20 });
    const unknown = createIngredient(db, { name: "Onbekend", carbsPer100g: null });
    const meal = saveMeal(db, null, { name: "Gemengd", items: [{ ingredientId: known, grams: 100 }, { ingredientId: unknown, grams: 50 }] });
    const id = saveEntry(db, null, { date: "2026-12-10", time: "08:00", mealId: meal }, TZ);
    assert.equal(getEntry(db, id, TZ)!.carbsComplete, false);
    const s = getSettings(db);
    const l = loadRange({ db, tz: TZ, settings: s }, "2026-12-10", "2026-12-11");
    const ev = l.events.find((e) => e.logEntryId === id)!;
    assert.equal(ev.carbsQuality, "lower_bound");
    // A zero is a valid, confirmed value, distinct from unknown.
    const zero = saveEntry(db, null, { date: "2026-12-10", time: "10:00", carbsExtra: 0 }, TZ);
    const l2 = loadRange({ db, tz: TZ, settings: s }, "2026-12-10", "2026-12-11");
    assert.equal(l2.events.find((e) => e.logEntryId === zero)!.carbsQuality, "confirmed");
    const day = l2.events.filter((e) => e.carbsQuality === "lower_bound").length;
    assert.equal(day, 1);
  } finally {
    done();
  }
});

// ---------- GP-024: invalid input ----------

test("GP-024 T69/T70: text in a number field and an impossible date are refused", () => {
  const { db, done } = tmpDb();
  try {
    assert.throws(() => saveEntry(db, null, { date: "2026-12-10", time: "08:00", glucose: "2g", note: "x" }, TZ), /glucose/);
    assert.throws(() => saveEntry(db, null, { date: "2026-02-31", time: "08:00", note: "x" }, TZ), /date/);
    const id = saveEntry(db, null, { date: "2026-12-10", time: "08:00", carbsExtra: "12,5" }, TZ);
    assert.equal(getEntry(db, id, TZ)!.carbsTotal, 12.5);
  } finally {
    done();
  }
});

// ---------- GP-026: backup verification ----------

test("GP-026 T73/T74: a backup copy is only valid with every referenced raw export and hash", () => {
  const { db, dir, done } = tmpDb();
  try {
    importCsv(db, dir, [{ ts: "10-12-2026 08:00", type: 0, historic: "6,0" }]);
    const copy = join(dir, "copy.db");
    db.prepare("VACUUM INTO ?").run(copy);
    const good = verifyBackup(copy, join(dir, "raw"));
    assert.equal(good.ok, true);
    assert.equal(good.integrity, "ok");
    assert.equal(good.rawFiles, 1);
    assert.match(good.manifest[0]!, /^[0-9a-f]{64} {2}\S+\.csv$/);
    // A missing raw folder makes the backup invalid instead of silently passing.
    const bad = verifyBackup(copy, join(dir, "nope"));
    assert.equal(bad.ok, false);
    assert.match(bad.problems[0]!, /missing raw file/);
    // A changed raw file is caught by its hash.
    const f = join(dir, "raw", readdirSync(join(dir, "raw"))[0]!);
    writeFileSync(f, "changed");
    assert.match(verifyBackup(copy, join(dir, "raw")).problems[0]!, /hash mismatch/);
  } finally {
    done();
  }
});

test("NEVO API: isolate catalogue, reject ml and unconfirmed choices, keep pilot meals out of dose preview", async () => {
  const { db, dir, done } = tmpDb();
  try {
    await withServer(db, dir, async (post, url) => {
      const search = await fetch(url("/api/v1/nevo/search?q=658"));
      assert.equal(search.status, 200);
      const data = await search.json() as { foods: { code: number }[] };
      assert.equal(data.foods[0]?.code, 658);
      const adopt = { name: "Olijfolie proef", code: 601, unit: "g", version: NEVO.version, confirmed: true };
      const path = "/api/v1/nevo/ingredients";
      assert.equal((await post(path, { ...adopt, confirmed: false })).status, 400);
      assert.equal((await post(path, { ...adopt, code: 3129 })).status, 400);
      const response = await post(path, adopt);
      assert.equal(response.status, 201);
      const { id } = await response.json() as { id: number };
      assert.equal((await post(path, adopt)).status, 409);
      const mealId = saveMeal(db, null, { name: "Test olie", items: [{ ingredientId: id, grams: 15 }] });
      const unknown = createIngredient(db, { name: "Test onbekend" });
      const partialId = saveMeal(db, null, { name: "Test onbekend", items: [{ ingredientId: unknown, grams: 5 }] });
      updateSettings(db, { dose: DOSE });
      const body = { date: "2026-12-10", time: "08:00", glucose: 8, carbs: 0, carbsComplete: true, mealId };
      const check = async (input: unknown, reason: RegExp) => {
        const response = await post("/api/v1/logbook/dose", input);
        assert.equal(response.status, 200);
        const result = await response.json() as { status: string; reasons: string[] };
        assert.equal(result.status, "blocked");
        assert.ok(!("units" in result));
        assert.match(result.reasons[0]!, reason);
      };
      await check(body, /NEVO/);
      const catalogue = await fetch(url("/api/v1/nevo/catalogue"));
      assert.equal(catalogue.status, 200);
      const products = await catalogue.json() as { foods: { code: number }[] };
      assert.equal(products.foods.length, 2275);
      const recipe = { version: NEVO.version, name: "Rijst uit tekst", items: [{ code: 658, grams: 90 }] };
      assert.equal((await post("/api/v1/meals/assisted", recipe)).status, 400);
      const result = await post("/api/v1/meals/assisted", { ...recipe, confirmed: true });
      assert.equal(result.status, 201);
      const { meal } = await result.json() as { meal: { id: number; carbs: number } };
      assert.equal(meal.carbs, 29);
      await check({ ...body, mealId: meal.id, carbs: meal.carbs }, /NEVO/);
      await check({ ...body, mealId: partialId }, /maaltijd/);
      const exclude = saveEntry(db, null, body, TZ);
      deleteMeal(db, mealId);
      await check({ ...body, mealId: "snap", exclude }, /NEVO/);
    });
  } finally { done(); }
});

test("GP-033: current lows override edited times across midnight and no eligible preview publishes numbers", async (t) => {
  const { db, dir, done } = tmpDb();
  try {
    t.mock.method(Date, "now", () => localStartUtc("2026-12-11", TZ, 10));
    updateSettings(db, { dose: DOSE });
    importCsv(db, dir, [{ ts: "10-12-2026 23:40", type: 0, historic: "7,0" }]);
    await withServer(db, dir, async post => {
      const preview = async (date: string, time: string) => {
        const d = await (await post("/api/v1/logbook/dose", { date, time, glucose: 7, carbs: 10, carbsComplete: true })).json() as Record<string, unknown>;
        for (const k of ["units", "carbPart", "correctionPart", "target", "carbRatio"]) assert.ok(!(k in d));
        return d.status;
      };
      assert.equal(await preview("2026-12-10", "23:45"), "blocked");
      importCsv(db, dir, [{ ts: "11-12-2026 00:01", type: 0, historic: "7,0" }]);
      assert.equal(await preview("2026-12-11", "00:10"), "blocked");
      importCsv(db, dir, [{ ts: "11-12-2026 00:05", type: 0, historic: "3,2" }]);
      for (const [d, tm] of [["2026-12-10","23:45"],["2026-12-11","00:10"],["2026-12-11","00:39"]] as const)
        assert.equal(await preview(d, tm), "below_low");
    });
  } finally { done(); }
});

test("GP-035: notes preserve unconfirmed Libre suggestion until an explicit selection", () => {
  const { db, dir, done } = tmpDb();
  try {
    const ingredientId = createIngredient(db, { name: "test", carbsPer100g: 10 });
    const mealId = saveMeal(db, null, { name: "Pap", items: [{ ingredientId, grams: 100 }] });
    importCsv(db, dir, [{ ts: "10-12-2026 08:00", type: 5, note: "Pap" }]);
    const settings = { ...getSettings(db), prefillMeals: true, includeLibreCarbsInsulin: true };
    const read = () => loadRange({ db, tz: TZ, settings }, "2026-12-10", "2026-12-11").events[0]!;
    const b = { date: "2026-12-10", time: "08:00", libreRecordId: read().libreRecordId, note: "fijne dag" };
    const id = saveEntry(db, null, b, TZ);
    assert.equal(getEntry(db, id, TZ)?.mealName, null);
    assert.equal(read().carbsQuality, "suggested");
    saveEntry(db, id, { ...b, mealId, portion: 2 }, TZ);
    assert.equal(getEntry(db, id, TZ)?.mealName, "Pap");
    assert.equal(read().carbsQuality, "confirmed");
    saveEntry(db, id, { ...b, clearMeal: true }, TZ);
    assert.equal(read().carbsQuality, "suggested");
  } finally { done(); }
});
