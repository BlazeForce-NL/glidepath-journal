import { labResults, careOverview } from "../care.ts";
import { SLOT_MS } from "./compute.ts";
import { DAY_MIN_COVERAGE, GMI_MIN_DAYS, TIR_TARGET, type Ctx } from "./dashboard.ts";
import { loadResolvedReadings } from "./events.ts";
import { addDays, dateRange, daysBetween, localStartUtc, toLocal } from "./time.ts";

/** General HbA1c limit for most adults with type 1 (7.0%). Only a reference until the owner enters an agreed target. */
export const GENERAL_GMI_LIMIT = 53;
/** Safety checks use the consensus limits, whatever the personal colours are (Battelino 2019). */
const LOW = 3.9, VERY_LOW = 3.0, HIGH = 10, MAX_LOW = 0.04, MAX_VERY_LOW = 0.01;
const TREND_DAYS = 90;

/** GMI from mean glucose in mmol/L (Bergenstal 2018). */
export const gmiOf = (mean: number) => ({ mmolMol: 12.71 + 4.70587 * mean, percent: 3.31 + 0.02392 * mean * 18.016 });

interface Sum { n: number; sum: number; low: number; veryLow: number; inRange: number; slots: number; possible: number }
const EMPTY: Sum = { n: 0, sum: 0, low: 0, veryLow: 0, inRange: 0, slots: 0, possible: 0 };

export interface GmiPoint { mmolMol: number; percent: number; mean: number; coverage: number; tir: number; below: number; veryLow: number; gmiOk: boolean; tirOk: boolean; lowOk: boolean }
export type GmiState = "all" | "lows" | "swings" | "above" | "wait";

/**
 * GMI for [start, end), its course and what goes with it. A lower GMI is never good news by itself: "all" needs
 * time in range and time below range to be in order as well, over the same days (docs/gmi.md).
 */
export function gmiStory(ctx: Ctx, start: string, end: string, now = Date.now()) {
  const { db, tz } = ctx, today = toLocal(now, tz).date, closed = end > today ? today : end;
  const first = [start, addDays(closed, -TREND_DAYS - GMI_MIN_DAYS)].sort()[0]!, dates = dateRange(first, end > closed ? addDays(closed, 1) : closed);
  const until = Math.min(localStartUtc(end, tz), now + 1);
  const readings = dates.length ? loadResolvedReadings(db, localStartUtc(first, tz), until).readings : [];
  const days = new Map<string, Sum>();
  let i = 0;
  for (const date of dates) {
    const from = localStartUtc(date, tz), to = Math.min(localStartUtc(addDays(date, 1), tz), until), s = { ...EMPTY }, slots = new Set<number>();
    while (i < readings.length && readings[i]!.t < from) i++;
    for (; i < readings.length && readings[i]!.t < to; i++) {
      const { t, v } = readings[i]!;
      s.n++; s.sum += v;
      if (v < LOW) s.low++;
      if (v < VERY_LOW) s.veryLow++;
      if (v >= LOW && v <= HIGH) s.inRange++;
      slots.add(Math.floor(t / SLOT_MS));
    }
    s.slots = slots.size;
    s.possible = Math.max(0, Math.round((to - from) / SLOT_MS));
    days.set(date, s);
  }

  const own = careOverview(db, tz, now).labs.find((x) => x.test === "hba1c")!.target;
  const target = { value: own?.value ?? GENERAL_GMI_LIMIT, own: own !== null };
  /** One window, or null without enough days or measurements. */
  const over = (from: string, to: string): GmiPoint | null => {
    const s = { ...EMPTY };
    for (const date of dateRange(from, to)) for (const k of Object.keys(s) as (keyof Sum)[]) s[k] += days.get(date)?.[k] ?? 0;
    if (!s.n || s.possible < (GMI_MIN_DAYS * 24 - 1) * 4 || s.slots / s.possible < DAY_MIN_COVERAGE) return null;
    const mean = s.sum / s.n, tir = s.inRange / s.n, below = s.low / s.n, veryLow = s.veryLow / s.n, gmi = gmiOf(mean);
    // Judged as shown: 53 is on a target of 53.
    return { ...gmi, mean, coverage: s.slots / s.possible, tir, below, veryLow, gmiOk: Math.round(gmi.mmolMol) <= target.value, tirOk: tir > TIR_TARGET, lowOk: below < MAX_LOW && veryLow < MAX_VERY_LOW };
  };

  // The chosen period, or else the longest of 28 and 14 finished days at its end that has enough data.
  const length = daysBetween(start, end);
  const windows = [{ from: start, to: end, whole: true }, ...[28, GMI_MIN_DAYS].filter((n) => n <= Math.max(GMI_MIN_DAYS, length)).map((n) => ({ from: addDays(closed, -n), to: closed, whole: false }))];
  let current: (GmiPoint & { from: string; to: string; days: number; whole: boolean }) | null = null;
  for (const w of windows) {
    const p = over(w.from, w.to);
    if (p) { current = { ...p, from: w.from, to: addDays(w.to, -1), days: daysBetween(w.from, w.to), whole: w.whole }; break; }
  }

  // Course: every day the 14 finished days up to and including that day.
  const trend = dateRange(addDays(closed, -TREND_DAYS), closed).flatMap((date) => {
    const p = over(addDays(date, 1 - GMI_MIN_DAYS), addDays(date, 1));
    return p ? [{ date, mmolMol: p.mmolMol, percent: p.percent, ok: p.gmiOk && p.tirOk && p.lowOk }] : [];
  });
  const lastPoint = trend.at(-1) ?? null;
  // Compared with four weeks back, or the oldest point there is: windows closer than a week are mostly the same days.
  const base = lastPoint && (trend.findLast((p) => p.date <= addDays(lastPoint.date, -28)) ?? trend[0]!);
  const change = lastPoint && base && daysBetween(base.date, lastPoint.date) >= 7 ? { since: base.date, mmolMol: lastPoint.mmolMol - base.mmolMol } : null;
  let streak = 0;
  for (let k = trend.length - 1; k >= 0 && trend[k]!.ok && (k === trend.length - 1 || addDays(trend[k]!.date, 1) === trend[k + 1]!.date); k--) streak++;

  const lab = labResults(db).filter((x) => x.test === "hba1c").at(-1) ?? null;
  const state: GmiState = !current ? "wait" : !current.lowOk ? "lows" : !current.gmiOk ? "above" : !current.tirOk ? "swings" : "all";
  const recent = dateRange(addDays(closed, -GMI_MIN_DAYS), closed).filter((d) => { const s = days.get(d); return s && s.possible > 0 && s.slots / s.possible >= DAY_MIN_COVERAGE; }).length;
  return { current, state, target, trend, change, streak, lab: lab && { date: lab.date, value: lab.value }, measured: { days: recent, need: GMI_MIN_DAYS } };
}
