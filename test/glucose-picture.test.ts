/** Time in range per day, hypos by hour and the GMI window. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { seedReference } from "../src/reference.ts";
import { getSettings } from "../src/settings.ts";
import { importFile } from "../src/importers/index.ts";
import { buildDashboard, type PeriodKind } from "../src/analytics/dashboard.ts";
import { glucosePicture } from "../src/analytics/glucose-picture.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const tz = "Europe/Amsterdam", today = "2026-12-23", now = localStartUtc(today, tz, 12 * 60);

/** `days` days up to today at noon, flat 7.0 except where `value` says otherwise (day 0 = first). */
function setup(t: TestContext, days: number, value: (day: number, minute: number) => number | null = () => null) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-picture-")), db = openDb(join(dir, "t.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  seedReference(db);
  const rows: Row[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(today, i - days + 1), [y, m, d] = date.split("-");
    for (let minute = 0; minute < (date === today ? 720 : 1440); minute += 15)
      rows.push({ ts: `${d}-${m}-${y} ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, type: 0, historic: (value(i, minute) ?? 7).toFixed(1).replace(".", ",") });
  }
  const file = join(dir, "libre.csv");
  writeFileSync(file, libreCsv(rows));
  importFile(db, file, { timeZone: tz, rawDir: join(dir, "raw") });
  const ctx = { db, tz, settings: getSettings(db) };
  return (kind: PeriodKind, date = today) => { const d = buildDashboard(ctx, kind, date, now); return { d, p: glucosePicture(ctx, d, now) }; };
}

test("time in range per day: five shares that add up, empty days stay empty", (t) => {
  const { d, p } = setup(t, 5, (day, m) => (day === 1 && m < 360 ? 12 : day === 1 && m < 480 ? 15 : null))("last7");
  assert.equal(p.days.length, 7);
  assert.deepEqual(p.days.slice(0, 2).map((x) => x.shares), [null, null]);
  const day = p.days[3]!;
  assert.equal(day.shares!.high, 0.25);
  assert.ok(Math.abs(day.shares!.veryHigh - 1 / 12) < 1e-9);
  assert.ok(Math.abs(Object.values(day.shares!).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const n = p.days.reduce((a, x) => a + x.n, 0), pooled = p.days.reduce((a, x) => a + (x.shares?.inRange ?? 0) * x.n, 0) / n;
  assert.ok(Math.abs(pooled - d.stats.inRange) < 1e-9, "days and total use the same readings");
  assert.equal(p.days[6]!.open, true);
  assert.equal(p.days[6]!.measured, 0.5);
});

test("hypos count once, in the hour they start, with very low apart", (t) => {
  const { p } = setup(t, 10, (day, m) => {
    if ((day === 2 || day === 5) && m >= 180 && m < 270) return 3.5; // 03:00-04:15: one hypo in hour 3
    if (day === 5 && m === 960) return 2.8;
    return null;
  })("last14");
  assert.equal(p.lows.total, 3);
  assert.equal(p.lows.veryLow, 1);
  assert.equal(p.lows.days, 2);
  assert.equal(p.lows.night, 2);
  assert.equal(p.lows.hours[3]!.low, 2);
  assert.equal(p.lows.hours[4]!.low, 0);
  assert.deepEqual([p.lows.hours[16]!.low, p.lows.hours[16]!.veryLow], [0, 1]);
  assert.equal(p.lows.hours[3]!.dates.length, 2);
  assert.equal(p.lows.lowest!.value, 2.8);
});

test("no hypos: nothing counted, lowest value still known", (t) => {
  const { p } = setup(t, 4, (day, m) => (day === 1 && m === 195 ? 4.2 : null))("last7");
  assert.equal(p.lows.total, 0);
  assert.equal(p.lows.measuredDays, 4);
  assert.deepEqual([p.lows.lowest!.value, p.lows.lowest!.minute], [4.2, 195]);
});

test("GMI uses the period when it can, else the last 28 or 14 finished days, else nothing", (t) => {
  const at = setup(t, 24);
  const whole = at("last28");
  assert.equal(whole.p.gmi.current!.whole, true);
  assert.equal(whole.p.gmi.current!.mmolMol, whole.d.stats.gmiMmolMol);
  const week = at("last7").p.gmi.current!;
  assert.deepEqual([week.whole, week.days, week.from, week.to], [false, 14, "2026-12-09", "2026-12-22"]);
  assert.ok(Math.abs(week.mmolMol - (12.71 + 4.70587 * 7)) < 0.01);
  const quarter = at("last90");
  assert.equal(quarter.d.stats.gmiMmolMol, null);
  assert.equal(quarter.p.gmi.current!.days, 28);
  assert.ok(quarter.p.gmi.current!.coverage >= 0.7 && quarter.p.gmi.current!.coverage < 1);
  assert.equal(setup(t, 6)("last28").p.gmi.current, null);
});
