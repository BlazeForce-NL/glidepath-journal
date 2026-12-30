/** Source audit and inventory (docs/source-audit.md). Synthetic data shaped like the observations in the roadmap. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import type { Config } from "../src/config.ts";
import { loadResolvedReadings } from "../src/analytics/events.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { runChecks, RULES } from "../src/sources/checks.ts";
import { auditSummary, decideIssue, issueHistory, lastRuns, runSourceAudit, sourceAuditTick, sourceIssues } from "../src/sources/audit.ts";
import { sourceDays, sourceSummary } from "../src/sources/inventory.ts";

const tz = "Europe/Amsterdam", MIN = 60_000, Q = 15 * MIN, DAY = 86_400_000;
const at = (date: string, minute = 0) => localStartUtc(date, tz, minute);

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-sources-")), db = openDb(join(dir, "t.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const cfg = { dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), timeZone: tz, targetLow: 3.9, targetHigh: 10, llu: null, mcp: null, access: null } as unknown as Config;
  db.prepare("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,imported_at,importer_version,status) VALUES (1,'libreview_csv','t','x','',?,'1','ok')").run(at("2026-12-01"));
  let seq = 0;
  const src = (type = "synthetic") => db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES (?,?,1,'test','{}')").run(type, String(++seq)).lastInsertRowid;
  const reading = db.prepare(`INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app)
    VALUES (?,?,?,?,?,?,'exact',?,?,?,'synthetic')`);
  const glucose = (ms: number, v = 6, o: { series?: string; sv?: string; unit?: string; local?: string } = {}) =>
    Number(reading.run(src(), o.series ?? "historic", ms, o.local ?? "", tz, o.local ? "assumed" : "explicit", v, o.sv ?? String(v), o.unit ?? "mmol/L").lastInsertRowid);
  const steady = (from: number, to: number, skip: (ms: number) => boolean = () => false) => { for (let x = from; x < to; x += Q) if (!skip(x)) glucose(x); };
  const workout = (start: number, min: number, o: { hr?: number[]; stated?: number; avg?: number; elapsed?: number; sport?: string; distance?: number; streamKm?: number; gap?: number } = {}) => {
    const id = Number(db.prepare(`INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,elapsed_s,avg_hr,distance_m,hr_samples,hr_max_gap_s) VALUES (?,?,?,'',60,?,?,?,?,?,?)`)
      .run(src(), o.sport ?? "running", start, min * 60, o.elapsed ?? min * 60, o.avg ?? null, o.distance ?? null, o.stated ?? o.hr?.length ?? 0, o.gap ?? null).lastInsertRowid);
    o.hr?.forEach((bpm, i) => db.prepare("INSERT INTO hr_sample(activity_id,seq,t_utc,bpm,source_value,source_unit) VALUES (?,?,?,?,?,'bpm')").run(id, i, start + i * MIN, bpm, bpm));
    if (o.streamKm) db.prepare("INSERT INTO activity_stream(activity_id,stream,seq,t_offset_s,value) VALUES (?,'distance',0,?,?)").run(id, min * 60, o.streamKm);
    return id;
  };
  const sleep = (start: number, end: number, wake: string, durationS = (end - start) / 1000, light = 0) =>
    Number(db.prepare("INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,light_s,updated_at) VALUES (?,?,?,60,?,?,?,?)").run(src(), start, end, wake, durationS, light, end).lastInsertRowid);
  const audit = (now: number, scope: "full" | "recent" = "full") => runSourceAudit(db, cfg, "manual", scope, now);
  const of = (rule: string, state?: string) => sourceIssues(db, { rule, ...(state ? { state } : {}) });
  return { db, cfg, glucose, steady, workout, sleep, audit, of };
}

test("the observed coverage is reproduced: 2129 of 2202 quarter-hours with six gaps, and today is not judged", (t) => {
  const { db, steady, audit, of, cfg } = setup(t);
  const first = at("2026-12-01"), now = at("2026-12-23", 22 * 60 + 30);
  const gaps = [["2026-12-03", 5], ["2026-12-05", 8], ["2026-12-08", 12], ["2026-12-12", 14], ["2026-12-15", 16], ["2026-12-20", 18]] as const;
  steady(first, now, (x) => gaps.some(([d, n]) => x >= at(d, 600) && x < at(d, 600) + n * Q));
  assert.equal((now - first) / Q, 2202);
  assert.equal(loadResolvedReadings(db, first, now).readings.length, 2129);
  const before = db.prepare("SELECT * FROM glucose_reading ORDER BY id").all();
  const run = audit(now);
  assert.equal(run.state, "complete");
  const found = of("glucose_gaps");
  assert.equal(found.length, 6);
  assert.equal(found.reduce((a, i) => a + Number(i.detail.missing), 0), 73);
  assert.deepEqual(found.find((i) => i.date === "2026-12-03")!.detail, { gaps: 1, missing: 5, expected: 96, longestMin: 75 });
  assert.ok(found[0]!.affects.includes("morning"));
  assert.equal(of("glucose_conflict").length + of("glucose_duplicate").length + of("glucose_unit").length, 0);
  assert.deepEqual(db.prepare("SELECT * FROM glucose_reading ORDER BY id").all(), before, "an audit never changes a measurement");
  // The same data again gives the same issues, not new ones.
  const again = audit(now + MIN);
  assert.deepEqual([again.found, again.opened, again.reopened, again.resolved], [run.found, 0, 0, 0]);
  const day = sourceDays({ db, tz, now, liveMin: cfg.llu?.intervalMin }, "2026-12-22", "2026-12-25").filter((r) => r.source === "libreview");
  assert.deepEqual(day.map((r) => [r.state, r.slots, r.expectedSlots]), [["recorded", 96, 96], ["open_day", 90, 90], ["future", 0, null]]);
});

test("a day of 23 or 25 hours is complete with 92 or 100 quarter-hours", (t) => {
  const { db, steady, audit, of } = setup(t);
  for (const [day, slots] of [["2026-03-29", 92], ["2026-10-25", 100]] as const) {
    db.exec("DELETE FROM glucose_reading");
    steady(at(addDays(day, -1)), at(addDays(day, 2)));
    const now = at(addDays(day, 2), 5);
    audit(now);
    assert.equal(of("glucose_gaps", "open").length, 0, day);
    const row = sourceDays({ db, tz, now }, day, addDays(day, 1)).find((r) => r.source === "libreview")!;
    assert.deepEqual([row.slots, row.expectedSlots, row.share], [slots, slots, 1]);
  }
});

test("before the first reading is not a gap, a long silence is absence and a running one is said to be ongoing", (t) => {
  const { db, steady, audit, of } = setup(t);
  steady(at("2026-12-01", 15 * 60 + 30), at("2026-12-04"));
  steady(at("2026-12-05"), at("2026-12-06"));
  audit(at("2026-12-08", 60));
  assert.equal(of("glucose_gaps").length, 0);
  const absent = of("glucose_absent");
  assert.deepEqual(absent.map((i) => [i.date, i.detail.hours, i.detail.ongoing, i.severity]), [["2026-12-06", 48, true, "info"], ["2026-12-04", 24, false, "info"]]);
  const rows = sourceDays({ db, tz, now: at("2026-12-08", 60) }, "2026-11-30", "2026-12-05").filter((r) => r.source === "libreview");
  assert.deepEqual(rows.map((r) => r.state), ["not_started", "recorded", "recorded", "recorded", "nothing_received"]);
});

test("conflict, duplicate, unit, range and time are separate findings with evidence", (t) => {
  const { db, glucose, steady, audit, of } = setup(t);
  steady(at("2026-12-10"), at("2026-12-11"));
  glucose(at("2026-12-10", 600), 6, { series: "llu" }); // the same value from a second source is normal
  audit(at("2026-12-11", 60));
  assert.equal(sourceIssues(db).length, 0);
  const twin = glucose(at("2026-12-10", 600));
  const unit = glucose(at("2026-12-10", 616), 6, { sv: "145", unit: "mg/dL" });
  const range = glucose(at("2026-12-10", 617), 33);
  const shifted = glucose(at("2026-12-10", 618), 6, { local: "10-12-2026 11:18" });
  const right = glucose(at("2026-12-10", 619), 6, { local: "10-12-2026 10:19" });
  const future = glucose(at("2026-12-12"), 6);
  const run = audit(at("2026-12-11", 60));
  assert.ok(run.opened >= 5);
  assert.deepEqual(of("glucose_duplicate")[0]!.refs, ["glucose:" + twin]);
  assert.deepEqual([of("glucose_unit")[0]!.refs, of("glucose_unit")[0]!.severity], [["glucose:" + unit], "error"]);
  assert.deepEqual(of("glucose_range")[0]!.refs, ["glucose:" + range]);
  const time = of("glucose_time").flatMap((i) => i.refs);
  assert.deepEqual(time.sort(), ["glucose:" + shifted, "glucose:" + future].sort());
  assert.ok(!time.includes("glucose:" + right));
});

test("two sources that disagree at one moment are a conflict", (t) => {
  const { glucose, steady, audit, of } = setup(t);
  steady(at("2026-12-10"), at("2026-12-11"));
  glucose(at("2026-12-10", 600), 11);
  audit(at("2026-12-11", 60));
  assert.deepEqual(of("glucose_conflict").map((i) => [i.date, i.detail.slots, i.refs]), [["2026-12-10", 1, ["day:2026-12-10"]]]);
});

test("workouts: overlap, no heart rate, partial, count, mean, distance and active time", (t) => {
  const { workout, audit, of } = setup(t);
  const d = "2026-12-10", beats = (n: number, v = 140) => Array.from({ length: n }, () => v);
  const good = workout(at(d, 420), 30, { hr: beats(31), avg: 141, distance: 5000, streamKm: 5.02 });
  const none = workout(at(d, 500), 30);
  const partial = workout(at(d, 560), 40, { hr: beats(16), avg: 170 });
  const twinA = workout(at(d, 700), 60, { hr: beats(61) }), twinB = workout(at(d, 705), 50, { hr: beats(51), sport: "crossfit" });
  const count = workout(at(d, 800), 20, { hr: beats(21), stated: 40 });
  const mean = workout(at(d, 850), 20, { hr: beats(21), avg: 160 });
  const far = workout(at(d, 900), 20, { hr: beats(21), distance: 4000, streamKm: 6 });
  const active = workout(at(d, 950), 20, { hr: beats(11), elapsed: 600 });
  const dive = workout(at(d, 1000), 40, { sport: "snorkeling", hr: beats(41) }), below = workout(at(d, 1010), 1, { sport: "freediving", hr: beats(2) });
  audit(at("2026-12-11", 60));
  const ids = (rule: string) => of(rule).map((i) => i.refs);
  assert.deepEqual(ids("workout_overlap"), [[`suunto:${twinA}`, `suunto:${twinB}`]]);
  assert.deepEqual(ids("workout_without_hr"), [["suunto:" + none]]);
  assert.deepEqual(ids("workout_hr_partial"), [["suunto:" + partial]]);
  assert.deepEqual(ids("workout_hr_count"), [["suunto:" + count]]);
  assert.deepEqual(ids("workout_hr_mismatch"), [["suunto:" + mean]], "the average of a partial recording is not compared");
  assert.deepEqual(ids("workout_distance"), [["suunto:" + far]]);
  assert.deepEqual(ids("workout_time"), [["suunto:" + active]]);
  for (const id of [good, dive, below]) assert.ok(!sourceIssuesHave(of, id));
});
const sourceIssuesHave = (of: (rule: string) => { refs: string[] }[], id: number) => Object.keys(RULES).some((r) => of(r).some((i) => i.refs.includes("suunto:" + id)));

test("sleep: a missing night, overlap and impossible durations, and the last night may still have to sync", (t) => {
  const { sleep, audit, of } = setup(t);
  const night = (wake: string) => sleep(at(wake) - 60 * MIN, at(wake, 420), wake);
  night("2026-12-10"); night("2026-12-11"); night("2026-12-13");
  sleep(at("2026-12-13", 400), at("2026-12-13", 480), "2026-12-13");
  const wrong = sleep(at("2026-12-14") - 60 * MIN, at("2026-12-14", 60), "2026-12-14", 9 * 3600);
  audit(at("2026-12-16", 60));
  assert.deepEqual(of("sleep_missing").map((i) => i.date), ["2026-12-12"]);
  assert.equal(of("sleep_overlap").length, 1);
  assert.equal(of("sleep_overlap")[0]!.detail.overlapMin, 20);
  assert.deepEqual(of("sleep_time").map((i) => i.refs), [["sleep:" + wrong]]);
});

test("an issue is solved when the data fits, opens again when it breaks and stays aside while nothing changes", (t) => {
  const { db, glucose, steady, audit, of } = setup(t);
  const hole = (x: number) => x >= at("2026-12-10", 600) && x < at("2026-12-10", 720), now = at("2026-12-12", 60);
  steady(at("2026-12-10"), at("2026-12-12"), hole);
  audit(now);
  const issue = of("glucose_gaps")[0]!;
  assert.throws(() => decideIssue(db, issue.id, { state: "resolved" }), /invalid/);
  assert.throws(() => decideIssue(db, issue.id, { state: "known", value: 5 }), /invalid/);
  decideIssue(db, issue.id, { state: "known", reason: "Sensor warmed up" }, now);
  audit(now + 1);
  assert.equal(of("glucose_gaps")[0]!.state, "known");
  // Part of the hole is filled: other evidence, so it asks for a new look.
  for (let x = at("2026-12-10", 600); x < at("2026-12-10", 660); x += Q) glucose(x);
  assert.equal(audit(now + 2).reopened, 1);
  assert.equal(of("glucose_gaps")[0]!.state, "open");
  for (let x = at("2026-12-10", 660); x < at("2026-12-10", 720); x += Q) glucose(x);
  assert.equal(audit(now + 3).resolved, 1);
  assert.throws(() => decideIssue(db, issue.id, { state: "known" }), /no longer open/);
  db.prepare("DELETE FROM glucose_reading WHERE measured_at_utc>=? AND measured_at_utc<?").run(at("2026-12-10", 600), at("2026-12-10", 660));
  audit(now + 4);
  assert.deepEqual(of("glucose_gaps").map((i) => [i.id, i.state]), [[issue.id, "open"]]);
  assert.deepEqual(issueHistory(db, issue.id).map((e) => [e.state, e.source, e.reason]),
    [["open", "audit", null], ["known", "owner", "Sensor warmed up"], ["open", "audit", null], ["resolved", "audit", null], ["open", "audit", null]]);
});

test("a failed run changes no issue, is recorded and is tried again; the timer runs daily and weekly", (t) => {
  const { db, cfg, steady, audit, of } = setup(t), now = at("2026-12-20", 60);
  steady(at("2026-12-01"), at("2026-12-20"), (x) => [at("2026-12-02"), at("2026-12-18")].some((d) => x >= d + 40 * Q && x < d + 50 * Q));
  assert.equal(sourceAuditTick(db, cfg, false, now), null);
  assert.equal(sourceAuditTick(db, cfg, true, now)!.scope, "full");
  assert.equal(of("glucose_gaps", "open").length, 2);
  const real = console.error; console.error = () => {};
  const failed = runSourceAudit(db, cfg, "manual", "full", now + MIN, (() => { throw new Error("private detail"); }) as typeof runChecks);
  console.error = real;
  assert.equal(failed.state, "failed");
  assert.equal(of("glucose_gaps", "open").length, 2);
  assert.equal(auditSummary(db).lastAttemptFailed, true);
  assert.equal(auditSummary(db).last!.at, now);
  assert.equal(JSON.stringify(lastRuns(db)).includes("private"), false);
  assert.equal(sourceAuditTick(db, cfg, true, now + DAY - MIN), null);
  // The daily run looks at two weeks and leaves the older issue alone, even after that day was completed.
  steady(at("2026-12-02") + 40 * Q, at("2026-12-02") + 50 * Q);
  const recent = sourceAuditTick(db, cfg, true, now + DAY)!;
  assert.deepEqual([recent.scope, recent.from], ["recent", "2026-12-07"]);
  assert.equal(of("glucose_gaps", "open").length, 2);
  assert.equal(sourceAuditTick(db, cfg, true, now + 7 * DAY)!.scope, "full");
  assert.deepEqual(of("glucose_gaps", "open").map((i) => i.date), ["2026-12-18"]);
  audit(now + 8 * DAY);
  assert.equal(auditSummary(db).lastAttemptFailed, false);
});

test("a period erased for good is not reported as missing, and its findings go with it", (t) => {
  const { db, cfg, steady, sleep, audit, of } = setup(t), now = at("2026-12-20", 60);
  steady(at("2026-12-10"), at("2026-12-20"), (x) => x >= at("2026-12-14", 300) && x < at("2026-12-14", 400));
  for (let d = "2026-12-10"; d < "2026-12-20"; d = addDays(d, 1)) sleep(at(d, 10), at(d, 420), d);
  audit(now);
  assert.equal(of("glucose_gaps").length, 1);
  deleteRange(db, tz, cfg.rawDir, { from: "2026-12-14", to: "2026-12-16" }, now);
  assert.equal(of("glucose_gaps").length, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM source_issue_event").get()!.n, 0);
  audit(now + 1);
  assert.equal(sourceIssues(db, { state: "open" }).filter((i) => i.date! >= "2026-12-14" && i.date! < "2026-12-16").length, 0);
  const tables = exportData(db, tz, null).tables;
  for (const k of ["source_audit", "source_issue", "source_issue_event", "research_revision", "research_run", "research_proposal", "research_audit"]) assert.ok(k in tables, k);
});

test("the inventory gives no share without a known rhythm and extra samples never pass 100%", (t) => {
  const { db, glucose, steady, workout } = setup(t), now = at("2026-12-12", 60);
  steady(at("2026-12-10"), at("2026-12-11"));
  for (let i = 0; i < 40; i++) glucose(at("2026-12-10", 600) + i * 20_000);
  workout(at("2026-12-10", 420), 30);
  const rows = sourceDays({ db, tz, now }, "2026-12-10", "2026-12-12");
  assert.equal(rows.find((r) => r.source === "libreview")!.share, 1);
  assert.deepEqual(rows.filter((r) => r.source === "suunto_workout").map((r) => [r.share, r.records, r.state]), [[null, 1, "recorded"], [null, 0, "nothing_received"]]);
  const all = sourceSummary({ db, tz, now });
  assert.equal(all.find((r) => r.source === "suunto_sleep")!.first, null);
  assert.equal(all.find((r) => r.source === "libreview")!.daysWithRecords, 1);
});

test("three years of data are checked in seconds", (t) => {
  const { db, cfg, workout, audit } = setup(t), now = at("2026-12-20", 60), start = now - 3 * 365 * DAY;
  db.exec("BEGIN");
  const src = db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('bulk',?,1,'test','{}')");
  const add = db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'historic',?,'',?,'explicit','exact',6,'6','mmol/L','synthetic')");
  for (let x = Math.ceil(start / Q) * Q, i = 0; x < now; x += Q, i++) add.run(src.run(String(i)).lastInsertRowid, x, tz);
  for (let i = 0; i < 450; i++) workout(start + i * 2 * DAY, 45, { hr: [120, 130] });
  db.exec("COMMIT");
  const run = audit(now), began = performance.now();
  sourceSummary({ db, tz, now });
  t.diagnostic(`audit ${run.durationMs} ms, inventory ${Math.round(performance.now() - began)} ms`);
  assert.equal(run.state, "complete");
  assert.ok(run.durationMs < 15_000);
  assert.ok(cfg);
});
