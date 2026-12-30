/**
 * Regression tests for the calculation findings of the review of 2026-12-17 (GP-006 to GP-014).
 * Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { importFile } from "../src/importers/index.ts";
import { parseLibreView, mgdlToMmol } from "../src/importers/libreview.ts";
import { parseGraph } from "../src/importers/librelinkup.ts";
import { DEFAULT_SETTINGS, getSettings, updateSettings, type Settings } from "../src/settings.ts";
import { analyseEvents, coverage, glucoseStats, MIN } from "../src/analytics/compute.ts";
import { buildDashboard, insights } from "../src/analytics/dashboard.ts";
import { resolveReadings } from "../src/timeline.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { saveEntry } from "../src/logbook.ts";
import { TOOLS } from "../src/mcp/tools.ts";
import type { RawEvent } from "../src/analytics/events.ts";
import { libreCsv, NL_HEADER, type Row } from "./helpers.ts";

const TZ = "Europe/Amsterdam";
const S: Settings = structuredClone(DEFAULT_SETTINGS);
const H = 3_600_000;

function tmpDb(): { db: Db; dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-calc-"));
  const db = openDb(join(dir, "t.db"));
  return { db, dir, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

function importRows(db: Db, dir: string, rows: Row[]): void {
  const p = join(dir, `l-${Math.random().toString(36).slice(2)}.csv`);
  writeFileSync(p, libreCsv(rows));
  importFile(db, p, { rawDir: join(dir, "raw"), timeZone: TZ });
}

const pad = (n: number) => String(n).padStart(2, "0");
/** One full day of 15-minute values (DD-MM-YYYY), all `v`. */
function fullDay(date: string, v: (k: number) => string): Row[] {
  const [y, m, d] = date.split("-");
  const out: Row[] = [];
  for (let k = 0; k < 96; k++) out.push({ ts: `${d}-${m}-${y} ${pad(Math.floor(k / 4))}:${pad((k % 4) * 15)}`, type: 0, historic: v(k) });
  return out;
}

// ---------- GP-006 coverage ----------

test("GP-006 T16: seven elapsed days with only day one measured give 14.3%, not 100%", () => {
  const from = localStartUtc("2026-12-01", TZ);
  const to = localStartUtc("2026-12-08", TZ);
  const rs = Array.from({ length: 96 }, (_, k) => ({ t: from + k * 15 * MIN, v: 6 }));
  const c = coverage(rs, from, to, to + H);
  assert.equal(c.elapsed, 7 * 96);
  assert.equal(Math.round(c.share! * 1000) / 10, 14.3);
});

test("GP-006 T17/T18: a fully measured DST day has 92 or 100 slots and counts as 100%", () => {
  for (const [date, slots] of [["2026-03-29", 92], ["2026-10-25", 100]] as const) {
    const from = localStartUtc(date, TZ);
    const next = new Date(`${date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const to = localStartUtc(next.toISOString().slice(0, 10), TZ);
    const rs = [];
    for (let t = from; t < to; t += 15 * MIN) rs.push({ t, v: 6 });
    const c = coverage(rs, from, to, to + H);
    assert.equal(c.elapsed, slots, date);
    assert.equal(c.share, 1, date);
  }
});

test("GP-006: future time is not counted and duplicate rows do not inflate coverage", () => {
  const from = localStartUtc("2026-12-01", TZ);
  const rs = [{ t: from, v: 6 }, { t: from + MIN, v: 6 }, { t: from + 15 * MIN, v: 6 }];
  const c = coverage(rs, from, from + 24 * H, from + 30 * MIN);
  assert.equal(c.elapsed, 2);
  assert.equal(c.measured, 2);
});

// ---------- GP-007 / GP-010 GMI, verdicts and ranking ----------

test("GP-007 T21/T22: one sensor point or one finger prick gives no GMI and no target verdict", () => {
  const { db, dir, done } = tmpDb();
  try {
    importRows(db, dir, [{ ts: "10-12-2026 12:00", type: 0, historic: "6,0" }]);
    const ctx = { db, tz: TZ, settings: getSettings(db) };
    const now = localStartUtc("2026-12-12", TZ);
    const d = buildDashboard(ctx, "day", "2026-12-10", now);
    assert.equal(d.stats.gmiMmolMol, null);
    assert.ok(d.quality.gmiReason);
    assert.equal(d.quality.representative, false);
    assert.ok(!d.insights.some((x) => /boven het doel/.test(x)));
    // Finger prick only.
    saveEntry(db, null, { date: "2026-12-11", time: "08:00", glucose: 6 }, TZ);
    const f = buildDashboard(ctx, "day", "2026-12-11", now);
    assert.equal(f.source, "logboek");
    assert.equal(f.stats.gmiMmolMol, null);
    assert.ok(f.insights[0]!.includes("vingerprik"));
    assert.ok(!f.insights.some((x) => /doel van 70%/.test(x) && /boven/.test(x)));
  } finally {
    done();
  }
});

test("GP-010 T30/T31/T32: an incomplete day is not ranked; equal stays equal; exactly 70% is not > 70%", () => {
  const { db, dir, done } = tmpDb();
  try {
    // Day 1: full, 95 of 96 in range. Day 2: full, 90 of 96. Day 3: one reading in range only.
    importRows(db, dir, [
      ...fullDay("2026-12-01", (k) => (k === 0 ? "12,0" : "6,0")),
      ...fullDay("2026-12-02", (k) => (k < 6 ? "12,0" : "6,0")),
      { ts: "03-12-2026 08:00", type: 0, historic: "6,0" },
    ]);
    const ctx = { db, tz: TZ, settings: getSettings(db) };
    const now = localStartUtc("2026-12-05", TZ);
    const d = buildDashboard(ctx, "last7", "2026-12-03", now);
    const rank = d.insights.find((x) => x.startsWith("Van "));
    assert.ok(rank, d.insights.join("\n"));
    assert.match(rank, /meeste tijd in bereik op 1-12/);
    assert.match(rank, /minste op 2-12/);
    assert.doesNotMatch(rank, /3-12/);
    // Exactly 70%: one rule, strictly more than 70%.
    const st = glucoseStats([...Array(7).fill(6), ...Array(3).fill(12)], S);
    assert.equal(st.inRange, 0.7);
    const fake = { ...d, stats: st, quality: { ...d.quality, representative: true } };
    const txt = insights(fake, TZ, now)[0]!;
    assert.match(txt, /niet boven het doel/);
    // Equal periods: "gelijk", not "steeg 0".
    const eq = insights({ ...fake, previous: { source: "sensor", n: 10, mean: st.mean, inRange: 0.7, representative: true }, source: "sensor" }, TZ, now);
    assert.ok(eq.some((x) => /gemiddelde gelijk, tijd in bereik gelijk/.test(x)), eq.join("\n"));
  } finally {
    done();
  }
});

// ---------- GP-008 unit boundaries ----------

test("GP-008 T23/T24: CSV and LibreLinkUp put the standard limits and neighbours in the same category", () => {
  const header = NL_HEADER.map((h) => h.replace("glucose mmol/l", "glucose mg/dl").replace("Glucose mmol/l", "Glucose mg/dl"));
  for (const mg of [53, 54, 55, 69, 70, 71, 139, 140, 141, 179, 180, 181, 249, 250, 251]) {
    const csv = parseLibreView(libreCsv([{ ts: "11-12-2026 18:00", type: 0, historic: String(mg) }], header), TZ).readings[0]!.valueMmolL;
    const llu = parseGraph({ data: { graphData: [{ FactoryTimestamp: "12/11/2026 5:00:00 PM", ValueInMgPerDl: mg }] } }).readings[0]!.valueMmolL;
    assert.equal(csv, llu, `${mg} mg/dL`);
    assert.equal(csv, mgdlToMmol(mg));
  }
  assert.equal(mgdlToMmol(70), 3.9);
  const st = glucoseStats([mgdlToMmol(70)], S);
  assert.equal(st.inRange, 1, "70 mg/dL is in range");
  assert.equal(mgdlToMmol(54), 3.0);
  assert.equal(mgdlToMmol(180), 10.0);
  assert.equal(mgdlToMmol(250), 13.9);
});

// ---------- GP-009 one value per slot ----------

test("GP-009 T26-T29: one value per slot; conflicts are kept out; LibreLinkUp only fills gaps", () => {
  const t0 = Date.UTC(2026, 11, 10, 5, 0);
  // T26: same time and value from a new serial number -> once.
  assert.equal(resolveReadings([{ series: "historic", t: t0, v: 6 }, { series: "historic", t: t0, v: 6 }]).rows.length, 1);
  // T27: two different values at 06:00, one at 06:15 -> conflict left out, 06:15 counts.
  const c = resolveReadings([{ series: "historic", t: t0, v: 4 }, { series: "historic", t: t0, v: 10 }, { series: "historic", t: t0 + 15 * MIN, v: 10 }]);
  assert.deepEqual(c.rows.map((r) => r.v), [10]);
  assert.equal(c.conflicts.length, 1);
  // T28: historic at 0, LLU at +8 and +9 -> both LLU points dropped.
  const l = resolveReadings([{ series: "historic", t: t0, v: 6 }, { series: "llu", t: t0 + 8 * MIN, v: 6.1 }, { series: "llu", t: t0 + 9 * MIN, v: 6.2 }]);
  assert.equal(l.rows.length, 1);
  // LLU in a real gap still counts.
  assert.equal(resolveReadings([{ series: "historic", t: t0, v: 6 }, { series: "llu", t: t0 + 40 * MIN, v: 7 }]).rows.length, 2);
  // T29: minute 0, 1, 15 with 5, 5, 14 -> two slots.
  const m = resolveReadings([{ series: "historic", t: t0, v: 5 }, { series: "historic", t: t0 + MIN, v: 5 }, { series: "historic", t: t0 + 15 * MIN, v: 14 }]);
  assert.deepEqual(m.rows.map((r) => r.v), [5, 14]);
});

// ---------- GP-012 personal limits everywhere ----------

test("GP-012 T35/T36: the personal high limit is used on the dashboard and in MCP", async () => {
  const { db, dir, done } = tmpDb();
  try {
    importRows(db, dir, [{ ts: "10-12-2026 12:00", type: 0, historic: "9,5" }]);
    updateSettings(db, { high: 9 });
    const ctx = { db, tz: TZ, settings: getSettings(db, { low: 3.9, high: 10 }) };
    const d = buildDashboard(ctx, "day", "2026-12-10", localStartUtc("2026-12-12", TZ));
    assert.equal(d.stats.inRange, 0);
    const tool = TOOLS.find((t) => t.name === "get_glucose_summary")!;
    const cfg = { timeZone: TZ, targetLow: 3.9, targetHigh: 10 } as never;
    const out = (await tool.run({ from: "2026-12-10", to: "2026-12-11" }, { db, cfg, now: () => localStartUtc("2026-12-12", TZ) } as never)) as {
      result: { overall: { percentInRange: number }; targetRangeMmolL: number[] };
    };
    assert.equal(out.result.overall.percentInRange, 0);
    assert.deepEqual(out.result.targetRangeMmolL, [3.9, 9]);
  } finally {
    done();
  }
});

// ---------- GP-013 / GP-014 meal windows and wording ----------

const ev = (key: string, t: number, kind: RawEvent["kind"] = "meal"): RawEvent => ({
  key, source: "log", t, kind, description: key, carbs: 30, bolus: null, basal: null, otherInsulin: null,
  exerciseMin: null, libreRecordId: null, logEntryId: null, loggedGlucose: null,
});

test("GP-013 T37/T38: both close meals are mixed; two nearby points are not enough to call a meal calm", () => {
  const t0 = Date.UTC(2026, 11, 10, 11, 0);
  const rs = [];
  for (let k = -2; k <= 12; k++) rs.push({ t: t0 + k * 15 * MIN, v: k <= 2 ? 5 : k === 4 ? 13 : 8 });
  const [a, b] = analyseEvents([ev("a", t0), ev("b", t0 + 30 * MIN)], rs, S, TZ);
  assert.equal(a!.overlap, true);
  assert.equal(b!.overlap, true);
  assert.ok(a!.exclusion);
  // T38: start and +1 min, then a gap.
  const sparse = [{ t: t0 - 5 * MIN, v: 5 }, { t: t0 + MIN, v: 5 }];
  const [c] = analyseEvents([ev("c", t0)], sparse, S, TZ);
  assert.equal(c!.assessment, "insufficient");
  assert.equal(c!.exclusion!.code, "few_readings");
  assert.match(c!.exclusionText!, /te weinig metingen/);
});

test("GP-014 T40/T41/T42: no causal wording, no double sign, morning value only before food", () => {
  const t0 = Date.UTC(2026, 11, 10, 11, 0);
  const rs = [];
  for (let k = -2; k <= 12; k++) rs.push({ t: t0 + k * 15 * MIN, v: k <= 0 ? 5 : 6 });
  const [mv] = analyseEvents([ev("m", t0, "exercise")], rs, S, TZ);
  assert.equal(mv!.assessment, "little_change");
  const up = rs.map((r) => ({ ...r, v: r.t > t0 ? 8 : 5 }));
  assert.equal(analyseEvents([ev("m", t0, "exercise")], up, S, TZ)[0]!.assessment, "rise");
  const { db, dir, done } = tmpDb();
  try {
    // Breakfast at 05:45, readings 05:30-06:45: only 05:30 counts as morning value before food.
    importRows(db, dir, [
      { ts: "10-12-2026 05:30", type: 0, historic: "5,0" },
      { ts: "10-12-2026 05:45", type: 5, carbs: "40", note: "ontbijt" },
      { ts: "10-12-2026 06:00", type: 0, historic: "9,0" },
      { ts: "10-12-2026 06:15", type: 0, historic: "10,0" },
    ]);
    const d = buildDashboard({ db, tz: TZ, settings: getSettings(db) }, "day", "2026-12-10", localStartUtc("2026-12-12", TZ));
    assert.equal(d.fasting.mean, 5);
    for (const line of d.insights) {
      assert.doesNotMatch(line, /\+−|\+-|daalde −|adrenaline/);
      assert.doesNotMatch(line, /nuchter/i);
    }
  } finally {
    done();
  }
});

test("GP-034: a sample in an unfinished slot cannot fill a missed one or score the day", () => {
  const { db, dir, done } = tmpDb();
  try {
    importRows(db, dir, [{ ts: "10-12-2026 00:20", type: 0, historic: "6,0" }]);
    const start = localStartUtc("2026-12-10", TZ);
    for (const [minute, expected, measured] of [[21, 1, 0], [30, 2, 1]] as const) {
      const d = buildDashboard({ db, tz: TZ, settings: S }, "day", "2026-12-10", start + minute * MIN);
      assert.equal(d.quality.elapsedSlots, expected);
      assert.equal(d.quality.measuredSlots, measured);
      assert.equal(d.quality.representative, false);
      assert.equal(d.stats.n, 1);
      assert.doesNotMatch(d.insights.join(" "), /boven het doel|Geen waarden onder/);
    }
  } finally { done(); }
});

test("GP-045: simultaneous meals preserve both entries but provide no independent response", () => {
  const { db, dir, done } = tmpDb();
  try {
    const date = "2026-12-10";
    importRows(db, dir, fullDay(date, () => "6,0"));
    for (const carbsExtra of [8, 12]) saveEntry(db, null, { date, time: "12:30", carbsExtra }, TZ);
    const d = buildDashboard({ db, tz: TZ, settings: S }, "day", date);
    assert.equal(d.meals.n, 2);
    assert.equal(d.totals.carbs, 20);
    assert.equal(d.meals.assessed, 0);
    assert.equal(d.topRises.length, 0);
    assert.equal(d.events.filter(e => e.exclusion?.code === "simultaneous").length, 2);
  } finally { done(); }
});

test("GP-042: custom bands do not receive standard consensus verdicts", () => {
  const { db, dir, done } = tmpDb();
  try {
    importRows(db, dir, fullDay("2026-12-10", () => "6,0"));
    for (const glucoseUnit of ["mmol","mgdl"] as const) {
      const d = buildDashboard({ db, tz: TZ, settings: { ...S, high: 9, glucoseUnit } }, "day", "2026-12-10");
      assert.equal(d.quality.standardBands, false);
      assert.match(d.insights[0]!, /eigen bereik/);
      assert.doesNotMatch(d.insights.join(" "), /boven het doel|doel </);
    }
  } finally { done(); }
});
