import type { Db } from "../db.ts";
import { resolveReadings } from "../timeline.ts";
import { addDays, localStartUtc, toLocal } from "./time.ts";
import { factorEvents, type Occurrence } from "../factor-context.ts";
import { factorMask, fitFactors } from "./factor-trial.ts";

export const MIN = 60_000;
export const horizons = [15, 30, 60] as const;
export type Horizon = typeof horizons[number];
export type Reading = { t: number; v: number };
export const modelVersion = "trend-v1";
export const criteria = { test: 300, days: 5, perDay: 40, gain: 0.1, coverage: 0.8 };
const tolerance = 2 * MIN;
const clip = (x: number, limit: number) => Math.min(limit, Math.max(-limit, x));
const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export function quantile90(xs: number[]) {
  const sorted = xs.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((sorted.length + 1) * 0.9) - 1)]!;
}

// Only use actual samples. No interpolation or scan readings. Reject gaps and ambiguous slots.
export function near(rows: Reading[], t: number, margin = tolerance) {
  let a = 0, b = rows.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (rows[mid]!.t < t) a = mid + 1; else b = mid;
  }
  const left = rows[a - 1], right = rows[a];
  const p = left && (!right || t - left.t <= right.t - t) ? left : right;
  return p && Math.abs(p.t - t) <= margin && Number.isFinite(p.v) && p.v > 0 ? p : null;
}

export function features(rows: Reading[], point: Reading, tz: string) {
  const { v, t } = point;
  const a = near(rows, t - 15 * MIN), b = near(rows, t - 30 * MIN), c = near(rows, t - 45 * MIN), d = near(rows, t - 60 * MIN);
  if (!a || !b || !c || !d) return null;
  const dx = clip(v - a.v, 4), dy = clip(a.v - b.v, 4);
  const phase = 2 * Math.PI * toLocal(t, tz).minute / 1440;
  return [1, (v - 7) / 3, dx, dy, clip(b.v - c.v, 4), clip(c.v - d.v, 4), Math.abs(dx),
    Math.abs(dy), dx * Math.abs(dx) / 3, Math.sin(phase), Math.cos(phase)];
}

type Pair = { x: number[]; at: Reading; outcome: Reading };
type Coefficients = { weights: number[]; min: number; max: number };
export type Model = Coefficients & { radius: number; horizon: Horizon };
export type Score = { day: string; value: number; estimate: number; actual: number; radius: number };

// Fit the change, with L2 regularisation. Tiny positive definite system, no external service.
function fit(training: Pair[]): Coefficients {
  const size = training[0]!.x.length;
  const a = Array.from({ length: size }, (_, i) => Array.from({ length: size + 1 }, (_, j): number => i === j && i > 0 ? 16 : 0));
  for (const { x, at, outcome } of training) {
    const y = outcome.v - at.v;
    for (let i = 0; i < size; i++) {
      const row = a[i]!;
      for (let j = 0; j < size; j++) row[j] = row[j]! + x[i]! * x[j]!;
      row[size] = row[size]! + x[i]! * y;
    }
  }
  for (let i = 0; i < size; i++) {
    const pivot = a[i]!, den = pivot[i]!;
    for (let j = i; j <= size; j++) pivot[j] = pivot[j]! / den;
    for (let k = 0; k < size; k++) {
      if (k === i) continue;
      const row = a[k]!, f = row[i]!;
      for (let j = i; j <= size; j++) row[j] = row[j]! - f * pivot[j]!;
    }
  }
  const values = training.map(p => p.at.v);
  return { weights: a.map(r => r[size]!), min: Math.min(...values), max: Math.max(...values) };
}
export function predict(model: Coefficients, x: number[], v: number) {
  return Math.max(0, v + clip(x.reduce((s, n, i) => s + n * model.weights[i]!, 0), 4));
}

function errors(points: Score[]) {
  const abs = points.map(p => Math.abs(p.actual - p.estimate));
  const baseline = points.map(p => Math.abs(p.actual - p.value));
  const mae = average(abs), reference = average(baseline);
  return {
    n: points.length, mae, reference, gain: reference > 0 ? 1 - mae / reference : 0,
    p90: quantile90(abs), reference90: quantile90(baseline),
    coverage: abs.filter((x, i) => x <= points[i]!.radius).length / points.length,
    within: abs.filter(x => x <= 1).length / points.length
  };
}

export function summarize(points: Score[]) {
  if (!points.length) return null;
  const groups = new Map<string, Score[]>();
  for (const p of points) {
    if (!groups.has(p.day)) groups.set(p.day, []);
    groups.get(p.day)!.push(p);
  }
  const daily = [...groups].map(([day, group]) => ({ day, ...errors(group) }));
  const usable = daily.filter(d => d.n >= criteria.perDay);
  const wins = usable.filter(d => d.mae < d.reference).length;
  const low = points.filter(p => p.actual < 3.9);
  return { ...errors(points), days: usable.length, wins, daily, low: low.length ? errors(low) : null };
}
export function passes(score: ReturnType<typeof summarize>) {
  return !!score && score.n >= criteria.test && score.wins >= criteria.days &&
    score.gain >= criteria.gain && score.p90 <= score.reference90 && score.coverage >= criteria.coverage;
}

// Partition by both issue and target time. Never use a label from the next period,
// even when it is only one measurement across the boundary.
export function evaluate(rows: Reading[], tz: string, end: string, factors:Occurrence[]=[]) {
  const start = addDays(end, -42), calibration = addDays(end, -10), test = addDays(end, -7);
  const [cut0, cut1, cut2, cut3] = [start, calibration, test, end].map(d => localStartUtc(d, tz)) as [number, number, number, number];
  const examples = rows.flatMap(at => {
    if (at.t < cut0 || at.t >= cut3) return [];
    const x = features(rows, at, tz);
    return x ? [{ at, x }] : [];
  });
  const results = horizons.map(horizon => {
    const train: Pair[] = [], cal: Pair[] = [], hold: Pair[] = [];
    for (const { at, x } of examples) {
      let outcome: Reading | null = null;
      for (let step = 15; step <= horizon; step += 15) {
        outcome = near(rows, at.t + step * MIN);
        if (!outcome) break;
      }
      if (!outcome || outcome.t >= cut3) continue;
      const p = { at, x, outcome };
      if (outcome.t < cut1) train.push(p);
      else if (at.t >= cut1 && outcome.t < cut2) cal.push(p);
      else if (at.t >= cut2) hold.push(p);
    }
    const count = { training: train.length, calibrating: cal.length, testing: hold.length };
    if (train.length < 400 || cal.length < 100) return { horizon, ...count, model: null, score: null, passed: false };
    const coefs = fit(train);
    const radius = quantile90(cal.map(p => Math.abs(p.outcome.v - predict(coefs, p.x, p.at.v))));
    const paired=(points:Pair[])=>points.flatMap(({at,x,outcome})=>{
      const mask=factorMask(factors,at.t);
      return mask?[{mask,t:at.t,base:predict(coefs,x,at.v),actual:outcome.v}]:[];
    });
    const model = { ...coefs, horizon, radius, factors:fitFactors(paired(train),paired(hold),tz) };
    const score = summarize(hold.map(p => ({ day: toLocal(p.at.t, tz).date, value: p.at.v, estimate: predict(model, p.x, p.at.v), actual: p.outcome.v, radius })));
    return { horizon, ...count, model, score, passed: passes(score) };
  });
  const first = examples[0]?.at;
  return { start: first ? toLocal(first.t, tz).date : null, calibration, test, end, results };
}

export function history(db: Db, tz: string, now: number) {
  const today = toLocal(now, tz).date;
  const raw = db.prepare(`SELECT measured_at_utc t,value_mmol_l v,series FROM glucose_reading
    WHERE series IN ('historic','llu') AND measured_at_utc>=? AND measured_at_utc<? ORDER BY measured_at_utc`)
    .all(localStartUtc(addDays(today, -42), tz), localStartUtc(today, tz)) as (Reading & { series: string })[];
  // Use the original quarter-hour series for CSV days. Only supplement days without
  // a CSV from the sensor history, at one observation per slot.
  const days = new Set(raw.filter(r => r.series === "historic").map(r => toLocal(r.t, tz).date));
  const { rows } = resolveReadings(raw.filter(r => r.series === "historic" || !days.has(toLocal(r.t, tz).date)));
  const source = { historic: rows.filter(r => r.series === "historic").length, live: rows.filter(r => r.series === "llu").length };
  const analysis = evaluate(rows, tz, today, factorEvents(db,tz,localStartUtc(addDays(today,-43),tz),localStartUtc(today,tz),now));
  return { ...analysis, source, version: modelVersion, criteria };
}
