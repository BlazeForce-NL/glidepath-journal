import { gapAt } from "./sensor-curve.js";

// Never snap to a distant value across a gap. Return the actual timestamps
// so a reading at the cursor and a nearby watch sample stay distinguishable.
const MIN = 60_000;
export function nearest(points, t, tolerance) {
  let lo = 0, hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const a = points[lo - 1], b = points[lo];
  const p = a && (!b || t - a.t <= b.t - t) ? a : b;
  return p && Math.abs(p.t - t) <= tolerance ? p : null;
}

export function closestGlucose(samples, t, interruptions, tolerance) {
  return nearest(samples, t, gapAt(interruptions, t) ? MIN / 2 : tolerance);
}

// The cursor follows the line that is drawn. With the quarter-hour line it moves along the sensor's own quarter
// values, also through a live interruption that the history filled in. A separately drawn reading (an extreme, or
// one of two near-identical samples) stays selectable at exactly its own time.
export function lineAt(series, t, tolerance) {
  if (!series.quarter) return closestGlucose(series.samples, t, series.interruptions, tolerance);
  for (const r of [...series.markers, ...series.extra]) if (r.t === t) return r;
  return nearest(series.quarter, t, tolerance);
}

export function timelineAt(d, series, t) {
  const covers = r => r.start <= t && t < r.end;
  const workout = d.workouts.find(covers);
  const sleep = d.sleeps.find(covers);
  const glucose = lineAt(series, t, 7.5 * MIN);
  return { glucose, workout, sleep, ...heartAt(d, t) };
}

export function heartAt(d, t) {
  const minute = Math.floor(t / MIN);
  for (const w of d.training) {
    if (w.highResolution) {
      const sample = nearest(w.points, t, 15000);
      if (sample) return { hr:sample, source:"workout", highResolution:true };
      continue;
    }
    const p = nearest(w.points, minute * MIN + MIN / 2, MIN / 2);
    if (p && Math.floor(p.t / MIN) === minute) return { hr: p, source: "workout" };
  }
  const watch = nearest(d.watch, t, 5 * MIN);
  if (watch) return { hr: watch, source: "watch" };
  const hour = d.hours.find(r => r.start <= t && t < r.end);
  return { hr: hour ?? null, source: hour ? "hour" : null };
}
