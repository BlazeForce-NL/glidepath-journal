import { DAY_PARTS, percentile, type DayPart, type EventView } from "./compute.ts";
import type { Ctx } from "./dashboard.ts";
import { loadResolvedReadings } from "./events.ts";
import { nearestValue } from "./sport-glucose.ts";
import { addDays, dateRange, daysBetween, localStartUtc, toLocal } from "./time.ts";

const MIN = 60_000, STEP = 15, BEFORE = 30;
/** A calendar of about three months; a longer range keeps its table. */
export const CALENDAR_DAYS = 92;
/** From this many meals in a part of the day there is a middle line. */
export const MEALS_FOR_MIDDLE = 3;
const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Mean sensor value per quarter of the local clock for the last days of [start, end). Gaps stay null. */
export function dayCurves(ctx: Ctx, start: string, end: string) {
  const from = daysBetween(start, end) > CALENDAR_DAYS ? addDays(end, -CALENDAR_DAYS) : start;
  const a = localStartUtc(from, ctx.tz), b = localStartUtc(end, ctx.tz);
  const byDay = new Map(dateRange(from, end).map((date) => [date, Array.from({ length: 96 }, () => ({ sum: 0, n: 0 }))]));
  for (const r of loadResolvedReadings(ctx.db, a, b).readings) {
    if (r.t < a || r.t >= b) continue;
    const local = toLocal(r.t, ctx.tz), slot = byDay.get(local.date)![Math.floor(local.minute / STEP)]!;
    slot.sum += r.v;
    slot.n++;
  }
  return [...byDay].map(([date, slots]) => ({ date, values: slots.map((s) => (s.n ? r2(s.sum / s.n) : null)) }));
}

/**
 * The curve around each counted meal, per part of the day (rules of `analyseEvents`: no other food nearby,
 * enough readings). `middle` is the median per time step. It is drawn only where at least half of the meals
 * (and never fewer than three) have a value, so it does not jump when a few curves stop.
 */
export function mealCurves(ctx: Ctx, events: EventView[], now = Date.now()) {
  const until = Math.round(ctx.settings.windowHours * 60);
  const minutes: number[] = [];
  for (let m = -BEFORE; m <= until; m += STEP) minutes.push(m);
  const counted = events.filter((e) => e.kind === "meal" && e.exclusion === null && e.start !== null && e.peak !== null);
  const times = counted.map((e) => e.t);
  const readings = times.length
    ? loadResolvedReadings(ctx.db, Math.min(...times) - (BEFORE + STEP) * MIN, Math.max(...times) + (until + STEP) * MIN).readings
    : [];
  const median = (xs: number[]) => percentile([...xs].sort((a, b) => a - b), 0.5);
  const parts = DAY_PARTS.map((part: DayPart) => {
    const here = counted.filter((e) => e.dayPart === part);
    const curves = here.map((e) => minutes.map((m) => (e.t + m * MIN > now ? null : nearestValue(readings, e.t + m * MIN))));
    const enough = here.length >= MEALS_FOR_MIDDLE;
    return {
      part, n: here.length, curves,
      middle: enough ? minutes.map((_, i) => {
        const values = curves.map((c) => c[i]!).filter((v) => v !== null);
        return values.length >= Math.max(MEALS_FOR_MIDDLE, here.length / 2) ? median(values) : null;
      }) : null,
      start: enough ? median(here.map((e) => e.start!)) : null,
      peak: enough ? median(here.map((e) => e.peak!)) : null,
      rise: enough ? median(here.map((e) => e.rise!)) : null,
    };
  });
  return { minutes, parts };
}
