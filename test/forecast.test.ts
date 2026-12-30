import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { evaluate, features, modelVersion, MIN, near, summarize, passes } from "../src/analytics/forecast.ts";
import { adjustment, forecastOverview, liveGate, setForecast, tickForecast } from "../src/forecast-lab.ts";
import { exportData, deletePreview, deleteRange } from "../src/privacy.ts";
import { localStartUtc } from "../src/analytics/time.ts";

const tz = "Europe/Amsterdam", end = "2026-01-25", day = 1440 * MIN;
const midnight = localStartUtc(end, tz), now = midnight + 9 * 60 * MIN;
const series = Array.from({ length: 20 * 96 }, (_, i) => ({ t: midnight - 20 * day + i * 15 * MIN, v: 7 + 1.5 * Math.sin(i / 4) }));

test("strict chronological split, no future feature or calibration leakage", () => {
  const report = evaluate(series, tz, end);
  const jumbled = series.map(p => p.t >= midnight - 7 * day ? { ...p, v: 5 + Math.cos(p.t) } : p);
  const other = evaluate(jumbled, tz, end);
  assert.deepEqual(report.results.map(r => r.model), other.results.map(r => r.model));
  assert.notDeepEqual(report.results[0]!.score, other.results[0]!.score);
  assert.deepEqual(report.results.map(r => [r.training, r.calibrating, r.testing]),
    [1, 2, 4].map(d => [10 * 96 - 4 - d, 3 * 96 - d, 7 * 96 - d]));
  assert.equal(near(series, series[0]!.t - 3 * MIN), null);
  assert.equal(features(series.filter((_, i) => i !== 18), series[21]!, tz), null);
  assert.ok(evaluate(series.slice(-600), tz, end).results.every(r => !r.passed && !r.model));
  assert.ok(evaluate(series.map(p => ({ ...p, v: 7 })), tz, end).results.every(r => !r.passed));
});

test("gates require two wins over persistence, coverage, sample size, days and tail guard", () => {
  const score = summarize(Array.from({ length: 300 }, (_, i) => ({ day: String(i % 5), actual: 6, value: 7, estimate: 6.25, radius: 0.5 })))!;
  assert.ok(liveGate(true, score, 0));
  assert.ok(!liveGate(false, score, 0));
  assert.ok(!liveGate(true, score, 34));
  for (const field of [{ n: 299 }, { wins: 4 }, { gain: 0.099 }, { coverage: 0.79 }, { p90: 2 }]) assert.ok(!passes({ ...score, ...field }));
  assert.equal(score.low, null);
  assert.equal(summarize([{ day: "x", actual: 3.5, value: 4, estimate: 4, radius: 1 }])!.low!.n, 1);
});

test("bounded residual updates only after 24 sampled outcomes, comparable contexts first", () => {
  const group = Array.from({ length: 24 }, () => ({ raw: 6, estimate: 6, actual: 7, context: 1 }));
  assert.equal(adjustment(group.slice(1), 1).delta, 0);
  const opp = group.map(r => ({ ...r, actual: 2, context: 2 }));
  assert.equal(adjustment([...group, ...opp], 1).delta, 1 / 3);
  assert.equal(adjustment(opp, 1).delta, -0.5);
  assert.equal(adjustment(group, 1).specific, true);
  assert.equal(adjustment(group, 0).specific, false);
});

function fixture(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const job = db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status)
    VALUES ('librelinkup','synthetic','test','','v',?,'ok')`).run(midnight).lastInsertRowid;
  let next = 0;
  const src = db.prepare(`INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json)
    VALUES ('librelinkup',?,?,'glucose','{}')`);
  const insert = db.prepare(`INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,
    local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app)
    VALUES (?,?,?,'',?,'explicit','exact',?,'108','mg/dL','synthetic')`);
  function put(at: number, v: number, kind = "llu") {
    insert.run(src.run(String(++next), job).lastInsertRowid, kind, at, tz, v);
  }
  for (const p of series) put(p.t, p.v, "historic");
  for (let i = 62; i >= 0; i--)put(now - i * MIN, 7 + 0.01 * i);
  const poll = (tm: number, fail = false) => db.prepare("INSERT OR REPLACE INTO connector_state VALUES('librelinkup',?,?)")
    .run(JSON.stringify({ lastSuccessAt: tm, lastError: fail ? "failed" : null }), tm);
  poll(now);
  return { db, put, poll, all: () => db.prepare("SELECT * FROM glucose_forecast ORDER BY origin,horizon").all() };
}

test("immutable, idempotent forecasts, shadow values withheld, missing and late observations", t => {
  const { db, put, poll, all } = fixture(t);
  tickForecast(db, tz, now);
  assert.equal(all().length, 0);
  setForecast(db, true, now);
  tickForecast(db, tz, now);
  tickForecast(db, tz, now + 1000);
  const first = all();
  assert.equal(first.length, 3);
  const r = forecastOverview(db, tz, now);
  assert.equal(r.state, "trial");
  assert.equal(r.chart, null);
  assert.doesNotMatch(JSON.stringify(r), /"estimate"|"weights"|"raw"|"delta"/);
  assert.equal(exportData(db, tz, null, now).tables.glucose_forecast!.length, 0);
  put(now + MIN, 7.5); poll(now + MIN);
  tickForecast(db, tz, now + MIN);
  assert.equal(all().length, 6);
  assert.equal(all()[3]!.sampled, 0);
  tickForecast(db, tz, now + 17 * MIN);
  assert.equal(forecastOverview(db, tz, now + 17 * MIN).series[0]!.live.missing, 1);
  put(now + 15 * MIN, 8);
  tickForecast(db, tz, now + 18 * MIN);
  const row = all()[0]!;
  assert.deepEqual({ ...row }, { ...first[0], actual: 8, measured: now + 15 * MIN, scored: now + 18 * MIN });
  assert.equal(forecastOverview(db, tz, now + 18 * MIN).series[0]!.live.score?.n, 1);
  tickForecast(db, tz, now + 75 * MIN);
  assert.deepEqual(all()[0], row);
  assert.equal(all()[1]!.actual, null);
  const range = { from: end, to: "2026-01-26" };
  assert.equal(exportData(db, tz, range, now + 75 * MIN).tables.glucose_forecast!.length, 2);
  assert.equal(deletePreview(db, tz, range).rows.find(r => r.table === "glucose_forecast")!.rows, 6);
  deleteRange(db, tz, "", range, now + 75 * MIN);
  assert.equal(all().length, 0);
});

test("no forecasts on failure, stale data, gaps or out-of-range readings", t => {
  const { db, poll, put, all } = fixture(t);
  setForecast(db, true, now);
  poll(now, true);
  tickForecast(db, tz, now);
  assert.equal(forecastOverview(db, tz, now).state, "offline");
  poll(now + 4 * MIN);
  tickForecast(db, tz, now + 4 * MIN);
  assert.equal(forecastOverview(db, tz, now + 4 * MIN).state, "stale");
  put(now + 4 * MIN, 16);
  tickForecast(db, tz, now + 4 * MIN);
  db.prepare("DELETE FROM glucose_reading WHERE measured_at_utc BETWEEN ? AND ?").run(now - 35 * MIN, now - 20 * MIN);
  put(now + 5 * MIN, 7); poll(now + 5 * MIN);
  tickForecast(db, tz, now + 5 * MIN);
  assert.equal(forecastOverview(db, tz, now + 5 * MIN).state, "gap");
  assert.equal(all().length, 0);
});

test("only a passing horizon is visible and it disappears on pause, expiry or a failed poll", t => {
  const { db, poll } = fixture(t);
  setForecast(db, true, now);
  const seed = db.prepare(`INSERT INTO glucose_forecast(origin,horizon,version,issued,target,value,raw,estimate,radius,context,sampled,training_end,actual,measured,scored)
    VALUES(?,15,?,?,?,7,6,6,1,0,1,?,6,?,?)`);
  for (let i = 0; i < 500; i++) {
    const at = now - (i + 3) * 15 * MIN, target = at + 15 * MIN;
    seed.run(at, modelVersion, at, target, end, target, target + 2 * MIN);
  }
  tickForecast(db, tz, now);
  const r = forecastOverview(db, tz, now);
  assert.ok(r.series[0]!.passed);
  assert.deepEqual(r.chart?.future.map(p => p.horizon), [15]);
  assert.equal(forecastOverview(db, tz, now + 3 * MIN).chart, null);
  poll(now, true);
  assert.equal(forecastOverview(db, tz, now).chart, null);
  setForecast(db, false, now);
  assert.equal(forecastOverview(db, tz, now).state, "paused");
});

test("issue context respects event time, edits, sport and sleep and never rewrites an earlier row", t => {
  const { db, poll, put, all } = fixture(t);
  const event = db.prepare("INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at) VALUES (?,?,?,'','{}','manual',?)");
  event.run("meal", now - 30 * MIN, tz, now);
  event.run("insulin", now + MIN, tz, now);
  db.prepare("INSERT INTO activity_all(source_record_id,start_utc,start_local,utc_offset_minutes,duration_s) VALUES(1,?,'',60,1200)").run(now - 80 * MIN);
  db.prepare(`INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,updated_at)
    VALUES(2,?,?,60,?,28800,?)`).run(now - 10 * 60 * MIN, now - 120 * MIN, end, now + MIN);
  setForecast(db, true, now);
  tickForecast(db, tz, now);
  assert.equal(all()[0]!.context, 1 | 4);
  put(now + MIN, 7.2);
  poll(now + MIN);
  tickForecast(db, tz, now + MIN);
  assert.equal(all()[0]!.context, 1 | 4);
  assert.equal(all()[3]!.context, 1 | 2 | 4 | 16);
});

test("data retention applies while paused and no stale chart survives missing history", t => {
  const { db, all } = fixture(t);
  setForecast(db, true, now);
  tickForecast(db, tz, now);
  assert.equal(all().length, 3);
  assert.ok(forecastOverview(db, tz, now).series[0]!.score);
  db.exec("DELETE FROM glucose_reading WHERE series='historic'");
  assert.equal(forecastOverview(db, tz, now).series[0]!.score, null);
  setForecast(db, false, now);
  tickForecast(db, tz, now + 43 * day);
  assert.equal(all().length, 0);
});
