import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { suuntoTimeline, todayHeartRate } from "../src/analytics/suunto-timeline.ts";
import { deletePreview, deleteRange, exportData } from "../src/privacy.ts";
import { importFile } from "../src/importers/index.ts";
import { importSuuntoData, SUUNTO_BUNDLE_FORMAT } from "../src/importers/suunto-api.ts";
import { sleepNights, syncStatus, wellnessDays } from "../src/wellness.ts";
import { buildSport } from "../src/analytics/sport.ts";
import { loadEvents } from "../src/analytics/events.ts";
import { getSettings } from "../src/settings.ts";
import { TOOLS } from "../src/mcp/tools.ts";
import { libreCsv, suuntoJson } from "./helpers.ts";

const TZ = "Europe/Amsterdam";
// Synthetic data shaped like the Suunto connector's answers. No real health data.
const KEY = "0123456789abcdef01234567";

function workout(over: Record<string, unknown> = {}) {
  return {
    workout_key: KEY,
    sport: "Running",
    activity_id: 1,
    start: "2026-12-11T19:00:00+01:00",
    end: "2026-12-11T19:30:00+01:00",
    duration_s: 1800,
    distance: 5.01,
    ascent: 8,
    descent: 9,
    avg_speed: 10,
    avg_hr: 150,
    max_hr: 180,
    energy_kcal: 400,
    steps: 5000,
    recovery_time_h: 10,
    summary: {
      pte: 3.5,
      peak_epoc: 90,
      feeling: 4,
      avg_power_w: 240,
      gear: { name: "Suunto Vertical", serial_number: "999999999999", software_version: "2.50.28" },
      exercise_id: "123",
    },
    start_position: { lat: 52.1, lon: 5.1 },
    intensity: { heart_rate_zones: [{ zone: 1, time_s: 100, lower_limit: 0 }] },
    fitness: { vo2_max: 40 },
    samples: {
      heart_rate: { unit: "bpm", points: Array.from({ length: 31 }, (_, i) => ({ t: i * 60, v: 120 + i })) },
      altitude: { points: [{ t: 0, v: 5 }, { t: 900, v: 7 }] },
      location: { points: [{ t: 0, lat: 52.1, lon: 5.1 }] },
    },
    ...over,
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-suunto-api-"));
  const db = openDb(join(dir, "t.db"));
  const opts = { rawDir: join(dir, "raw"), timeZone: TZ, fileName: "test" };
  return { dir, db, opts };
}

test("workout import stores summary, details and HR, drops serials and GPS, and is idempotent", () => {
  const { db, opts } = setup();
  const s1 = importSuuntoData(db, { workouts: [workout()] }, opts);
  assert.equal(s1.report.workouts.new, 1);
  const a = db.prepare("SELECT * FROM activity").get() as Record<string, unknown>;
  assert.equal(a.sport, "Running");
  assert.equal(a.distance_m, 5010);
  assert.equal(a.pte, 3.5);
  assert.equal(a.feeling, 4);
  assert.equal(a.vo2max, 40);
  assert.equal(a.hr_samples, 31);
  assert.equal(a.hr_source, "suunto_api");
  assert.equal(a.device_model, "Suunto Vertical");
  const all = JSON.stringify(db.prepare("SELECT * FROM source_record").all()) + String(a.details_json);
  assert.ok(!all.includes("999999999999") && !all.includes("52.1") && !all.includes("exercise_id"));
  const raw = readdirSync(opts.rawDir).map((f) => readFileSync(join(opts.rawDir, f), "utf8")).join("");
  assert.ok(!raw.includes("999999999999") && !raw.includes("52.1"), "raw copy is sanitised too");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM activity_stream WHERE stream = 'altitude'").get() as { n: number }).n, 2);

  const s2 = importSuuntoData(db, { workouts: [workout()] }, opts);
  assert.equal(s2.report.workouts.unchanged, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM activity").get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM hr_sample").get() as { n: number }).n, 31);

  // A list item (no details) later does not wipe the details.
  const { summary: _s, samples: _x, intensity: _i, fitness: _f, ...listItem } = workout();
  importSuuntoData(db, { workouts: [listItem] }, opts);
  const b = db.prepare("SELECT pte, details_json FROM activity").get() as { pte: number; details_json: string };
  assert.equal(b.pte, 3.5);
  assert.ok(b.details_json.includes("heart_rate_zones"));
});

test("a workout already imported from a Suunto app JSON is enriched, its 1 s HR stays", () => {
  const { dir, db, opts } = setup();
  const f = join(dir, "w.json");
  writeFileSync(f, suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 600, hrHz: () => 2.5 }));
  importFile(db, f, { rawDir: opts.rawDir, timeZone: TZ });
  const s = importSuuntoData(db, { workouts: [workout({ start: "2026-12-11T19:00:20+01:00" })] }, opts);
  assert.equal(s.report.workouts.enriched, 1);
  const rows = db.prepare("SELECT sport, hr_source, hr_samples, suunto_workout_key FROM activity").all() as { sport: string; hr_source: string; hr_samples: number; suunto_workout_key: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.sport, "Running");
  assert.equal(rows[0]!.hr_source, "suunto_json");
  assert.ok(rows[0]!.hr_samples > 500);
  assert.equal(rows[0]!.suunto_workout_key, KEY);
});

test("day sections merge into one row and refresh; sleeps combine per night", () => {
  const { db, opts } = setup();
  importSuuntoData(db, {
    daily_activity: [{ date: "2026-12-15", steps: 11108, energy_kcal: 1588 }],
    recovery_days: [{ start: "2026-12-15T00:00:00+01:00", end: "2026-12-16T00:00:00+01:00", balance_pct_avg: 65, balance_pct_min: 22, balance_pct_max: 99, stress_states: { relaxing: 14, passive: 21, active: 13 } }],
    activity_days: [{ start: "2026-12-15T00:00:00+01:00", hr_avg: 70, hr_min: 48, hr_max: 180, steps: 1, energy_kcal: 1 }],
    activity_hours: [{ start: "2026-12-15T07:00:00+01:00", end: "2026-12-15T08:00:00+01:00", hr_avg: 76, steps: 155 }],
    recovery_hours: [{ start: "2026-12-15T07:00:00+01:00", balance_pct_avg: 80, stress_states: { relaxing: 2 } }],
    sleeps: [
      { date: "2026-12-16", is_nap: false, bedtime_start: "2026-12-15T23:00:00+01:00", bedtime_end: "2026-12-16T01:00:00+01:00", duration_s: 7200, deep_s: 1200, hr_avg: 60, hr_min: 58, hrv_avg_ms: 64, quality_score: 76 },
      { date: "2026-12-16", is_nap: false, bedtime_start: "2026-12-16T01:10:00+01:00", bedtime_end: "2026-12-16T07:10:00+01:00", duration_s: 21600, deep_s: 3600, hr_avg: 56, hr_min: 54, hrv_avg_ms: 68, quality_score: 88 },
      { date: "2026-12-16", is_nap: true, bedtime_start: "2026-12-16T14:00:00+01:00", bedtime_end: "2026-12-16T14:20:00+01:00", duration_s: 1200 },
    ],
  }, opts);
  const d = wellnessDays(db, "2026-12-15", "2026-12-16").get("2026-12-15")!;
  assert.equal(d.steps, 11108, "steps from daily_activity win over the day sample");
  assert.equal(d.hrMin, 48);
  assert.equal(d.balanceAvg, 65);
  assert.deepEqual(d.stress, { relaxing: 14, active: 13, passive: 21, stressful: 0 });
  const h = db.prepare("SELECT hr_avg, steps, balance_avg, local_hour FROM wellness_hour").get() as Record<string, number>;
  assert.deepEqual({ ...h }, { hr_avg: 76, steps: 155, balance_avg: 80, local_hour: 7 });

  importSuuntoData(db, { daily_activity: [{ date: "2026-12-15", steps: 12000 }] }, opts);
  const d2 = wellnessDays(db, "2026-12-15", "2026-12-16").get("2026-12-15")!;
  assert.equal(d2.steps, 12000);
  assert.equal(d2.energyKcal, 1588, "fields not sent again are kept");

  const n = sleepNights(db, "2026-12-16", "2026-12-17").get("2026-12-16")!;
  assert.equal(n.periods, 2);
  assert.equal(n.durationS, 28800);
  assert.equal(n.deepS, 4800);
  assert.equal(n.hrMin, 54);
  assert.equal(n.quality, 85);
  assert.equal(n.napS, 1200);
  const again = importSuuntoData(db, { sleeps: [{ date: "2026-12-16", bedtime_start: "2026-12-15T23:00:00+01:00", bedtime_end: "2026-12-16T01:00:00+01:00", duration_s: 7200 }] }, opts);
  assert.equal(again.report.sleeps.updated, 1);
  assert.equal(syncStatus(db).sleep.sessions, 3);
});

test("bad items are rejected, the rest is imported; empty input is refused", () => {
  const { db, opts } = setup();
  const s = importSuuntoData(db, { workouts: [workout(), workout({ workout_key: "zz", start: "yesterday" })], daily_activity: [{ date: "15-12-2026" }] }, opts);
  assert.equal(s.status, "partial");
  assert.equal(s.rowsRejected, 2);
  assert.equal(s.report.workouts.new, 1);
  assert.throws(() => importSuuntoData(db, {}, opts), /nothing to import/);
  const imp = importSuuntoData(db, { workouts: [workout({ workout_key: "1123456789abcdef01234567", units: { distance: "mi" } })] }, opts);
  assert.match(imp.report.rejected[0]!.reason, /metric/);
});

test("workouts become exercise moments and get a glucose reaction", () => {
  const { dir, db, opts } = setup();
  const lv = join(dir, "lv.csv");
  writeFileSync(lv, libreCsv([
    { ts: "11-12-2026 18:45", type: 0, historic: "8,0" },
    { ts: "11-12-2026 19:00", type: 0, historic: "8,0" },
    { ts: "11-12-2026 19:15", type: 0, historic: "7,0" },
    { ts: "11-12-2026 19:30", type: 0, historic: "6,0" },
    { ts: "11-12-2026 20:00", type: 0, historic: "5,0" },
  ]));
  importFile(db, lv, { rawDir: opts.rawDir, timeZone: TZ });
  importSuuntoData(db, { workouts: [workout()] }, opts);
  const ev = loadEvents(db, TZ, 0, Date.parse("2027-01-01"), { includeLibre: true, insulinUse: () => null });
  const w = ev.find((e) => e.source === "suunto")!;
  assert.equal(w.kind, "exercise");
  assert.equal(w.exerciseMin, 30);
  assert.match(w.description, /Hardlopen/);
  const settings = getSettings(db, { low: 3.9, high: 10 });
  const o = buildSport({ db, tz: TZ, settings }, "2026-12-11", "2026-12-12");
  assert.equal(o.workouts.length, 1);
  assert.equal(o.workouts[0]!.glucose.start, 8);
  assert.equal(o.workouts[0]!.glucose.end, 6);
  assert.equal(o.workouts[0]!.glucose.change, -2);
  assert.equal(o.workouts[0]!.glucose.lowest6h, 5);
  assert.equal(o.summary.minutes, 30);
  assert.equal(o.days[0]!.workouts.n, 1);
});

test("a bundle file goes through the normal upload importer", () => {
  const { dir, db, opts } = setup();
  const f = join(dir, "suunto-bundle.json");
  writeFileSync(f, JSON.stringify({ format: SUUNTO_BUNDLE_FORMAT, workouts: [workout()], daily_activity: [{ date: "2026-12-11", steps: 9000 }] }));
  const s = importFile(db, f, { rawDir: opts.rawDir, timeZone: TZ });
  assert.equal(s.sourceType, "suunto_api");
  assert.equal(s.rowsTotal, 2);
  assert.equal((db.prepare("SELECT source_type FROM import_job").get() as { source_type: string }).source_type, "suunto_api");
});

test("MCP tools: import needs its own scope and reports counts; status lists keys", () => {
  const { dir, db } = setup();
  const cfg = { rawDir: join(dir, "raw"), timeZone: TZ, targetLow: 3.9, targetHigh: 10 } as never;
  const imp = TOOLS.find((t) => t.name === "import_suunto_data")!;
  assert.equal(imp.scope, "glidepath.import");
  const now = () => Date.parse("2026-12-12T12:00:00Z");
  const r = imp.run({ workouts: [workout()] }, { db, cfg, clientId: "c", now });
  assert.equal((r.result as { workouts: { new: number } }).workouts.new, 1);
  assert.throws(() => imp.run({ bogus: [] }, { db, cfg, clientId: "c", now }), /unknown section/);
  const st = TOOLS.find((t) => t.name === "get_suunto_sync_status")!.run({}, { db, cfg, clientId: "c", now });
  assert.equal((st.result as { recentWorkouts: { workoutKey: string }[] }).recentWorkouts[0]!.workoutKey, KEY);
  const sp = TOOLS.find((t) => t.name === "get_sport_and_recovery")!.run({ from: "2026-12-11", to: "2026-12-11" }, { db, cfg, clientId: "c", now });
  assert.equal((sp.result as { workouts: unknown[] }).workouts.length, 1);
});

test("a Suunto app JSON imported after the API sync merges into the synced workout", () => {
  const { dir, db, opts } = setup();
  importSuuntoData(db, { workouts: [workout()] }, opts);
  const f = join(dir, "w.json");
  writeFileSync(f, suuntoJson({ start: "2026-12-11T19:00:10.000+01:00", durationS: 600, hrHz: () => 2.5 }));
  const s = importFile(db, f, { rawDir: opts.rawDir, timeZone: TZ });
  assert.equal((s.report as { mergedWithSuuntoWorkout: boolean }).mergedWithSuuntoWorkout, true);
  const rows = db.prepare("SELECT hr_source, hr_samples, sport FROM activity").all() as { hr_source: string; hr_samples: number; sport: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.hr_source, "suunto_json");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM hr_sample").get() as { n: number }).n, rows[0]!.hr_samples);
  assert.equal(rows[0]!.sport, "Running");
});

test("individual watch samples keep UTC offsets, stay out of hourly totals and respect export and deletion", t => {
  const { db, opts } = setup();
  t.after(() => db.close());
  const points = [
    { start: "2026-10-25T02:10:00+02:00", hr_avg: 70, samples: 1, steps: 123, unrelated: "remove" },
    { start: "2026-10-25T02:10:00+01:00", hr_avg: 66, samples: 1 },
    { start: "2026-10-26T01:10:00+01:00", hr_avg: 68, samples: 1 },
  ];
  const payload = { activity_samples: points };
  const result = importSuuntoData(db, payload, opts);
  assert.equal(result.report.heartRateSamples, 3);
  assert.equal(result.rowsNew, 3);
  const raw = readFileSync(join(opts.rawDir, readdirSync(opts.rawDir)[0]!), "utf8");
  assert.doesNotMatch(raw, /unrelated|steps/);
  const again = importSuuntoData(db, payload, opts);
  assert.equal(again.rowsDuplicate, 3);
  assert.equal(syncStatus(db).hours.count, 0);
  assert.equal(syncStatus(db).heartRateSamples.count, 3);
  const range = { from: "2026-10-25", to: "2026-10-26" };
  assert.equal(exportData(db, TZ, range).tables.wellness_hr_sample!.length, 2);
  const plan = deletePreview(db, TZ, range);
  assert.equal(plan.rows.find(r => r.table === "wellness_hr_sample")?.rows, 2);
  assert.ok(plan.importJobs[0]?.alsoOutsideRange);
  assert.equal(deleteRange(db, TZ, opts.rawDir, range).rows.wellness_hr_sample, 2);
  assert.equal(importSuuntoData(db, payload, opts).report.skippedDeleted, 2);
  assert.equal(syncStatus(db).heartRateSamples.count, 1);
});

test("reject hourly aggregates, invalid offsets and impossible watch values in a raw bundle", t => {
  const { db, opts } = setup();
  t.after(() => db.close());
  const p = { start: "2026-12-11T12:10:00+01:00", hr_avg: 62, samples: 1 };
  const result = importSuuntoData(db, { activity_samples: [
    { ...p, end: "2026-12-11T13:10:00+01:00" }, { ...p, samples: 6 }, { ...p, hr_avg: 999 },
    { ...p, start: "2026-12-11T12:10:00" }, { ...p, hr_avg: null }, p, p,
  ] }, opts);
  assert.equal(result.rowsRejected, 6);
  assert.equal(result.status, "partial");
  assert.equal(syncStatus(db).heartRateSamples.count, 1);
});

test("sleep uses separate watch records across midnight and gaps, not inferred stages or a fixed 24 hours", t => {
  const { db, opts } = setup();
  t.after(() => db.close());
  const ctx = { db, tz: TZ, settings: getSettings(db) };
  importSuuntoData(db, {
    sleeps: [
      { bedtime_start: "2026-03-28T20:35:00+01:00", bedtime_end: "2026-03-29T01:00:00+01:00", hr_avg: 60 },
      { bedtime_start: "2026-03-29T01:30:00+01:00", bedtime_end: "2026-03-29T09:05:00+02:00", hrv_avg_ms: 52 },
      { bedtime_start: "2026-03-29T15:00:00+02:00", bedtime_end: "2026-03-29T15:30:00+02:00", is_nap: true },
    ],
  }, opts);
  const now = Date.parse("2026-11-01T10:00:00Z");
  const night = suuntoTimeline(ctx, { mode: "night", date: "2026-03-29" }, now)!;
  assert.equal(night.from, Date.parse("2026-03-28T20:00:00+01:00"));
  // The graph includes both post-wake hours for a late sleep, across the DST change.
  assert.equal(night.to, Date.parse("2026-03-29T12:00:00+02:00"));
  assert.equal(night.sleeps.length, 2);
  assert.equal(night.sleeps[1]!.start - night.sleeps[0]!.end, 30 * 60_000);
  assert.equal(night.sleeps[1]!.hrv, 52);
  assert.deepEqual([night.watch, night.hours, night.training], [[], [], []]);
  const spring = suuntoTimeline(ctx, { mode: "day", date: "2026-03-29" }, now)!;
  const autumn = suuntoTimeline(ctx, { mode: "day", date: "2026-10-25" }, now)!;
  assert.ok(spring.sleeps.at(-1)?.nap);
  assert.deepEqual([spring, autumn].map(d => (d.to - d.from) / 3600000), [23, 25]);
});

test("training HR takes precedence by minute, hourly fallback is separate, and no data from the future leaks", t => {
  const { db, opts } = setup();
  t.after(() => db.close());
  const ctx = { db, tz: TZ, settings: getSettings(db) };
  const p = (h: string) => ({ start: `2026-12-11T${h}:00+01:00`, hr_avg: 70, samples: 1 });
  importSuuntoData(db, { workouts: [workout()], activity_samples: ["18:10", "19:10", "19:40", "21:15"].map(p),
    activity_hours: ["18:00", "19:00", "20:00"].map(p) }, opts);
  const now = Date.parse("2026-12-11T21:00:00+01:00");
  const d = suuntoTimeline(ctx, { mode: "training", id: 1 }, now)!;
  assert.equal(d.from, Date.parse("2026-12-11T18:00:00+01:00"));
  assert.equal(d.to, Date.parse("2026-12-11T21:30:00+01:00"));
  assert.equal(d.training.length, 1);
  assert.equal(d.training[0]!.points.length, 31);
  assert.equal(d.training[0]!.points[10]!.v, 130);
  assert.deepEqual(d.watch.map(r => r.t), ["18:10","19:40"].map(h => Date.parse(p(h).start)));
  assert.deepEqual(d.hours, [{ start: now - 3600000, end: now, v: 70 }]);
  assert.equal(suuntoTimeline(ctx, { mode: "training", id: 999 }, now), null);
  const cur = d.training[0]!.points[10]!;
  assert.equal(cur.t, Date.parse(p("19:10").start));
  const today = todayHeartRate(ctx, d.from, d.to, now);
  assert.deepEqual(today.training, d.training);
  assert.deepEqual(today.watch, d.watch);
  assert.deepEqual(today.hours, d.hours);
  assert.deepEqual(today.latest, { t: Date.parse(p("19:40").start), v: 70, source: "watch", provider: "suunto" });
  const midRun = todayHeartRate(ctx, d.from, d.to, cur.t);
  assert.deepEqual(midRun.latest, { t: cur.t, v: 130, source: "training", provider: "suunto" });
  assert.ok(midRun.training[0]!.points.every(q => q.t <= cur.t));
  // Neither hourly summaries nor old samples serve as a current reading.
  const nextDay = todayHeartRate(ctx, d.from, d.to, now + 26 * 3600000);
  assert.equal(nextDay.latest, null);
  assert.equal(nextDay.training.length, 1);
});
