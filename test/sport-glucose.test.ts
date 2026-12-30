/**
 * Sport & glucose (src/analytics/sport-glucose.ts). Synthetic data only: invented workouts and glucose
 * curves, no real health data.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { importFile } from "../src/importers/index.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { libreCsv, type Row } from "./helpers.ts";
import { getSettings, updateSettings } from "../src/settings.ts";
import { saveEntry } from "../src/logbook.ts";
import { MIN, sensorWindow } from "../src/analytics/compute.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import {
  sessionContext, bootstrapDiff, buildSportGlucose, compareConfidence, describeConfidence, groupSessions, intensityOf, nearestValue, sessionGlucose, spearman,
} from "../src/analytics/sport-glucose.ts";
import type { WorkoutRow } from "../src/wellness.ts";
import { TOOLS } from "../src/mcp/tools.ts";

const TZ = "Europe/Amsterdam";

function setup(): { db: Db; dir: string; opts: { rawDir: string; timeZone: string; fileName: string }; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-sg-"));
  const db = openDb(join(dir, "t.db"));
  return { db, dir, opts: { rawDir: join(dir, "raw"), timeZone: TZ, fileName: "test" }, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const w = (id: number, start: number, min: number, over: Partial<WorkoutRow> = {}): WorkoutRow => ({
  id, provider: "suunto", key: null, sport: "Running", label: "Hardlopen", title: null, startUtc: start, endUtc: start + min * MIN, startLocal: "", durationMin: min,
  distanceKm: null, ascentM: null, energyKcal: 300, steps: null, avgHr: 150, maxHr: 180, avgSpeedKmh: null, avgPowerW: null, pte: 3.5, peakEpoc: 60,
  feeling: null, recoveryTimeH: null, vo2max: null, hrSamples: 0, hrSource: null, source: "suunto_api", ...over,
});

test("back-to-back workouts within 30 minutes form one session; later ones do not", () => {
  const t0 = Date.UTC(2026, 11, 8, 18, 0);
  const s = groupSessions([w(2, t0 + 25 * MIN, 60, { sport: "Crossfit" }), w(1, t0, 22), w(3, t0 + 4 * 3_600_000, 30)]);
  assert.deepEqual(s.map((g) => g.map((x) => x.id)), [[1, 2], [3]]);
});

test("intensity comes from training effect, else from time in zones 4-5", () => {
  assert.equal(intensityOf(1.7, 0.5), "low");
  assert.equal(intensityOf(2.3, null), "moderate");
  assert.equal(intensityOf(3.9, 0), "high");
  assert.equal(intensityOf(null, 0.05), "low");
  assert.equal(intensityOf(null, 0.4), "high");
  assert.equal(intensityOf(null, null), null);
});

test("session glucose: start, lowest point, drop, recovery and an honest curve with gaps", () => {
  const s = Date.UTC(2026, 11, 10, 17, 0);
  const e = s + 45 * MIN;
  // 15-minute values: 9 before, falling to 5 at +75 min, back to 9 at +165 min; a gap at +210 and +225.
  const vals: [number, number][] = [[-60, 9.4], [-45, 9.2], [-30, 9.0], [-15, 9.0], [0, 9.0], [15, 8.0], [30, 7.0], [45, 6.0], [60, 5.4], [75, 5.0],
    [90, 5.5], [105, 6.5], [120, 7.5], [135, 8.2], [150, 8.8], [165, 9.1], [180, 9.3], [195, 9.4], [240, 9.0]];
  const rs = vals.map(([m, v]) => ({ t: s + m * MIN + 2 * MIN, v }));
  const { glucose: g, curve } = sessionGlucose(rs, s, e, 3.9, { date: "2026-12-11", lowest: 6.1 });
  assert.equal(g.start, 9);
  assert.equal(g.nadir, 5);
  assert.equal(g.nadirMin, 77);
  assert.equal(g.drop, -4);
  assert.equal(g.recovered, true);
  assert.equal(g.recoverMin, 90);
  // Steepest 30 minutes: 9.0 -> 7.0 (0 to +30) = 4 mmol/L per hour.
  assert.equal(g.fastestFall, 4);
  assert.equal(g.lowReadings, 0);
  assert.equal(g.nightLowest, 6.1);
  assert.equal(curve.length, 21);
  assert.equal(curve[4], 0); // at the start
  assert.equal(curve[9], -4); // +75 min
  // +210 and +225 have no reading within 8 minutes: empty, not interpolated.
  assert.equal(curve[18], null);
  assert.equal(curve[19], null);
  assert.equal(g.quality, "complete");
  assert.equal(nearestValue(rs, s + 210 * MIN), null);
});

test("a session without readings during the workout is insufficient, without a start it has no drop", () => {
  const s = Date.UTC(2026, 11, 10, 17, 0);
  const e = s + 60 * MIN;
  const edges = [{ t: s - 5 * MIN, v: 8 }, { t: e + 5 * MIN, v: 6 }];
  assert.equal(sessionGlucose(edges, s, e, 3.9, { date: "x", lowest: null }).glucose.quality, "insufficient");
  const none = sessionGlucose([{ t: s + 30 * MIN, v: 6 }], s, e, 3.9, { date: "x", lowest: null }).glucose;
  assert.equal(none.start, null);
  assert.equal(none.drop, null);
  assert.equal(none.quality, "insufficient");
});

test("bootstrap interval is deterministic and confidence labels follow group sizes", () => {
  const a = [-1, -0.5, -1.2, -0.8, -0.9, -1.1];
  const b = [-3, -2.5, -3.2, -2.8, -2.9, -3.1];
  const d1 = bootstrapDiff(a, b);
  assert.deepEqual(d1, bootstrapDiff(a, b));
  assert.ok(d1.value < 0 && d1.high < 0 && d1.low <= d1.value);
  assert.equal(compareConfidence(6, 6, d1), "pattern");
  assert.equal(compareConfidence(10, 12, d1), "pattern");
  assert.equal(compareConfidence(3, 4, d1), "indication");
  assert.equal(compareConfidence(2, 9, d1), "insufficient");
  assert.equal(compareConfidence(8, 8, { low: -1, high: 0.5 }), "indication");
  assert.equal(describeConfidence(2), "insufficient");
  assert.equal(describeConfidence(4), "indication");
  assert.equal(describeConfidence(7), "indication");
});

test("Spearman: monotone data gives rho 1, too few pairs give nothing", () => {
  assert.equal(spearman([1, 2, 3, 4, 5], [2, 4, 8, 16, 32])!.value, 1);
  assert.equal(spearman([1, 2, 3], [3, 2, 1]), null);
  const r = spearman([1, 2, 3, 4, 5, 6, 7, 8], [8, 7, 6, 5, 4, 3, 2, 1])!;
  assert.ok(r.value < -0.99 && r.high < 0);
});

/** Synthetic Libre history: 8 mmol/L, with a dip of `dip` after each given workout start. */
function glucoseRows(fromUtc: number, toUtc: number, dips: { start: number; dip: number }[]): Row[] {
  const rows: Row[] = [];
  for (let t = fromUtc; t < toUtc; t += 15 * MIN) {
    let v = 8;
    for (const d of dips) {
      const m = (t - d.start) / MIN;
      if (m >= 0 && m <= 180) v -= d.dip * Math.sin((Math.PI * m) / 180);
    }
    const local = new Date(t + 60 * MIN); // CET in December
    const p = (x: number) => String(x).padStart(2, "0");
    rows.push({ ts: `${p(local.getUTCDate())}-${p(local.getUTCMonth() + 1)}-${local.getUTCFullYear()} ${p(local.getUTCHours())}:${p(local.getUTCMinutes())}`, type: 0, historic: v.toFixed(1).replace(".", ",") });
  }
  return rows;
}

const zones = (z4: number) => ({ heart_rate_zones: [{ zone: 1, time_s: 600 }, { zone: 2, time_s: 600 }, { zone: 3, time_s: 300 }, { zone: 4, time_s: z4 }, { zone: 5, time_s: 0 }] });

function seed(db: Db, dir: string, opts: { rawDir: string; timeZone: string; fileName: string }) {
  // Twelve sessions over twelve days, alternating hard runs (bigger dip) and easy rides; one run+CrossFit pair.
  const workouts: Record<string, unknown>[] = [];
  const dips: { start: number; dip: number }[] = [];
  for (let i = 0; i < 12; i++) {
    const day = 1 + i;
    const hard = i % 2 === 0;
    const start = `2026-12-${String(day).padStart(2, "0")}T18:00:00+01:00`;
    workouts.push({
      workout_key: `a${String(i).padStart(23, "0")}`, sport: hard ? "Running" : "Cycling", activity_id: hard ? 1 : 2, start, duration_s: 1800,
      summary: { pte: hard ? 3.6 : 1.6, peak_epoc: hard ? 70 : 10 }, intensity: zones(hard ? 600 : 0),
    });
    dips.push({ start: Date.parse(start), dip: hard ? 3 : 1 });
  }
  workouts.push({ workout_key: "f".repeat(24), sport: "Crossfit", activity_id: 54, start: "2026-12-01T18:40:00+01:00", duration_s: 3600, summary: { pte: 2 } });
  importSuuntoData(db, { workouts }, opts);
  const csv = join(dir, "g.csv");
  writeFileSync(csv, libreCsv(glucoseRows(Date.UTC(2026, 10, 30, 23, 0), Date.UTC(2026, 11, 15, 23, 0), dips)));
  importFile(db, csv, { rawDir: opts.rawDir, timeZone: TZ });
}

test("end to end: sessions, patterns with n and labels, unknown context without a log", () => {
  const { db, dir, opts, done } = setup();
  try {
    seed(db, dir, opts);
    saveEntry(db, null, { date: "2026-12-03", time: "16:30", carbsExtra: 40 }, TZ);
    const sg = buildSportGlucose({ db, tz: TZ, settings: getSettings(db) }, "2026-12-01", "2026-12-15");
    assert.equal(sg.dataQuality.workouts, 13);
    assert.equal(sg.dataQuality.sessions, 12, "run + CrossFit is one session");
    const pair = sg.sessions.find((s) => s.workoutIds.length === 2)!;
    assert.match(pair.label, /\+/);
    assert.equal(pair.zones, null, "zones only when every part has them");
    const run = sg.sessions.find((s) => s.localDate === "2026-12-03")!;
    assert.equal(run.intensity, "high");
    assert.ok(run.glucose.drop! <= -2.5, `drop ${run.glucose.drop}`);
    assert.equal(run.context.known, true);
    assert.equal(run.context.carbsBefore, 40);
    const ride = sg.sessions.find((s) => s.localDate === "2026-12-04")!;
    assert.equal(ride.context.known, false);
    assert.equal(ride.context.carbsBefore, null, "no log is unknown, not zero");
    // Sports with one session (the run + CrossFit pair) are counted, not described as a group or a curve.
    const bySport = sg.patterns.find((p) => p.id === "bySport")!;
    assert.ok(bySport.groups.every((g) => g.n >= 2));
    assert.ok(sg.curves.bySport.every((c) => c.n >= 2));
    assert.match(bySport.text, /één sessie \(1\)/);
    const intensity = sg.patterns.find((p) => p.id === "intensity")!;
    assert.deepEqual(intensity.groups.map((g) => g.n), [6, 6]);
    assert.ok(intensity.diff!.high < 0, "hard sessions dropped more in this synthetic set");
    assert.equal(intensity.confidence, "pattern");
    assert.match(intensity.text, /n=6/);
    const carbs = sg.patterns.find((p) => p.id === "carbsBefore")!;
    assert.equal(carbs.confidence, "insufficient");
    assert.equal(sg.catalog.find((c) => c.id === "carbsBefore")!.status, "needsLogging");
    assert.equal(sg.curves.all!.n, 12);
    assert.equal(sg.curves.byIntensity.length, 2);
    assert.equal(sg.curvesEnd.all!.n, 12);
    assert.equal(run.curveEnd.length, 21);
    // Aligned on the end: 0 min after the end is later than 0 min after the start, so further down the dip.
    assert.ok(run.curveEnd[4]! < run.curve[4]!);
    // No advice in any generated text.
    for (const p of sg.patterns) assert.doesNotMatch(p.text, /advies|advice|moet |should|bolus van|eet /i);
  } finally {
    done();
  }
});

test("texts follow language and glucose unit", () => {
  const { db, dir, opts, done } = setup();
  try {
    seed(db, dir, opts);
    updateSettings(db, { language: "en", glucoseUnit: "mgdl" });
    const sg = buildSportGlucose({ db, tz: TZ, settings: getSettings(db) }, "2026-12-01", "2026-12-15");
    const overall = sg.patterns.find((p) => p.id === "overall")!;
    assert.match(overall.text, /mg\/dL/);
    assert.match(overall.text, /sessions/);
    assert.doesNotMatch(overall.text, /mmol/);
  } finally {
    done();
  }
});

test("MCP tool get_sport_glucose_insights: patterns with confidence, curves only on request, period limit", () => {
  const { db, dir, opts, done } = setup();
  try {
    seed(db, dir, opts);
    const cfg = { rawDir: opts.rawDir, timeZone: TZ, targetLow: 3.9, targetHigh: 10 } as never;
    const now = () => localStartUtc("2026-12-15", TZ) + 12 * 3_600_000;
    const tool = TOOLS.find((t) => t.name === "get_sport_glucose_insights")!;
    assert.equal(tool.scope, "glidepath.read");
    const r = tool.run({ from: "2026-12-01", to: "2026-12-14" }, { db, cfg, clientId: "c", now }).result as Record<string, unknown>;
    const patterns = r.patterns as { id: string; confidence: string; text: string }[];
    assert.ok(patterns.length >= 8);
    assert.ok(patterns.every((p) => typeof p.confidence === "string"));
    assert.equal((r.sessions as unknown[]).length, 12);
    assert.equal(r.curves, undefined);
    const c = tool.run({ from: "2026-12-01", to: "2026-12-14", include_curves: true, include_sessions: false }, { db, cfg, clientId: "c", now }).result as Record<string, unknown>;
    assert.ok(c.curves);
    assert.equal(c.sessions, undefined);
    assert.throws(() => tool.run({ from: "2026-01-01", to: "2026-12-14" }, { db, cfg, clientId: "c", now }), /1 to 92 days/);
    assert.throws(() => tool.run({ include_curves: "yes" }, { db, cfg, clientId: "c", now }), /boolean/);
  } finally {
    done();
  }
});

test("GP-037: no cross-inference between medication, missing food, phases and explicit zero", () => {
  const start = Date.UTC(2026, 11, 10, 23, 10);
  const base = { key: "t", source: "log", kind: "meal", t: start - 60 * MIN, description: "x", carbs: null,
    bolus: null, basal: null, otherInsulin: null, exerciseMin: null, libreRecordId: null, logEntryId: null, loggedGlucose: null } as const;
  const ctx = (rows: Parameters<typeof sessionContext>[0]) => sessionContext(rows, start, start + 40 * MIN);
  assert.equal(ctx([base]).carbsBefore, null);
  assert.equal(ctx([{ ...base, kind: "insulin", bolus: 2 }]).known, false);
  assert.equal(ctx([{ ...base, carbs: 0 }]).known, true);
  assert.equal(ctx([{ ...base, carbs: 0 }]).bolusBefore, null);
  const c = ctx([base, { ...base, carbs: 19 }, { ...base, t: start, carbs: 20, carbsQuality: "estimated" }]);
  assert.equal(c.known, false);
  assert.equal(c.carbsBefore, 19);
  assert.equal(c.intake.during.estimated, 1);
  assert.equal(c.carbsAfter, null);
});

test("GP-041: sparse nights and long gaps cannot qualify by count alone", () => {
  const rows = Array.from({ length: 24 }, (_, i) => ({ t: i * 15 * MIN, v: 6 }));
  assert.equal(sensorWindow(rows, 0, 360 * MIN).adequate, true);
  assert.equal(sensorWindow(rows.slice(0, 1), 0, 360 * MIN).adequate, false);
  assert.equal(sensorWindow(rows.filter((_, i) => i < 10 || i > 12), 0, 360 * MIN).adequate, false);
  assert.equal(describeConfidence(100), "indication");
});

test("GP-041: a second session on one date cannot increase independent sample size", () => {
  const { db, dir, opts, done } = setup();
  try {
    seed(db, dir, opts);
    importSuuntoData(db, { workouts: [{ workout_key: "c".repeat(24), sport: "Running", activity_id: 1,
      start: "2026-12-05T07:00:00+01:00", duration_s: 1800 }] }, opts);
    const sg = buildSportGlucose({ db, tz: TZ, settings: getSettings(db) }, "2026-12-01", "2026-12-14");
    assert.equal(sg.sessions.length, 13);
    assert.equal(sg.dataQuality.complete, 13);
    assert.equal(sg.dataQuality.withGlucose, 12);
    assert.equal(sg.sessions.filter(s => s.inComparison && s.localDate === "2026-12-05").length, 1);
  } finally { done(); }
});
