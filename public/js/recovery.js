// Recovery and body stress of the watch, without a page around it. The watch gives one value per half hour.
const HALF_HOUR = 30 * 60_000;
/** Beyond this age a value says nothing about now. */
export const TOO_OLD = 6 * 3600_000;
export const STATES = [1, 2, 3, 4];

/** The last value of the window on screen, or null when it is too old for the end of that window. */
export function currentRecovery(r) {
  return r?.latest && r.to - r.latest.t <= TOO_OLD ? r.latest : null;
}
/** The measurement that covers this moment, never the nearest one across a gap. */
export function recoveryAt(r, t) {
  return r?.points.findLast(p => p.t <= t && t < p.t + HALF_HOUR) ?? null;
}
/** Minutes per state; unknown states are left out. */
export function stateMinutes(points) {
  return STATES.map(state => ({ state, minutes: points.filter(p => p.state === state).length * HALF_HOUR / 60_000 })).filter(s => s.minutes);
}
/** Unbroken stretches with a value; a missing half hour breaks the line. */
export function stretches(points) {
  const out = [];
  let previous = null;
  for (const p of points) {
    if (p.v === null) continue;
    if (previous !== null && p.t - previous <= 1.5 * HALF_HOUR) out.at(-1).push(p);
    else out.push([p]);
    previous = p.t;
  }
  return out;
}
/** Neighbouring half hours with the same state as one block. */
export function stateBlocks(points) {
  const out = [];
  for (const p of points) {
    if (p.state === null) continue;
    const last = out.at(-1);
    if (last && last.state === p.state && p.t - last.end <= 0.5 * HALF_HOUR) last.end = p.t + HALF_HOUR;
    else out.push({ state: p.state, start: p.t, end: p.t + HALF_HOUR });
  }
  return out;
}
