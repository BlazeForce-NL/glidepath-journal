import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS, openDb, type Db } from "../src/db.ts";
import { listWorkouts, sleepNights, syncStatus, wellnessDays } from "../src/wellness.ts";
import { exportData } from "../src/privacy.ts";
import { oneBrand, usedProviders, workoutId, workoutRef } from "../src/wearables/providers.ts";
import { chooseWatch, decidePair, resolveWatches, resolutionOf, saveWatchChoices, trainingSources, WatchChoiceError } from "../src/wearables/resolve.ts";
import { purgeProvider } from "../src/wearables/purge.ts";
import { gmt, mapActivities, mapBodyBattery, mapDaily, mapHeartRate, mapHrv, mapSleep, mapVo2max, mapZones, type Batch } from "../src/wearables/garmin/map.ts";
import { storeBatch } from "../src/wearables/garmin/store.ts";
import { daily, training } from "./garmin-fixtures.ts";

const TZ = "Europe/Amsterdam", HOUR = 3_600_000, NOW = Date.UTC(2026, 2, 20, 12), at = (day: number, hour: number) => Date.UTC(2026, 2, day, hour);

function memory(t: TestContext): Db { const db = openDb(":memory:"); t.after(() => db.close()); return db; }
const record = (db: Db, source: string) => {
  const job = Number(db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES (?,'x','','','t',?,'ok')`).run(source, NOW).lastInsertRowid);
  const columns = (db.prepare("PRAGMA table_info(source_record)").all() as { name: string; notnull: number; type: string; pk: number }[]).filter((c) => c.notnull && !c.pk);
  const fill = (c: { name: string; type: string }) => (c.name === "import_job_id" ? job : c.name === "source_type" ? source : c.type === "INTEGER" ? 0 : c.name + job);
  return { job, id: Number(db.prepare(`INSERT INTO source_record(${columns.map((c) => c.name).join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...columns.map(fill)).lastInsertRowid) };
};
/** Suunto rows straight into the tables, as the Suunto importer leaves them. */
function suunto(db: Db) {
  const r = record(db, "suunto_api");
  return {
    training: (start: number, minutes = 40, hr = 1) => Number(db.prepare(`INSERT INTO activity_all(source_record_id,start_utc,start_local,utc_offset_minutes,duration_s,sport,hr_samples,provider,updated_at,suunto_workout_key)
      VALUES (?,?,?,60,?,'Running',?,'suunto',0,?)`).run(record(db, "suunto_api").id, start, new Date(start + HOUR).toISOString().slice(0, 19), minutes * 60, hr, "k" + start).lastInsertRowid),
    night: (date: string, start: number, hours: number, hrv = 40) => db.prepare(`INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,hrv_avg_ms,quality_score,updated_at,provider) VALUES (?,?,?,60,?,?,?,80,0,'suunto')`)
      .run(record(db, "suunto_api").id, start, start + hours * HOUR, date, hours * 3600, hrv),
    day: (date: string, steps: number, hours: number) => {
      db.prepare("INSERT INTO daily_wellness_all(date,steps,import_job_id,updated_at,provider) VALUES (?,?,?,0,'suunto')").run(date, steps, r.job);
      for (let h = 0; h < hours; h++) db.prepare("INSERT INTO wellness_hour_all(start_utc,local_date,local_hour,hr_avg,import_job_id,updated_at,provider) VALUES (?,?,?,60,?,0,'suunto')").run(Date.parse(date + "T00:00:00+01:00") + h * HOUR, date, h, r.job);
    },
  };
}
const ctx = (db: Db) => ({ db, tz: TZ, now: NOW });
const garmin = (db: Db, b: Batch, name = "daily") => storeBatch(ctx(db), name, "/synthetic", b);
/** A worn day: heart rate every ten minutes for so many hours. */
const heart = (day: number, hours: number) => mapHeartRate({ heartRateValueDescriptors: [{ index: 0, key: "timestamp" }, { index: 1, key: "heartrate" }], heartRateValues: Array.from({ length: hours * 6 }, (_, i) => [Date.UTC(2026, 2, day - 1, 23) + i * 600_000, 62]) });
const night = (date: string, start: number, hours: number) => ({ calendarDate: date, sleepStartTimestampGMT: start, sleepEndTimestampGMT: start + hours * HOUR, sleepEndTimestampLocal: start + hours * HOUR + HOUR, sleepTimeSeconds: hours * 3600, avgHeartRate: 48, sleepScores: { overall: { value: 77 } } });
const count = (db: Db, sql: string) => Number(Object.values(db.prepare(sql).get()!)[0]);

// ---------- reading Garmin's answers ----------

test("times: local clock, summer time and an impossible difference", () => {
  const summer = Date.UTC(2026, 6, 1, 6), one = (more: object) => mapActivities([{ ...training(1, summer), ...more }]);
  assert.equal(one({ startTimeLocal: "2026-07-01 08:00:00" }).trainings[0]!.offsetMin, 120);
  assert.equal(one({ startTimeLocal: "2026-07-01 08:00:00" }).trainings[0]!.startLocal, "2026-07-01T08:00:00");
  assert.equal(one({ startTimeLocal: "2026-07-01 11:45:00" }).trainings[0]!.offsetMin, 345, "Nepal");
  assert.equal(one({ startTimeLocal: "2026-07-01 08:07:00" }).rejected, 1);
  assert.equal(gmt("2026-03-01T10:00:00.0"), Date.UTC(2026, 2, 1, 10));
  assert.equal(gmt("2026-03-01T10:00:00+0100"), Date.UTC(2026, 2, 1, 9));
  for (const x of ["", "gisteren", 5, null, {}, "1999-01-01T00:00:00"]) assert.equal(gmt(x), null);
});
test("units: metres, m/s and milliseconds become the units of GlidePath", () => {
  const a = mapActivities([training(1, at(2, 8))]).trainings[0]!;
  assert.equal(a.distanceM, 7000); assert.equal(a.avgSpeedKmh, 10.44); assert.equal(a.sport, "running");
  assert.deepEqual(Object.keys(a.details).includes("startLatitude"), false);
  const s = mapDaily({ data: [daily("2026-03-02")] }).metrics;
  assert.equal(s.find((m) => m.metric === "stress_rest_s")!.value, 25_000);
});
test("missing is not zero, and zero steps is not missing", () => {
  const zero = mapDaily({ data: [daily("2026-03-02", { movement: { steps: { value: 0 } }, heartRate: {} })] });
  assert.equal(zero.days[0]!.steps, 0); assert.equal("hrMin" in zero.days[0]!, false);
  assert.equal(zero.metrics.some((m) => m.metric === "hydration_ml"), false, "no drink logged is unknown");
  // A day on the charger only holds estimated energy.
  assert.equal(mapDaily({ data: [daily("2026-03-02", { includesWellnessData: false })] }).days.length, 0);
  const gaps = mapHeartRate({ heartRateValueDescriptors: [{ index: 0, key: "timestamp" }, { index: 1, key: "heartrate" }], heartRateValues: [[at(2, 8), 60], [at(2, 9), null], [at(2, 10), 0]] });
  assert.equal(gaps.heart.length, 1); assert.equal(gaps.rejected, 1);
  assert.equal(mapDaily({ data: [daily("2026-03-02", { stress: { avgLevel: -1, maxLevel: -2 } })] }).metrics.some((m) => m.metric === "stress_avg"), false);
  // Without REM on the device, zero minutes of REM means unknown.
  assert.equal(mapSleep([{ ...night("2026-03-02", at(1, 22), 7), remSleepSeconds: 0, deviceRemCapable: false }]).sleeps[0]!.remS, null);
  assert.equal(mapSleep([{ ...night("2026-03-02", at(1, 22), 7), remSleepSeconds: 0, deviceRemCapable: true }]).sleeps[0]!.remS, 0);
  assert.deepEqual(mapSleep([{ calendarDate: "2026-03-02", sleepStartTimestampGMT: null }]).sleeps, []);
});
test("an answer of another shape stops, extra fields and impossible values do not", () => {
  for (const map of [mapActivities, mapDaily, mapHeartRate, mapSleep, mapHrv, mapBodyBattery]) assert.throws(() => map("text"), /invalid/);
  assert.throws(() => mapHeartRate({ heartRateValues: [[1, 2]], heartRateValueDescriptors: [] }), /invalid/);
  assert.throws(() => mapVo2max([{ something: { else: 1 } }]), /invalid/);
  const odd = mapActivities([training(1, at(2, 8), 40, { averageHR: 900, brandNewField: { a: 1 } }), null, { activityId: "x" }]);
  assert.equal(odd.trainings.length, 1); assert.equal(odd.trainings[0]!.avgHr, null); assert.equal(odd.rejected, 3);
  // The columns of a table may come in another order.
  assert.equal(mapHeartRate({ heartRateValueDescriptors: [{ index: 1, key: "timestamp" }, { index: 0, key: "heartrate" }], heartRateValues: [[60, at(2, 8)]] }).heart[0]!.bpm, 60);
  assert.equal(mapZones([{ sport: "RUNNING", zone1Floor: 100, zone2Floor: 90, zone3Floor: 130, zone4Floor: 150, zone5Floor: 170 }], "2026-03-02").metrics.length, 0, "zones must go up");
});

// ---------- one watch per day, night and training ----------

test("neither, only Suunto, only Garmin: everything counts and nothing is decided", (t) => {
  const none = memory(t);
  resolveWatches(none, TZ);
  assert.deepEqual(usedProviders(none), []);
  const s = memory(t), w = suunto(s);
  w.training(at(2, 8)); w.day("2026-03-02", 5000, 10); w.night("2026-03-02", at(1, 22), 7);
  resolveWatches(s, TZ);
  assert.equal(listWorkouts(s, 0, NOW).length, 1); assert.equal(count(s, "SELECT COUNT(*) FROM watch_day"), 0);
  const g = memory(t);
  garmin(g, mapActivities([training(1, at(2, 8))]), "activities"); garmin(g, mapDaily({ data: [daily("2026-03-02")] })); garmin(g, mapSleep([night("2026-03-02", at(1, 22), 7)]), "sleep");
  assert.equal(listWorkouts(g, 0, NOW)[0]!.provider, "garmin"); assert.equal(wellnessDays(g, "2026-03-02", "2026-03-03").get("2026-03-02")!.steps, 9000);
  assert.equal(sleepNights(g, "2026-03-02", "2026-03-03").get("2026-03-02")!.provider, "garmin"); assert.equal(syncStatus(g).workouts.total >= 0, true);
});
test("both on one day: never added up, the main watch counts, and a hardly worn main watch steps aside", (t) => {
  const db = memory(t), w = suunto(db);
  w.day("2026-03-02", 5000, 20); w.day("2026-03-03", 300, 3);
  garmin(db, mapDaily({ data: [daily("2026-03-02"), daily("2026-03-03")] })); garmin(db, heart(2, 20), "heart_rate"); garmin(db, heart(3, 20), "heart_rate");
  const steps = () => [...wellnessDays(db, "2026-03-02", "2026-03-04").values()].map((d) => [d.provider, d.steps]);
  assert.deepEqual(steps(), [["suunto", 5000], ["garmin", 9000]]);
  assert.deepEqual(resolutionOf(db, "2026-03-02", "2026-03-04").map((r) => r.reason), ["main", "coverage"]);
  assert.equal(count(db, "SELECT COUNT(*) FROM wellness_hour WHERE local_date='2026-03-02'"), 20, "hours of one watch only");
  saveWatchChoices(db, TZ, [{ from: "2026-03-02", provider: "garmin" }], "2026-03-20");
  assert.deepEqual(steps(), [["garmin", 9000], ["garmin", 9000]]);
  saveWatchChoices(db, TZ, [{ from: "2026-03-03", provider: "garmin" }], "2026-03-20");
  assert.deepEqual(steps(), [["suunto", 5000], ["garmin", 9000]], "a choice holds from its own date");
  saveWatchChoices(db, TZ, [], "2026-03-20");
  assert.deepEqual(steps(), [["suunto", 5000], ["garmin", 9000]]);
  for (const bad of ["x", [{ from: "2026-02-31", provider: "garmin" }], [{ from: "2026-03-01", provider: "polar" }], [{ from: "2027-01-01", provider: "garmin" }], [{ from: "2026-03-01", provider: "garmin" }, { from: "2026-03-01", provider: "suunto" }]])
    assert.throws(() => saveWatchChoices(db, TZ, bad, "2026-03-20"), WatchChoiceError);
  assert.deepEqual(chooseWatch(new Map([["garmin", 0], ["suunto", 0]]), "suunto"), { provider: "suunto", reason: "main" });
});
test("nights: one watch per night, and a corrected night replaces the old times", (t) => {
  const db = memory(t), w = suunto(db);
  w.night("2026-03-02", at(1, 22), 7);
  garmin(db, mapSleep([night("2026-03-02", at(1, 22) + 600_000, 7.5)]), "sleep");
  const n = sleepNights(db, "2026-03-02", "2026-03-03").get("2026-03-02")!;
  assert.equal(n.provider, "suunto"); assert.equal(n.durationS, 7 * 3600);
  garmin(db, mapSleep([night("2026-03-02", at(1, 21), 8)]), "sleep");
  assert.equal(count(db, "SELECT COUNT(*) FROM sleep_session_all WHERE provider='garmin'"), 1);
});
test("one training on two watches counts once, and trainings after each other stay two", (t) => {
  const db = memory(t), w = suunto(db), a = w.training(at(2, 8)), later = w.training(at(3, 8));
  garmin(db, mapActivities([training(1, at(2, 8) + 60_000), training(2, at(3, 8) + 40 * 60_000)]), "activities");
  assert.equal(listWorkouts(db, 0, NOW).length, 3);
  const other = trainingSources(db, a)!.others[0]!;
  assert.equal(other.duplicateOf, a); assert.ok(other.sharedPart > 0.9);
  assert.equal(trainingSources(db, later)!.others.length, 0);
  // The number in a reference decides, so an old reference keeps working.
  assert.equal(workoutId(workoutRef("garmin", other.id)), other.id); assert.equal(workoutId("suunto:" + a), a);
});
test("an uncertain pair stays two until the owner decides, and every decision can be undone", (t) => {
  const db = memory(t), w = suunto(db), a = w.training(at(2, 8), 40);
  garmin(db, mapActivities([training(1, at(2, 8) + 28 * 60_000, 40)]), "activities");
  const b = trainingSources(db, a)!.others[0]!;
  assert.ok(b.sharedPart > 0 && b.sharedPart < 0.5); assert.equal(b.sameTraining, false);
  assert.equal(decidePair(db, TZ, a, b.id, "same", NOW), true); assert.equal(listWorkouts(db, 0, NOW).length, 1);
  // A next import does not undo what the owner said.
  garmin(db, mapActivities([training(1, at(2, 8) + 28 * 60_000, 40, { calories: 481 })]), "activities");
  assert.equal(listWorkouts(db, 0, NOW).length, 1);
  assert.equal(decidePair(db, TZ, b.id, a, null, NOW), true); assert.equal(listWorkouts(db, 0, NOW).length, 2);
  const c = w.training(at(5, 8));
  assert.equal(decidePair(db, TZ, a, c, "same", NOW), false, "nothing in common");
});
test("a short piece never replaces the whole training", (t) => {
  const db = memory(t), w = suunto(db);
  w.training(at(2, 8), 10);
  garmin(db, mapActivities([training(1, at(2, 8), 90)]), "activities");
  assert.equal(listWorkouts(db, 0, NOW).length, 1); assert.equal(listWorkouts(db, 0, NOW)[0]!.provider, "garmin");
});
test("a training with an own note keeps counting, whatever the main watch", (t) => {
  const db = memory(t), w = suunto(db), a = w.training(at(2, 8));
  const cols = (db.prepare("PRAGMA table_info(coach_note)").all() as { name: string; notnull: number; pk: number; type: string; dflt_value: unknown }[]).filter((c) => c.name === "activity_id" || (c.notnull && !c.pk && c.dflt_value === null));
  db.prepare(`INSERT INTO coach_note(${cols.map((c) => c.name).join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => (c.name === "activity_id" ? a : c.name === "kind" ? "workout" : c.type === "TEXT" ? "2026-03-02" : 1)));
  garmin(db, mapActivities([training(1, at(2, 8))]), "activities");
  saveWatchChoices(db, TZ, [{ from: "1900-01-01", provider: "garmin" }], "2026-03-20");
  assert.equal(listWorkouts(db, 0, NOW)[0]!.id, a);
  const own = trainingSources(db, a)!.others[0]!.id;
  purgeProvider(db, TZ, "", "garmin");
  assert.equal(count(db, "SELECT COUNT(*) FROM coach_note WHERE activity_id=" + a), 1); assert.equal(count(db, "SELECT COUNT(*) FROM activity_all WHERE id=" + own), 0);
});
test("removing Garmin leaves Suunto exactly as it was", (t) => {
  const db = memory(t), w = suunto(db);
  w.training(at(2, 8)); w.day("2026-03-02", 5000, 20); w.day("2026-03-03", 100, 1); w.night("2026-03-02", at(1, 22), 7);
  const picture = () => JSON.stringify(["activity", "sleep_session", "daily_wellness", "wellness_hour", "import_job", "source_record"].map((x) => db.prepare(`SELECT * FROM ${x} ORDER BY rowid`.replace("ORDER BY rowid", "")).all()));
  const before = picture();
  garmin(db, mapActivities([training(1, at(2, 8))]), "activities"); garmin(db, mapDaily({ data: [daily("2026-03-02"), daily("2026-03-03")] })); garmin(db, heart(3, 20), "heart_rate");
  garmin(db, mapSleep([night("2026-03-02", at(1, 22), 8)]), "sleep");
  saveWatchChoices(db, TZ, [{ from: "1900-01-01", provider: "garmin" }], "2026-03-20");
  assert.notEqual(picture(), before);
  purgeProvider(db, TZ, "", "garmin");
  assert.equal(picture(), before);
});
test("averages of brand-bound values use one brand, and say how much was left out", () => {
  const rows = [{ p: "suunto", hrv: 40, hours: 7 }, { p: "suunto", hrv: 42, hours: 8 }, { p: "garmin", hrv: 60, hours: 6 }, { p: "garmin", hrv: null, hours: 7 }];
  const r = oneBrand(rows, (x) => x.p, ["hrv"]);
  assert.equal(r.provider, "garmin"); assert.equal(r.left, 2);
  assert.deepEqual(r.rows.map((x) => x.hrv), [null, null, 60, null]); assert.deepEqual(r.rows.map((x) => x.hours), [7, 8, 6, 7]);
});
test("the export holds both brands without a key", (t) => {
  const db = memory(t);
  suunto(db).training(at(2, 8));
  garmin(db, mapActivities([training(1, at(2, 8))]), "activities");
  const text = JSON.stringify(exportData(db, TZ, null));
  assert.ok(text.includes("garmin")); assert.doesNotMatch(text, /12\.345678|98\.765432|1234567890|Verzonnen (plaats|Persoon)/);
});

// ---------- an existing database ----------

test("the migration keeps every existing row, reference and trigger", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gp-migrate-")), path = join(dir, "old.db");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(path), before = MIGRATIONS.findIndex((sql) => sql.includes("CREATE TABLE watch_choice"));
  old.exec("PRAGMA foreign_keys = OFF; CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
  MIGRATIONS.slice(0, before).forEach((sql, i) => { if (sql) { old.exec(sql); old.prepare("INSERT INTO schema_migration VALUES (?,0)").run(i + 1); } });
  const insert = (table: string, given: Record<string, string | number | null>) => {
    const cols = (old.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; pk: number; dflt_value: unknown }[]).filter((c) => c.name in given || (c.notnull && c.dflt_value === null && !(c.pk && c.name === "id")));
    return Number(old.prepare(`INSERT INTO ${table}(${cols.map((c) => c.name).join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => (c.name in given ? given[c.name]! : c.type === "TEXT" ? "x" : 0))).lastInsertRowid);
  };
  const job = insert("import_job", { source_type: "suunto_api", status: "ok" }), src = insert("source_record", { import_job_id: job, source_type: "suunto_api" });
  const id = insert("activity", { source_record_id: src, start_utc: at(2, 8), start_local: "2026-03-02T09:00:00", duration_s: 2400, sport: "Running" });
  insert("hr_sample", { activity_id: id, seq: 0, t_utc: at(2, 8), bpm: 120 });
  insert("daily_wellness", { date: "2026-03-02", steps: 4321, import_job_id: job });
  insert("wellness_hour", { start_utc: at(2, 8), local_date: "2026-03-02", local_hour: 9, hr_avg: 70, import_job_id: job });
  insert("wellness_hr_sample", { start_utc: at(2, 8), hr_avg: 71, import_job_id: job });
  insert("watch_sample", { start_utc: at(2, 8), kind: "movement", steps: 3, import_job_id: job });
  insert("sleep_session", { source_record_id: record(old, "suunto_api").id, start_utc: at(1, 22), end_utc: at(2, 5), wake_date: "2026-03-02", duration_s: 25_200, hrv_avg_ms: 44 });
  const tables = ["import_job", "source_record", "activity", "hr_sample", "daily_wellness", "wellness_hour", "wellness_hr_sample", "watch_sample", "sleep_session"];
  const rows = (db: DatabaseSync) => tables.map((x) => db.prepare("SELECT * FROM " + x).all().map((r) => ({ ...r })));
  const was = rows(old);
  old.close();
  const db = openDb(path);
  t.after(() => { try { db.close(); } catch { /* closed below */ } });
  rows(db).forEach((list, i) => list.forEach((r, j) => { for (const [k, v] of Object.entries(was[i]![j]!)) assert.deepEqual(r[k], v, tables[i] + "." + k); }));
  assert.deepEqual(rows(db).map((r) => r.length), was.map((r) => r.length));
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  assert.equal(listWorkouts(db, 0, NOW)[0]!.provider, "suunto");
  db.close();
  openDb(path).close();
});
