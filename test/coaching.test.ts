import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, openDb } from "../src/db.ts";
import { changeCoach, coachGoals, coachNotes, coachWeek, CoachingError, sharedWithChatGPT } from "../src/coaching.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { watchCoverage } from "../src/analytics/health/coaching.ts";
import { deleteRange, deletePreview, exportData } from "../src/privacy.ts";
import { readSuunto } from "../src/suunto-cloud.ts";
import type { Config } from "../src/config.ts";

const tz = "Europe/Amsterdam",
  today = "2026-03-29",
  mon = "2026-03-23",
  next = "2026-03-30";
const now = Date.parse("2026-03-29T22:30:00+02:00");
const fixture = {
  action: "goal",
  title: "Lunch",
  metric: "habit",
  target: 3,
  priority: 1,
  agreement: "Wandelen",
  start: mon,
  until: "2026-04-20",
  review: today,
};
const workout = {
  workout_key: "0123456789abcdef01234567",
  start: "2026-03-23T12:00:00+01:00",
  duration_s: 1800,
  distance: 5,
  sport: "Running",
  activity_id: 1,
};
function setup(t: TestContext) {
  const db = openDb(":memory:"),
    rawDir = mkdtempSync(join(tmpdir(), "gp-coach-"));
  const cfg: Config = {
    rawDir,
    timeZone: tz,
    dbPath: ":memory:",
    dataDir: rawDir,
    host: "127.0.0.1",
    port: 0,
    authUser: null,
    authPassword: null,
    access: null,
    mcp: null,
    llu: null,
    lluKeyDir: rawDir,
    targetLow: 3.9,
    targetHigh: 10,
  };
  t.after(() => {
    db.close();
    rmSync(rawDir, { force: true, recursive: true });
  });
  const save = (input: Record<string, unknown>) => changeCoach(db, tz, input, now);
  const week = (date = today) => coachWeek(db, tz, date, now);
  const add = (input: unknown) =>
    importSuuntoData(db, input, { timeZone: tz, rawDir, fileName: "synthetic", now: () => now });
  return { cfg, db, save, week, add };
}
test("a goal is not a registration, explicit partial and skipped days stay distinct, no silent duplicate", (t) => {
  const { db, save, week } = setup(t);
  assert.equal(sharedWithChatGPT(db), false);
  save(fixture);
  const goal = week().goals[0]!;
  assert.equal(goal.current.observed, null);
  assert.equal(goal.due, true);
  assert.equal(goal.prompt, "coverage");
  assert.equal(goal.previous.observedDays, 0);
  const note = { action: "note", date: mon, kind: "agreement", goalId: goal.goal.id, status: "partial" };
  save(note);
  assert.throws(() => save(note), /changed/);
  save({ ...note, date: "2026-03-24", status: "skipped" });
  save({ ...note, date: today, status: "done" });
  const result = week().goals[0]!;
  assert.deepEqual(result.current.agreement, { reported: 3, done: 1, partial: 1, skipped: 1 });
  assert.equal(result.current.observed, 1);
  assert.equal(result.current.observedDays, 7);
  assert.equal(result.prompt, "obstacle");
  const { id, revision } = goal.goal;
  assert.throws(() => save({ ...fixture, id, revision, start: today }), /datesUsed/);
  save({ ...fixture, id, revision, archived: true });
  assert.throws(() => save({ action: "removeGoal", id, revision }), /changed/);
  assert.equal(week().goals[0]!.due, false);
  save({ action: "removeGoal", id, revision: week().goals[0]!.goal.revision });
  assert.equal(week().entries.length, 0);
  assert.equal(week().goals.length, 0);
});
test("reject invalid scores, empty or future notes, out-of-range dates and forged updates", (t) => {
  const { save, week } = setup(t);
  const base = { action: "note", kind: "day", date: today };
  for (const body of [
    base,
    { ...base, energy: 0 },
    { ...base, fatigue: 6 },
    { ...base, motivation: 2.5 },
    { ...base, energy: 3, goalId: 1 },
    { ...base, energy: 2, date: next },
    { ...base, kind: "workout", activityId: 999, rpe: 1 },
    { ...fixture, review: "2026-02-29" },
    { ...fixture, review: "2026-04-21" },
    { ...fixture, metric: "steps", target: 1000.5 },
    { ...fixture, target: 8 },
    { ...fixture, metric: "sleep", sport: "Running" },
    { ...fixture, title: " " },
    { ...fixture, revision: 11 },
    { ...fixture, extra: true },
    { action: "share", enabled: "true" },
  ]) {
    assert.throws(() => save(body), CoachingError);
  }
  save({ ...base, energy: 4, motivation: 3, fatigue: 1, soreness: 2, stress: 5 });
  const { id, revision } = week().entries[0]!;
  save({ ...base, id, revision, stress: 1 });
  assert.throws(() => save({ ...base, id, revision, energy: 2 }), /changed/);
  assert.equal(week().current.selfReports.stress.mean, 1);
  assert.equal(week().current.selfReports.energy.mean, null);
  assert.equal(week().current.dailyReports, 1);
  save({ action: "removeNote", id, revision: week().entries[0]!.revision });
  assert.equal(week().current.dailyReports, 0);
});
test("Amsterdam spring transition, steps with a true zero, sleep on wake day, unknown days, previous and partial weeks", (t) => {
  const { save, week, add, db } = setup(t);
  const night = { bedtime_start: "2026-03-29T01:00:00+01:00", bedtime_end: "2026-03-29T08:00:00+02:00", date: today };
  assert.equal(
    add({
      daily_activity: [
        { date: "2026-03-22", steps: 3580 },
        { date: mon, steps: 0 },
        { date: today, steps: 6000 },
      ],
      sleeps: [{ ...night, hrv_avg_ms: 45, rem_s: 1234 }],
    }).status,
    "ok",
  );
  add({ sleeps: [night] });
  assert.equal(db.prepare("SELECT rem_s FROM sleep_session").get()?.rem_s, 1234);
  save({ ...fixture, metric: "steps", target: 2500 });
  save({ ...fixture, metric: "sleep", target: 7.5 });
  const w = week();
  assert.equal(w.monday, mon);
  assert.equal(w.next, next);
  assert.equal(w.current.sleep, 6);
  assert.equal(w.current.stepDays, 2);
  assert.equal(w.current.steps, 3000);
  assert.equal(w.previous.steps, 3580);
  assert.equal(w.goals[0]!.current.status, "in_progress");
  const full = coachWeek(db, tz, today, now + 86400000);
  assert.equal(full.goals[0]!.current.status, "incomplete");
  assert.equal(full.goals[1]!.current.status, "incomplete");
  assert.equal(week(next).previous.steps, 3000);
  assert.equal(week(next).current.steps, null);
});
test("canonical session grouping, filtering by sport, workload only for rated parts and no training on wrong day", (t) => {
  const { save, week, add } = setup(t);
  assert.equal(
    add({
      workouts: [
        workout,
        { ...workout, workout_key: "1".repeat(24), start: mon + "T12:40:00+01:00", distance: 3 },
        { ...workout, workout_key: "2".repeat(24), start: mon + "T16:00:00+01:00", sport: "Cycling", distance: null },
      ],
    }).status,
    "ok",
  );
  const input = { action: "note", date: mon, kind: "workout", activityId: 1, rpe: 7, intention: "Intervals" };
  assert.throws(() => save({ ...input, date: today }), /date/);
  assert.throws(() => save({ ...input, rpe: 11 }), CoachingError);
  save(input);
  save({ ...fixture, metric: "minutes", sport: "Running", target: 60 });
  save({ ...fixture, metric: "distance", target: 12 });
  const w = week();
  assert.equal(w.current.sessions, 2);
  assert.equal(w.current.trainingRecords, 3);
  assert.equal(w.current.effortReports, 1);
  assert.equal(w.current.effortMean, 7);
  assert.equal(w.current.reportedEffortMinutes, 210);
  assert.equal(w.goals[0]!.current.sessions, 1);
  assert.equal(w.goals[0]!.current.minutes, 60);
  assert.equal(w.goals[0]!.current.status, "reached");
  assert.equal(w.goals[1]!.current.observed, 8);
  assert.equal(w.goals[1]!.current.missingDistance, 1);
});
test("separate movement and recovery samples, DST fallback, no inferred heart rate or coordinates", (t) => {
  const { cfg, db, add } = setup(t);
  const start = "2026-10-25T02:25:00+02:00",
    late = "2026-10-25T02:25:00+01:00";
  const b = {
    movement_samples: [
      { start, samples: 1, steps: 0, energy_kcal: 4, comment: "PRIVATE", location: { lat: 52 } },
      { start: late, samples: 1, steps: 41 },
    ],
    recovery_samples: [{ start, samples: 1, balance_pct_avg: 50, stress_state: 2, evil: "PRIVATE" }],
  };
  assert.equal(add(b).status, "ok");
  assert.equal(add(b).rowsNew, 0);
  const counts = watchCoverage(db, tz, "2026-10-25", "2026-10-26");
  assert.equal(counts.watchHr, 0);
  assert.equal(counts.movement, 2);
  assert.equal(counts.recovery, 1);
  for (const file of readdirSync(cfg.rawDir))
    assert.doesNotMatch(readFileSync(join(cfg.rawDir, file), "utf8"), /PRIVATE|location/);
  assert.equal(
    add({
      recovery_samples: [
        { start, samples: 2, stress_state: 2 },
        { start, samples: 1, balance_pct_avg: 101 },
        { start, samples: 1, stress_state: 3.5 },
      ],
    }).rowsRejected,
    3,
  );
  assert.equal(add({ movement_samples: [...b.movement_samples, b.movement_samples[0]] }).rowsRejected, 1);
  assert.equal(
    add({ workouts: [{ ...workout, samples: { pace: { unit: "min/mi", points: [{ t: 0, v: 5 }] } } }] }).rowsRejected,
    1,
  );
});
test("a 28 day correction reuses known sessions, retains the denser HR, retries missing streams, ignores GPS and honours cancellation", async (t) => {
  const { cfg, db, add } = setup(t);
  const heart = {
    unit: "bpm",
    points: [
      { t: 0, v: 97 },
      { t: 100, v: 142 },
      { t: 200, v: 135 },
    ],
  };
  add({ workouts: [{ ...workout, samples: { heart_rate: heart } }] });
  let fetched = 0,
    raw = 0;
  const read: Parameters<typeof readSuunto>[2] = async (name, args) => {
    if (name === "suunto_list_workouts") return { workouts: [workout] };
    if (name === "suunto_get_workout") {
      fetched++;
      assert.equal(args.max_points, 1000);
      assert.doesNotMatch(JSON.stringify(args), /location|position/);
      return {
        ...workout,
        available_data: ["location", "pace", "distance", "heart_rate"],
        samples: {
          heart_rate: { points: heart.points.slice(0, 2) },
          pace: { unit: "min/km", points: [{ t: 0, v: 6 }] },
          distance: {
            unit: "km",
            points:
              fetched === 1
                ? []
                : [
                    { t: 0, v: 0 },
                    { t: 60, v: 0.16 },
                  ],
          },
        },
      };
    }
    if (name === "suunto_daily_activity") return { days: [] };
    if (name === "suunto_sleep") return { sleeps: [] };
    if (args.resolution === "raw") {
      raw++;
      const start = args.from + "T12:00:00+01:00";
      return { points: [{ start, samples: 1, ...(name === "suunto_recovery" ? { stress_state: 2 } : { steps: 8 }) }] };
    }
    return { points: [] };
  };
  await readSuunto(db, cfg, read, now, null, () => true, "2026-03-28");
  assert.equal(raw, 28);
  assert.equal(db.prepare("SELECT detail_version FROM activity").get()?.detail_version, 0);
  const sync = () => readSuunto(db, cfg, read, now, Date.parse(workout.start), () => true);
  await sync();
  await sync();
  assert.equal(fetched, 2);
  const stats = watchCoverage(db, tz, mon, next);
  assert.equal(stats.workouts, 1);
  assert.equal(stats.streams.find((x) => x.metric === "distance")?.points, 2);
  assert.equal(db.prepare("SELECT count(*) n FROM hr_sample").get()?.n, 3);
  assert.equal(db.prepare("SELECT detail_version FROM activity").get()?.detail_version, 1);
  const count = () => db.prepare("SELECT count(*) n FROM import_job").get()?.n;
  const before = count();
  await assert.rejects(
    readSuunto(db, cfg, read, now, null, () => false),
    /offline/,
  );
  assert.equal(count(), before);
});
test("period export, preview and removal stay inside the range and future sync respects removal", (t) => {
  const { save, db, add, cfg } = setup(t);
  save(fixture);
  save({ action: "note", date: mon, kind: "review", question: "Help?" });
  save({ action: "note", date: today, kind: "agreement", goalId: 1, status: "done", reflection: "OUTSIDE" });
  const bundle = { movement_samples: [{ start: workout.start, samples: 1, steps: 12 }] };
  add(bundle);
  const range = { from: mon, to: "2026-03-24" };
  const report = exportData(db, tz, range);
  assert.equal(report.tables.watch_sample?.length, 1);
  assert.equal(report.tables.coach_goal?.length, 1);
  assert.doesNotMatch(JSON.stringify(report), /OUTSIDE/);
  const preview = deletePreview(db, tz, range);
  assert.equal(preview.rows.find((r) => r.table === "coach_note")?.rows, 1);
  deleteRange(db, tz, cfg.rawDir, range);
  assert.equal(coachNotes(db, mon, next).length, 1);
  assert.equal(coachGoals(db, mon, next).length, 0);
  assert.equal(coachNotes(db, mon, next)[0]?.reflection, "OUTSIDE");
  assert.equal(add(bundle).report.skippedDeleted, 1);
  assert.equal(watchCoverage(db, tz, mon, next).movement, 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
test("dense historical import reads 28 local days in bounded windows without double counting or rounding away zeros", async (t) => {
  const { db, cfg } = setup(t);
  const day = 86400000;
  const begin = Date.parse("2026-03-01T00:00:00+01:00");
  const read: Parameters<typeof readSuunto>[2] = async (name, args) => {
    if (name === "suunto_list_workouts") return { workouts: [] };
    if (name === "suunto_daily_activity") return { days: [] };
    if (name === "suunto_sleep") return { sleeps: [] };
    if (args.resolution !== "raw") return { points: [] };
    assert.equal(Date.parse(String(args.to)) - Date.parse(String(args.from)), day);
    const start = Date.parse(args.from + "T00:00:00+01:00");
    const movement = name === "suunto_activity_samples";
    const interval = movement ? 600000 : 1800000;
    return {
      points: Array.from({ length: (2 * day) / interval }, (_, i) => {
        const ts = start + i * interval;
        return {
          start: new Date(ts).toISOString(),
          samples: 1,
          ...(movement
            ? { steps: i, energy_kcal: 2, hr_avg: ts < begin + 6 * interval ? null : 70 }
            : { balance_pct_avg: 50, stress_state: i % 5 }),
        };
      }),
    };
  };
  const sync = () => readSuunto(db, cfg, read, now, null, () => true, "2026-03-28");
  for (let i = 0; i < 2; i++) {
    const result = await sync();
    assert.equal(result.samples, 4026);
    const coverage = watchCoverage(db, tz, "2026-03-01", today);
    assert.deepEqual([coverage.watchHr, coverage.recovery, coverage.movement], [4026, 1344, 4032]);
  }
});
test("paged sport list with over 60 activities keeps each workout, even when HR is unavailable", async (t) => {
  const { cfg, db } = setup(t);
  const list = Array.from({ length: 61 }, (_, i) => ({
    ...workout,
    start: new Date(Date.parse(workout.start) + i * 30000).toISOString(),
    workout_key: (i + 1).toString(16).padStart(24, "0"),
    duration_s: 10,
  }));
  const read: Parameters<typeof readSuunto>[2] = async (name, args) => {
    if (name === "suunto_list_workouts")
      return args.offset === 60
        ? { workouts: list.slice(60), next_offset: null }
        : { workouts: list.slice(0, 60), next_offset: 60 };
    if (name === "suunto_get_workout")
      return {
        ...list.find((x) => x.workout_key === args.workout_key),
        available_data: ["distance"],
        samples: { distance: { unit: "km", points: [{ t: 0, v: 0 }] } },
      };
    if (name === "suunto_daily_activity") return { days: [{ date: mon, steps: 0 }] };
    if (name === "suunto_sleep") return { sleeps: [] };
    return { points: [] };
  };
  const sync = () => readSuunto(db, cfg, read, now, Date.parse(workout.start), () => true);
  assert.equal((await sync()).workouts, 61);
  assert.equal((await sync()).workouts, 0);
  assert.equal(watchCoverage(db, tz, mon, next).workouts, 61);
  assert.equal(db.prepare("SELECT count(*) n FROM activity WHERE detail_version=1").get()?.n, 61);
});

import { athleteChange, readRows, sharedAthlete, profileProgress } from "../src/athlete.ts";
import { localQuery, trainingLoad, briefing, strength, profile, athletePanel } from "../src/analytics/health/athlete.ts";
import { exerciseProfile, retrospective, validation, minuteCoverage } from "../src/analytics/health/exercise.ts";
import { getSettings, updateSettings } from "../src/settings.ts";
import { createEntry, updateEntry, removeEntry, restoreEntry } from "../src/journal.ts";
import { coachBody } from "../src/analytics/health/coach-body.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { profileReview, profileReviewDue, recordProfileReview, reviewVersion } from "../src/profile-review.ts";
import { reviewSport, sessionGlucose } from "../src/analytics/sport-glucose.ts";
import { saveEntry, getEntry } from "../src/logbook.ts";

test("coach links weighings once, preserving local time, scale and distinct muscle fields through edits and deletion", (t) => {
  const { db } = setup(t);
  const settings = updateSettings(db, {
    profile: { heightCm: 176, targetWeightKg: 72, sex: "male", birthDate: "1988-08-03" },
  });
  const q = localQuery({ db, tz, settings }, today, next, now);
  const entry = {
    kind: "weight" as const,
    occurredUtc: Date.parse("2026-03-28T23:15Z"),
    text: "private body note",
    data: { weightKg: 80, fatPct: 20, muscleMassKg: 52, skeletalMuscleKg: 30, device: "Scale A" },
  };
  const id = createEntry(db, entry, tz, now);
  createEntry(
    db,
    { ...entry, occurredUtc: Date.parse("2026-03-29T01:15Z"), data: { weightKg: 80, device: "Scale B" } },
    tz,
    now,
  );
  createEntry(db, { ...entry, occurredUtc: now + 60000 }, tz, now);
  const rows = profile(q);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.logbookKg, [80, 80]);
  const brief = briefing(q)[0]!;
  assert.deepEqual(brief.recentMeasurements, rows[0]!.measurements);
  assert.deepEqual(
    brief.recentMeasurements.map((r) => [r.date, r.time, r.weightKg, r.muscleKg, r.fatPct, r.fatMassKg, r.origin]),
    [
      [today, "00:15", 80, 52, 20, 16, "Scale A"],
      [today, "03:15", 80, null, null, null, "Scale B"],
    ],
  );
  assert.deepEqual(brief.recentMeasurements[0]!.derived, ["fatMassKg"]);
  assert.deepEqual(brief.bodyProfile?.latestRefs, {
    weightKg: brief.recentMeasurements[1]?.ref,
    fatPct: "journal:" + id,
    fatMassKg: "journal:" + id,
    muscleKg: "journal:" + id,
  });
  assert.equal(brief.bodyProfile?.heightCm, 176);
  assert.equal(brief.bodyProfile?.targetWeightKg, 72);
  assert.doesNotMatch(JSON.stringify(rows), /private body note|birthDate|skeletalMuscle|1988-08-03/);
  assert.equal(brief.recentMeasurements[0]!.ref, "journal:" + id);
  assert.deepEqual(briefing(q)[0]!.recentMeasurements, brief.recentMeasurements);
  assert.equal(readRows(db, "body").length, 0);
  assert.equal(profile(localQuery(q, mon, today, now)).flatMap((p) => p.measurements).length, 0);
  updateEntry(db, id, { ...entry, data: { ...entry.data, muscleMassKg: 53 } }, now);
  assert.equal(briefing(q)[0]!.recentMeasurements[0]?.muscleKg, 53);
  removeEntry(db, id, now);
  assert.equal(briefing(q)[0]!.recentMeasurements.length, 1);
  assert.equal(briefing(q)[0]!.bodyProfile?.latestRefs.muscleKg, null);
  assert.equal(profile(q)[0]!.measurements.length, 1);
  restoreEntry(db, id, now);
  assert.equal(profile(q)[0]!.measurements.length, 2);
  assert.equal(readRows(db, "body").length, 0);
});

test("coach keeps dated composition through weight-only days, never replacing labs or inventing a weighing", (t) => {
  const { db } = setup(t);
  const q = localQuery({ db, tz, settings: getSettings(db) }, today, next, now);
  assert.deepEqual(profile(q), []);
  const first = createEntry(
    db,
    {
      kind: "weight",
      occurredUtc: Date.parse(mon + "T09:00Z"),
      text: "",
      data: { weightKg: 80, fatMassKg: 16, muscleMassKg: 52, device: "Scale A" },
    },
    tz,
    now,
  );
  for (let day = 24; day <= 28; day++)
    createEntry(
      db,
      { kind: "weight", occurredUtc: Date.parse("2026-03-" + day + "T09:00Z"), text: "", data: { weightKg: 79 } },
      tz,
      now,
    );
  const row = profile(q)[0]!;
  assert.equal(row.contextOnly, true);
  assert.deepEqual(row.measurements, []);
  assert.deepEqual(row.logbookKg, []);
  assert.deepEqual(
    row.bodyProfile?.priorMeasurements.map((r) => r.date),
    [mon, "2026-03-28"],
  );
  athleteChange(
    db,
    tz,
    { action: "record", kind: "body", date: mon, values: { waistCm: 83, hba1cMmolMol: 44, origin: "Lab" } },
    now,
  );
  const r = briefing(q)[0]!.recentMeasurements;
  assert.equal(r.length, 5);
  assert.equal(r[0]!.source, "coach");
  assert.equal(r[0]!.time, null);
  assert.equal(r[1]!.ref, "journal:" + first);
  assert.equal(r[1]!.fatPct, 20);
  assert.equal(new Set(r.map((x) => x.ref)).size, r.length);
  assert.equal(readRows(db, "body").length, 1);
  assert.equal(profile(localQuery(q, mon, next, now)).flatMap((p) => p.measurements).length, 7);
  for (const denied of ["notes:read", "weight:read", "athlete:read", "coaching:read"]) {
    const blocked = coachBody({ ...q, allow: q.allow.filter((k) => k !== denied) });
    assert.equal(blocked.bodyProfile, null);
    assert.deepEqual(blocked.recent, []);
  }
  assert.deepEqual(coachBody({ ...q, catalog: { ...q.catalog, athleteEnabled: false } }).rows, []);
});

import { coachIntake, coachingPreview } from "../src/coaching-chat.ts";
import { chatTools } from "../src/mcp/coach-actions.ts";

test("profile completion counts stable answers once, independent of measurements, care, readiness or weekly goals", (t) => {
  const { db, save } = setup(t);
  const ctx = { db, tz, settings: getSettings(db) };
  const score = () => briefing(localQuery(ctx, today, next, now))[0]!.profileProgress;
  assert.equal(score().percent, 0);
  assert.equal(score().profileDate, null);
  assert.deepEqual(score().missing, ["sports", "availableDays", "equipment", "limitations", "focus"]);
  save(fixture);
  const put = (kind: string, values: object) => athleteChange(db, tz, { action: "record", kind, date: today, values }, now);
  put("body", { weightKg: 80, muscleKg: 50, fatPct: 20 });
  put("readiness", { availableMin: 0, energy: 7 });
  put("profile", { agreedGlucoseGoal: "Private", maxHr: 180, sports: "  " });
  assert.equal(score().percent, 0);
  const row = readRows(db, "profile")[0]!;
  const fields = { sports: "cycling", availableDays: "Tue", equipment: "None", aerobicGoal: "A", otherGoal: "B" };
  assert.equal(profileProgress({ ...row, values: { ...fields, limitations: "  " } }).percent, 80);
  const update = (values: object) => {
    const { id, revision } = readRows(db, "profile")[0]!;
    athleteChange(db, tz, { action: "record", kind: "profile", id, revision, date: today, values }, now);
  };
  update(fields);
  assert.equal(score().next, "limitations");
  assert.deepEqual(score().missing, ["limitations"]);
  assert.equal(score().percent, 80);
  for (const key of ["aerobicGoal", "muscleGoal", "recoveryGoal", "otherGoal"])
    assert.equal(profileProgress({ ...row, values: { [key]: "Aim" } }).completed, 1);
  update({ ...fields, limitations: "None" });
  assert.equal(score().percent, 100);
  assert.equal(score().next, null);
  assert.equal(readRows(db, "profile").length, 1);
  update({ ...fields, sports: "" });
  assert.equal(score().percent, 60);
  assert.equal(score().next, "sports");
  assert.equal(readRows(db, "body").length, 1);
});

test("an earlier day cannot show or edit a later profile, and the app, MCP briefing, profile and intake agree", (t) => {
  const { db } = setup(t);
  const ctx = { db, tz, settings: getSettings(db) };
  const put = (date: string, values: object) => athleteChange(db, tz, { action: "record", kind: "profile", date, values }, now);
  put(mon, { equipment: "None" });
  put(today, { sports: "PRIVATE_TEXT", equipment: "None", limitations: "None", availableDays: "Sat" });
  const day = addDays(today, -1);
  const panel = athletePanel(ctx, day, mon, next, now);
  const rows = panel.records.filter((row) => row.kind === "profile");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.date, mon);
  assert.equal(panel.brief!.profileProgress.percent, 20);
  assert.deepEqual(panel.brief!.profileProgress, profile(localQuery(ctx, day, today, now))[0]!.profileProgress);
  const overview = profile(localQuery(ctx, mon, next, now));
  const progress = coachIntake(db, tz, now).profileProgress;
  assert.equal(progress.profileDate, today);
  assert.equal(progress.percent, 80);
  assert.equal(progress.next, "focus");
  assert.doesNotMatch(JSON.stringify(progress), /PRIVATE_TEXT/);
  assert.deepEqual(overview[0]!.profileProgress, progress);
  assert.equal(overview[1]!.profileProgress, null);
  assert.deepEqual(athletePanel(ctx, today, mon, next, now).brief!.profileProgress, progress);
});

test("monthly check upgrades an existing profile without a synthetic confirmation and persists across restart", (t) => {
  const { cfg } = setup(t);
  const path = join(cfg.rawDir, "review.db");
  const old = new DatabaseSync(path);
  const index = MIGRATIONS.findIndex((sql) => sql.includes("CREATE TABLE coach_profile_review"));
  assert.ok(index > 0);
  try {
    old.exec("PRAGMA foreign_keys=OFF; CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
    for (const [i, sql] of MIGRATIONS.slice(0, index).entries()) {
      old.exec(sql);
      old.prepare("INSERT INTO schema_migration VALUES (?, 1)").run(i + 1);
    }
    old.prepare("INSERT INTO coach_record(kind,date,data_json,updated_at) VALUES('profile',?,?,?)")
      .run("2026-02-25", JSON.stringify({ sports: "Walking" }), now - 1);
    changeCoach(old, tz, fixture, now);
  } finally { old.close(); }
  const upgraded = openDb(path);
  try {
    const review = coachIntake(upgraded, tz, now).profileReview;
    assert.equal(review.lastConfirmedOn, null);
    assert.equal(review.dueOn, "2026-03-25");
    const version = reviewVersion(upgraded, readRows(upgraded, "profile")[0]!, today);
    recordProfileReview(upgraded, tz, { action: "profileReview", decision: "confirm", version }, now);
  } finally { upgraded.close(); }
  const reopened = openDb(path);
  try {
    assert.equal(coachIntake(reopened, tz, now).profileReview.dueOn, "2026-04-29");
    assert.deepEqual(readRows(reopened, "profile").map((r) => r.values), [{ sports: "Walking" }]);
    assert.deepEqual(coachGoals(reopened, today, next).map((g) => g.title), [fixture.title]);
    assert.deepEqual(reopened.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { reopened.close(); }
});

test("monthly check follows local calendar months, leap years and the last day of shorter months", (t) => {
  const { db } = setup(t);
  const snapshot = (date: string, values: object) => {
    athleteChange(db, tz, { action: "record", kind: "profile", date, values }, localStartUtc(date, tz));
    return readRows(db, "profile").at(-1)!;
  };
  assert.equal(coachIntake(db, tz, now).profileReview.status, "no_profile");
  assert.equal(profileReviewDue(db, today), false);
  snapshot("2023-02-01", { maxHr: 180 });
  assert.equal(coachIntake(db, tz, now).profileReview.dueOn, null);
  for (const [date, due] of [
    ["2023-12-31", "2024-01-31"], ["2024-01-31", "2024-02-29"],
    ["2025-01-31", "2025-02-28"], ["2026-03-31", "2026-04-30"],
    ["2026-09-25", "2026-10-25"], ["2026-12-22", "2027-01-22"],
  ] as const) {
    const row = snapshot(date, { sports: "Wandelen" });
    const midnight = localStartUtc(due, tz);
    const before = coachIntake(db, tz, midnight - 1).profileReview;
    assert.equal(before.status, "scheduled");
    assert.equal(before.dueOn, due);
    assert.equal(before.prompt, false);
    const at = coachIntake(db, tz, midnight).profileReview;
    assert.equal(at.status, "due");
    assert.equal(at.prompt, true);
    assert.equal(profileReviewDue(db, due), true);
    assert.equal(profileReview(db, row, due, addDays(due, 1)).prompt, false);
    assert.equal(profileReview(db, row, addDays(due, 1), due).prompt, false);
  }
});

test("a full profile still prompts, snoozing lasts seven local days and confirmation keeps profile and goals intact", (t) => {
  const { db, save } = setup(t);
  save(fixture);
  const values = { sports: "Run", availableDays: "Wed", equipment: "None", limitations: "None", muscleGoal: "Test" };
  athleteChange(db, tz, { action: "record", kind: "profile", date: "2026-02-28", values }, now);
  const ctx = { db, tz, settings: getSettings(db) };
  const row = readRows(db, "profile")[0]!;
  const goals = coachGoals(db, today, next);
  const checkAt = (date: string) => {
    const utc = localStartUtc(date, tz);
    const q = localQuery(ctx, date, addDays(date, 1), utc);
    const intake = coachIntake(db, tz, utc);
    const review = intake.profileReview;
    assert.equal(intake.profileProgress.percent, 100);
    assert.deepEqual(briefing(q)[0]?.profileReview, review);
    assert.deepEqual(profile(q)[0]?.profileReview, review);
    assert.equal(profileReviewDue(db, date), review.prompt);
    return review;
  };
  const start = "2026-03-28";
  assert.equal(checkAt(start).prompt, true);
  const later = { action: "profileReview", decision: "later", version: reviewVersion(db, row, start) };
  const deferred = recordProfileReview(db, tz, later, localStartUtc(start, tz));
  assert.equal(deferred.snoozedUntil, "2026-04-04");
  assert.equal(deferred.lastConfirmedOn, null);
  assert.equal(deferred.dueOn, start);
  assert.throws(() => recordProfileReview(db, tz, later, localStartUtc(start, tz)), /changed/);
  assert.equal(checkAt("2026-04-03").status, "snoozed");
  const back = "2026-04-04";
  assert.equal(checkAt(back).prompt, true);
  const confirm = { action: "profileReview", decision: "confirm", version: reviewVersion(db, row, back) };
  const done = recordProfileReview(db, tz, confirm, localStartUtc(back, tz));
  assert.equal(done.lastConfirmedOn, back);
  assert.equal(done.dueOn, "2026-05-04");
  assert.equal(done.snoozedUntil, null);
  assert.equal(checkAt("2026-05-03").prompt, false);
  assert.equal(checkAt("2026-05-04").prompt, true);
  assert.equal(checkAt("2026-04-03").lastConfirmedOn, null);
  assert.equal(athletePanel(ctx, mon, mon, next, now).profileReviewVersion, null);
  assert.deepEqual(readRows(db, "profile"), [row]);
  assert.deepEqual(coachGoals(db, today, next), goals);
  assert.equal(coachNotes(db, mon, next).length, 0);
});

test("review rejects stale profiles, changed goals, fake dates, early postponement and duplicate decisions", (t) => {
  const { db, save } = setup(t);
  const input = { action: "record", kind: "profile", date: today, values: { sports: "Walking" } };
  athleteChange(db, tz, input, now);
  const row = () => readRows(db, "profile").at(-1)!;
  const payload = () => ({ action: "profileReview", decision: "confirm", version: reviewVersion(db, row(), today) });
  const apply = (body: object) => recordProfileReview(db, tz, { ...body }, now);
  const first = payload();
  save(fixture);
  assert.throws(() => apply(first), /changed/);
  const second = payload();
  athleteChange(db, tz, { ...input, id: row().id, revision: row().revision, values: { sports: "Cycling" } }, now);
  assert.throws(() => apply(second), /changed/);
  const current = payload();
  for (const patch of [{ decision: "later" }, { decision: "skip" }, { date: next }, { values: {} }, { version: null }])
    assert.throws(() => apply({ ...current, ...patch }), /invalid/);
  assert.throws(() => recordProfileReview(db, tz, current, localStartUtc(next, tz)), /changed/);
  assert.equal(apply(current).lastConfirmedOn, today);
  assert.throws(() => apply(current), /changed/);
  assert.throws(() => apply(payload()), /invalid/);
  assert.equal(coachIntake(db, tz, now).profileProgress.percent, 20);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM coach_profile_review").get()?.n, 1);
});

test("profile review follows privacy export, deletion by date, and deletion of the parent profile", (t) => {
  const { db, cfg } = setup(t);
  const date = "2026-01-10";
  athleteChange(db, tz, { action: "record", kind: "profile", date, values: { sports: "Private" } }, now);
  const row = readRows(db, "profile")[0]!;
  const decide = (decision: string, at: string) => recordProfileReview(db, tz, {
    action: "profileReview", decision, version: reviewVersion(db, row, at),
  }, localStartUtc(at, tz));
  decide("later", mon);
  decide("confirm", mon);
  decide("confirm", today);
  const checks = (range: {from: string; to: string} | null) => exportData(db, tz, range).tables.coach_profile_review!;
  assert.equal(checks(null).length, 2);
  const one = { from: today, to: next };
  assert.equal(checks(one).length, 1);
  assert.doesNotMatch(JSON.stringify(checks(null)), /Private/);
  deleteRange(db, tz, cfg.rawDir, one);
  assert.equal(profileReview(db, row, today, today).lastConfirmedOn, mon);
  const parent = { from: date, to: addDays(date, 1) };
  assert.equal(deletePreview(db, tz, parent).rows.find((x) => x.table === "coach_profile_review")?.rows, 1);
  deleteRange(db, tz, cfg.rawDir, parent);
  assert.equal(checks(null).length, 0);
  assert.equal(profileReviewDue(db, today), false);
});

test("the approved profile patch covers all 16 fields, creates once, preserves omitted values and never touches settings", (t) => {
  const { db, cfg } = setup(t);
  const tools = chatTools();
  const run = (i: number, args: Record<string, unknown>, session = "profile:test") =>
    tools(session, () => true)[i]!.run(args, { db, cfg, now: () => now, clientId: "test" }).result as any;
  const values = {
    sports: "Wandelen", equipment: "Geen apparatuur", availableDays: "Dinsdag", limitations: "Geen gemeld",
    aerobicGoal: "Verder wandelen", muscleGoal: "Kracht", recoveryGoal: "Rust houden", otherGoal: "Meer buiten",
    agreedGlucoseGoal: "Alleen de besproken afspraak", maxHr: 180, thresholdHr: 155,
    zone1: 80, zone2: 100, zone3: 120, zone4: 140, zone5: 160,
  };
  const settings = getSettings(db);
  assert.throws(() => run(0, { profile: values }, "legacy"));
  for (const profile of [null, {}, [], "test", { sports: "" }, { limitations: null }, { id: 1 }, { revision: 3 },
    { date: today }, { heightCm: 178 }, { sports: "a\nb" }, { availableDays: "x".repeat(301) },
    { agreedGlucoseGoal: "insuline 12 EH" }, { medication: "x" }, { targetLow: 4 }, { weightKg: 80 },
    { zone1: 70 }, { ...values, zone5: 181 }, { ...values, zone3: 100 }, { thresholdHr: 111.1 },
    { thresholdHr: 19 }, { maxHr: 261 }, { zone1: "80" }]) assert.throws(() => run(0, { profile }));
  for (const profileReview of [true, null, "confirm", "later", "no", { decision: "confirm" }])
    assert.throws(() => run(0, { profileReview }));
  const draft = run(0, { profile: values });
  assert.equal(draft.summary.split("\n").length, 17);
  assert.equal(readRows(db, "profile").length, 0);
  const save = (d: any) => run(1, { previewId: d.previewId, summary: d.summary, confirmed: true });
  assert.deepEqual(save(draft).savedRefs, ["profile:1"]);
  assert.deepEqual(readRows(db, "profile")[0]!.values, values);
  assert.equal(run(0, { profile: values }).status, "unchanged");
  assert.throws(() => run(0, { profile: { zone2: 125 } }));
  const zone = run(0, { profile: { zone2: 101 } });
  assert.match(zone.summary, /Ondergrens zone 2 · 101 bpm/);
  assert.deepEqual(save(zone).savedRefs, ["profile:1"]);
  const rows = readRows(db, "profile");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.values, { ...values, zone2: 101 });
  assert.equal(coachIntake(db, tz, now).profileReview.lastConfirmedOn, null);
  assert.deepEqual(getSettings(db), settings);
});

test("chat review and profile edits roll back together on conflict, local midnight or storage failure", (t) => {
  const { db, cfg } = setup(t);
  athleteChange(db, tz, { action: "record", kind: "profile", date: mon, values: { sports: "Cycling" } }, now);
  changeCoach(db, tz, fixture, now);
  const tools = chatTools()("profile:test", () => true);
  let time = Date.parse(today + "T23:59:00+02:00");
  const run = (i: number, args: Record<string, unknown>) =>
    tools[i]!.run(args, { db, cfg, now: () => time, clientId: "synthetic" }).result as any;
  const prepare = () => {
    const d = run(0, { profile: { equipment: "Bike" }, profileReview: "confirm", goals: [{ goalRef: "goal:1", target: 4 }] });
    return { previewId: d.previewId, summary: d.summary, confirmed: true };
  };
  const original = prepare();
  time += 120000;
  assert.throws(() => run(1, original));
  time -= 120000;
  const stale = prepare();
  db.exec("UPDATE coach_goal SET updated_at=updated_at+1");
  assert.throws(() => run(1, stale));
  const valid = prepare();
  db.exec("CREATE TRIGGER reject_goal BEFORE UPDATE ON coach_goal BEGIN SELECT RAISE(ABORT,'test'); END");
  assert.throws(() => run(1, valid));
  assert.equal(coachIntake(db, tz, now).profileReview.lastConfirmedOn, null);
  assert.equal(readRows(db, "profile")[0]!.values.equipment, undefined);
  db.exec("DROP TRIGGER reject_goal");
  assert.equal(run(1, valid).status, "saved");
  assert.equal(readRows(db, "profile")[0]!.values.equipment, "Bike");
  assert.equal(coachIntake(db, tz, now).profileReview.lastConfirmedOn, today);
  assert.equal(coachIntake(db, tz, now).goals[0]!.target, 4);
});

test("coach chat uses personal sports, bounded repeats, valid wall times and never interprets a missing value as a change", (t) => {
  const { db, cfg } = setup(t);
  importSuuntoData(db, { workouts: [workout] }, { timeZone: tz, rawDir: cfg.rawDir, fileName: "test" });
  const preview = (o: Record<string, unknown>) => coachingPreview(db, tz, now, o);
  const goal = { agreement: "Two runs", metric: "sessions", target: 2, sport: "Hardlopen" };
  const g = preview({ goals: [goal] }).changes[0]!.command;
  assert.equal(String(g.sport).toLowerCase(), "running");
  assert.equal(g.start, today);
  assert.equal(g.until, "2026-04-25");
  assert.equal(g.review, "2026-04-04");
  assert.ok(preview({ goals: [{ ...goal, sport: "Not in my records" }] }).questions.length);
  const plan = { sport: "running", date: next, minutes: 30, time: "12:20", intensity: "easy" };
  const days = preview({ plans: [{ ...plan, repeatWeeks: 4 }] }).changes.map((c) => c.command.date);
  assert.deepEqual(days, ["2026-03-30", "2026-04-06", "2026-04-13", "2026-04-20"]);
  for (const o of [
    { action: "share" },
    { goals: [{ ...goal, archived: true }] },
    { goals: [{ ...goal, id: 1 }] },
    { goals: [{ ...goal, title: "4 EH insuline" }] },
    { goals: [{ ...goal, metric: "glucose" }] },
    { goals: [{ ...goal, target: 0 }] },
    { goals: [{ ...goal, target: 1.5 }] },
    { goals: [{ ...goal, metric: "steps" }] },
    { plans: [{ ...plan, study: "yes" }] },
    { plans: [{ ...plan, expectedDelta: -1 }] },
    { plans: [{ ...plan, time: "12:80" }] },
    { plans: [{ ...plan, repeatWeeks: 9 }] },
    { plans: [plan, { ...plan, time: "12:49" }] },
    {
      plans: [
        { ...plan, time: "23:50" },
        { ...plan, date: "2026-03-31", time: "00:05" },
      ],
    },
    { plans: [{ ...plan, date: mon }] },
    { plans: [{ ...plan, date: "2026-10-25", time: "02:30" }] },
    { agreements: [{ status: "partial", goalRef: "goal:1", kind: "workout" }] },
    { plans: [JSON.parse('{"__proto__":{"action":"removeGoal"}}')] },
    { goals: [{ ...goal, agreement: "A\nB" }] },
  ])
    assert.throws(() => preview(o));
  assert.throws(() => coachingPreview(db, tz, now - 86400000, { plans: [{ ...plan, date: today, time: "02:30" }] }));
  assert.equal(readRows(db, "plan").length, 0);
  assert.equal(coachGoals(db, mon, next).length, 0);
});

test("coach chat invalidates previews on expiry, replacement, permission loss and plan changes and rolls back a failed batch", (t) => {
  const { db, cfg } = setup(t);
  let time = now,
    allowed = true;
  const ctx = { db, cfg, now: () => time, clientId: "synthetic" };
  const tools = chatTools();
  const run = (i: number, args: Record<string, unknown>, session = "a") =>
    tools(session, () => allowed)[i]!.run(args, ctx).result as any;
  const prep = (args: Record<string, unknown>) => {
    const d = run(0, args);
    return { summary: d.summary, previewId: d.previewId, confirmed: true };
  };
  const plan = { sport: "cycling", date: next, minutes: 25 };
  const goals = [{ metric: "habit", agreement: "Outdoor break", target: 3 }];
  const input = { goals, plans: [plan] };
  const old = prep(input);
  const ready = prep(input);
  assert.throws(() => run(1, old));
  assert.throws(() => run(1, ready, "b"));
  allowed = false;
  assert.throws(() => run(1, ready));
  allowed = true;
  time += 15 * 60000;
  assert.throws(() => run(1, ready));
  const fresh = prep(input);
  db.exec("CREATE TRIGGER simulated_failure BEFORE INSERT ON coach_record BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  assert.throws(() => run(1, fresh));
  db.exec("DROP TRIGGER simulated_failure");
  assert.equal(coachGoals(db, mon, next).length, 0);
  athleteChange(
    db,
    tz,
    { action: "record", kind: "plan", date: next, values: { sport: "cycling", minutes: 15 } },
    time,
  );
  assert.throws(() => run(1, fresh));
  const update = prep({ plans: [{ planRef: "plan:1", minutes: 20 }] });
  db.exec("UPDATE coach_record SET trial_json='{}' WHERE id=1");
  assert.throws(() => run(1, update));
  assert.equal(coachGoals(db, mon, next).length, 0);
  assert.equal(readRows(db, "plan")[0]!.values.minutes, 15);
});

test("athlete records reject malformed inputs, simultaneous edits and future claims, and stay exportable and revocable", (t) => {
  const { db, cfg, save } = setup(t);
  const put = (kind: string, values: Record<string, unknown>, fields: Record<string, unknown> = {}) =>
    athleteChange(db, tz, { action: "record", kind, date: mon, values, ...fields }, now);
  for (const [kind, values] of [
    ["injury", {}],
    ["readiness", { stress: 11 }],
    ["readiness", { jointPain: 4 }],
    ["readiness", { energy: 0 }],
    ["strength", { sets: 2 }],
    ["plan", { sport: "bad", minutes: 12 }],
    ["body", { diastolic: 70 }],
    ["body", { systolic: 65, diastolic: 80 }],
    ["profile", { zone1: 50, zone3: 70 }],
    ["feedback", { status: "done" }],
    ["profile", { equipment: "a".repeat(301) }],
    ["profile", { secret: true }],
  ] as const)
    assert.throws(() => put(kind, values), CoachingError);
  assert.throws(() => put("readiness", { energy: 6 }, { date: next }), /date/);
  put("plan", { sport: "walking", minutes: 30 }, { date: next });
  put("readiness", { energy: 8, motivation: 6, muscle: "back", musclePain: 0 });
  const r = readRows(db, "readiness")[0]!;
  assert.throws(() => put("readiness", { rested: 7 }), /changed/);
  put("readiness", { rested: 6 }, { id: r.id, revision: r.revision });
  assert.throws(() => put("readiness", { stress: 8 }, { id: r.id, revision: r.revision }), /changed/);
  put("injury", { location: "left", pain: 0, painFreeSince: "2026-03-26" });
  put("body", { systolic: 120, diastolic: 75, hba1cMmolMol: 43 });
  const q = localQuery({ db, tz, settings: getSettings(db) }, mon, next, now);
  assert.equal(profile(q)[0]?.injuries[0]?.painFreeDaysReported, 3);
  assert.equal(briefing(localQuery(q, today, next, now))[0]?.readiness1to10, null);
  save({ action: "share", enabled: true });
  athleteChange(db, tz, { action: "shareAthlete", enabled: true }, now);
  assert.equal(sharedAthlete(db), true);
  save({ action: "share", enabled: false });
  save({ action: "share", enabled: true });
  assert.equal(sharedAthlete(db), false);
  const selection = { from: mon, to: next };
  assert.equal(exportData(db, tz, selection).tables.coach_record?.length, 3);
  deleteRange(db, tz, cfg.rawDir, selection);
  assert.equal(readRows(db, "injury").length, 0);
  assert.equal(readRows(db, "plan").length, 1);
});
test("load estimates distinguish zone-minutes from session RPE, explicit rest from missing, retain original sport and reset after gaps", (t) => {
  const { db, add } = setup(t);
  add({ workouts: [workout] });
  db.prepare("UPDATE activity_all SET details_json=?,avg_speed_kmh=4.5").run(
    JSON.stringify({ intensity: { heart_rate_zones: [{ zone: 1, time_s: 1800 }] } }),
  );
  const q = localQuery({ db, tz, settings: getSettings(db) }, mon, next, now);
  const first = trainingLoad(q);
  assert.equal(first[0]?.zoneLoad, 30);
  assert.equal(first[0]?.sessions[0]?.needsReview, true);
  assert.equal(first[0]?.atl7, null);
  assert.equal(first[1]?.zoneLoad, null);
  for (let i = 1; i <= 42; i++)
    athleteChange(
      db,
      tz,
      { action: "record", kind: "readiness", date: addDays(mon, -i), values: { dayType: "rest" } },
      now,
    );
  athleteChange(
    db,
    tz,
    {
      action: "record",
      kind: "feedback",
      date: mon,
      activityId: 1,
      values: { status: "independent", rpe: 7, classification: "walking", snack: "no" },
    },
    now,
  );
  const after = trainingLoad(q);
  assert.equal(after[0]?.sessions[0]?.sport, "walking");
  assert.equal(after[0]?.sessions[0]?.sourceSport, "Running");
  assert.equal(after[0]?.sessionRpeLoad, 210);
  assert.equal(after[0]?.atl7, 30 / 7);
  assert.equal(after[0]?.ctl42, 30 / 42);
  assert.equal(after[1]?.tsbPriorDay, 30 / 42 - 30 / 7);
  assert.equal(after[2]?.atl7, null);
  assert.equal(after[2]?.tsbPriorDay, null);
  assert.equal(exerciseProfile({ ...q, match: { sport: "walking", snack: "no" } })[0]?.session.eligible, false);
  assert.equal(exerciseProfile({ ...q, match: { sport: "running" } }).length, 0);
  assert.ok(validation(q).every((v) => !v.showForecast && !v.passed));
});
test("sparse sport does not inherit complete quality or double count its end timestamp", () => {
  const start = Date.UTC(2026, 1, 1, 8),
    minute = 60000;
  const rs = Array.from({ length: 34 }, (_, i) => ({ t: start + (i * 15 - 90) * minute, v: 7 }));
  const result = sessionGlucose(rs, start, start + 18 * minute, 3.9, { date: today, lowest: null });
  const sparse = sessionGlucose(
    rs.filter((r) => r.t !== start),
    start,
    start + 18 * minute,
    3.9,
    { date: today, lowest: null },
  );
  assert.equal(result.glucose.duringN, 2);
  assert.equal(sparse.glucose.quality, "complete");
  assert.equal(sparse.glucose.duringN, 1);
  assert.equal(sparse.glucose.duringQuality, "too_few_readings");
  assert.equal(sparse.glucose.duringCoverage, 0.5);
  const details = Array.from({ length: 18 }, (_, i) => ({ t: start + i * minute }));
  assert.equal(minuteCoverage(details, start, start + 18 * minute).adequate, true);
  assert.equal(
    minuteCoverage(
      details.filter((_, i) => i < 8 || i > 10),
      start,
      start + 18 * minute,
    ).adequate,
    false,
  );
  assert.equal(minuteCoverage(Array(18).fill(details[0]), start, start + 18 * minute).adequate, false);
  assert.equal(reviewSport("Running", 4.5, [60, 0, 0, 0, 0]), true);
  assert.equal(reviewSport("Running", 4.5, null), false);
  assert.equal(reviewSport("Running", 10, [60, 0, 0, 0, 0]), false);
});
test("athlete strength progression distinguishes muscle groups and preserves bodyweight sets", (t) => {
  const { db } = setup(t);
  for (const [date, kg, muscle] of [
    [mon, 40, "upper"],
    [today, 50, "upper"],
    [today, 0, "core"],
  ] as const) {
    athleteChange(
      db,
      tz,
      {
        action: "record",
        date,
        kind: "strength",
        values: { exercise: "press", muscle, sets: 3, reps: 10, kg, rpe: 7 },
      },
      now,
    );
  }
  const rows = strength(localQuery({ db, tz, settings: getSettings(db) }, mon, next, now));
  assert.equal(rows[1]?.muscleVolumeLast7dKg, 2700);
  assert.equal(rows[1]?.changeFromPriorDayKg, 300);
  assert.equal(rows[1]?.maxKgWithinSelection, 50);
  assert.equal(rows[1]?.hardDaysLast7d, 2);
  assert.equal(rows[2]?.volumeKg, 0);
  assert.equal(rows[2]?.muscleSetsLast7d, 3);
});
test("exercise profile keeps unreported snacks unknown and separates timing, purpose and carb amount", (t) => {
  const { db, add } = setup(t);
  add({ workouts: [workout] });
  const q = localQuery({ db, tz, settings: getSettings(db) }, mon, next, now);
  assert.equal(exerciseProfile(q)[0]?.session.snack, null);
  const body = { date: mon, time: "11:40", carbsExtra: 23, sportPhase: "before", nutritionPurpose: "prevention" };
  const id = saveEntry(db, null, body, tz, now);
  assert.equal(getEntry(db, id, tz)?.nutritionPurpose, "prevention");
  assert.throws(() => saveEntry(db, null, { ...body, nutritionPurpose: "unexpected" }, tz, now));
  const r = exerciseProfile({ ...q, match: { snack: "yes", durationMin: 30, carbsBeforeG: 23 } })[0];
  assert.equal(r?.session.foodBefore[0]?.purpose, "prevention");
  assert.equal(r?.session.mealAgoMin, 20);
  assert.equal(r?.session.change, null);
  assert.equal(r?.medianDifference, null);
  assert.equal(exerciseProfile({ ...q, match: { snack: "no" } }).length, 0);
  assert.equal(exerciseProfile({ ...q, match: { startGlucose: 6 } }).length, 0);
});
test("personal sport research requires independent historical days and never opens a prospective gate", () => {
  const sample = (i: number) => {
    const date = addDays("2026-01-01", i);
    return {
      eligible: true,
      date,
      at: date + "T08:00:00Z",
      end: date + "T08:30:00Z",
      sport: "running",
      durationMin: 30,
      startGlucose: 7,
      trend: "stable",
      change: -1,
    };
  };
  const rows = Array.from({ length: 30 }, (_, i) => sample(i));
  assert.equal(retrospective(rows.slice(0, 8)).heldOut, 0);
  assert.equal(retrospective(rows).heldOut, 22);
  assert.equal(retrospective(rows).eligibleForStudy, true);
  assert.equal(retrospective(rows).showForecast, false);
  assert.equal(retrospective(rows.map(() => sample(1))).heldOut, 0);
});

import { freezeExerciseTrial, prospective } from "../src/analytics/health/exercise.ts";
import { setForecast } from "../src/forecast-lab.ts";
test("athlete trial requires double opt-in, freezes once before training, omits estimates from the app and scores only the linked workout", (t) => {
  const { db, add } = setup(t);
  const time = Date.parse("2026-03-29T11:57:00+02:00");
  const values = { time: "12:00", sport: "running", minutes: 30, study: "yes" };
  const when = (date: string) => date + "T12:00:00" + (date === today ? "+02:00" : "+01:00");
  const workouts = Array.from({ length: 10 }, (_, i) => ({
    ...workout,
    start: when(addDays(today, i - 9)),
    workout_key: (i + 100).toString().padStart(24, "0"),
  }));
  add({ workouts });
  const src = db.prepare(
    "INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')",
  );
  const point = db.prepare(
    "INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'llu',?,'',?,'explicit','exact',?,'108','mg/dL','synthetic')",
  );
  for (const w of workouts) {
    const start = Date.parse(w.start);
    for (let m = -25; m <= 35; m++) {
      const ts = start + m * 60000;
      point.run(src.run(String(ts)).lastInsertRowid, ts, tz, m <= 0 ? 7 : 7 - Math.min(m / 30, 1));
    }
  }
  athleteChange(db, tz, { action: "record", kind: "plan", date: today, values }, time - 60000);
  const frozen = () => db.prepare("SELECT trial_json payload FROM coach_record WHERE kind='plan'").get()?.payload;
  freezeExerciseTrial(db, tz, time);
  assert.equal(frozen(), null);
  setForecast(db, true, time);
  freezeExerciseTrial(db, tz, time - 6 * 60000);
  assert.equal(frozen(), null);
  freezeExerciseTrial(db, tz, time);
  const payload = String(frozen());
  assert.equal(JSON.parse(payload).predicted?.n, 9);
  freezeExerciseTrial(db, tz, time + 60000);
  assert.equal(frozen(), payload);
  assert.doesNotMatch(JSON.stringify(readRows(db, "plan")), /predicted|estimate|trial_json/);
  const q = localQuery({ db, tz, settings: getSettings(db) }, today, next, now);
  const id = Number(db.prepare("SELECT id FROM activity ORDER BY start_utc DESC LIMIT 1").get()?.id);
  const record = {
    ref: "suunto:" + id,
    at: new Date(time + 180000).toISOString(),
    sport: "running",
    date: today,
    durationMin: 30,
    eligible: true,
    endGlucose: 6,
  };
  assert.equal(prospective(q, [record], "running").scored, 0);
  athleteChange(
    db,
    tz,
    { action: "record", date: today, kind: "feedback", activityId: id, planId: 1, values: { status: "done" } },
    now,
  );
  assert.equal(prospective(q, [{ ...record, at: new Date(time - 1).toISOString() }], "running").scored, 0);
  assert.equal(prospective(q, [record], "running").scored, 1);
  assert.equal(prospective(q, [record], "running").qualityThresholdMet, false);
  const p = readRows(db, "plan")[0]!;
  athleteChange(
    db,
    tz,
    { action: "record", date: today, kind: "plan", id: p.id, revision: p.revision, values: { ...values, study: "no" } },
    now,
  );
  assert.equal(frozen(), null);
});
