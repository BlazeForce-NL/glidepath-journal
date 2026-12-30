import { selectTypes } from "../src/insulin.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { getSettings } from "../src/settings.ts";
import { listMeals, seedReference } from "../src/reference.ts";
import { saveEntry } from "../src/logbook.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { loadResolvedReadings } from "../src/analytics/events.ts";
import { buildWindow } from "../src/analytics/dashboard.ts";
import { resolveReadings } from "../src/timeline.ts";
import { createEntry, parseEntryBody, removeEntry, restoreEntry, updateEntry } from "../src/journal.ts";
import { intervalMatch, intervalTrace, recentInterval } from "../src/analytics/interval-patterns.ts";
import { align, chartEvents, compareMoment, dailyRecap, displayWindow, extremes, minuteCurve, recentChanges, timelineDetails, trendForRate } from "../src/analytics/live-insights.ts";

const tz = "Europe/Amsterdam", min = 60_000, day = 1440 * min;
const date = "2026-10-10", base = localStartUtc(date, tz) + 12 * 60 * min;

test("rolling history and local days at both clock changes", () => {
  const end = Date.parse("2026-11-02T00:01:00Z");
  for (const [d, hours] of [["2026-03-29", 23], ["2026-10-25", 25]] as const) {
    const view = displayWindow("today", String(localStartUtc(d, tz) + 1234), tz, end)!;
    assert.equal(view.to - view.from, hours * 3600000);
    assert.equal(view.date, d);
    assert.equal(view.pinned, true);
  }
  for (const hours of [1, 3, 6, 12, 24, 48]) {
    const view = displayWindow(hours + "h", null, tz, end)!;
    assert.equal(view.from, end - hours * 3600000);
    assert.equal(view.to, end);
    assert.equal(view.pinned, false);
  }
  assert.equal(displayWindow("1h", String(end + 1), tz, end), null);
  assert.equal(displayWindow("today", "NaN", tz, end), null);
  assert.equal(displayWindow("3d", null, tz, end), null);
});

test("deltas need fresh observations, finite tolerance and no bridged gap", () => {
  const rows = [0, 15, 30, 45, 55, 60].map(m => ({ t: m * min, v: m / 10 }));
  assert.deepEqual(recentChanges(rows, 60 * min, 5 * min).map(v => v.delta), [0.5, 1.5, 3, 6]);
  assert.ok(recentChanges(rows, 66 * min, 5 * min).every(v => v.delta === null));
  assert.deepEqual(recentChanges(rows.filter(r => r.v !== 3 && r.v !== 5.5), 60 * min, 5 * min).map(v => v.delta), [null, 1.5, null, null]);
  assert.ok(recentChanges([], 0, min).every(v => v.delta === null));
  const points = align([{ t: 450000, v: 8 }], 0, 120 * min);
  assert.equal(points.filter(Boolean).length, 1);
  assert.equal(align(rows, 0, 44 * min)[3], null);
});

test("change speed uses the measured minutes and the same boundaries as the main arrow", () => {
  assert.deepEqual([-0.11, -0.1099, -0.06, -0.0599, 0, 0.0599, 0.06, 0.1099, 0.11].map(trendForRate),
    ["falling_fast", "falling", "falling", "stable", "stable", "stable", "rising", "rising", "rising_fast"]);
  const rows = [0, 15, 30, 45, 55, 60].map(m => ({ t: m * min, v: m === 60 ? 8 : 7 }));
  const trends = (rs: typeof rows, at = 60) => recentChanges(rs, at * min, 5 * min).map(v => v.trend);
  assert.deepEqual(trends(rows), ["rising_fast", "rising", "stable", "stable"]);
  assert.deepEqual(trends(rows.map(r => ({ ...r, v: 15 - r.v }))), ["falling_fast", "falling", "stable", "stable"]);
  assert.equal(trends([{ t: 55 * min, v: 7 }, { t: 60 * min, v: 7.3 }])[0], "rising");
  assert.equal(trends([{ t: 54 * min, v: 7 }, { t: 60 * min, v: 7.3 }])[0], "stable");
  assert.deepEqual(trends(rows.filter(r => r.t !== 30 * min)), ["rising_fast", "rising", null, null]);
  for (const at of [59, 66]) assert.ok(trends(rows, at).every(v => v === null));
});

test("a CSV import retains minute peaks in detail but never doubles summary slots", () => {
  const data = [
    { t: 0, v: 6, series: "historic" }, { t: 59000, v: 6.1, series: "llu" },
    { t: min, v: 9, series: "llu" }, { t: 14 * min + 51000, v: 5, series: "llu" },
    { t: 15 * min, v: 6.5, series: "historic" }];
  const visible = resolveReadings(data, true).rows;
  assert.deepEqual(visible.map(r => r.v), [6, 9, 5, 6.5]);
  assert.deepEqual(resolveReadings(data).rows.map(r => r.v), [6, 6.5]);
  assert.equal(extremes(visible, 0, 15 * min).peak?.t, min);
  assert.equal(extremes(visible, 2 * min, 10 * min).peak, null);
  assert.equal(extremes(visible, 0, 36 * min).gap, true);
});

function fixture(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  seedReference(db);
  const ctx = { db, tz, settings: getSettings(db) };
  const id = listMeals(db).find(m => m.name === "Kwark met fruit")!.id;
  const job = db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status)
    VALUES ('librelinkup','synthetic','test','test','test',?,'ok')`).run(base).lastInsertRowid;
  let next = 0;
  const src = () => db.prepare(`INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json)
    VALUES ('librelinkup',?,?,'glucose','{}')`).run(String(++next), job).lastInsertRowid;
  const add = (at: number, v: number) => db.prepare(`INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,
    local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app)
    VALUES (?,'llu',?,'',?,'explicit','exact',?,'108','mg/dL','synthetic')`).run(src(), at, tz, v);
  const series = (i: number, miss = -1) => {
    for (let k = 0; k < 9; k++)if (k !== miss) add(base - i * day + k * 15 * min, k === 4 ? 7 + i / 10 : 6);
  };
  const log = (i: number, fields = {}) => saveEntry(db, null, { date: addDays(date, -i), time: "12:00", mealId: id, portion: 1, ...fields }, tz);
  const training = (i: number, sport = "running", hr = 140) => Number(db.prepare(`INSERT INTO activity_all
    (source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,avg_hr,distance_m)
    VALUES (?,?,?,'',120,1800,?,5000)`).run(src(), sport, base - i * day, hr).lastInsertRowid);
  return { ctx, db, src, add, log, series, training };
}

test("meal, recorded insulin and note form one moment. Only comparable complete days count", t => {
  const { ctx, db, add, log, series } = fixture(t);
  const insulin = db.prepare("SELECT id FROM insulin_type WHERE use_kind='bolus' LIMIT 1").get()!;
  selectTypes(db,{ids:[Number(insulin.id)],revision:0});
  const key = "log:" + log(0, { insulinTypeId: insulin.id, insulinUnits: 1, note: "Synthetic" });
  const now = base + 125 * min;
  for (let i = 0; i < 7; i++)series(i, i === 4 ? 3 : -1);
  add(base + 6 * min, 10);
  log(1); log(2); log(4); log(5, { portion: 2 }); log(6); log(6, { time: "12:35" });
  const current = buildWindow(ctx, base, now, now);
  assert.equal(current.totals.insulinTotal, 1);
  assert.equal(current.events.length, 1);
  const first = compareMoment(ctx, key, base, now)!;
  assert.equal(first.features.insulin, true);
  assert.equal(first.matches.count, 2);
  assert.equal(first.matches.curve, null);
  assert.equal(first.examples.length, 2);
  assert.deepEqual(first.related.map(e=>e.date),first.examples.map(e=>e.date));
  for (const e of first.related) assert.equal(compareMoment(ctx,e.key,e.at,now)?.key,e.key);
  assert.ok(first.examples.every(e => e.points.length === 9 && e.date < date));
  assert.equal(first.samples.length, 10);
  assert.ok(first.samples.some(p => p.t === base + 6 * min && p.v === 10));
  assert.equal(first.excluded.overlap, 2);
  assert.equal(first.excluded.context, 1);
  assert.equal(first.excluded.incomplete, 1);
  assert.equal(first.actual.peak?.v, 10);
  assert.equal(first.returnAt, base + 15 * min);
  assert.equal(compareMoment(ctx, key, base + 1, now), null);
  log(3);
  const next = compareMoment(ctx, key, base, now)!;
  assert.equal(next.matches.curve?.[4]?.median, 7.2);
  assert.equal(next.matches.count, 3);
  assert.deepEqual(next.related.map(e=>e.date),next.matches.dates);
  assert.ok(next.related.every(e=>e.at<base));
  assert.deepEqual(next.examples, []);
  assert.deepEqual(next.groups?.rest.dates.length, 3);
  const early = compareMoment(ctx, key, base, base + 10 * min)!;
  assert.equal(early.ongoing, true);
  assert.ok(early.samples.every(p => p.t <= base + 10 * min));
  assert.equal(early.returnAt, null);
  assert.equal(early.points.filter(Boolean).length, 1);
  log(0, { time: "12:50" });
  assert.equal(compareMoment(ctx, key, base, now)?.reason, "overlap");
});

test("first meal shows actual samples, then just one dated comparison, with no future or invented values", t => {
  const { ctx, series, log, add } = fixture(t);
  const key = "log:" + log(0);
  series(0);
  add(base - 3 * min, 6);
  add(base + 121 * min, 7);
  const alone = compareMoment(ctx, key, base, base + 125 * min)!;
  assert.equal(alone.matches.count, 0);
  assert.equal(alone.matches.curve, null);
  assert.equal(alone.samples.length, 9);
  assert.deepEqual(alone.examples, []);
  series(1); log(1);
  const once = compareMoment(ctx, key, base, base + 125 * min)!;
  assert.equal(once.matches.curve, null);
  assert.equal(once.examples.length, 1);
  assert.equal(once.examples[0]?.date, addDays(date, -1));
  assert.equal(once.examples[0]?.points[4]?.v, 7.1);
});

test("Suunto comparisons use sport, duration, distance and recorded heart rate", t => {
  const { ctx, training, series } = fixture(t);
  const key = "suunto:" + training(0);
  for (let i = 0; i < 6; i++)series(i);
  training(1); training(2); training(3); training(4, "walking"); training(5, "running", 165);
  const match = compareMoment(ctx, key, base, base + 135 * min)!;
  assert.equal(match.kind, "exercise");
  assert.equal(match.reason, null);
  assert.equal(match.excluded.context, 1);
  assert.equal(match.matches.count, 3);
  assert.equal(match.groups, null);
  const window = buildWindow(ctx, base, base + 130 * min);
  const readings = loadResolvedReadings(ctx.db, base, base + 130 * min, true).readings;
  const details = timelineDetails(ctx, window.events, readings, base, base + 130 * min, base + 130 * min);
  assert.equal(details.moments.length, 1);
  assert.equal(details.moments[0]?.key, key);
});

test("activity shading uses the watch clock including pauses and does not repeat linked minutes", t => {
  const { ctx, db, training } = fixture(t);
  const id = training(0);
  db.prepare("UPDATE activity_all SET elapsed_s=2700 WHERE id=?").run(id);
  const manual = saveEntry(db, null, { date, time: "12:04", exerciseMin: 30, exerciseType: "Hardlopen" }, tz);
  db.prepare("INSERT INTO workout_link(activity_id, log_entry_id, start_utc) VALUES (?,?,?)").run(id, manual, base);
  const now = base + 90 * min;
  const original = timelineDetails(ctx, buildWindow(ctx,base,now,now).events, [], base, now, now);
  assert.equal(original.activities.length, 1);
  assert.equal(original.activities[0]!.key, "suunto:" + id);
  assert.equal(original.activities[0]!.end, base + 45 * min);
  const from = base + 35 * min;
  const clipped = timelineDetails(ctx, [], [], from, now, now);
  assert.deepEqual(clipped.activities, original.activities);
  assert.equal(clipped.activities[0]?.activityId,id);
  assert.equal(clipped.activities[0]?.description,original.moments[0]?.description);
  const partial = buildWindow(ctx,base+min,now,now);
  assert.equal(partial.events.some(e=>e.key==="log:"+manual),true);
  assert.deepEqual(timelineDetails(ctx,partial.events,[],base+min,now,now).moments,[]);
  assert.deepEqual(clipped.moments, []);
  assert.equal(buildWindow(ctx, from, now, now).totals.exerciseMin, 0);
  assert.deepEqual(chartEvents(ctx, base + 45 * min, now, now).activities, []);
  assert.deepEqual(chartEvents(ctx, base - min, base, now).activities, []);
  assert.deepEqual(chartEvents(ctx, base - min, now, base - 1).activities, []);
});

function patternFixture(t:TestContext) {
  const fx = fixture(t);
  const span = (at:number) => ({start:at,end:at+10*min});
  const trace = (at:number,delta=-1.5) => {
    for (let i=0;i<=10;i++) fx.add(at+i*min,7+delta*i/10);
  };
  const entry = (at:number,text="Douchen") => parseEntryBody({kind:"note",text,startUtc:at,endUtc:span(at).end,
    intervalNote:"Private text"},tz,base+2*day);
  const prior = (at:number, text="Douchen", delta=-1.5) => {
    trace(at,delta);
    return createEntry(fx.db,entry(at,text),tz);
  };
  const recent = () => recentInterval(fx.ctx,base+10*min);
  const match = () => intervalMatch(fx.ctx,span(base))?.suggestion;
  return {...fx,entry,prior,trace,span,recent,match};
}

test("manual matching uses earlier actual samples only, never copies notes or writes to the journal", t => {
  const {db,entry,prior,trace,match,recent} = patternFixture(t);
  trace(base);
  prior(base-91*day);
  prior(base+day);
  assert.equal(match(),undefined);
  const id = prior(base-day);
  const before = db.prepare("SELECT COUNT(*) AS n FROM journal_entry").get();
  assert.equal(match()?.label,"Douchen");
  assert.equal(match()?.count,1);
  assert.equal(match()?.examples[0]?.id,id);
  assert.equal(JSON.stringify(match()).includes("Private text"),false);
  assert.equal(recent(),null);
  assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM journal_entry").get(),before);
  updateEntry(db,id,entry(base-day,"Nieuw"));
  assert.equal(match()?.label,"Nieuw");
  removeEntry(db,id);
  assert.equal(match(),undefined);
  restoreEntry(db,id);
  assert.equal(match()?.label,"Nieuw");
});

test("a recent suggestion needs separate earlier days, stops when stale or already logged and respects activity overlap", t => {
  const {db,ctx,entry,prior,trace,recent,training} = patternFixture(t);
  trace(base);
  prior(base-day);
  prior(base-day+40*min);
  assert.equal(recent(),null);
  prior(base-2*day,"  DOUCHEN  ",-1.6);
  const idea = recent()!;
  assert.equal(idea.days,2);
  assert.equal(idea.count,3);
  assert.equal(idea.start,base);
  assert.equal(idea.end,base+10*min);
  assert.equal(recentInterval(ctx,base+16*min),null);
  const id=createEntry(db,entry(base),tz);
  assert.equal(recent(),null);
  removeEntry(db,id);
  assert.ok(recent());
  training(0);
  assert.equal(recent(),null);
});

test("a named interval includes opposite changes in its baseline and never compares to itself", t => {
  const {ctx,prior,span} = patternFixture(t);
  prior(base-3*day,"Douchen",1.2);
  prior(base-2*day,"douchen",-1.3);
  prior(base-day);
  const id=prior(base);
  const result = intervalMatch(ctx,span(base),id)!;
  assert.equal(result.suggestion,undefined);
  assert.equal(result.comparison?.count,3);
  assert.equal(result.comparison?.examples.some(r=>r.id===id),false);
  assert.equal(result.comparison?.examples.some(r=>r.delta>0),true);
  assert.equal(result.comparison?.delta.toFixed(1),"-1.3");
  assert.equal(intervalMatch(ctx,span(base+min),id),null);
});

test("insufficient coverage, opposite direction, flat curves and ambiguous names cannot trigger a suggestion", t => {
  const {trace,prior,match,recent,span} = patternFixture(t);
  const rows = Array.from({length:11},(_,i)=>({t:base+i*min,v:8-i*.15}));
  assert.equal(intervalTrace(span(base),rows.filter((_,i)=>i<3 || i>6)),null);
  assert.equal(intervalTrace(span(base),rows.slice(2)),null);
  assert.equal(intervalTrace(span(base),rows.slice(0,-2)),null);
  trace(base);
  prior(base-day,"Fietsen",1.5);
  prior(base-2*day,"Zitten",.1);
  assert.equal(match(),undefined);
  prior(base-3*day); prior(base-4*day);
  prior(base-5*day,"Andere naam");
  assert.equal(match(),undefined);
  assert.equal(recent(),null);
});

test("manual sport crosses midnight without moving the log, and estimated walks stay distinct", t => {
  const { ctx, db, log } = fixture(t);
  ctx.settings.lunchWalkMinutes = 30;
  const midnight = localStartUtc(date, tz);
  const id = saveEntry(db, null, { date: addDays(date, -1), time: "23:55", exerciseType: "Yoga", exerciseMin: 20 }, tz);
  const walk = saveEntry(db, null, { date, time: "12:10", note: "Lunchwandeling" }, tz);
  log(0, { time: "15:00", exerciseMin: 18, exerciseType: "Fietsen" });
  saveEntry(db, null, { date, time: "16:00", note: "Notitie zonder duur" }, tz);
  const data = chartEvents(ctx, midnight, midnight + day, midnight + day);
  assert.equal(data.events.some(e => e.key === "log:" + id), false);
  assert.equal(data.activities.length, 3);
  assert.deepEqual(data.activities[0], { key: "log:" + id, start: midnight - 5 * min, end: midnight + 15 * min, estimated: false, label: "Yoga" });
  assert.equal(data.activities[1]!.key, "log:" + walk);
  assert.equal(data.activities[1]!.estimated, true);
  assert.equal(data.activities[1]!.label, "Wandelen");
  assert.equal(data.activities[1]!.end, base + 40 * min);
  assert.equal(data.activities[2]!.end, base + 198 * min);
  assert.equal(data.activities[2]!.label, "Fietsen");
  assert.deepEqual(chartEvents(ctx, midnight + 15 * min, base, base).activities, []);
});

test("morning uses the previous day, Suunto sleep uses the wake date and respects gaps", t => {
  const { ctx, db, src, log, add } = fixture(t);
  const wake = base - 5 * 60 * min, bed = wake - 8 * 60 * min;
  log(1);
  db.prepare(`INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,
    duration_s,hr_avg,hrv_avg_ms,updated_at) VALUES (?,?,?,120,?,28800,55,60,?)`).run(src(), bed, wake, date, base);
  for (let i = 0; i < 32; i++)if (i !== 15) add(bed + 15 * i * min, 6);
  const morning = dailyRecap(ctx, wake + 10 * min);
  assert.equal(morning.date, addDays(date, -1));
  assert.equal(morning.meals, 1);
  assert.equal(morning.sleep?.low, null);
  assert.equal(morning.sleep?.hrv, 60);
  assert.equal(morning.sleep?.baseline, null);
  for (let i = 1; i <= 5; i++) db.prepare(`INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,
    duration_s,hrv_avg_ms,updated_at) VALUES (?,?,?,120,?,28800,?,?)`)
    .run(src(), bed - i * day, wake - i * day, addDays(date, -i), 50 + i, base);
  assert.deepEqual(dailyRecap(ctx, wake + 10 * min).sleep?.baseline, { nights: 5, hrv: 53 });
  assert.equal(morning.inRange, null);
  add(bed + 225 * min, 5);
  assert.equal(dailyRecap(ctx, base).sleep?.low?.v, 5);
  assert.equal(dailyRecap(ctx, base).date, date);
  assert.equal(dailyRecap(ctx, wake - 1).sleep, null);
  assert.deepEqual(timelineDetails(ctx, [], [], bed, wake, base).sleep, [{ from: bed, to: wake }]);
});

test("dictation matches unambiguous saved meals only and does not infer insulin", async () => {
  const mod = "../public/js/dictation.js";
  const { mealFromText } = await import(mod);
  const meal = { name: "Kwark met fruit", id: 2 };
  for (const s of ["1,5 portie kwark met fruit", "Anderhalve portie van kwark met fruit.", "1.5 servings of Kwark met fruit"])
    assert.deepEqual(mealFromText(s, [meal]), { meal, portion: 1.5 });
  for (const bad of ["kwark", "1,5 kwark met fruit", "0 porties kwark met fruit", "kwark met fruit en insuline", "insuline"])
    assert.equal(mealFromText(bad, [meal]), null);
  assert.equal(mealFromText(meal.name, [meal, meal]), null);
});

test("Apple Health reads a split tag, converts pounds and offsets, skips unknown units and future samples", async () => {
  const mod = "../public/js/apple-health.js";
  const { readHealth, asLocal } = await import(mod);
  const item = (s: string, u: string, v: string, dt = "2026-10-10 12:00:00 +0200") =>
    `<Record type="HKQuantityTypeIdentifier${s}" startDate="${dt}" unit="${u}" value="${v}"/>`;
  const input = "<HealthData>" + " ".repeat(262127) + item("BodyMass", "lb", "160") + item("BodyMass", "kg", "90", "2031-12-10 01:00:00 +0000") +
    item("BodyMass", "kg", "80", "2026-09-10 12:00:00 +0200") + item("RestingHeartRate", "count/min", "64") + item("HeartRateVariabilitySDNN", "s", "0.1") +
    item("BloodGlucose", "mmol/L", "7") + "</HealthData>";
  const file = new Blob([input]);
  assert.deepEqual(await readHealth(file, () => true, base + 1), { weight: { at: base, value: 72.6 }, rest: { at: base, value: 64 } });
  assert.deepEqual(asLocal(base, tz), { date, time: "12:00" });
  assert.equal(await readHealth(file, () => false), null);
  await assert.rejects(readHealth(new Blob(["<HealthData>"])));
});

test("chart average uses five distinct clock minutes, warms up before zoom and ignores delayed history", t => {
  const { db, add } = fixture(t);
  const mark = db.prepare(`UPDATE source_record SET payload_json=? WHERE id=(
    SELECT source_record_id FROM glucose_reading WHERE id=?)`);
  function put(minutes: number, seconds: number, v: number, type: number | null = 1) {
    const row = add(base + minutes * min + 1000 * seconds, v);
    mark.run(JSON.stringify(type === null ? { TrendArrow: 3 } : { type }), row.lastInsertRowid);
  }
  put(-5, 59, 20);
  put(-4, 33, 6);
  put(-3, 32, 7);
  put(-2, 5, 15);
  put(-2, 31, 8);
  put(-1, 31, 9, null);
  put(0, 33, 10);
  put(0, 35, 4, 0);
  put(1, 34, 11);
  const before = loadResolvedReadings(db, base - 5 * min, base + 2 * min, true);
  const full = minuteCurve(db, base - 5 * min, base + 2 * min);
  const zoom = minuteCurve(db, base, base + min);
  assert.deepEqual(zoom, [[base + 33_000, 10, 8]]);
  assert.deepEqual(full.slice(-2), [...zoom, [base + min + 34_000, 11, 9]]);
  assert.deepEqual(loadResolvedReadings(db, base - 5 * min, base + 2 * min, true), before);
  assert.equal(zoom.length, 1);
});

test("chart average needs three real live minutes, stops after gaps and leaves historical samples alone", t => {
  const { db, add } = fixture(t);
  const times = [0, 2, 4, 9, 10, 11, 33];
  for (const i of times) add(base + i * min, 5 + i / 2);
  assert.deepEqual(minuteCurve(db, base, base + 34 * min), []);
  db.exec(`UPDATE source_record SET payload_json='{"type":1}' WHERE source_type='librelinkup'`);
  const values = minuteCurve(db, base, base + 34 * min);
  assert.deepEqual(values.map(r => (r[0] - base) / min), times);
  assert.deepEqual(values.map(r => r[2]), [null, null, 6, null, null, 10, null]);
});
