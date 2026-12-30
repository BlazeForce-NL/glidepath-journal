/** Fitness, recovery and daily health of Sport & herstel (src/analytics/fitness.ts). Synthetic data only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { getSettings, updateSettings } from "../src/settings.ts";
import { buildFitness, hrvState, recoveryStatus, restEnergy } from "../src/analytics/fitness.ts";
import { loadDays, localQuery, trainingLoad } from "../src/analytics/health/athlete.ts";
import { addDays, dateRange, localStartUtc } from "../src/analytics/time.ts";
import type { Provider } from "../src/wearables/providers.ts";

const tz = "Europe/Amsterdam", today = "2026-12-20", now = localStartUtc(today, tz) + 12 * 3_600_000;

function setup() {
  const db = openDb(":memory:");
  db.exec("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES (1,'suunto_api','a','a','a','1',1,'ok')");
  let seq = 0;
  const src = () => db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')").run(String(++seq)).lastInsertRowid;
  const day = (date: string, steps: number | null, kcal: number | null = null, provider: Provider = "suunto") =>
    db.prepare("INSERT INTO daily_wellness_all(date,provider,steps,energy_kcal,hr_avg,hr_min,hr_max,import_job_id,updated_at) VALUES (?,?,?,?,70,50,140,1,1)").run(date, provider, steps, kcal);
  const run = (date: string, zone2Min: number, extra: { feeling?: number; vo2max?: number } = {}) =>
    Number(db.prepare("INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,elapsed_s,hr_samples,details_json,feeling,vo2max) VALUES (?,'running',?,'',60,?,?,0,?,?,?)")
      .run(src(), localStartUtc(date, tz, 600), zone2Min * 60, zone2Min * 60, JSON.stringify({ intensity: { heart_rate_zones: [{ zone: 2, time_s: zone2Min * 60 }] } }), extra.feeling ?? null, extra.vo2max ?? null).lastInsertRowid);
  const night = (date: string, hours: number, hrv: number) =>
    db.prepare("INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,hrv_avg_ms,updated_at) VALUES (?,?,?,60,?,?,?,1)")
      .run(src(), localStartUtc(date, tz), localStartUtc(date, tz) + hours * 3_600_000, date, hours * 3600, hrv);
  const ctx = () => ({ db, tz, settings: getSettings(db) });
  return { db, day, run, night, ctx };
}

test("a day without data leaves fitness as it was, and only a longer gap starts again", () => {
  const { day, run, ctx } = setup(), first = addDays(today, -90);
  const load = () => loadDays(localQuery(ctx(), first, today, now));
  for (const date of dateRange(first, addDays(first, 50))) day(date, 5000);
  run(addDays(first, 45), 30);
  // Two days unknown, then known again.
  for (const date of dateRange(addDays(first, 52), addDays(first, 60))) day(date, 5000);
  const rows = load(), at = (k: number) => rows[k]!;
  assert.equal(at(40).ctl42, null, "not enough days yet");
  assert.equal(at(45).ctl42, 60 / 42);
  assert.deepEqual([at(50).ctl42, at(50).atl7, at(51).tsbPriorDay], [null, null, null], "an unknown day has no value");
  assert.ok(Math.abs(at(52).ctl42! - at(49).ctl42! * (41 / 42)) < 1e-9, "the average waited");
  assert.equal(at(52).trackedDaysInARow, 1);
  assert.equal(at(52).buildUpDays, 51);
  // Nine unknown days: the build-up starts again.
  for (const date of dateRange(addDays(first, 69), addDays(first, 80))) day(date, 5000);
  assert.equal(load()[70]!.ctl42, null);
  assert.equal(load()[70]!.buildUpDays, 2);
  assert.ok(!("buildUpDays" in trainingLoad(localQuery(ctx(), first, today, now))[0]!), "the MCP shape is unchanged");
});

test("HRV is compared with the nights before that week, of the same brand only", () => {
  const nights = new Map<string, { hrvAvg: number | null; provider: Provider }>();
  for (const [i, date] of dateRange(addDays(today, -30), addDays(today, -6)).entries()) nights.set(date, { hrvAvg: i % 2 ? 66 : 54, provider: "suunto" });
  for (const date of dateRange(addDays(today, -6), addDays(today, -3))) nights.set(date, { hrvAvg: 50, provider: "suunto" });
  assert.equal(hrvState(nights, addDays(today, -4)) !== null, true);
  assert.equal(hrvState(nights, today), null, "three nights in the week are too few");
  nights.set(today, { hrvAvg: 50, provider: "suunto" });
  const state = hrvState(nights, today)!;
  assert.deepEqual([state.avg, state.base], [50, 60]);
  assert.ok(state.high! > 60 && state.low! < 60 && state.low! > 50);
  for (const date of dateRange(addDays(today, -6), addDays(today, 1))) nights.set(date, { hrvAvg: 90, provider: "garmin" });
  assert.equal(hrvState(nights, today)!.base, null, "another watch has no normal yet");
});

test("the status is 75 when everything is as usual and needs two parts", () => {
  const usual = { avg: 60, base: 60, sd: 6, low: 55.5, high: 64.5, nights: 7 };
  assert.deepEqual(recoveryStatus(usual, 7, 0), { value: 75, parts: { hrv: 75, sleep: 75, form: 75 } });
  assert.deepEqual(recoveryStatus({ ...usual, avg: 54 }, 6, -45), { value: 25, parts: { hrv: 25, sleep: 50, form: 0 } });
  assert.deepEqual(recoveryStatus({ ...usual, avg: 90 }, 9.5, 60).parts, { hrv: 100, sleep: 100, form: 100 });
  assert.equal(recoveryStatus(null, 7, null).value, null);
  assert.equal(recoveryStatus({ ...usual, base: null, sd: null }, 7, -9).value, 68);
});

test("the days combine load, feeling and VO2max, and stop at today", () => {
  const { db, day, run, night, ctx } = setup();
  for (const date of dateRange(addDays(today, -80), today)) { day(date, 8000, 600); night(date, 7, 60); }
  run(addDays(today, -3), 45, { feeling: 4, vo2max: 41 });
  const plain = run(addDays(today, -1), 45);
  db.prepare("INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at) VALUES ('wellbeing',?,?,'','{\"score\":2}','app',1)").run(localStartUtc(addDays(today, -2), tz, 600), tz);
  const d = buildFitness(ctx(), addDays(today, -6), addDays(today, 5), now);
  assert.equal(d.days.at(-1)!.date, today);
  assert.equal(d.days.at(-1)!.partial, true);
  assert.deepEqual(d.days.map((x) => x.feelTraining), [null, null, null, 4, null, null, null]);
  assert.deepEqual(d.days.map((x) => x.feelDay), [null, null, null, null, 2, null, null]);
  assert.deepEqual(d.vo2max.map((x) => x.value), [41]);
  assert.deepEqual(d.withoutFeeling.map((x) => x.id), [plain]);
  const yesterday = d.days.at(-2)!, before = d.days.at(-3)!;
  assert.equal(yesterday.load, 90);
  assert.ok(yesterday.change7! > 0 && yesterday.fatigue! > yesterday.fitness!);
  assert.ok(d.days.at(-1)!.form! < before.form!);
  assert.equal(d.build.building, true);
  assert.equal(d.hours, null);
  assert.deepEqual(buildFitness(ctx(), today, addDays(today, 1), now).hours, []);
  assert.deepEqual(buildFitness(ctx(), addDays(today, 3), addDays(today, 5), now).days, []);
});

test("energy: rest is added for Suunto, already inside for Garmin, and unknown without a profile", () => {
  const { db, day, ctx } = setup(), a = addDays(today, -3), b = addDays(today, -2);
  day(a, 8000, 600);
  day(b, 8000, 2400, "garmin");
  db.prepare("INSERT INTO wearable_metric(provider,date,metric,value,import_job_id,updated_at) VALUES ('garmin',?,'active_kcal',700,1,1)").run(b);
  const days = () => buildFitness(ctx(), a, today, now).days.slice(0, 2).map((x) => [x.kcalActive, x.kcalRest, x.kcalTotal]);
  assert.deepEqual(days(), [[600, null, null], [700, 1700, 2400]]);
  const weigh = (date: string, data: object) => db.prepare("INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at) VALUES ('weight',?,?,'',?,'app',1)").run(localStartUtc(date, tz, 480), tz, JSON.stringify(data));
  updateSettings(db, { profile: { birthDate: "1986-01-01", heightCm: 180, sex: "male", targetWeightKg: null } });
  weigh(addDays(today, -20), { weightKg: 80 });
  assert.deepEqual(restEnergy(ctx(), today), { kcal: 1730, source: "formula" });
  weigh(addDays(today, -10), { weightKg: 80, bmrKcal: 1800 });
  assert.deepEqual(days(), [[600, 1800, 2400], [700, 1700, 2400]]);
  day(today, 100, 50);
  const last = buildFitness(ctx(), today, addDays(today, 1), now).days[0]!;
  assert.deepEqual([last.kcalRest, last.kcalTotal], [900, 950], "today counts rest up to now");
});
