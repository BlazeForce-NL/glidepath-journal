import type { Ctx } from "./dashboard.ts";
import { buildDayOverview, insulinUseLookup } from "./dashboard.ts";
import { loadEvents, loadReadings, type RawEvent, type Reading } from "./events.ts";
import { MIN, percentile, sensorWindow, windowValues, type DayRow } from "./compute.ts";
import { addDays, localStartUtc, toLocal } from "./time.ts";
import { listWorkouts, sleepNights, type WorkoutRow } from "../wellness.ts";
import { fmtFixed, fmtGlucose, fmtGlucoseDelta, fmtNum, glucoseUnitLabel, tr, type Fmt, type MessageKey, type Params } from "../i18n.ts";
import { isWatch } from "../wearables/providers.ts";

/**
 * "Sport & glucose": what a training session does to sensor glucose, per session and as patterns over
 * time. Descriptive only (hard rule from the user): no insulin, correction or carbs advice and no prediction.
 * Every group statement carries its n, a spread and a confidence label that is honest about small numbers.
 *
 * Design choices (see docs/sport-glucose.md):
 * - Workouts that follow each other within 30 minutes (a run straight into CrossFit) are one session:
 *   glucose cannot tell them apart, and counting them twice would double the evidence.
 * - The curve runs from 60 min before to 240 min after the start, on a 15-minute grid. A point is the
 *   nearest stored sensor value within 8 minutes; gaps stay empty, nothing is interpolated.
 * - Sensor lag (interstitial glucose trails blood glucose, more during exercise) is not corrected: the
 *   lowest point is searched until 4 hours after the end, so a late drop is still found.
 * - Food and insulin use independent windows. An interval\n *   without any log is unknown, never zero.
 */

export const CURVE_FROM_MIN = -60;
export const CURVE_TO_MIN = 240;
export const CURVE_STEP_MIN = 15;
/** Two workouts this close are one session. */
export const SESSION_GAP_MIN = 30;
/** Search window for the lowest point after the end. */
const AFTER_END_MIN = 240;
/** A nearest reading further away than this is no value for a grid point. */
const NEAREST_MS = 8 * MIN;
/** Context window before the start for carbs and bolus. */
const BEFORE_H = 3;
/** Below this drop there is no "recovery" to time. */
const MIN_DROP_FOR_RECOVERY = 1.0;
/** Minimum observations per group for a confidence label above "insufficient". */
export const MIN_GROUP = 3;
/** From this many per group a clear difference counts as a pattern when its interval also excludes zero. */
export const PATTERN_GROUP = 6;

export type Intensity = "low" | "moderate" | "high";
export type DayPartSport = "morning" | "afternoon" | "evening";
export type Quality = "complete" | "partial" | "insufficient";
export type Confidence = "insufficient" | "indication" | "pattern";

export interface SessionGlucose {
  /** Mean 20 min before to 5 min after the start (same as Sport & herstel). */
  start: number | null;
  /** Change per 15 minutes over the 30 minutes before the start (descriptive trend, not a prediction). */
  trendBefore: number | null;
  /** Mean 10 min before to 5 min after the end. */
  end: number | null;
  /** Lowest value from the start until 4 h after the end, and when (minutes after the start). */
  nadir: number | null;
  nadirMin: number | null;
  /** nadir minus start (negative = drop). */
  drop: number | null;
  /** Minutes from the lowest point until the first value at or above the start value again; null if not within the window. */
  recoverMin: number | null;
  recovered: boolean | null;
  /**
   * Steepest fall over 30 minutes between the start and 2 h after the end, in mmol/L per hour (positive =
   * falling). Descriptive: how fast the sensor value went down, not a forecast.
   */
  fastestFall: number | null;
  /** Highest value from the end until 4 h after the end. */
  peakAfter: number | null;
  /** Readings below the low limit from the start until 4 h after the end. */
  lowReadings: number;
  /** Lowest value 00:00-06:00 in the night after the session, and whether it was below the low limit. */
  nightLowest: number | null;
  nightDate: string;
  /** Share of the curve grid points with a value. */
  coverage: number;
  maxGapMin: number;
  quality: Quality;
  duringQuality:string;
  duringN:number;
  duringCoverage:number;
}

export interface IntakeWindow {
  grams: number | null;
  missing: number;
  estimated: number;
  partial: boolean;
}

export interface SessionContext {
  intake: { before: IntakeWindow; during: IntakeWindow; after: IntakeWindow };
  /** True only for quantified, confirmed food entries in the actual pre-workout window. */
  known: boolean;
  carbsBefore: number | null;
  /** Some carbs before were estimates or lower bounds. */
  carbsBeforePartial: boolean;
  bolusBefore: number | null;
  carbsDuring: number | null;
  carbsAfter: number | null;
  /** Minutes since the last logged meal before the start (within 6 h), null when none. */
  lastMealMin: number | null;
}

export interface SgSession {
  inComparison: boolean;
  classificationReview:boolean;
  id: number;
  workoutIds: number[];
  label: string;
  /** Stable group key: the sport names of the parts, in order. */
  sportKey: string;
  startUtc: number;
  endUtc: number;
  localDate: string;
  localMinute: number;
  durationMin: number;
  kcal: number | null;
  pte: number | null;
  peakEpoc: number | null;
  avgHr: number | null;
  maxHr: number | null;
  /** Seconds per heart-rate zone 1-5 summed over the parts, when Suunto sent zones. */
  zones: number[] | null;
  /** Share of time in zone 4 and 5. */
  hardShare: number | null;
  intensity: Intensity | null;
  dayPart: DayPartSport;
  glucose: SessionGlucose;
  /** Glucose minus the start value at CURVE_FROM_MIN..CURVE_TO_MIN (step 15) from the start ... */
  curve: (number | null)[];
  /** ... and the same offsets counted from the end of the session (still minus the start value). */
  curveEnd: (number | null)[];
  context: SessionContext;
  nextDay: { date: string; inRange: number | null; mean: number | null; fasting: number | null; training: boolean | null };
}

export interface Group {
  key: string;
  label: string;
  n: number;
  median: number | null;
  p25: number | null;
  p75: number | null;
}

export interface Pattern {
  id: string;
  /** What is compared: change at the lowest point, night lowest, next-day TIR, or a correlation. */
  metric: "drop" | "nightLowest" | "nextDayTir" | "nadirMin" | "correlation";
  groups: Group[];
  /** Difference of medians (second group minus first) with a 90% bootstrap interval; two groups only. */
  diff: { value: number; low: number; high: number } | null;
  /** Spearman rank correlation with an approximate 90% interval (correlations only). */
  rho: { value: number; low: number; high: number; n: number } | null;
  confidence: Confidence;
  /** Observations still needed before this can become a "pattern" (smallest group to PATTERN_GROUP). */
  needed: number;
  text: string;
  detail: string;
}

export interface CatalogItem {
  id: string;
  have: number;
  need: number;
  status: "available" | "building" | "needsLogging" | "needsData";
  text: string;
}

export interface CurveSet {
  key: string;
  label: string;
  n: number;
  median: (number | null)[];
  p25: (number | null)[];
  p75: (number | null)[];
  count: number[];
}

export interface SportGlucose {
  from: string;
  to: string;
  offsets: number[];
  sessions: SgSession[];
  dataQuality: {
    workouts: number;
    sessions: number;
    withGlucose: number;
    complete: number;
    withHrZones: number;
    withContext: number;
    firstGlucoseDate: string | null;
  };
  patterns: Pattern[];
  curves: { all: CurveSet | null; bySport: CurveSet[]; byIntensity: CurveSet[] };
  /** The same groups with the curves aligned on the end of the session. */
  curvesEnd: { all: CurveSet | null; bySport: CurveSet[]; byIntensity: CurveSet[] };
  catalog: CatalogItem[];
  low: number;
  high: number;
}

const OFFSETS: number[] = [];
for (let m = CURVE_FROM_MIN; m <= CURVE_TO_MIN; m += CURVE_STEP_MIN) OFFSETS.push(m);

const avg = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);
const r2 = (v: number | null): number | null => (v === null ? null : Math.round(v * 100) / 100);
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);

/** Nearest reading within NEAREST_MS of t (readings sorted by time). */
export function nearestValue(rs: Reading[], t: number): number | null {
  let lo = 0, hi = rs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rs[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  let best: Reading | null = null;
  for (const i of [lo - 1, lo]) {
    const r = rs[i];
    if (r && Math.abs(r.t - t) <= NEAREST_MS && (!best || Math.abs(r.t - t) < Math.abs(best.t - t))) best = r;
  }
  return best ? best.v : null;
}

/** Workouts that follow each other within SESSION_GAP_MIN become one session (input newest or oldest first). */
export function groupSessions(workouts: WorkoutRow[]): WorkoutRow[][] {
  const sorted = [...workouts].sort((a, b) => a.startUtc - b.startUtc);
  const out: WorkoutRow[][] = [];
  for (const w of sorted) {
    const last = out.at(-1);
    const lastEnd = last ? Math.max(...last.map((x) => x.endUtc)) : -Infinity;
    if (last && w.startUtc - lastEnd <= SESSION_GAP_MIN * MIN) last.push(w);
    else out.push([w]);
  }
  return out;
}

interface Zone { zone?: unknown; time_s?: unknown }
export function reviewSport(sport:string|null,speed:number|null,zones:number[]|null){
  const seconds=zones?.reduce((a,b)=>a+b,0)??0
  return /running|hardlopen/i.test(sport??"") && speed!=null && speed<=6 && seconds>0 && zones![0]!/seconds>=0.9;
}
export function zonesOf(details: unknown): number[] | null {
  const hz = (details as { intensity?: { heart_rate_zones?: Zone[] } } | null)?.intensity?.heart_rate_zones;
  if (!Array.isArray(hz) || hz.length === 0) return null;
  const out = [0, 0, 0, 0, 0];
  for (const z of hz) {
    const i = Number(z.zone) - 1;
    const s = Number(z.time_s);
    if (i >= 0 && i < 5 && Number.isFinite(s) && s >= 0) out[i]! += s;
  }
  return sum(out) > 0 ? out : null;
}

/**
 * Intensity class from Suunto's peak training effect (aerobic TE 0-5), else from the share of time in
 * heart-rate zones 4-5. Thresholds follow Suunto's own TE wording: below 2 "minor/maintaining", 2-3
 * "maintaining/improving", from 3 "improving" and up.
 */
export function intensityOf(pte: number | null, hardShare: number | null): Intensity | null {
  if (pte !== null) return pte < 2 ? "low" : pte < 3 ? "moderate" : "high";
  if (hardShare !== null) return hardShare < 0.1 ? "low" : hardShare < 0.3 ? "moderate" : "high";
  return null;
}

export const dayPartOf = (minute: number): DayPartSport => (minute < 12 * 60 ? "morning" : minute < 17 * 60 ? "afternoon" : "evening");

/** A quarter-hourly sensor gives a half-hour run two or three readings, purely by where the grid falls.
 * No interior or edge gap above this means no reading was missed, so the share of slots says nothing extra. */
const GRID_GAP_MIN = 20;

export function sessionGlucose(rs: Reading[], startUtc: number, endUtc: number, low: number, night: { date: string; lowest: number | null }): { glucose: SessionGlucose; curve: (number | null)[]; curveEnd: (number | null)[] } {
  const start = avg(windowValues(rs, startUtc - 20 * MIN, startUtc + 5 * MIN));
  const end = avg(windowValues(rs, endUtc - 10 * MIN, endUtc + 5 * MIN));
  const before = nearestValue(rs, startUtc - 30 * MIN);
  const atStart = nearestValue(rs, startUtc);
  const trendBefore = before !== null && atStart !== null ? (atStart - before) / 2 : null;
  const searchEnd = endUtc + AFTER_END_MIN * MIN;
  const inWin = rs.filter((r) => r.t >= startUtc && r.t <= searchEnd);
  let nadirR: Reading | null = null;
  for (const r of inWin) if (!nadirR || r.v < nadirR.v) nadirR = r;
  const after = rs.filter((r) => r.t >= endUtc && r.t <= searchEnd);
  let recoverMin: number | null = null;
  let recovered: boolean | null = null;
  if (start !== null && nadirR && start - nadirR.v >= MIN_DROP_FOR_RECOVERY) {
    const back = inWin.find((r) => r.t > nadirR!.t && r.v >= start);
    recovered = !!back;
    recoverMin = back ? Math.round((back.t - nadirR.t) / MIN) : null;
  }
  const curve = OFFSETS.map((m) => {
    const v = nearestValue(rs, startUtc + m * MIN);
    return v === null || start === null ? null : r1(v - start);
  });
  let fastestFall: number | null = null;
  for (let t = startUtc; t + 30 * MIN <= endUtc + 120 * MIN; t += 15 * MIN) {
    const a = nearestValue(rs, t), b = nearestValue(rs, t + 30 * MIN);
    if (a !== null && b !== null && (fastestFall === null || (a - b) * 2 > fastestFall)) fastestFall = (a - b) * 2;
  }
  if (fastestFall !== null && fastestFall < 0) fastestFall = 0;
  const curveEnd = OFFSETS.map((m) => {
    const v = nearestValue(rs, endUtc + m * MIN);
    return v === null || start === null ? null : r1(v - start);
  });
  const window = sensorWindow(rs, startUtc + CURVE_FROM_MIN * MIN, searchEnd);
  const coverage = window.fraction;
  const during = windowValues(rs, startUtc, endUtc-1);
  const inside = sensorWindow(rs,startUtc,endUtc);
  const needInside = endUtc - startUtc > 20 * MIN;
  const quality: Quality =
    start === null || inWin.length === 0 || (needInside && during.length === 0) ? "insufficient" : window.adequate && end !== null ? "complete" : "partial";
  return {
    glucose: {
      start: r1(start),
      trendBefore: r1(trendBefore),
      end: r1(end),
      nadir: nadirR ? r1(nadirR.v) : null,
      nadirMin: nadirR ? Math.round((nadirR.t - startUtc) / MIN) : null,
      drop: nadirR && start !== null ? r1(nadirR.v - start) : null,
      recoverMin,
      recovered,
      fastestFall: r1(fastestFall),
      peakAfter: after.length ? r1(Math.max(...after.map((r) => r.v))) : null,
      lowReadings: inWin.filter((r) => r.v < low).length,
      nightLowest: night.lowest,
      nightDate: night.date,
      coverage: Math.round(coverage * 100) / 100,
      maxGapMin: window.maxGapMin,
      duringCoverage:inside.fraction,duringN:during.length,
      duringQuality:during.length<2?"too_few_readings":inside.adequate||inside.maxGapMin<=GRID_GAP_MIN?"sufficient":"incomplete",
      quality,
    },
    curve,
    curveEnd,
  };
}

export function sessionContext(events: RawEvent[], startUtc: number, endUtc: number): SessionContext {
  const from = startUtc - BEFORE_H * 3_600_000;
  const intake = (a: number, b: number): IntakeWindow => {
    const rows = events.filter(e => e.t >= a && e.t < b && !isWatch(e.source) && (e.kind === "meal" || e.carbs != null));
    const withValue = rows.filter(e => e.carbs != null && !e.unverified && e.carbsQuality !== "suggested");
    const missing = rows.length - withValue.length + withValue.filter(e => e.carbsQuality === "lower_bound").length;
    const estimated = withValue.filter(e => e.carbsQuality === "estimated").length;
    return { grams: withValue.length ? r1(sum(withValue.map(e => e.carbs!))) : null, missing, estimated, partial: missing + estimated > 0 };
  };
  const before = intake(from, startUtc);
  const during = intake(startUtc, endUtc);
  const after = intake(endUtc, endUtc + 2 * 3_600_000);
  const pre = events.filter(e => e.t >= from && e.t < startUtc);
  const bolus = pre.filter(e => e.bolus != null);
  const uncertain = pre.some(e => e.possibleDuplicateOf?.length || e.basalPending || e.unverified || e.otherInsulin != null || (e.kind === "insulin" && e.bolus == null && e.basal == null));
  const lastMeal = events
    .filter((e) => e.kind === "meal" && e.t < startUtc && e.t >= startUtc - 6 * 3_600_000)
    .reduce<number | null>((a, e) => (a === null || e.t > a ? e.t : a), null);
  return {
    intake: { before, during, after },
    // An estimated amount is usable for a coarse "below or above 20 g" split. A missing amount is not.
    known: before.grams !== null && before.missing === 0,
    carbsBefore: before.grams, carbsBeforePartial: before.partial,
    bolusBefore: bolus.length && !uncertain ? r1(sum(bolus.map(e => e.bolus!))) : null,
    carbsDuring: during.grams, carbsAfter: after.grams,
    lastMealMin: lastMeal === null ? null : Math.round((startUtc - lastMeal) / MIN),
  };
}

function quantiles(xs: number[]): { median: number | null; p25: number | null; p75: number | null } {
  const s = [...xs].sort((a, b) => a - b);
  return { median: r1(percentile(s, 0.5)), p25: r1(percentile(s, 0.25)), p75: r1(percentile(s, 0.75)) };
}

/** Deterministic PRNG so the same data always gives the same interval (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (xs: number[]): number => percentile([...xs].sort((a, b) => a - b), 0.5)!;

/** Difference of medians (b - a) with a percentile bootstrap interval: 90%, or narrower tails when asked. */
export function bootstrapDiff(a: number[], b: number[], reps = 2000, seed = 42, tail = 0.05): { value: number; low: number; high: number } {
  const rand = rng(seed);
  const pick = (xs: number[]) => Array.from({ length: xs.length }, () => xs[Math.floor(rand() * xs.length)]!);
  const diffs: number[] = [];
  for (let i = 0; i < reps; i++) diffs.push(median(pick(b)) - median(pick(a)));
  diffs.sort((x, y) => x - y);
  return { value: r1(median(b) - median(a))!, low: r1(percentile(diffs, tail))!, high: r1(percentile(diffs, 1 - tail))! };
}

function ranks(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((p, q) => p[0] - q[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    for (let k = i; k <= j; k++) out[idx[k]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation with an approximate 90% interval (Fisher z, SE 1.06/sqrt(n-3)). */
export function spearman(xs: number[], ys: number[]): { value: number; low: number; high: number; n: number } | null {
  const n = xs.length;
  if (n < 4) return null;
  const rx = ranks(xs), ry = ranks(ys);
  const mx = avg(rx)!, my = avg(ry)!;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  if (dx === 0 || dy === 0) return null;
  const rho = Math.max(-0.999, Math.min(0.999, num / Math.sqrt(dx * dy)));
  const z = Math.atanh(rho);
  const se = 1.06 / Math.sqrt(Math.max(1, n - 3));
  return { value: r2(rho)!, low: r2(Math.tanh(z - 1.645 * se))!, high: r2(Math.tanh(z + 1.645 * se))!, n };
}

/** Confidence of a two-group comparison: group sizes and whether the interval excludes zero. */
export function compareConfidence(na: number, nb: number, diff: { low: number; high: number } | null): Confidence {
  const m = Math.min(na, nb);
  if (m < MIN_GROUP || !diff) return "insufficient";
  const clear = diff.low > 0 || diff.high < 0;
  if (!clear) return "indication";
  return m >= PATTERN_GROUP ? "pattern" : "indication";
}

/** Confidence of a single-group description: only the number of observations. */
export function describeConfidence(n: number): Confidence {
  return n < MIN_GROUP ? "insufficient" : "indication";
}

function curveSet(key: string, label: string, sessions: SgSession[], pickCurve: (s: SgSession) => (number | null)[] = (s) => s.curve): CurveSet | null {
  if (!sessions.length) return null;
  const med: (number | null)[] = [], p25: (number | null)[] = [], p75: (number | null)[] = [], count: number[] = [];
  OFFSETS.forEach((_, i) => {
    const vs = sessions.map((s) => pickCurve(s)[i]).filter((v): v is number => v !== null && v !== undefined);
    const q = quantiles(vs);
    med.push(vs.length >= 2 ? q.median : vs.length === 1 ? vs[0]! : null);
    p25.push(vs.length >= 3 ? q.p25 : null);
    p75.push(vs.length >= 3 ? q.p75 : null);
    count.push(vs.length);
  });
  return { key, label, n: sessions.length, median: med, p25, p75, count };
}

export function buildSportGlucose(ctx: Ctx, from: string, to: string): SportGlucose {
  const lang = ctx.settings.language;
  const fmt: Fmt = { lang, unit: ctx.settings.glucoseUnit };
  const low = ctx.settings.low;
  const fromUtc = localStartUtc(from, ctx.tz);
  const toUtc = localStartUtc(to, ctx.tz);
  // Group first. The same chain must survive either side of a date filter,
  // including chains longer than a fixed neighbour margin. Only load details
  // and samples for groups that intersect the requested interval.
  const history = listWorkouts(ctx.db, -8640000000000000, 8640000000000000, lang);
  const groups = groupSessions(history).filter(parts => parts.some(w => w.startUtc < toUtc && w.endUtc > fromUtc));
  const workouts = groups.flat();
  const firstUtc = Math.min(fromUtc, ...workouts.map(w => w.startUtc));
  const lastUtc = Math.max(toUtc, ...workouts.map(w => w.endUtc));
  const afterDate = addDays(toLocal(lastUtc, ctx.tz).date, 2);
  const marginBefore = 7 * 3_600_000;
  const marginAfter = 36 * 3_600_000;
  const rs = loadReadings(ctx.db, firstUtc - marginBefore, lastUtc + marginAfter);
  const events = loadEvents(ctx.db, ctx.tz, firstUtc - marginBefore, lastUtc + marginAfter, {
    includeLibre: ctx.settings.includeLibreCarbsInsulin, lunchWalkMinutes: ctx.settings.lunchWalkMinutes, insulinUse: insulinUseLookup(ctx.db), lang,
  }).filter(e => ctx.settings.includeLibreCarbsInsulin || e.source !== "libre" || e.logEntryId != null);
  const dayRows = new Map<string, DayRow>(buildDayOverview(ctx, addDays(from, -1), afterDate).map((d) => [d.date, d]));
  const detailRows = workouts.length
    ? (ctx.db.prepare(`SELECT id, details_json AS d FROM activity WHERE start_utc >= ? AND start_utc < ?`).all(firstUtc, lastUtc) as { id: number; d: string }[])
    : [];
  const zonesById = new Map<number, number[] | null>();
  for (const r of detailRows) {
    try { zonesById.set(r.id, zonesOf(JSON.parse(r.d))); } catch { zonesById.set(r.id, null); }
  }
  // Days with a training, also just outside the period, to tell "next day was a training day too".
  const trainDays = new Set<string>();
  for (const w of history) {
    if (w.endUtc <= fromUtc || w.startUtc >= lastUtc + 2 * 86_400_000) continue;
    const final = toLocal(w.endUtc - 1, ctx.tz).date;
    for (let d = toLocal(w.startUtc, ctx.tz).date; d <= final; d = addDays(d, 1)) trainDays.add(d);
  }
  const syncedDays = new Set(
    (ctx.db.prepare("SELECT date FROM daily_wellness WHERE date >= ? AND date < ?").all(from, addDays(to, 2)) as { date: string }[]).map((r) => r.date),
  );

  // Other activity (including a standalone Libre walk) is not a sedentary control.
  for (const [date, row] of dayRows) if (row.otherActivity) syncedDays.delete(date);
  const sessions: SgSession[] = groups.map((parts) => {
    const first = parts[0]!;
    const startUtc = first.startUtc;
    const endUtc = Math.max(...parts.map((p) => p.endUtc));
    const loc = toLocal(startUtc, ctx.tz);
    const durationMin = r1(sum(parts.map((p) => p.durationMin)))!;
    const zoneParts = parts.map((p) => zonesById.get(p.id) ?? null);
    const zones = zoneParts.every((z) => z !== null) ? [0, 1, 2, 3, 4].map((i) => sum(zoneParts.map((z) => z![i]!))) : null;
    const hardShare = zones ? r2((zones[3]! + zones[4]!) / sum(zones)) : null;
    const pte = parts.some((p) => p.pte !== null) ? Math.max(...parts.map((p) => p.pte ?? 0)) : null;
    const epoc = parts.some((p) => p.peakEpoc !== null) ? Math.max(...parts.map((p) => p.peakEpoc ?? 0)) : null;
    const hrParts = parts.filter((p) => p.avgHr !== null);
    const avgHr = hrParts.length ? Math.round(sum(hrParts.map((p) => p.avgHr! * p.durationMin)) / sum(hrParts.map((p) => p.durationMin))) : null;
    const maxHr = parts.some((p) => p.maxHr !== null) ? Math.max(...parts.map((p) => p.maxHr ?? 0)) : null;
    const kcal = parts.some((p) => p.energyKcal !== null) ? Math.round(sum(parts.map((p) => p.energyKcal ?? 0))) : null;
    // The night after: 00:00-06:00 of the next date (a session before 06:00 belongs to that same night's morning, so next date too).
    const nightDate = addDays(toLocal(endUtc, ctx.tz).date, 1);
    const { glucose, curve, curveEnd } = sessionGlucose(rs, startUtc, endUtc, low, { date: nightDate, lowest: dayRows.get(nightDate)?.nightAdequate ? dayRows.get(nightDate)!.nightLowest : null });
    const nextDate = nightDate;
    const next = dayRows.get(nextDate);
    const fullNext = next && next.dayAdequate;
    return {
      id: first.id,
      inComparison: false,
      classificationReview:parts.some((w,i)=>reviewSport(w.sport,w.avgSpeedKmh,zoneParts[i]??null)),
      workoutIds: parts.map((p) => p.id),
      label: parts.map((p) => p.label).join(" + "),
      sportKey: parts.map((p) => (p.sport ?? p.label).toLowerCase()).join("+"),
      startUtc,
      endUtc,
      localDate: loc.date,
      localMinute: loc.minute,
      durationMin,
      kcal,
      pte,
      peakEpoc: epoc,
      avgHr,
      maxHr,
      zones,
      hardShare,
      intensity: intensityOf(pte, hardShare),
      dayPart: dayPartOf(loc.minute),
      glucose,
      curve,
      curveEnd,
      context: sessionContext(events, startUtc, endUtc),
      nextDay: {
        date: nextDate,
        inRange: fullNext ? r2(next.sensor.inRange) : null,
        mean: fullNext ? r1(next.sensor.mean) : null,
        fasting: next?.fasting ?? null,
        training: trainDays.has(nextDate) ? true : syncedDays.has(nextDate) ? false : null,
      },
    };
  }).sort((a, b) => b.startUtc - a.startUtc);

  // One observation per local start date. Earliest eligible session wins,
  // independent of magnitude. All sessions remain available in the table.
  const complete = sessions.filter(s => !s.classificationReview && s.glucose.duringQuality==="sufficient" && s.glucose.quality === "complete" && s.glucose.drop !== null);
  const usable = [...new Map(complete.map(s => [s.localDate, s])).values()];
  const used = new Set(usable);
  for (const s of sessions) s.inComparison = used.has(s);
  // First sensor value inside the period (older history outside it says nothing about these sessions).
  const firstGlucose = ctx.db
    .prepare("SELECT MIN(measured_at_utc) AS t FROM glucose_reading WHERE series IN ('historic','llu') AND measured_at_utc >= ? AND measured_at_utc < ?")
    .get(fromUtc, toUtc) as { t: number | null };

  const labelFor = (key: string) => sessions.find((s) => s.sportKey === key)?.label ?? key;
  const bySportKeys = [...new Set(usable.map((s) => s.sportKey))];
  const groupCurves = (pick: (s: SgSession) => (number | null)[]) => ({
    all: curveSet("all", tr(lang, "sg.group.all"), usable, pick),
    // A "group" of one session is that session, not a pattern: groups start at two.
    bySport: bySportKeys.map((k) => curveSet(k, labelFor(k), usable.filter((s) => s.sportKey === k), pick)!).filter((c) => c.n >= 2).sort((a, b) => b.n - a.n),
    byIntensity: (["low", "moderate", "high"] as Intensity[])
      .map((k) => curveSet(k, tr(lang, `sg.intensity.${k}`), usable.filter((s) => s.intensity === k), pick))
      .filter((c): c is CurveSet => c !== null && c.n >= 2),
  });
  const curves = groupCurves((s) => s.curve);
  const curvesEnd = groupCurves((s) => s.curveEnd);

  const sleep = sleepNights(ctx.db, from, to);
  const patterns = buildPatterns(sessions, usable, { fmt, low, dayRows, sleep, labelFor, from, to, trainDays, syncedDays });
  const catalog = buildCatalog(sessions, usable, patterns, fmt);

  return {
    from,
    to,
    offsets: OFFSETS,
    sessions,
    dataQuality: {
      workouts: workouts.length,
      sessions: sessions.length,
      withGlucose: usable.length,
      complete: sessions.filter((s) => s.glucose.quality === "complete").length,
      withHrZones: sessions.filter((s) => s.zones !== null).length,
      withContext: usable.filter((s) => s.context.known).length,
      firstGlucoseDate: firstGlucose.t === null ? null : toLocal(firstGlucose.t, ctx.tz).date,
    },
    patterns,
    curves,
    curvesEnd,
    catalog,
    low,
    high: ctx.settings.high,
  };
}

interface PatternEnv {
  fmt: Fmt;
  low: number;
  dayRows: Map<string, DayRow>;
  sleep: ReturnType<typeof sleepNights>;
  labelFor: (key: string) => string;
  from: string;
  to: string;
  trainDays: Set<string>;
  syncedDays: Set<string>;
}

function buildPatterns(all: SgSession[], usable: SgSession[], env: PatternEnv): Pattern[] {
  const { fmt } = env;
  const t = (key: MessageKey, p?: Params) => tr(fmt.lang, key, p);
  const unit = glucoseUnitLabel(fmt.unit);
  const gd = (v: number) => fmtGlucoseDelta(v, fmt.unit, fmt.lang, true);
  const g = (v: number) => fmtGlucose(v, fmt.unit, fmt.lang);
  const out: Pattern[] = [];
  const grp = (key: string, label: string, xs: number[]): Group => ({ key, label, n: xs.length, ...quantiles(xs) });
  const needed = (groups: Group[]) => Math.max(0, ...groups.map((x) => PATTERN_GROUP - x.n));

  // 1. Overall: drop to the lowest point.
  if (usable.length) {
    const drops = usable.map((s) => s.glucose.drop!);
    const g0 = grp("all", t("sg.group.all"), drops);
    const nadirs = quantiles(usable.map((s) => s.glucose.nadirMin!));
    const lows = usable.filter((s) => s.glucose.lowReadings > 0).length;
    const c = describeConfidence(g0.n);
    out.push({
      id: "overall", metric: "drop", groups: [g0], diff: null, rho: null, confidence: c, needed: needed([g0]),
      text: t("sg.p.overall", { n: g0.n, median: gd(g0.median!), unit, p25: gd(g0.p25 ?? g0.median!), p75: gd(g0.p75 ?? g0.median!), at: fmtNum(nadirs.median!, fmt.lang, 0), lows }),
      detail: t("sg.d.overall"),
    });
  }

  // 2. Per sport (descriptive per group). Sports with a single session are counted, not described.
  const keys = [...new Set(usable.map((s) => s.sportKey))];
  if (keys.length) {
    const all = keys.map((k) => grp(k, env.labelFor(k), usable.filter((s) => s.sportKey === k).map((s) => s.glucose.drop!))).sort((a, b) => b.n - a.n);
    const groups = all.filter((x) => x.n >= 2);
    const single = all.length - groups.length;
    const c = groups.length > 1 ? describeConfidence(groups[1]!.n) : "insufficient";
    const parts = groups.map((x) => t("sg.p.groupPart", { label: x.label, median: x.median === null ? "–" : gd(x.median), n: x.n }));
    const tail = single ? t("sg.p.bySportSingle", { n: single }) : "";
    out.push({
      id: "bySport", metric: "drop", groups, diff: null, rho: null, confidence: c, needed: needed(all.slice(0, 2)),
      text: groups.length ? t("sg.p.bySport", { parts: parts.join("; "), unit }) + tail : t("sg.p.bySportTooFew", { n: all.length }),
      detail: t("sg.d.groups"),
    });
  }

  // Two-group comparisons on the drop.
  const compare = (id: string, aKey: string, aLabel: string, a: SgSession[], bKey: string, bLabel: string, b: SgSession[]) => {
    const av = a.map((s) => s.glucose.drop).filter((v): v is number => v !== null);
    const bv = b.map((s) => s.glucose.drop).filter((v): v is number => v !== null);
    const ga = grp(aKey, aLabel, av), gb = grp(bKey, bLabel, bv);
    const diff = av.length >= MIN_GROUP && bv.length >= MIN_GROUP ? bootstrapDiff(av, bv) : null;
    const c = compareConfidence(av.length, bv.length, diff);
    const what = t(`sg.cmp.${id}` as MessageKey);
    const text = !diff
      ? t("sg.p.tooFew", { what, a: aLabel, na: av.length, b: bLabel, nb: bv.length, min: MIN_GROUP })
      : t("sg.p.compare", {
          what, a: aLabel, na: av.length, ma: gd(ga.median!), b: bLabel, nb: bv.length, mb: gd(gb.median!),
          diff: gd(diff.value), lo: gd(diff.low), hi: gd(diff.high), unit,
        });
    out.push({ id, metric: "drop", groups: [ga, gb], diff, rho: null, confidence: c, needed: needed([ga, gb]), text, detail: t("sg.d.compare") + (["carbsBefore", "bolusBefore"].includes(id) ? " " + t("sg.missingContext", { n: usable.length - av.length - bv.length }) : "") });
  };

  compare("intensity", "low", t("sg.group.lowModerate"), usable.filter((s) => s.intensity === "low" || s.intensity === "moderate"),
    "high", t("sg.intensity.high"), usable.filter((s) => s.intensity === "high"));
  compare("duration", "short", t("sg.group.short"), usable.filter((s) => s.durationMin < 45), "long", t("sg.group.long"), usable.filter((s) => s.durationMin >= 45));
  compare("startValue", "lowStart", t("sg.group.startBelow", { v: g(8) }), usable.filter((s) => s.glucose.start! < 8),
    "highStart", t("sg.group.startAbove", { v: g(8) }), usable.filter((s) => s.glucose.start! >= 8));
  compare("dayPart", "day", t("sg.group.beforeEvening"), usable.filter((s) => s.dayPart !== "evening"), "evening", t("sg.dayPart.evening"), usable.filter((s) => s.dayPart === "evening"));
  const ctxKnown = usable.filter((s) => s.context.known);
  compare("carbsBefore", "noCarbs", t("sg.group.carbsBelow", { g: 20 }), ctxKnown.filter((s) => s.context.carbsBefore! < 20),
    "carbs", t("sg.group.carbsAbove", { g: 20 }), ctxKnown.filter((s) => s.context.carbsBefore! >= 20));
  compare("bolusBefore", "noBolus", t("sg.group.noBolus"), usable.filter((s) => s.context.bolusBefore === 0),
    "bolus", t("sg.group.bolus"), usable.filter((s) => s.context.bolusBefore !== null && s.context.bolusBefore > 0));

  // Night after a session versus nights after a synced day without training (00:00-06:00 lowest).
  const sessionNights = new Map<string, number>();
  for (const s of all) if (s.glucose.nightLowest !== null && s.glucose.nightDate > env.from && s.glucose.nightDate <= env.to) sessionNights.set(s.glucose.nightDate, s.glucose.nightLowest);
  const restNights: number[] = [];
  for (const [date, row] of env.dayRows) {
    const prev = addDays(date, -1);
    if (prev < env.from || prev >= env.to || row.nightLowest === null) continue;
    if (row.nightAdequate && !env.trainDays.has(prev) && env.syncedDays.has(prev) && !sessionNights.has(date)) restNights.push(row.nightLowest);
  }
  const trainNights = [...sessionNights.values()];
  {
    const ga = grp("rest", t("sg.group.nightRest"), restNights), gb = grp("after", t("sg.group.nightAfter"), trainNights);
    const diff = restNights.length >= MIN_GROUP && trainNights.length >= MIN_GROUP ? bootstrapDiff(restNights, trainNights) : null;
    const c = compareConfidence(restNights.length, trainNights.length, diff);
    const lowsAfter = trainNights.filter((v) => v < env.low).length;
    out.push({
      id: "nightAfter", metric: "nightLowest", groups: [ga, gb], diff, rho: null, confidence: c, needed: needed([ga, gb]),
      text: diff
        ? t("sg.p.night", { na: trainNights.length, ma: g(gb.median!), nb: restNights.length, mb: g(ga.median!), diff: gd(diff.value), lo: gd(diff.low), hi: gd(diff.high), unit, lows: lowsAfter, low: g(env.low) })
        : t("sg.p.tooFew", { what: t("sg.cmp.nightAfter"), a: ga.label, na: ga.n, b: gb.label, nb: gb.n, min: MIN_GROUP }),
      detail: t("sg.d.night"),
    });
  }

  // Next day: TIR after a session day versus after a synced rest day (full sensor days only).
  {
    const after: number[] = [], rest: number[] = [];
    for (const [date, row] of env.dayRows) {
      const prev = addDays(date, -1);
      if (prev < env.from || prev >= env.to || !row.dayAdequate || row.sensor.inRange === null) continue;
      if (env.trainDays.has(prev)) after.push(row.sensor.inRange);
      else if (env.syncedDays.has(prev)) rest.push(row.sensor.inRange);
    }
    const ga = grp("rest", t("sg.group.dayAfterRest"), rest), gb = grp("after", t("sg.group.dayAfterTraining"), after);
    const q2 = (xs: number[]) => { const so = [...xs].sort((a, b) => a - b); return { median: r2(percentile(so, 0.5)), p25: r2(percentile(so, 0.25)), p75: r2(percentile(so, 0.75)) }; };
    Object.assign(ga, q2(rest));
    Object.assign(gb, q2(after));
    const diff = rest.length >= MIN_GROUP && after.length >= MIN_GROUP ? bootstrapDiff(rest.map((v) => v * 100), after.map((v) => v * 100)) : null;
    const d = diff && { value: diff.value / 100, low: diff.low / 100, high: diff.high / 100 };
    const c = compareConfidence(rest.length, after.length, d);
    const pct = (v: number) => `${fmtNum(v * 100, fmt.lang, 0)}%`;
    const pp = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${fmtNum(Math.abs(v) * 100, fmt.lang, 0)}`;
    out.push({
      id: "nextDay", metric: "nextDayTir", groups: [ga, gb], diff: d, rho: null, confidence: c, needed: needed([ga, gb]),
      text: d
        ? t("sg.p.nextDay", { na: after.length, ma: pct(gb.median!), nb: rest.length, mb: pct(ga.median!), diff: pp(d.value), lo: pp(d.low), hi: pp(d.high) })
        : t("sg.p.tooFew", { what: t("sg.cmp.nextDay"), a: ga.label, na: ga.n, b: gb.label, nb: gb.n, min: MIN_GROUP }),
      detail: t("sg.d.nextDay"),
    });
  }

  // Sleep next to night glucose: correlations over all nights in the period.
  const fx = (v: number) => fmtFixed(v, fmt.lang, 2).replace("-", "−");
  const corr = (id: string, xs: number[], ys: number[], xLabel: string, yLabel: string) => {
    const r = spearman(xs, ys);
    const c: Confidence = !r ? "insufficient" : r.low > 0 || r.high < 0 ? (r.n >= 10 ? "pattern" : "indication") : "indication";
    out.push({
      id, metric: "correlation", groups: r ? [] : [{ key: "nights", label: xLabel, n: xs.length, median: null, p25: null, p75: null }], diff: null, rho: r, confidence: c, needed: Math.max(0, 10 - (r?.n ?? xs.length)),
      text: r
        ? t("sg.p.corr", { x: xLabel, y: yLabel, rho: fx(r.value), lo: fx(r.low), hi: fx(r.high), n: r.n, dir: t(r.value >= 0.1 ? "sg.dir.up" : r.value <= -0.1 ? "sg.dir.down" : "sg.dir.none") })
        : t("sg.p.corrTooFew", { x: xLabel, y: yLabel, n: xs.length }),
      detail: t("sg.d.corr"),
    });
  };
  const sx: number[] = [], sy: number[] = [], hx: number[] = [], hy: number[] = [];
  const newest = [...env.sleep.values()].filter((n) => n.periods && n.hrvAvg !== null && n.wakeDate >= env.from && n.wakeDate < env.to).sort((a, b) => (a.wakeDate < b.wakeDate ? 1 : -1))[0]?.provider;
  for (const [wake, night] of env.sleep) {
    if (!night.periods || wake < env.from || wake >= env.to) continue;
    const row = env.dayRows.get(wake);
    if (row?.nightAdequate && row.nightLowest != null) { sx.push(night.durationS / 3600); sy.push(row.nightLowest); }
    if (night.hrvAvg !== null && night.provider === newest && row?.dayAdequate && row.fasting != null) { hx.push(night.hrvAvg); hy.push(row.fasting); }
  }
  corr("sleepNight", sx, sy, t("sg.var.sleepHours"), t("sg.var.nightLowest"));
  corr("hrvFasting", hx, hy, t("sg.var.hrv"), t("sg.var.fasting"));
  return out;
}

function buildCatalog(all: SgSession[], usable: SgSession[], patterns: Pattern[], fmt: Fmt): CatalogItem[] {
  const t = (key: MessageKey, p?: Params) => tr(fmt.lang, key, p);
  const byId = new Map(patterns.map((p) => [p.id, p]));
  const minGroup = (id: string) => {
    const p = byId.get(id);
    if (!p) return 0;
    if (p.rho) return p.rho.n;
    return p.groups.length ? Math.min(...p.groups.map((g) => g.n)) : 0;
  };
  const item = (id: string, have: number, need: number, needsLogging = false, needsData = false): CatalogItem => ({
    id, have, need,
    status: needsData ? "needsData" : needsLogging ? "needsLogging" : have >= need ? "available" : "building",
    text: t(`sg.cat.${id}` as MessageKey),
  });
  const known = usable.filter((s) => s.context.known).length;
  return [
    item("curve", usable.length, MIN_GROUP),
    item("bySport", ([...new Set(usable.map((s) => s.sportKey))].map((k) => usable.filter((s) => s.sportKey === k).length).sort((a, b) => b - a)[1] ?? 0), PATTERN_GROUP),
    item("intensity", minGroup("intensity"), PATTERN_GROUP, false, usable.every((s) => s.intensity === null) && usable.length > 0),
    item("duration", minGroup("duration"), PATTERN_GROUP),
    item("startValue", minGroup("startValue"), PATTERN_GROUP),
    item("carbsBefore", minGroup("carbsBefore"), PATTERN_GROUP, known < MIN_GROUP),
    item("bolusBefore", minGroup("bolusBefore"), PATTERN_GROUP, usable.filter(s => s.context.bolusBefore != null).length < MIN_GROUP),
    item("nightAfter", minGroup("nightAfter"), PATTERN_GROUP),
    item("nextDay", minGroup("nextDay"), PATTERN_GROUP),
    item("sleep", minGroup("sleepNight"), 10, false, all.length > 0 && minGroup("sleepNight") === 0),
  ];
}
