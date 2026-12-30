import type { Settings } from "../settings.ts";
import { hhmmToMinutes } from "../settings.ts";
import type { RawEvent, Reading } from "./events.ts";
import { toLocal, addDays, localStartUtc } from "./time.ts";
import { fmtNum, tr } from "../i18n.ts";
import { isWatch } from "../wearables/providers.ts";

/**
 * Pure calculations behind the dashboard, events and day overview. Formulas
 * follow the Excel logbook so numbers can be checked against it:
 * - percentages are shares of readings (gaps do not count);
 * - SD is the population SD; CV = SD / mean;
 * - GMI % = 3.31 + 0.02392 × mean[mg/dL], GMI mmol/mol = 12.71 + 4.70587 × mean[mmol/L]
 *   (Bergenstal et al. 2018);
 * - percentiles are inclusive (Excel PERCENTILE.INC).
 */

export const MIN = 60_000;
export const READINGS_PER_DAY = 96;
/** One sensor slot (LibreView historic interval). */
export const SLOT_MS = 15 * MIN;

/**
 * Sensor coverage over the elapsed part of [fromUtc, toUtc) (GP-006): distinct 15-minute slots with a
 * value divided by the slots that have passed. Future time is not counted; days with a DST change have
 * 92 or 100 slots because the window is measured in real time.
 */
export function coverage(rs: Reading[], fromUtc: number, toUtc: number, now: number): { measured: number; elapsed: number; share: number | null } {
  const end = Math.min(toUtc, now);
  const first = Math.ceil(fromUtc / SLOT_MS);
  const elapsed = Math.max(0, Math.floor(end / SLOT_MS) - first);
  const slots = new Set<number>();
  for (const r of rs) {
    const slot = Math.floor(r.t / SLOT_MS);
    if (slot >= first && slot < first + elapsed) slots.add(slot);
  }
  const measured = slots.size;
  return { measured, elapsed, share: elapsed ? measured / elapsed : null };
}

/** Exploratory quality rule, not a clinical threshold. Check distinct slots
 * relative to the window and both edge gaps as well as interior gaps. */
export function sensorWindow(rs: Reading[], start: number, end: number) {
  const slots = new Set<number>();
  let last = start, gap = 0;
  for (const r of rs) {
    if (r.t < start || r.t >= end) continue;
    slots.add(Math.floor((r.t - start) / SLOT_MS));
    gap = Math.max(gap, r.t - last);
    last = r.t;
  }
  const maxGapMin = Math.ceil(Math.max(gap, end - last) / MIN);
  const fraction = slots.size / Math.max(1, Math.ceil((end - start) / SLOT_MS));
  return { maxGapMin, fraction, adequate: fraction >= 0.8 && maxGapMin <= 45 };
}

export interface GlucoseStats {
  n: number;
  mean: number | null;
  sd: number | null;
  cv: number | null;
  gmiPercent: number | null;
  gmiMmolMol: number | null;
  /** Shares 0-1. */
  veryLow: number;
  low: number;
  inRange: number;
  high: number;
  veryHigh: number;
  tight: number;
  min: number | null;
  max: number | null;
}

export function glucoseStats(values: number[], s: Settings): GlucoseStats {
  const n = values.length;
  if (n === 0) {
    return { n, mean: null, sd: null, cv: null, gmiPercent: null, gmiMmolMol: null, veryLow: 0, low: 0, inRange: 0, high: 0, veryHigh: 0, tight: 0, min: null, max: null };
  }
  let sum = 0, sum2 = 0, vl = 0, l = 0, h = 0, vh = 0, tight = 0, min = Infinity, max = -Infinity;
  for (const v of values) {
    sum += v;
    sum2 += v * v;
    if (v < s.veryLow) vl++;
    else if (v < s.low) l++;
    if (v > s.veryHigh) vh++;
    else if (v > s.high) h++;
    if (v >= s.low && v <= s.tightHigh) tight++;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / n;
  const sd = n < 2 ? null : Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return {
    n,
    mean,
    sd,
    cv: sd === null ? null : sd / mean,
    gmiPercent: 3.31 + 0.02392 * mean * 18.016,
    gmiMmolMol: 12.71 + 4.70587 * mean,
    veryLow: vl / n,
    low: l / n,
    inRange: (n - vl - l - h - vh) / n,
    high: h / n,
    veryHigh: vh / n,
    tight: tight / n,
    min,
    max,
  };
}

/** Excel PERCENTILE.INC on a sorted array. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

// ---------- windows over sorted readings ----------

function lowerBound(rs: Reading[], t: number): number {
  let lo = 0, hi = rs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rs[mid]!.t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Readings with from <= t <= to (inclusive both ends, like the Excel AVERAGEIFS). */
export function windowValues(rs: Reading[], from: number, to: number, excludeFrom = false): number[] {
  const out: number[] = [];
  for (let i = lowerBound(rs, from); i < rs.length && rs[i]!.t <= to; i++) {
    if (excludeFrom && rs[i]!.t === from) continue;
    out.push(rs[i]!.v);
  }
  return out;
}

const avg = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// ---------- events ----------

export type DayPart = "breakfast" | "lunch" | "dinner" | "snack";
export const DAY_PARTS: DayPart[] = ["breakfast", "lunch", "dinner", "snack"];

/** Excel boundaries: <5 h snack, <10:30 breakfast, <15 h lunch, 16:30-20:30 dinner, else snack. */
export function dayPart(minuteOfDay: number): DayPart {
  const h = minuteOfDay / 60;
  if (h < 5) return "snack";
  if (h < 10.5) return "breakfast";
  if (h < 15) return "lunch";
  if (h >= 16.5 && h < 20.5) return "dinner";
  return "snack";
}

/**
 * Neutral codes (API values); the app shows them in the user's language. Meals: big_peak (rise of at
 * least bigRise), moderate_rise (at least half of it), calm, overlap (other food nearby). Exercise:
 * drop_and_rise, clear_drop, rise, little_change. insufficient: too few readings for either.
 */
export type Assessment =
  | "big_peak" | "moderate_rise" | "calm" | "overlap"
  | "clear_drop" | "rise" | "drop_and_rise" | "little_change" | "insufficient" | null;

export type ExclusionCode = "same_workout" | "no_start" | "few_readings" | "overlap" | "simultaneous";

/** Why a moment is left out, as a code with its numbers (few_readings: n, minutes; overlap: hours). */
export interface Exclusion {
  code: ExclusionCode;
  params: Record<string, number>;
}

/** The exclusion as a sentence fragment in the user's language. */
export function exclusionText(x: Exclusion | null, s: Pick<Settings, "language">): string | null {
  if (!x) return null;
  const params: Record<string, string | number> = { ...x.params };
  if (x.params.hours !== undefined) params.hours = fmtNum(x.params.hours, s.language, 2);
  return tr(s.language, `exclusion.${x.code}`, params);
}

/** Minimum observation after a moment before it is assessed: values must reach this far (GP-013). */
export const MIN_OBSERVED_MIN = 90;
/** Minimum number of readings after a moment before it is assessed. */
export const MIN_READINGS_AFTER = 4;

export interface EventView extends RawEvent {
  localDate: string;
  localMinute: number;
  dayPart: DayPart | null;
  /** Mean sensor value from 20 min before to 5 min after. */
  start: number | null;
  /** Highest and lowest value after the moment, within the window from the settings. */
  peak: number | null;
  lowest: number | null;
  /** Mean sensor value 110-130 min after. */
  after2h: number | null;
  rise: number | null;
  drop: number | null;
  /** Another meal within the overlap time before or after: the reactions are mixed. */
  overlap: boolean;
  assessment: Assessment;
  /** Minutes between the moment and the last reading used for peak/lowest. */
  observedMin: number;
  /** Why this moment is left out of averages and rankings (null = counted). */
  exclusion: Exclusion | null;
  /** The same reason as text in the user's language. */
  exclusionText: string | null;
  /** Meal filled in from the suggestion (not confirmed by the user). */
  suggested?: { id: number; name: string; carbs: number } | null;
}

export function analyseEvents(events: RawEvent[], rs: Reading[], s: Settings, tz: string): EventView[] {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const meals = sorted.filter(e => e.kind === "meal");
  const overlapMs = s.overlapHours * 60 * MIN;
  return sorted.map((e) => {
    const loc = toLocal(e.t, tz);
    const start = avg(windowValues(rs, e.t - 20 * MIN, e.t + 5 * MIN));
    const endWin = e.t + s.windowHours * 60 * MIN;
    const after = windowPoints(rs, e.t, endWin);
    const win = after.map((r) => r.v);
    const peak = win.length ? Math.max(...win) : null;
    const lowest = win.length ? Math.min(...win) : null;
    const after2h = avg(windowValues(rs, e.t + 110 * MIN, e.t + 130 * MIN));
    const rise = start !== null && peak !== null ? peak - start : null;
    const drop = start !== null && lowest !== null ? start - lowest : null;
    // Another meal before OR after within the overlap time mixes both reactions (GP-013).
    // Distinct records can share exactly the same timestamp. Keep all raw
    // entries but do not use their common curve as independent evidence.
    const simultaneous = e.kind === "meal" && meals.some(m => m !== e && m.t === e.t);
    const overlap = simultaneous || (e.kind === "meal" && meals.some(m => m !== e && Math.abs(m.t - e.t) <= overlapMs));
    const observedMin = after.length ? Math.round((after[after.length - 1]!.t - e.t) / MIN) : 0;
    const enough = start !== null && after.length >= MIN_READINGS_AFTER && observedMin >= Math.min(MIN_OBSERVED_MIN, s.windowHours * 60);
    let exclusion: Exclusion | null = null;
    if (e.kind === "exercise" && e.sameAs) exclusion = { code: "same_workout", params: {} };
    else if (e.kind === "meal" || e.kind === "exercise") {
      if (simultaneous) exclusion = { code: "simultaneous", params: {} };
      else if (start === null) exclusion = { code: "no_start", params: {} };
      else if (!enough) exclusion = { code: "few_readings", params: { n: after.length, minutes: observedMin } };
      else if (overlap) exclusion = { code: "overlap", params: { hours: s.overlapHours } };
    }
    let assessment: Assessment = null;
    if (rise !== null) {
      if (!enough) assessment = "insufficient";
      else if (e.kind === "meal") {
        assessment = overlap ? "overlap" : rise >= s.bigRise ? "big_peak" : rise >= s.bigRise / 2 ? "moderate_rise" : "calm";
      } else if (e.kind === "exercise") {
        // Describe both extremes; no explanation of the cause (GP-014).
        const down = drop !== null && drop >= 2;
        const up = rise >= 2;
        assessment = down && up ? "drop_and_rise" : down ? "clear_drop" : up ? "rise" : "little_change";
      }
    }
    return {
      ...e,
      localDate: loc.date,
      localMinute: loc.minute,
      dayPart: e.kind === "meal" ? dayPart(loc.minute) : null,
      start, peak, lowest, after2h, rise, drop, overlap, assessment, observedMin, exclusion,
      exclusionText: exclusionText(exclusion, s),
    };
  });
}

function windowPoints(rs: Reading[], from: number, to: number): Reading[] {
  const out: Reading[] = [];
  for (let i = lowerBound(rs, from); i < rs.length && rs[i]!.t <= to; i++) if (rs[i]!.t !== from) out.push(rs[i]!);
  return out;
}

// ---------- per day ----------

export interface DayRow {
  date: string;
  sensor: { n: number; mean: number | null; inRange: number | null; belowRange: number | null; min: number | null; max: number | null };
  /** Finger-prick values from the logbook. */
  logged: { n: number; mean: number | null; min: number | null; max: number | null; low: number };
  /** Mean in the morning window before the first logged food (not a confirmed fasting state). */
  fasting: number | null;
  /** Distinct 15-minute slots with a sensor value. */
  measuredSlots: number;
  nightLowest: number | null;
  /** All carbs, confirmed plus estimated (lower bounds and suggestions). */
  carbs: number;
  carbsConfirmed: number;
  carbsEstimated: number;
  otherActivity: boolean;
  dayAdequate: boolean;
  nightAdequate: boolean;
  carbsKnownCount: number;
  carbsEstimateCount: number;
  carbsSuggestionCount: number;
  partialCount: number;
  /** Meals without any carbs value. */
  mealsWithoutCarbs: number;
  bolus: number;
  basal: number;
  otherInsulin: number;
  insulinTotal: number;
  insulinUncertain?:boolean;
  exerciseMin: number;
  estimatedExerciseMin: number;
  meals: number;
  bigPeaks: number;
}

/** Carbs, insulin and exercise of a set of moments: one day (dayRows) or any window (the home screen). */
export function eventTotals(evs: EventView[]) {
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  const sum = (f: (e: EventView) => number | null): number => r1(evs.reduce((a, e) => a + (f(e) ?? 0), 0));
  const uncertain=(e: EventView)=>!!(e.basalPending || e.unverified || e.possibleDuplicateOf?.length);
  const dose=(k:"bolus"|"basal"|"otherInsulin")=>Math.round(evs.reduce((s,e)=>s+(uncertain(e)?0:e[k]??0),0)*100)/100;
  const bolus=dose("bolus"),basal=dose("basal"),otherInsulin=dose("otherInsulin");
  return {
    carbs: sum((e) => e.carbs),
    carbsConfirmed: sum((e) => (e.carbsQuality === "confirmed" ? e.carbs : null)),
    carbsEstimated: sum((e) => (e.carbsQuality === "confirmed" ? null : e.carbs)),
    carbsKnownCount: evs.filter(e => e.carbs != null && e.carbsQuality === "confirmed").length,
    carbsEstimateCount: evs.filter(e => e.carbs != null && e.carbsQuality !== "confirmed").length,
    carbsSuggestionCount: evs.filter(e => e.carbsQuality === "suggested").length,
    partialCount: evs.filter(e => e.carbsQuality === "lower_bound").length,
    mealsWithoutCarbs: evs.filter((e) => e.kind === "meal" && e.carbs === null).length,
    bolus,
    basal,
    otherInsulin,
    insulinTotal: Math.round((bolus + basal + otherInsulin)*100)/100,
    insulinUncertain:evs.some(e=>uncertain(e) && (e.basal||e.bolus||e.otherInsulin||e.basalPending)),
    exerciseMin: sum((e) => e.exerciseMin),
    estimatedExerciseMin: sum((e) => e.exerciseEstimated ? e.exerciseMin : null),
  };
}

export function dayRows(dates: string[], rs: Reading[], events: EventView[], s: Settings, tz: string): DayRow[] {
  const fastFrom = hhmmToMinutes(s.fastingFrom);
  const fastTo = hhmmToMinutes(s.fastingTo);
  const evByDay = new Map<string, EventView[]>();
  for (const e of events) (evByDay.get(e.localDate) ?? evByDay.set(e.localDate, []).get(e.localDate)!).push(e);
  // Morning value "before food" (GP-014): readings in the morning window, but only before the first
  // logged food of that day. Without logged food it is still only a morning value, not proven fasting.
  const firstFood = new Map<string, number>();
  for (const e of events) {
    if (e.kind !== "meal") continue;
    const f = firstFood.get(e.localDate);
    if (f === undefined || e.localMinute < f) firstFood.set(e.localDate, e.localMinute);
  }
  const byDay = new Map<string, { all: number[]; fasting: number[]; night: number[]; slots: Set<number> }>();
  for (const r of rs) {
    const { date, minute } = toLocal(r.t, tz);
    let d = byDay.get(date);
    if (!d) byDay.set(date, (d = { all: [], fasting: [], night: [], slots: new Set() }));
    d.all.push(r.v);
    d.slots.add(Math.floor(r.t / SLOT_MS));
    if (minute >= fastFrom && minute < fastTo && minute < (firstFood.get(date) ?? Infinity)) d.fasting.push(r.v);
    if (minute < 360) d.night.push(r.v);
  }

  const r1 = (x: number): number => Math.round(x * 10) / 10;
  return dates.map((date) => {
    const g = byDay.get(date);
    const st = glucoseStats(g?.all ?? [], s);
    const evs = evByDay.get(date) ?? [];
    const logged = evs.map((e) => e.loggedGlucose).filter((v): v is number => v !== null);
    const tot = eventTotals(evs);
    const midnight = localStartUtc(date, tz);
    const stop = localStartUtc(addDays(date, 1), tz);
    const samples = rs.slice(lowerBound(rs, midnight), lowerBound(rs, stop));
    return {
      date,
      sensor: {
        n: st.n,
        mean: st.mean,
        inRange: st.n ? st.inRange : null,
        belowRange: st.n ? st.low + st.veryLow : null,
        min: st.min,
        max: st.max,
      },
      logged: {
        n: logged.length,
        mean: avg(logged),
        min: logged.length ? Math.min(...logged) : null,
        max: logged.length ? Math.max(...logged) : null,
        low: logged.filter((v) => v < s.low).length,
      },
      fasting: avg(g?.fasting ?? []),
      measuredSlots: g?.slots.size ?? 0,
      nightLowest: g?.night.length ? Math.min(...g.night) : null,
      carbs: tot.carbs,
      carbsConfirmed: tot.carbsConfirmed,
      carbsEstimated: tot.carbsEstimated,
      otherActivity: evs.some(e => e.kind === "exercise" && !e.sameAs && !isWatch(e.source)),
      dayAdequate: sensorWindow(samples, midnight, stop).adequate,
      nightAdequate: sensorWindow(samples, midnight, localStartUtc(date, tz, 360)).adequate,
      carbsKnownCount: tot.carbsKnownCount,
      carbsEstimateCount: tot.carbsEstimateCount,
      carbsSuggestionCount: tot.carbsSuggestionCount,
      partialCount: tot.partialCount,
      mealsWithoutCarbs: tot.mealsWithoutCarbs,
      bolus: tot.bolus,
      basal: tot.basal,
      otherInsulin: tot.otherInsulin,
      insulinTotal: tot.insulinTotal,
      insulinUncertain:tot.insulinUncertain,
      exerciseMin: tot.exerciseMin,
      estimatedExerciseMin: tot.estimatedExerciseMin,
      meals: evs.filter((e) => e.kind === "meal").length,
      bigPeaks: evs.filter((e) => e.assessment === "big_peak").length,
    };
  });
}

// ---------- ambulatory glucose profile (per half hour) ----------

export interface ProfileBlock {
  block: number;
  time: string;
  n: number;
  low: number;
  /** Distinct days with a low value in this half hour. */
  lowDays: number;
  mean: number | null;
  p10: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  p90: number | null;
}

export function halfHourProfile(rs: Reading[], s: Settings, tz: string): ProfileBlock[] {
  const blocks: number[][] = Array.from({ length: 48 }, () => []);
  const lowDays: Set<string>[] = Array.from({ length: 48 }, () => new Set());
  for (const r of rs) {
    const loc = toLocal(r.t, tz);
    const b = Math.min(47, Math.floor(loc.minute / 30));
    blocks[b]!.push(r.v);
    if (r.v < s.low) lowDays[b]!.add(loc.date);
  }
  return blocks.map((vals, block) => {
    const sorted = [...vals].sort((a, b) => a - b);
    return {
      block,
      time: `${String(Math.floor(block / 2)).padStart(2, "0")}:${block % 2 ? "30" : "00"}`,
      n: vals.length,
      low: vals.filter((v) => v < s.low).length,
      lowDays: lowDays[block]!.size,
      mean: avg(vals),
      p10: percentile(sorted, 0.1),
      p25: percentile(sorted, 0.25),
      p50: percentile(sorted, 0.5),
      p75: percentile(sorted, 0.75),
      p90: percentile(sorted, 0.9),
    };
  });
}
