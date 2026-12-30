import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewFixture } from "./review-fixture.ts";
import { nights } from "../src/analytics/health/insights.ts";
import { sleep } from "../src/analytics/health/records.ts";
import { nightReview } from "../src/analytics/health/sport-review.ts";
import { factorEvents } from "../src/factor-context.ts";
import { removeEntry, updateEntry } from "../src/journal.ts";
import { sleepNights, syncStatus } from "../src/wellness.ts";
import { exportData } from "../src/privacy.ts";

const M = 60_000, day = "2026-03-11", before = "2026-03-10";
function setup() {
  const f = reviewFixture(day);
  const period = (text: string, a: number, b: number) => Number(f.db.prepare(
    "INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at) VALUES ('note',?,?,?,?,'app',5)")
    .run(a, "Europe/Amsterdam", text, JSON.stringify({ intervalEndUtc: b })).lastInsertRowid);
  const night = (d = day) => sleepNights(f.db, d, "2026-03-20").get(d);
  const rows = () => f.db.prepare("SELECT * FROM sleep_session WHERE provider='manual' ORDER BY start_utc").all() as { id: number; start_utc: number; end_utc: number; wake_date: string; is_nap: number; hr_avg: null }[];
  return { ...f, period, night, rows };
}

test("sleep the watch missed completes the night, without counting overlap twice", () => {
  const f = setup(), t = f.time;
  // Three watch blocks; typed: the evening before them, and a morning part that overlaps the last one by three minutes.
  f.sleep(day, t(day, 81), t(day, 184)); f.sleep(day, t(day, 230), t(day, 295)); f.sleep(day, t(day, 435), t(day, 522));
  const only = f.night()!;
  const first = f.period("Slaap", t(before, 22 * 60 + 23), t(day, 80)), last = f.period("slapen ", t(day, 359), t(day, 438));
  f.period("Wakker door alarm", t(day, 300), t(day, 359)); f.period("Slecht geslapen", t(day, 185), t(day, 229));
  const n = f.night()!;
  assert.equal(only.durationS, 255 * 60);
  assert.equal(n.durationS, (177 + 103 + 65 + 76 + 87) * 60);
  assert.equal(n.manualS, (177 + 76) * 60);
  assert.equal(n.startUtc, t(before, 22 * 60 + 23));
  // The typed end one minute before the watch block is not an interruption.
  assert.deepEqual(n.intervals, [[t(before, 1343), t(day, 184)], [t(day, 230), t(day, 295)], [t(day, 359), t(day, 522)]]);
  assert.equal(n.periods, 3);
  assert.deepEqual([n.provider, n.hrvAvg, n.hrAvg, n.quality], [only.provider, only.hrvAvg, only.hrAvg, only.quality]);
  assert.deepEqual(f.rows().map((r) => [r.id, r.wake_date, r.hr_avg]), [[-first, day, null], [-last, day, null]]);

  const q = f.query();
  const row = nights(q).at(-1)!;
  assert.deepEqual([row.durationMin, row.manualMin, row.watch, row.interruptions.length], [508, 253, "suunto", 2]);
  assert.deepEqual(row.overnightFactors.map((x) => x.code), []);
  assert.deepEqual(sleep(q).filter((s) => s.source === "Manual entry").map((s) => [s.ref, s.avgHr, s.hrvMs, s.quality]), [["journal:" + first, null, null, null], ["journal:" + last, null, null, null]]);
  assert.equal(nightReview(q, day, undefined, "suunto").night!.seconds, 508 * 60);
  // The watch's own records and the sync status stay as they were.
  assert.equal(sleepNights(f.db, day, "2026-03-12", "suunto").get(day)!.durationS, 255 * 60);
  assert.equal(syncStatus(f.db).sleep.sessions, 3);
  assert.doesNotMatch(JSON.stringify(exportData(f.db, "Europe/Amsterdam", null).tables ?? {}), /"provider":"manual"/);
  assert.deepEqual(factorEvents(f.db, "Europe/Amsterdam", t(before), t(day, 1440), t(day, 1440)).map((x) => x.code), ["interval:slecht geslapen", "interval:wakker door alarm"]);
});

test("a watch block inside a typed night leaves the pieces around it, and a late sync replaces them", () => {
  const f = setup(), t = f.time;
  f.period("Geslapen", t(before, 23 * 60), t(day, 420)); f.period("Slapen", t(before, 22 * 60 + 30), t(day, 30));
  assert.equal(f.night()!.durationS, 510 * 60);
  assert.equal(f.night()!.provider, "manual"); assert.equal(f.night()!.hrvAvg, null);
  f.sleep(day, t(day, 60), t(day, 120)); f.sleep(day, t(day, 120), t(day, 180));
  assert.equal(f.night()!.durationS, 510 * 60); assert.equal(f.night()!.manualS, 390 * 60);
  f.sleep(day, t(before, 22 * 60), t(day, 60)); f.sleep(day, t(day, 180), t(day, 430));
  assert.equal(f.night()!.manualS, 0); assert.equal(f.rows().length, 0);
});

test("a typed part that ends before midnight belongs to the night that goes on; a nap stays a nap", () => {
  const f = setup(), t = f.time;
  f.period("Slaap", t(before, 21 * 60 + 30), t(before, 23 * 60 + 30)); f.sleep(day, t(before, 23 * 60 + 50), t(day, 400));
  f.period("Dutje", t(before, 15 * 60), t(before, 15 * 60 + 30));
  assert.equal(f.night()!.manualS, 120 * 60); assert.equal(f.night()!.startUtc, t(before, 21 * 60 + 30));
  assert.deepEqual([f.night(before)!.periods, f.night(before)!.napS], [0, 1800]);
  const g = setup();
  g.period("Slaap", t(before, 21 * 60 + 30), t(before, 23 * 60 + 30)); g.period("Slapen", t(day, 10), t(day, 400));
  assert.equal(g.night()!.durationS, 510 * 60); assert.equal(g.night(before), undefined);
});

test("editing or deleting the period changes the night at once", () => {
  const f = setup(), t = f.time;
  f.sleep(day, t(day, 60), t(day, 300));
  const id = f.period("Slapen", t(day, 330), t(day, 390));
  assert.equal(f.night()!.durationS, 300 * 60);
  updateEntry(f.db, id, { kind: "note", occurredUtc: t(day, 330), text: "Lezen", data: { intervalEndUtc: t(day, 390) } }, t(day, 600));
  assert.equal(f.night()!.durationS, 240 * 60);
  updateEntry(f.db, id, { kind: "note", occurredUtc: t(day, 330), text: "Slapen", data: { intervalEndUtc: t(day, 360) } }, t(day, 600));
  assert.equal(f.night()!.durationS, 270 * 60);
  removeEntry(f.db, id, t(day, 601));
  assert.equal(f.night()!.durationS, 240 * 60);
});
