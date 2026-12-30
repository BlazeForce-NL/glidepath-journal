import { GRAPH_GAP } from "./sensor-curve.js";

const MINUTE = 60_000;

// Selection is closed at both ends, including the observations under the handles.
// Use absolute time throughout, also during a clock change. Never interpolate.
export function clipPeriod(a, b, from, until) {
  const start = Math.max(from, Math.min(a, b));
  const end = Math.min(until, Math.max(a, b));
  return end > start ? { start, end } : null;
}

// Fit a selection on the time axis, keeping the complete source series for
// averaging, gap detection and the statistics. All bounds are UTC instants.
export function selectionWindow(data, selection) {
  if (!selection?.active) return null;
  const { from, to, now = to } = data;
  const until = Math.min(now, to);
  const named = selection.namedKey && data.intervals?.find(p => p.key === selection.namedKey);
  if (selection.namedKey && !named) return null;
  const {start, end} = named || selection;
  if (![from, until, start, end].every(Number.isFinite) || start >= end || start < from || end > until) return null;
  // Show a fifth on either side, with at least ten minutes on screen for
  // very short observations. Slide the window at midnight or the live edge.
  const length = end - start;
  const width = Math.min(until - from, Math.max(10 * MINUTE, Math.round(length * 1.4)));
  const left = Math.max(from, Math.min(until - width, start - Math.floor((width - length) / 2)));
  return { from:left, to:left + width, start, end };
}

export function selectionStats(start, end, samples, pulse = [], moments = [], periods = []) {
  const inside = p => p.t >= start && p.t <= end;
  const rows = samples.filter(inside);
  const first = rows[0],
    last = rows.at(-1);
  let low = null,
    high = null,
    gap = 0,
    prev = start;
  for (const r of rows) {
    if (!low || r.v < low.v) low = r;
    if (!high || r.v > high.v) high = r;
    gap = Math.max(gap, r.t - prev);
    prev = r.t;
  }
  gap = Math.max(gap, end - prev);
  let hrLow = null,
    hrHigh = null;
  for (const p of pulse) {
    if (!inside(p) || !Number.isFinite(p.v)) continue;
    hrLow = Math.min(hrLow ?? p.v, p.v);
    hrHigh = Math.max(hrHigh ?? p.v, p.v);
  }
  return {
    duration: end - start,
    count: rows.length,
    first,
    last,
    low,
    high,
    delta: first && last.t > first.t ? last.v - first.v : null,
    gap: gap > GRAPH_GAP ? gap : 0,
    heart: hrLow == null ? null : { low: hrLow, high: hrHigh },
    moments: moments.filter(inside),
    periods: periods.filter(p => p.start < end && p.end > start),
  };
}

// A tap chooses a clock minute. Keep the true edges of a recording on direct selection.
export function chartMinute(t, from, until) {
  return Math.max(from, Math.min(until, Math.round(t / MINUTE) * MINUTE));
}

// Point events belong to their timestamp. The watch supplies a full interval
// even if the workout started before the first visible point. Keep the original
// event (including compare/edit actions) where available. Never move a log.
export function loggedInWindow(data, selection) {
  const selected = selection?.active && selection.start != null && selection.end != null;
  const start = selected ? selection.start : data.from;
  const end = selected ? selection.end : Math.min(data.to,data.now);
  const periods = new Map((data.activities ?? []).map(p=>[p.key,p]));
  for (const p of data.intervals ?? []) periods.set(p.key,p);
  const rows = new Map();
  for (const event of data.events) {
    const p = periods.get(event.key);
    if (p ? p.start < end && p.end > start : !selected || (event.t>=start && event.t<=end))
      rows.set(event.key, event);
  }
  for (const p of data.activities ?? []) {
    if (p.start>=end || p.end<=start) continue;
    const original = rows.get(p.key);
    const overlap = Math.min(end,p.end)-Math.max(start,p.start);
    rows.set(p.key, {...(original ?? {key:p.key,t:p.start,kind:"exercise",description:p.description || p.label,
      exerciseEstimated:p.estimated,exerciseMin:Math.round((p.end-p.start)/MINUTE)}),
      activityId:p.activityId ?? original?.activityId, endUtc:p.end,
      partial:overlap<p.end-p.start ? overlap : null});
  }
  for (const p of data.dayEntries ?? []) {
    if (p.start>=end || p.end<=start) continue;
    rows.set(p.key, {...p, dayKind:p.kind, kind:"note", allDay:true, localDate:p.date, t:p.start});
  }
  return [...rows.values()].sort((a,b)=>Number(!!b.allDay)-Number(!!a.allDay) || b.t-a.t);
}
