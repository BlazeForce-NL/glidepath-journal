/** Regressions from the product review of December 2026. Synthetic data only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { getSettings } from "../src/settings.ts";
import { sleepNights } from "../src/wellness.ts";
import { factorAnalysis } from "../src/analytics/factor-analysis.ts";
import { sessionGlucose } from "../src/analytics/sport-glucose.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import type { Occurrence } from "../src/factor-context.ts";

const tz = "Europe/Amsterdam", MIN = 60_000, HOUR = 60 * MIN;

test("a half-hour run with every quarter-hour reading present counts, one with a missing reading does not", () => {
  const s = Date.UTC(2026, 11, 10, 17, 0), e = s + 32 * MIN;
  const all = Array.from({ length: 24 }, (_, i) => ({ t: s + (i * 15 - 65) * MIN, v: 8 }));
  const night = { date: "2026-12-11", lowest: null };
  const inside = all.filter(r => r.t >= s && r.t < e);
  assert.equal(inside.length, 2);
  assert.equal(sessionGlucose(all, s, e, 3.9, night).glucose.duringQuality, "sufficient");
  const missing = all.filter(r => r !== inside[1]);
  assert.notEqual(sessionGlucose(missing, s, e, 3.9, night).glucose.duringQuality, "sufficient");
});

test("an evening doze is a nap and leaves the wake-up time and heart rate of the night alone", () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES ('suunto_api','a','x','a','1',0,'ok')").run();
  const add = (key: string, from: string, to: string, hr: number, nap = 0) => {
    const a = Date.parse(from), b = Date.parse(to);
    const id = db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'t','{}')").run(key).lastInsertRowid;
    db.prepare(`INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,hr_avg,is_nap,updated_at)
      VALUES (?,?,?,60,'2026-12-11',?,?,?,0)`).run(id, a, b, (b - a) / 1000, hr, nap);
  };
  add("doze", "2026-12-11T20:00+01:00", "2026-12-11T21:00+01:00", 80);
  add("night1", "2026-12-10T23:00+01:00", "2026-12-11T03:00+01:00", 50);
  add("night2", "2026-12-11T03:40+01:00", "2026-12-11T07:00+01:00", 50);
  const n = sleepNights(db, "2026-12-11", "2026-12-12").get("2026-12-11")!;
  assert.equal(n.periods, 2);
  assert.equal(n.endUtc, Date.parse("2026-12-11T07:00+01:00"));
  assert.equal(n.hrAvg, 50);
  assert.equal(n.napS, 3600);
  db.close();
});

test("factor pairs prefer the same long-acting insulin and report the pairs where it differed", () => {
  const db = openDb(":memory:");
  const first = "2026-03-02";
  const run = (basal: (i: number) => string | null) => {
    const dates = Array.from({ length: 12 }, (_, i) => ({ date: addDays(first, i), place: "home", movement: "unknown", duration: null, hr: null, hrv: null, basal: basal(i) }));
    const quarters = dates.flatMap(d => Array.from({ length: 96 }, (_, q) => ({ t: localStartUtc(d.date, tz) + q * 15 * MIN, v: 7 })));
    const occurrences = [1, 7, 8].map((i): Occurrence => {
      const start = localStartUtc(dates[i]!.date, tz) + 10 * HOUR;
      return { code: "stress", source: "journal", key: "journal:" + i, start, known: start, end: null, label: "", ongoing: false, allDay: false };
    });
    return factorAnalysis({ db, tz, settings: getSettings(db) }, occurrences, dates, quarters, quarters, [], new Set(), localStartUtc(addDays(first, 20), tz))
      .groups.find(g => g.codes[0] === "stress")!;
  };
  // Days 0-1 and 7-11 use dose A: nearest neighbours 2 and 6 must be passed over.
  const same = run(i => (i >= 2 && i <= 6 ? "14/1" : "12/1"));
  assert.equal(same.n, 3);
  assert.equal(same.basalChanged, 0);
  const different = run(i => ([1, 7, 8].includes(i) ? "14/1" : "12/1"));
  assert.equal(different.basalChanged, 3);
  assert.equal(run(() => null).basalChanged, 0);
  db.close();
});
