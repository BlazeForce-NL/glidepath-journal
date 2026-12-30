/** Day curves for the calendar and curves around meals. Synthetic data only. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSettings } from "../src/settings.ts";
import { buildDashboard, buildDayOverview } from "../src/analytics/dashboard.ts";
import { CALENDAR_DAYS, dayCurves, mealCurves } from "../src/analytics/curves.ts";
import { addDays } from "../src/analytics/time.ts";
import { reviewFixture } from "./review-fixture.ts";
const { curvePath, outsidePath, threeHourMeans, weekdayIndex, weekendMeans } = await import(["..", "public/js/curve-math.js"].join("/"));

const today = "2026-12-23";
function setup() {
  const f = reviewFixture(today), ctx = { db: f.db, tz: "Europe/Amsterdam", settings: getSettings(f.db) };
  /** One day of quarter-hour values; null leaves a gap. */
  const day = (date: string, value: (minute: number) => number | null) => {
    for (let m = 0; m < 1440; m += 15) { const v = value(m); if (v !== null) f.glucose(f.time(date, m), v, "historic"); }
  };
  return { f, ctx, day };
}

test("day curves: means per quarter, gaps stay open and match the day table", () => {
  const { ctx, day } = setup();
  day("2026-12-20", (m) => (m >= 600 && m < 660 ? null : m < 720 ? 6 : 8));
  const curves = dayCurves(ctx, "2026-12-19", "2026-12-21");
  assert.deepEqual(curves.map((c) => [c.date, c.values.length]), [["2026-12-19", 96], ["2026-12-20", 96]]);
  assert.ok(curves[0]!.values.every((v) => v === null));
  const v = curves[1]!.values;
  assert.deepEqual([v[0], v[39], v[40], v[43], v[44], v[95]], [6, 6, null, null, 6, 8]);
  const known = v.filter((x) => x !== null), row = buildDayOverview(ctx, "2026-12-20", "2026-12-21")[0]!;
  assert.ok(Math.abs(known.reduce((a, b) => a + b, 0) / known.length - row.sensor.mean!) < 1e-9);
});

test("a long range keeps only the last days, a day with 25 hours has 96 quarters", () => {
  const { f, ctx } = setup();
  assert.equal(dayCurves(ctx, addDays(today, -200), today).length, CALENDAR_DAYS);
  // 25 October 2026: 02:00-03:00 passes twice, so both readings share a quarter.
  const start = f.time("2026-10-25"), hour = 3_600_000;
  f.glucose(start + 2 * hour, 6, "historic");
  f.glucose(start + 3 * hour, 8, "historic");
  const [d] = dayCurves(ctx, "2026-10-25", "2026-10-26");
  assert.equal(d!.values.length, 96);
  assert.equal(d!.values[8], 7);
});

test("meal curves: only counted meals, a middle line from three, medians of start and peak", () => {
  const { f, ctx, day } = setup();
  const lunch = 12 * 60;
  for (let i = 1; i <= 4; i++) {
    const rise = [0, 2, 3, 7, 4][i]!;
    day(addDays(today, -i), (m) => (m > lunch && m <= lunch + 120 ? 6 + rise : 6));
    f.meal(f.time(addDays(today, -i), lunch));
  }
  // Two meals close together are not counted; one breakfast is too few for a middle line.
  f.meal(f.time(addDays(today, -4), lunch + 30));
  f.meal(f.time(addDays(today, -1), 8 * 60));
  const now = f.time(today, 600), d = buildDashboard(ctx, "last7", today, now), r = mealCurves(ctx, d.events, now);
  const part = (name: string) => r.parts.find((p) => p.part === name)!;
  assert.equal(r.parts.reduce((a, p) => a + p.n, 0), d.meals.assessed);
  assert.deepEqual([part("lunch").n, part("lunch").start, part("lunch").peak, part("lunch").rise], [3, 6, 9, 3]);
  assert.equal(part("lunch").middle!.length, r.minutes.length);
  assert.equal(part("lunch").middle![r.minutes.indexOf(60)], 9);
  assert.equal(part("lunch").middle![r.minutes.indexOf(-30)], 6);
  assert.deepEqual([part("breakfast").n, part("breakfast").middle, part("breakfast").start], [1, null, null]);
  assert.deepEqual([part("dinner").n, part("dinner").curves], [0, []]);
});

test("the middle line stops where fewer than half of the meals have a value", () => {
  const { f, ctx, day } = setup();
  for (let i = 1; i <= 7; i++) {
    day(addDays(today, -i), (m) => (i > 3 && m > 720 + 120 ? null : 7));
    f.meal(f.time(addDays(today, -i), 720));
  }
  const now = f.time(today, 600), d = buildDashboard(ctx, "last14", today, now), r = mealCurves(ctx, d.events, now);
  const lunch = r.parts.find((p) => p.part === "lunch")!;
  assert.equal(lunch.n, 7);
  assert.equal(lunch.middle![r.minutes.indexOf(120)], 7);
  assert.equal(lunch.middle![r.minutes.indexOf(180)], null);
});

test("small curves: gaps lift the pen and only the part outside the limit is filled", () => {
  const x = (i: number) => i * 10, y = (v: number) => 20 - v;
  assert.equal(curvePath([5, 6, null, 7, null, 8, 9], x, y), "M0.0,15.0L10.0,14.0M30.0,13.0h.1M50.0,12.0L60.0,11.0");
  assert.equal(outsidePath([8, 12, 8], 10, "high", x, y), "M5.0,10.0L10.0,8.0L15.0,10.0Z");
  assert.equal(outsidePath([12, null, 5], 10, "high", x, y), "M0.0,10.0L0.0,8.0L0.0,10.0Z");
  assert.equal(outsidePath([5, 3], 4, "low", x, y), "M5.0,16.0L10.0,17.0L10.0,16.0Z");
  assert.equal(outsidePath([5, 6], 10, "high", x, y), "");
});

test("weekday against weekend needs four well measured days each", () => {
  const days = Array.from({ length: 14 }, (_, i: number) => { const date = addDays("2026-12-07", i); return { date, measuredSlots: 96, sensor: { mean: weekdayIndex(date) > 4 ? 9 : 7 } }; });
  assert.deepEqual(weekendMeans(days), [7, 9]);
  assert.equal(weekendMeans(days.map((d, i) => (i === 5 ? { ...d, measuredSlots: 40 } : d))), null);
  assert.equal(weekendMeans(days.slice(0, 7)), null);
});

test("three-hour means weigh every reading once", () => {
  const profile = Array.from({ length: 48 }, (_, i) => ({ n: i === 0 ? 3 : i === 1 ? 1 : i < 6 ? 0 : i < 42 ? 2 : 0, mean: i === 0 ? 6 : i === 1 ? 10 : i < 6 ? null : 8 }));
  const means = threeHourMeans(profile);
  assert.deepEqual([means.length, means[0], means[1], means[7]], [8, 7, 8, null]);
});
