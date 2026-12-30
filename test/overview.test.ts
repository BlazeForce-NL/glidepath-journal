/** The insight overview: shared rules, ranking and the day grid. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { seedReference } from "../src/reference.ts";
import { getSettings } from "../src/settings.ts";
import { importFile } from "../src/importers/index.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { createEntry, parseEntryBody } from "../src/journal.ts";
import { MOMENTS, saveEntry } from "../src/logbook.ts";
import { hourCodes, insightOverview, judge } from "../src/analytics/overview.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const tz = "Europe/Amsterdam", MIN = 60_000, first = "2026-11-02", today = "2026-12-07";
const now = localStartUtc(today, tz, 21 * 60);

/** Five weeks: flat 7.0, a lunch bump of 4 on even and 1.5 on odd days, a low at 03:00 every fourth day when asked. */
function setup(t: TestContext, { lows = false, from = first } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-overview-"));
  const db = openDb(join(dir, "t.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  seedReference(db);
  const rows: Row[] = [];
  for (let i = 0; addDays(first, i) <= today; i++) {
    const date = addDays(first, i), [y, m, d] = date.split("-");
    if (date < from) continue;
    for (let q = 0; q < 96; q++) {
      const minute = q * 15, since = minute - 12 * 60;
      if (date === today && minute >= 21 * 60) break;
      let v = 7 + (since > 0 && since < 180 ? (i % 2 ? 1.5 : 4) * Math.sin((Math.PI * since) / 180) : 0);
      if (lows && i % 4 === 0 && minute >= 180 && minute < 210) v = 3.4;
      rows.push({ ts: `${d}-${m}-${y} ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, type: 0, historic: v.toFixed(1).replace(".", ",") });
    }
  }
  const file = join(dir, "libre.csv"), rawDir = join(dir, "raw");
  writeFileSync(file, libreCsv(rows));
  importFile(db, file, { timeZone: tz, rawDir });
  return { db, rawDir, ctx: { db, tz, settings: getSettings(db) } };
}
const find = (o: ReturnType<typeof insightOverview>, id: string) => o.findings.find((f) => f.id === id);
const check = (o: ReturnType<typeof insightOverview>, id: string) => o.checked.find((c) => c.id === id)!;

test("one rule for every comparison: enough observations, a relevant step and an interval without zero", () => {
  const rule = { id: "weekend", theme: "glucose", unit: "tir", step: 5, better: "higher", keys: ["weekday", "weekend"] } as const;
  const group = (n: number, base: number) => Array.from({ length: n }, (_, i) => ({ date: addDays(first, i), v: base + (i % 3) }));
  const run = (n: number, a: number, b: number) => judge({ ...rule, keys: ["weekday", "weekend"] }, group(n, a), group(n, b));
  assert.deepEqual([run(4, 50, 90).finding, run(4, 50, 90).check.status], [null, "few"]);
  assert.deepEqual([run(12, 70, 73).finding, run(12, 70, 73).check.status], [null, "none"], "smaller than the relevant step");
  assert.equal(run(6, 60, 80).finding!.certainty, "indication");
  const clear = run(12, 60, 80).finding!;
  assert.deepEqual([clear.certainty, clear.tone, clear.text], ["clear", "good", "weekend.up"]);
  assert.equal(run(12, 80, 60).finding!.tone, "attention");
  assert.equal(judge({ ...rule, keys: ["a", "b"], better: null }, group(12, 80), group(12, 60)).finding!.tone, "neutral");
  // Wide scatter: the medians differ, the interval includes zero.
  const wide = (shift: number) => [10, 90, 30, 70, 50, 20].map((v, i) => ({ date: addDays(first, i), v: v + shift }));
  assert.equal(judge({ ...rule, keys: ["a", "b"] }, wide(0), wide(8)).finding, null);
});

test("an hour is low on a single low reading and empty without enough readings", () => {
  const at = (minute: number, v: number) => ({ t: localStartUtc(today, tz, minute), v });
  const settings = { low: 3.9, high: 10, veryHigh: 13.9 } as never;
  const code = hourCodes([at(0, 6), at(15, 6), at(60, 3.5), at(120, 12), at(135, 12), at(180, 15), at(195, 15), at(240, 6)], tz, settings).get(today)!;
  assert.equal(code.length, 24);
  assert.equal(code.slice(0, 6), "ilhv--");
});

test("lows come first, with their part of the day and the days behind them", (t) => {
  const o = insightOverview(setup(t, { lows: true }).ctx, today, 28, now);
  assert.equal(o.grid.length, 28);
  assert.deepEqual([o.from, o.to, o.grid.at(-1)!.date], ["2026-11-10", "2026-12-08", today]);
  const f = o.findings[0]!;
  assert.deepEqual([f.id, f.text, f.tone, f.params.from, f.params.to], ["lows", "lows.block", "attention", 3, 6]);
  assert.equal(f.dates.length, f.params.count);
  assert.ok(f.dates.every((d) => o.grid.find((x) => x.date === d)!.hours[3] === "l"));
  assert.equal(o.grid.at(-1)!.open, true, "today is not finished");
  assert.ok(!f.dates.includes(today));
  const calm = insightOverview(setup(t).ctx, today, 28, now);
  assert.equal(find(calm, "lows")!.text, "lows.none");
  assert.equal(find(calm, "lows")!.tone, "good");
});

test("meals with movement differ only once there are five of each, and illness days are left out", (t) => {
  const { db, ctx } = setup(t);
  const meal = (i: number, move: boolean) => {
    const date = addDays(first, i);
    saveEntry(db, null, { date, time: "12:00", moment: MOMENTS[1], carbsExtra: 40, note: "Testlunch" }, tz, now);
    if (move) saveEntry(db, null, { date, time: "12:30", exerciseMin: 20, exerciseType: "Wandelen" }, tz, now);
  };
  for (let i = 9; i < 17; i++) meal(i, i % 2 === 1);
  assert.equal(check(insightOverview(ctx, today, 28, now), "mealMove").status, "few");
  for (let i = 17; i < 31; i++) meal(i, i % 2 === 1);
  const o = insightOverview(ctx, today, 28, now), f = find(o, "mealMove")!;
  assert.deepEqual([f.text, f.tone, f.certainty], ["mealMove.down", "neutral", "clear"]);
  assert.ok(f.bars[0]!.value > f.bars[1]!.value);
  assert.equal(f.bars[1]!.n, f.dates.length);
  createEntry(db, parseEntryBody({ kind: "symptom", date: f.dates[0], allDay: true, text: "Test", condition: "illness" }, tz, now), tz, now);
  const ill = insightOverview(ctx, today, 28, now);
  assert.equal(ill.illDays, 1);
  assert.equal(find(ill, "mealMove")!.bars[1]!.n, f.bars[1]!.n - 1);
});

test("a change in sleep is found from the watch; earlier figures need enough data", (t) => {
  const { db, rawDir, ctx } = setup(t, { from: "2026-11-24" });
  const sleeps = Array.from({ length: 35 }, (_, i) => {
    const date = addDays(first, i + 1), hours = i >= 28 ? 8 : 6.5 + (i % 3) * 0.1;
    return { date, is_nap: false, bedtime_start: `${date}T00:00:00+01:00`, bedtime_end: `${date}T08:30:00+01:00`, duration_s: hours * 3600, hrv_avg_ms: 55 };
  });
  importSuuntoData(db, { sleeps }, { rawDir, timeZone: tz, fileName: "test" });
  const o = insightOverview(ctx, today, 7, now), f = find(o, "changeSleep")!;
  assert.deepEqual([f.text, f.tone, f.bars.map((b) => b.n)], ["changeSleep.up", "good", [21, 7]]);
  assert.equal(f.certainty, "indication", "seven recent nights are never called clear");
  assert.equal(check(o, "changeHrv").status, "none");
  const month = insightOverview(ctx, today, 28, now), figure = (key: string) => month.figures.find((x) => x.key === key)!;
  assert.equal(figure("tir").previous, null, "glucose before the first reading is not a comparison");
  assert.ok(month.gaps.some((g) => g.key === "glucose") && month.gaps.some((g) => g.key === "meals"));
});

test("an empty database gives an empty overview, not an error", (t) => {
  const { ctx } = setup(t, { from: "2027-01-01" });
  const o = insightOverview(ctx, today, 90, now);
  assert.equal(o.grid.length, 90);
  assert.deepEqual(o.findings, []);
  assert.equal(o.figures[0]!.value, null);
  assert.equal(o.ends, null);
});

test("every finding and check the server can return has a text in both languages, without advice", () => {
  const source = readFileSync(new URL("../src/analytics/overview.ts", import.meta.url), "utf8");
  for (const lang of ["nl", "en"]) {
    const d = JSON.parse(readFileSync(new URL(`../public/i18n/${lang}/overview.json`, import.meta.url), "utf8"));
    const ids = new Set([...source.matchAll(/\bid: "(\w+)"/g), ...source.matchAll(/\b(?:change|split|morning)\("(\w+)"/g)].map((m) => m[1]!));
    ids.delete("insightOverview");
    assert.ok(ids.size >= 18);
    for (const id of ids) {
      assert.ok(d.finding[id], `${lang} finding ${id}`);
      if (id !== "trial") assert.ok(d.check[id], `${lang} check ${id}`);
    }
    for (const [, text] of source.matchAll(/\btext: (?:\w+ \? )?"(\w+\.\w+)"/g)) {
      const [id, key] = text!.split(".");
      assert.ok(d.finding[id!][key!], text);
    }
    assert.doesNotMatch(JSON.stringify(d.finding), /advies|advice|\bmoet|should|because|omdat|door je/i);
  }
});
