import { selectTypes } from "../src/insulin.ts";
import { getTimeline } from "../src/timeline.ts";
import { buildSportGlucose } from "../src/analytics/sport-glucose.ts";
/**
 * Regression tests for the sport, sleep and Suunto findings of the review of 2026-12-17
 * (GP-015 to GP-021). Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { importFile } from "../src/importers/index.ts";
import { libreCsv, type Row } from "./helpers.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { createLogRemoval, logVersion } from "../src/moment-removal.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { listWorkouts, workoutGlucose } from "../src/wellness.ts";
import { buildSport } from "../src/analytics/sport.ts";
import { buildDashboard, loadRange } from "../src/analytics/dashboard.ts";
import { getSettings, updateSettings } from "../src/settings.ts";
import { deleteEntry, getEntry, saveEntry } from "../src/logbook.ts";
import { RefDataError, seedReference } from "../src/reference.ts";
import { loadEvents } from "../src/analytics/events.ts";
import { addWorkoutEntry, changeWorkoutLink, workoutPlans, workoutReport } from "../src/workout-links.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { MIN } from "../src/analytics/compute.ts";

const TZ = "Europe/Amsterdam";
const KEY_A = "aaaaaaaaaaaaaaaaaaaaaaaa";
const KEY_B = "bbbbbbbbbbbbbbbbbbbbbbbb";

function setup(): { db: Db; opts: { rawDir: string; timeZone: string; fileName: string }; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-sport-"));
  const db = openDb(join(dir, "t.db"));
  return { db, opts: { rawDir: join(dir, "raw"), timeZone: TZ, fileName: "test" }, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const wk = (key: string, start: string, durationS: number, over: Record<string, unknown> = {}) => ({
  workout_key: key, sport: "Running", activity_id: 1, start, duration_s: durationS, distance: 5, ...over,
});

// ---------- GP-015 during vs after ----------

test("GP-015 T43/T44: the lowest value after a workout excludes the workout; no inside points means no change", () => {
  const s = Date.UTC(2026, 11, 10, 11, 0);
  const e = s + 60 * MIN;
  const rs = [
    { t: s - 10 * MIN, v: 7 }, { t: s + 30 * MIN, v: 3 }, { t: e, v: 7 }, { t: e + 30 * MIN, v: 6 }, { t: e + 60 * MIN, v: 8 },
  ];
  const g = workoutGlucose(rs, s, e);
  assert.equal(g.lowestDuring, 3);
  assert.equal(g.lowestAfter6h, 6);
  // T44: only -5 min and end +5 min.
  const edges = [{ t: s - 5 * MIN, v: 9 }, { t: e + 5 * MIN, v: 4 }];
  const g2 = workoutGlucose(edges, s, e);
  assert.equal(g2.change, null);
  assert.equal(g2.incomplete, "geen metingen tijdens de training");
});

// ---------- GP-016 corrected workout ----------

test("GP-016 T46/T47: a corrected workout takes the new start, duration and distance; replays converge", () => {
  const { db, opts, done } = setup();
  try {
    importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800, { distance: 5 })] }, opts);
    const r = importSuuntoData(db, {
      workouts: [wk(KEY_A, "2026-12-10T12:15:00+01:00", 3600, { distance: 11, samples: { heart_rate: { points: [{ t: 0, v: 100 }, { t: 60, v: 110 }] } } })],
    }, opts);
    assert.equal(r.report.workouts.updated, 1);
    const rows = db.prepare("SELECT start_utc AS s, duration_s AS d, distance_m AS m FROM activity").all() as { s: number; d: number; m: number }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.s, Date.parse("2026-12-10T12:15:00+01:00"));
    assert.equal(rows[0]!.d, 3600);
    assert.equal(rows[0]!.m, 11000);
    // Both versions are kept as source records.
    const revs = (db.prepare("SELECT COUNT(*) AS n FROM source_record WHERE record_kind = 'workout'").get() as { n: number }).n;
    assert.equal(revs, 2);
    // T47: the same connector workout twice is unchanged.
    const again = importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:15:00+01:00", 3600, { distance: 11 })] }, opts);
    assert.equal(again.report.workouts.unchanged, 1);
  } finally {
    done();
  }
});

// ---------- GP-017 one log line, one workout ----------

test("GP-017 T49: one logged exercise matches one workout; minutes agree on dashboard and sport", () => {
  const { db, opts, done } = setup();
  try {
    importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800), wk(KEY_B, "2026-12-10T12:45:00+01:00", 1800)] }, opts);
    saveEntry(db, null, { date: "2026-12-10", time: "12:00", exerciseMin: 30, exerciseType: "hardlopen" }, TZ);
    const ctx = { db, tz: TZ, settings: getSettings(db) };
    const d = buildDashboard(ctx, "day", "2026-12-10", localStartUtc("2026-12-12", TZ));
    const sp = buildSport(ctx, "2026-12-10", "2026-12-11");
    assert.equal(d.totals.exerciseMin, 60);
    assert.equal(sp.days[0]!.workouts.minutes, 60);
    assert.equal(sp.summary.workouts, 2);
    const logged = d.events.find((e) => e.source === "log")!;
    assert.deepEqual(logged.exclusion, { code: "same_workout", params: {} });
    assert.equal(logged.exclusionText, "zelfde training als op je horloge");
  } finally {
    done();
  }
});

// ---------- GP-018 sleep gaps ----------

test("GP-018 T52: awake time between sleep periods is not sleep", () => {
  const { db, opts, done } = setup();
  try {
    importSuuntoData(db, {
      sleeps: [
        { date: "2026-12-10", bedtime_start: "2026-12-10T00:00:00+01:00", bedtime_end: "2026-12-10T01:00:00+01:00", duration_s: 3600 },
        { date: "2026-12-10", bedtime_start: "2026-12-10T03:00:00+01:00", bedtime_end: "2026-12-10T06:00:00+01:00", duration_s: 10800 },
      ],
    }, opts);
    const csv = join(opts.rawDir, "..", "g.csv");
    writeFileSync(csv, libreCsv([
      { ts: "10-12-2026 00:30", type: 0, historic: "7,0" },
      { ts: "10-12-2026 02:00", type: 0, historic: "3,0" },
      { ts: "10-12-2026 04:00", type: 0, historic: "8,0" },
    ]));
    importFile(db, csv, { rawDir: opts.rawDir, timeZone: TZ });
    const sp = buildSport({ db, tz: TZ, settings: getSettings(db) }, "2026-12-10", "2026-12-11");
    const sl = sp.days[0]!.sleep!;
    assert.equal(sl.durationS, 4 * 3600);
    assert.equal(sl.glucoseMin, 7);
    assert.equal(sl.glucoseReadings, 2);
  } finally {
    done();
  }
});

// ---------- GP-019 counting rejections ----------

test("GP-019 T54/T55: all rejected items are counted; non-objects are reported", () => {
  const { db, opts, done } = setup();
  try {
    const bad = Array.from({ length: 53 }, () => ({ workout_key: "nope" }));
    const r = importSuuntoData(db, { workouts: [...bad, wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800)] }, opts);
    assert.equal(r.rowsRejected, 53);
    assert.equal(r.report.rejected.length, 50);
    assert.equal(r.status, "partial");
    const r2 = importSuuntoData(db, { workouts: [null, "tekst"] }, opts);
    assert.equal(r2.rowsRejected, 2);
    assert.equal(r2.status, "failed");
    assert.match(r2.report.rejected[0]!.reason, /not an object/);
  } finally {
    done();
  }
});

// ---------- GP-020 units, elapsed time, midnight ----------

test("GP-020 T57/T58/T59: imperial is refused; end time is kept; a session over midnight is split", () => {
  const { db, opts, done } = setup();
  try {
    const imp = importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800, { units: "imperial" })] }, opts);
    assert.equal(imp.rowsRejected, 1);
    const imp2 = importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800, { units: { distance: "mi" } })] }, opts);
    assert.equal(imp2.rowsRejected, 1);
    importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800, { end: "2026-12-10T12:45:00+01:00" })] }, opts);
    const w = listWorkouts(db, 0, Date.parse("2027-01-01T00:00:00Z"))[0]!;
    assert.equal(w.durationMin, 30);
    assert.equal(w.endUtc, Date.parse("2026-12-10T12:45:00+01:00"));
    importSuuntoData(db, { workouts: [wk(KEY_B, "2026-12-10T23:50:00+01:00", 1800)] }, opts);
    const sp = buildSport({ db, tz: TZ, settings: getSettings(db) }, "2026-12-10", "2026-12-12");
    assert.equal(sp.days[0]!.workouts.minutes, 30 + 10);
    assert.equal(sp.days[1]!.workouts.minutes, 20);
  } finally {
    done();
  }
});

// ---------- GP-021 groups ----------

test("GP-021 T60/T61: days without Suunto data are not rest days; per-sport needs 3 complete workouts", () => {
  const { db, opts, done } = setup();
  try {
    importSuuntoData(db, { workouts: [wk(KEY_A, "2026-12-10T12:00:00+01:00", 1800), wk(KEY_B, "2026-12-11T12:00:00+01:00", 1800)] }, opts);
    const sp = buildSport({ db, tz: TZ, settings: getSettings(db) }, "2026-12-08", "2026-12-14");
    assert.equal(sp.days.find((d) => d.date === "2026-12-09")!.synced, false);
    assert.equal(sp.days.find((d) => d.date === "2026-12-10")!.synced, true);
    assert.ok(!sp.insights.some((x) => /Running:/.test(x)), "two workouts are not enough for a per-sport statement");
  } finally {
    done();
  }
});

// ---------- Reversible workout groups ----------

const date = "2026-12-10";
const end = "2026-12-11";
const watch = wk(KEY_A, date + "T12:00:00+01:00", 1800, { avg_hr: 142, energy_kcal: 334, summary: { pte: 3.2, peak_epoc: 85 } });
const manual = { date, time: "12:04", exerciseMin: 32, exerciseType: "Hardlopen", note: "test" };
const conflict = (e: unknown) => e instanceof RefDataError && e.status === 409;

function fixture(rows: Row[] = [{ ts: "10-12-2026 12:08", type: 6, note: "Oefening: hardlopen" }]) {
  const { db, opts, done } = setup();
  const csv = join(opts.rawDir, "..", "sport.csv");
  writeFileSync(csv, libreCsv(rows));
  importFile(db, csv, opts);
  const ctx = { db, tz: TZ, settings: getSettings(db) };
  const events = () => loadRange(ctx, date, end).events;
  const plans = () => [...workoutPlans(events()).values()];
  const suunto = () => plans().find((p) => p.lead.source === "suunto")!;
  const link = (token: string, action = "merge") => changeWorkoutLink(ctx, { date, action, token });
  return { db, opts, done, ctx, events, plans, suunto, link };
}

test("Suunto, log and untimed Libre note form one workout while insulin, food and original times stay intact", () => {
  const { db, opts, done, ctx, events, suunto, link } = fixture();
  try {
    seedReference(db);
    const insulinTypeId = db.prepare("SELECT id FROM insulin_type WHERE use_kind = 'bolus'").get()!.id;
    selectTypes(db,{ids:[Number(insulinTypeId)],revision:0});
    const input = { ...manual, carbsExtra: 12, sportPhase: "during", insulinTypeId, insulinUnits: 1.5, glucose: 6.4 };
    const id = saveEntry(db, null, input, TZ);
    importSuuntoData(db, { workouts: [watch] }, opts);
    const entry = getEntry(db, id, TZ)!;
    const original = () => db.prepare("SELECT id,payload_json FROM source_record ORDER BY id").all();
    const before = original();
    const options = suunto().options;
    assert.equal(options.length, 3);
    assert.deepEqual(options[0]!.add.map((r) => r.source).sort(), ["libre", "log"]);
    link(options[0]!.token);
    assert.throws(() => link(options[0]!.token), conflict);
    assert.throws(() => link(options[1]!.token), conflict);
    assert.throws(() => link("invalid"), RefDataError);
    assert.deepEqual(original(), before);
    assert.deepEqual(getEntry(db, id, TZ), entry);
    importSuuntoData(db, { workouts: [watch] }, opts);
    assert.equal(suunto().parts.length, 2);
    assert.equal(suunto().lead.workoutStats?.pte, 3.2);
    assert.equal(suunto().lead.workoutStats?.energyKcal, 334);
    assert.equal(suunto().lead.exerciseMin, 30);
    assert.equal(events().filter((e) => e.exerciseMin !== null).length, 1);
    const d = buildDashboard(ctx, "day", date);
    assert.equal(d.totals.exerciseMin, 30);
    assert.equal(d.totals.carbs, 12);
    assert.equal(d.totals.insulin, 1.5);
    const at = entry.occurredUtc;
    const window = loadEvents(db, TZ, at, at + MIN, { includeLibre: true, insulinUse: () => null });
    assert.equal(window[0]!.bolus, 1.5);
    assert.equal(window[0]!.carbs, 12);
    assert.equal(window[0]!.exerciseMin, null);
    assert.equal(exportData(db, TZ, { from: date, to: end }).tables.workout_link!.length, 1);
    const undo = suunto().undo!;
    assert.throws(() => saveEntry(db, id, { ...input, time: "12:30" }, TZ), conflict);
    saveEntry(db, id, { ...input, note: "edited" }, TZ);
    assert.throws(() => link(undo, "unlink"), conflict);
    link(suunto().undo!, "unlink");
    assert.equal(suunto().undo, null);
    assert.equal(events().length, 3);
    assert.equal(getEntry(db, id, TZ)!.note, "edited");
    assert.equal(getEntry(db, id, TZ)!.exerciseMin, 32);
  } finally { done(); }
});

test("Libre and a log can be grouped first and expanded after a later Suunto import", () => {
  const { db, opts, done, plans, events, suunto, link } = fixture();
  try {
    const id = saveEntry(db, null, manual, TZ);
    const pair = plans().find((p) => p.lead.source === "log")!;
    link(pair.options[0]!.token);
    assert.equal(workoutReport(events()).length, 1);
    assert.equal(workoutReport(events())[0]!.exerciseMin, 32);
    importSuuntoData(db, { workouts: [watch] }, opts);
    link(suunto().options[0]!.token);
    assert.equal(workoutReport(events()).length, 1);
    assert.equal(suunto().parts.length, 2);
    assert.equal(suunto().options.length, 0);
    deleteEntry(db, id);
    assert.equal(suunto().undo, null);
    assert.equal(events().length, 2);
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally { done(); }
});

test("a Libre sport note can join Suunto without duration and be supplemented without another workout", () => {
  const { db, opts, done, ctx, suunto, link, events } = fixture();
  try {
    importSuuntoData(db, { workouts: [watch] }, opts);
    link(suunto().options[0]!.token);
    const w = suunto().lead;
    assert.equal(workoutReport(events()).length, 1);
    const b = { date, workoutStart: w.t, activityId: w.activityId, workoutLink: w.workoutLink, note: "nice",
      exerciseMin: 99, time: "09:00", exerciseType: "incorrect" };
    const { id } = addWorkoutEntry(ctx, b);
    assert.throws(() => addWorkoutEntry(ctx, b), conflict);
    const entry = getEntry(db, id, TZ)!;
    assert.equal(entry.time, "12:00");
    assert.equal(entry.exerciseMin, 30);
    assert.equal(entry.exerciseType, "Hardlopen");
    assert.equal(suunto().parts.length, 2);
    assert.equal(workoutReport(events()).length, 1);
    const edit = workoutReport(events())[0]!.editable;
    assert.equal(edit?.id,id);
    const removals = createLogRemoval(db);
    const { undo } = removals.remove(id, logVersion(db,id)!);
    assert.equal(workoutReport(events()).length,1);
    assert.equal(workoutReport(events())[0]!.editable,undefined);
    assert.equal(suunto().parts.length,1);
    removals.restore(id,undo);
    assert.equal(workoutReport(events()).length,1);
    assert.equal(workoutReport(events())[0]!.editable?.id,id);
    assert.equal(suunto().parts.length,2);
    deleteRange(db, TZ, opts.rawDir, { from: date, to: end });
    assert.equal(db.prepare("SELECT * FROM workout_link").all().length, 0);
    assert.equal(events().length, 0);
  } finally { done(); }
});

test("ignore incompatible sports, duration, unrelated Libre, insulin, cross-day or stale records", () => {
  const { db, opts, done, suunto, link, events } = fixture([
    { ts: "10-12-2026 12:00", type: 5, note: "Hardlopen" },
    { ts: "10-12-2026 12:00", type: 6, note: "Fietsen" },
    { ts: "10-12-2026 12:10", type: 6, note: "Hardlopen 90 min" },
    { ts: "10-12-2026 12:00", type: 6, note: "Hardlopen", rapid: "3" },
    { ts: "10-12-2026 13:01", type: 6, note: "Hardlopen" },
    { ts: "10-12-2026 12:16", type: 6, note: "Oefening" },
    { ts: "10-12-2026 23:59", type: 6, note: "CrossFit" },
  ]);
  try {
    importSuuntoData(db, { workouts: [watch] }, opts);
    saveEntry(db, null, { ...manual, exerciseType: "Wandelen" }, TZ);
    saveEntry(db, null, { ...manual, exerciseMin: 120 }, TZ);
    saveEntry(db, null, { ...manual, date: end, time: "00:01", exerciseType: "Crossfit" }, TZ);
    assert.equal(suunto().options.length, 0);
    assert.equal(events().filter((e) => e.sameAs).length, 0);
    const id = saveEntry(db, null, manual, TZ);
    const offer = suunto().options[0]!;
    assert.equal(offer.add[0]!.logEntryId, id);
    saveEntry(db, id, { ...manual, exerciseType: "Zwemmen" }, TZ);
    assert.throws(() => link(offer.token), conflict);
    assert.equal(suunto().options.length, 0);
  } finally { done(); }
});

test("different Libre names require a separate user choice, and a cross-day correction releases the sources", () => {
  const { db, opts, done, suunto, link, events } = fixture([{ ts: "10-12-2026 12:28", type: 6, note: "Krachttraining" }]);
  try {
    const session = { ...watch, sport: "Crossfit" };
    importSuuntoData(db, { workouts: [session] }, opts);
    assert.equal(suunto().options.length, 0);
    assert.equal(suunto().alternatives.length, 1);
    assert.equal(events().some((e) => e.sameAs), false);
    link(suunto().alternatives[0]!.token);
    assert.equal(suunto().parts.length, 1);
    importSuuntoData(db, { workouts: [{ ...session, start: date + "T12:06:00+01:00" }] }, opts);
    assert.equal(db.prepare("SELECT start_utc FROM workout_link").get()!.start_utc, suunto().lead.t);
    importSuuntoData(db, { workouts: [{ ...session, start: end + "T00:01:00+01:00" }] }, opts);
    assert.equal(db.prepare("SELECT * FROM workout_link").all().length, 0);
    assert.equal(events()[0]!.source, "libre");
    assert.equal(events()[0]!.workoutLink, undefined);
  } finally { done(); }
});

test("a Libre complement remains editable and is never replaced by another manual entry", () => {
  const { db, opts, done, suunto, link, events } = fixture();
  try {
    const libreRecordId = events()[0]!.libreRecordId;
    const id = saveEntry(db, null, { ...manual, libreRecordId }, TZ);
    importSuuntoData(db, { workouts: [watch] }, opts);
    link(suunto().options[0]!.token);
    assert.equal(suunto().parts[0]!.logEntryId, id);
    assert.equal(workoutReport(events()).length, 1);
    saveEntry(db, id, { ...manual, libreRecordId, note: "changed" }, TZ);
    assert.equal(getEntry(db, id, TZ)!.time, "12:08");
    assert.equal(getEntry(db, id, TZ)!.note, "changed");
    saveEntry(db, null, manual, TZ);
    assert.equal(suunto().options.length, 0);
    link(suunto().undo!, "unlink");
    assert.equal(getEntry(db, id, TZ)!.libreRecordId, libreRecordId);
    assert.equal(events().length, 3);
  } finally { done(); }
});

test("Suunto alone uses sensor readings without a manual entry or Libre exercise note", () => {
  const { db, opts, done, ctx, events, suunto } = fixture([
    { ts: "10-12-2026 11:55", type: 0, historic: "7,3" },
    { ts: "10-12-2026 12:10", type: 0, historic: "7,0" },
    { ts: "10-12-2026 12:25", type: 0, historic: "6,6" },
  ]);
  try {
    importSuuntoData(db, { workouts: [watch] }, opts);
    assert.equal(events().length, 1);
    assert.equal(suunto().options.length, 0);
    assert.equal(suunto().lead.start, 7.3);
    const sport = buildSport(ctx, date, end);
    assert.equal(sport.workouts[0]!.glucose.end, 6.6);
    assert.equal(sport.workouts[0]!.glucose.change, -0.7);
    assert.equal(sport.summary.workouts, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 0);
  } finally { done(); }
});

test("start and finish notes remain separate sources of one Suunto training, even after reimport and undo", () => {
  const { db, opts, done, ctx, events, suunto, link } = fixture([
    { ts: "10-12-2026 12:01", type: 6, note: "Start sporten" },
    { ts: "10-12-2026 12:33", type: 6, note: "Oefening: einde hardlopen" },
    { ts: "10-12-2026 12:27", type: 6, note: "Hardlopen", rapid: "1" },
  ]);
  try {
    importSuuntoData(db, { workouts: [watch] }, opts);
    const start = suunto().options.find((o) => o.add[0]!.description === "Start sporten")!;
    const original = db.prepare("SELECT id, payload_json FROM source_record ORDER BY id").all();
    link(start.token);
    const first = suunto();
    assert.equal(first.parts.length, 1);
    assert.equal(first.options.length, 1);
    const finish = first.options[0]!;
    link(finish.token);
    assert.throws(() => link(first.undo!, "unlink"), conflict);
    assert.throws(() => link(finish.token), conflict);
    assert.throws(() => saveEntry(db, null, { ...manual, libreRecordId: finish.add[0]!.libreRecordId }, TZ), conflict);
    importSuuntoData(db, { workouts: [watch] }, opts);
    assert.equal(suunto().parts.length, 2);
    assert.equal(workoutReport(events()).length, 2);
    assert.equal(suunto().parts.every((e) => e.exclusion?.code === "same_workout"), true);
    assert.equal(buildDashboard(ctx, "day", date).totals.exerciseMin, 30);
    assert.equal(exportData(db, TZ, { from: date, to: end }).tables.workout_link_note!.length, 1);
    assert.equal(exportData(db, TZ, { from: end, to: "2026-12-12" }).tables.workout_link_note!.length, 0);
    link(suunto().undo!, "unlink");
    assert.equal(events().length, 4);
    assert.equal(db.prepare("SELECT * FROM workout_link_note").all().length, 0);
    assert.deepEqual(db.prepare("SELECT id, payload_json FROM source_record ORDER BY id").all(), original);
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally { done(); }
});

test("a sport note inside a long session is eligible, a later note requires a separate choice", () => {
  const { db, opts, done, suunto, link } = fixture([
    { ts: "10-12-2026 14:30", type: 6, note: "Oefening: MTB" },
    { ts: "10-12-2026 17:00", type: 6, note: "Oefening: MTB na afloop" },
    { ts: "10-12-2026 18:01", type: 6, note: "Oefening: MTB later" },
    { ts: "10-12-2026 14:10", type: 6, note: "Oefening: Hardlopen" },
    { ts: "10-12-2026 14:40", type: 6, note: "Oefening" },
  ]);
  try {
    importSuuntoData(db, { workouts: [{ ...watch, sport: "Mountain biking", duration_s: 10800 }] }, opts);
    assert.equal(suunto().options.length, 1);
    assert.equal(suunto().options[0]!.add[0]!.description, "Oefening: MTB");
    assert.equal(suunto().alternatives.length, 1);
    assert.equal(suunto().alternatives[0]!.add[0]!.description, "Oefening: MTB na afloop");
    link(suunto().alternatives[0]!.token);
    assert.equal(suunto().parts[0]!.description, "Oefening: MTB na afloop");
    assert.equal(suunto().lead.exerciseMin, 180);
  } finally { done(); }
});

// ---------- Optional lunch walk estimates ----------

const walkNote = (time: string, note = "Oefening: Wandelen"): Row => ({ ts: "10-12-2026 " + time, type: 6, note });

test("lunch walks are opt-in, retroactive and reversible, with one estimate for nearby notes", () => {
  const { db, done, ctx, events } = fixture([walkNote("12:09"), walkNote("12:10", "Wandelingetje")]);
  try {
    const source = () => db.prepare("SELECT id,payload_json FROM source_record ORDER BY id").all();
    const before = source();
    assert.equal(events().some(e => e.exerciseEstimated), false);
    for (const invalid of [-1, 0.5, 181, null, "30"]) assert.throws(() => updateSettings(db, { lunchWalkMinutes: invalid }));
    for (const minutes of [30, 45, 0]) {
      updateSettings(db, { lunchWalkMinutes: minutes });
      ctx.settings = getSettings(db);
      const d = buildDashboard(ctx, "day", date);
      assert.equal(d.totals.exerciseMin, minutes);
      assert.equal(d.totals.estimatedExerciseMin, minutes);
      assert.equal(events().filter(e => e.exerciseEstimated).length, minutes ? 1 : 0);
      assert.equal(events()[0]!.sportHint?.minutes, null);
    }
    assert.deepEqual(source(), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 0);
    assert.equal(listWorkouts(db, 0, Date.now()).length, 0);
  } finally { done(); }
});

test("lunch walks use local lunch boundaries, positive walk notes only and preserve meal details", () => {
  const { done, ctx, events } = fixture([
    walkNote("10:29"), walkNote("10:30", "Lunchwandeling"), walkNote("11:10", "Geen wandeling"),
    walkNote("11:16", "Lunch"), walkNote("11:20", "Oefening: Hardlopen"), walkNote("11:25", "Oefening"),
    { ...walkNote("12:00", "Rondje lopen na de lunch"), carbs: "17" },
    { ...walkNote("12:50"), type: 5 }, walkNote("13:05", "Oefening: Wandelen 22 minuten"),
    walkNote("13:30", "Morgen wandelen"), walkNote("14:59", "Exercise: Walking"), walkNote("15:00"),
  ]);
  try {
    ctx.settings.lunchWalkMinutes = 30;
    for (const lang of ["nl", "en"] as const) {
      ctx.settings.language = lang;
      const walks = events().filter(e => e.exerciseEstimated);
      assert.deepEqual(walks.map(e => e.localMinute), [630, 720, 899]);
      assert.equal(walks[1]!.kind, "meal");
      assert.equal(walks[1]!.carbs, 17);
      assert.equal(walks[1]!.carbsQuality, "confirmed");
      assert.equal(buildDashboard(ctx, "day", date).totals.exerciseMin, 90);
    }
  } finally { done(); }
});

test("an entered duration, including zero, takes precedence over a lunch walk estimate", () => {
  const { db, done, ctx, events } = fixture([walkNote("12:00")]);
  try {
    ctx.settings.lunchWalkMinutes = 30;
    const libreRecordId = events()[0]!.libreRecordId;
    for (const exerciseMin of [0, 23]) {
      const id = saveEntry(db, null, { date, time: "12:00", exerciseMin, libreRecordId }, TZ);
      assert.equal(events()[0]!.exerciseMin, exerciseMin);
      assert.ok(!events()[0]!.exerciseEstimated);
      deleteEntry(db, id);
      assert.equal(events()[0]!.exerciseMin, 30);
    }
    saveEntry(db, null, { ...manual, exerciseType: "Wandelen" }, TZ);
    assert.equal(buildDashboard(ctx, "day", date).totals.exerciseMin, manual.exerciseMin);
  } finally { done(); }
});

test("quick lunch walk keeps its duration empty and follows settings, corrections and watch imports", () => {
  const { db, opts, done, ctx, events, suunto, link } = fixture([walkNote("16:15", "Oefening: Fietsen")]);
  try {
    ctx.settings.lunchWalkMinutes = 30;
    const input = { date, time: "12:04", exerciseType: "Lunchwandeling" };
    const id = saveEntry(db, null, input, TZ);
    const walk = () => events().find(e => e.logEntryId === id)!;
    assert.equal(walk().kind, "exercise");
    assert.equal(walk().description, input.exerciseType);
    assert.equal(walk().exerciseMin, 30);
    assert.equal(getEntry(db, id, TZ)!.exerciseMin, null);
    ctx.settings.lunchWalkMinutes = 25;
    assert.equal(walk().exerciseMin, 25);
    saveEntry(db, id, { ...input, exerciseMin: 37 }, TZ);
    assert.equal(walk().exerciseMin, 37);
    saveEntry(db, id, input, TZ);
    importSuuntoData(db, { workouts: [{ ...watch, sport: "Walking" }] }, opts);
    assert.equal(walk().exerciseMin, null);
    link(suunto().options[0]!.token);
    assert.equal(walk().sameAs, suunto().lead.key);
    assert.equal(buildDashboard(ctx, "day", date).totals.exerciseMin, 30);
  } finally { done(); }
});

test("later Suunto import supersedes a lunch walk estimate before and after linking", () => {
  const { db, opts, done, ctx, events, suunto, link } = fixture([walkNote("12:40")]);
  try {
    ctx.settings.lunchWalkMinutes = 30;
    importSuuntoData(db, { workouts: [{ ...watch, start: date + "T18:00:00+01:00" }] }, opts);
    assert.equal(events()[0]!.exerciseMin, 30);
    importSuuntoData(db, { workouts: [wk(KEY_B, watch.start, 1260, { sport: "Walking" })] }, opts);
    const check = () => {
      const d = buildDashboard(ctx, "day", date);
      assert.equal(d.totals.exerciseMin, 30 + 21);
      assert.equal(d.totals.estimatedExerciseMin, 0);
      assert.equal(events().find(e => e.source === "libre")!.exerciseMin, null);
    };
    check();
    link(suunto().options[0]!.token);
    check();
    link(suunto().undo!, "unlink");
    check();
  } finally { done(); }
});

test("GP-039/040: crossing midnight, pauses, grouping and day totals are independent of filter", () => {
  const { db, opts, done } = setup();
  try {
    importSuuntoData(db, { workouts: [
      wk(KEY_A, "2026-12-10T23:40:00+01:00", 3600, { energy_kcal: 300 }),
      wk(KEY_B, "2026-12-11T01:10:00+01:00", 1800, { end: "2026-12-11T02:00:00+01:00" }),
    ] }, opts);
    const ctx = { db, tz: TZ, settings: getSettings(db) };
    const both = buildSport(ctx, "2026-12-10", "2026-12-12");
    const day = buildSport(ctx, "2026-12-11", "2026-12-12");
    assert.deepEqual(day.days[0]!.workouts, both.days[1]!.workouts);
    assert.deepEqual(both.days.map(d => d.workouts.minutes), [20, 70]);
    assert.deepEqual(both.days.map(d => d.workouts.kcal), [300, 0]);
    assert.equal(buildDashboard(ctx, "day", "2026-12-11").totals.exerciseMin, 70);
    const paused = day.workouts.find(w => w.durationMin === 30)!;
    assert.equal(getTimeline(db, paused.id, 0, 0)!.activity.endUtc, paused.startUtc + 50 * MIN);
    const session = (from: string) => buildSportGlucose(ctx, from, "2026-12-12").sessions[0]!;
    assert.equal(session("2026-12-11").workoutIds.length, 2);
    assert.deepEqual(session("2026-12-11").workoutIds, session("2026-12-10").workoutIds);
  } finally { done(); }
});

test("GP-038: a lunch walk is separate from both no sync and a watch workout", () => {
  const { db, opts, done } = setup();
  try {
    saveEntry(db, null, { date, time: "12:15", exerciseType: "Wandelen", exerciseMin: 30 }, TZ);
    const ctx = { db, tz: TZ, settings: getSettings(db) };
    const types = () => buildSport(ctx, "2026-12-09", "2026-12-11").days.map(d => d.dayType);
    assert.deepEqual(types(), ["unknown", "other"]);
    importSuuntoData(db, { workouts: [watch] }, opts);
    assert.deepEqual(types(), ["unknown", "watch"]);
  } finally { done(); }
});
