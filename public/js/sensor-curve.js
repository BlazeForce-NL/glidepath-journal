export const GRAPH_GAP = 20 * 60_000;

// Keep the normal spacing for older quarter-hour history. Inside a known
// interruption only connect adjacent measured minutes, also after a backfill.
export function breaksCurve(a, b, interruptions = [], maxGap = GRAPH_GAP) {
  return b.t - a.t > maxGap || (Math.floor(b.t / 60000) - Math.floor(a.t / 60000) > 1 &&
    interruptions.some(p => a.t < p.end && b.t > p.start));
}

export function gapAt(interruptions, t) {
  return interruptions?.find(p => t > p.start && (t < p.end || (p.open && t === p.end)) && p.status !== "full");
}

// The history poll can return a second value just a second away from a live
// reading. Avoid a nearly vertical connector at that scale. Keep both samples
// visible, with the most recent on the line. Never group a chain over 5 s.
export function splitNearReadings(readings) {
  const line = [], extra = [];
  for (let first = 0; first < readings.length;) {
    let last = first;
    while (last + 1 < readings.length && readings[last + 1].t - readings[first].t <= 5000) {
      extra.push(readings[last++]);
    }
    line.push(readings[last]);
    first = last + 1;
  }
  return { line, extra };
}

// Monotone cubic Hermite interpolation in chart coordinates. Use time-weighted
// slopes for irregular sample spacing. At plateaus and reversals the tangent is
// horizontal. Control points stay inside each pair of measurements.
export function sensorPath(readings, x, y, maxGap = GRAPH_GAP, interruptions = []) {
  const commands = [];
  const xy = (a, b) => `${+a.toFixed(3)},${+b.toFixed(3)}`;
  const points = readings.map(r => ({ t: r.t, x: x(r.t), y: y(r.v) }));
  function slope(a, b) {
    return (b.y - a.y) / (b.x - a.x);
  }
  function tangent(i, first, last) {
    if (i === first) return slope(points[i], points[i + 1]);
    if (i === last) return slope(points[i - 1], points[i]);
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const left = slope(a, b), right = slope(b, c);
    if (left * right <= 0) return 0;
    const weighted = (left * (c.x - b.x) + right * (b.x - a.x)) / (c.x - a.x);
    return Math.sign(left) * Math.min(Math.abs(weighted), 2 * Math.abs(left), 2 * Math.abs(right));
  }
  for (let first = 0; first < points.length;) {
    let last = first;
    while (last + 1 < points.length && !breaksCurve(points[last], points[last + 1], interruptions, maxGap) &&
        points[last + 1].x > points[last].x) last++;
    commands.push("M" + xy(points[first].x, points[first].y));
    for (let i = first; i < last; i++) {
      const a = points[i], b = points[i + 1], dx = (b.x - a.x) / 3;
      const start = xy(a.x + dx, a.y + dx * tangent(i, first, last));
      const end = xy(b.x - dx, b.y - dx * tangent(i + 1, first, last));
      commands.push(`C${start} ${end} ${xy(b.x, b.y)}`);
    }
    first = last + 1;
  }
  return commands.join("");
}

// Presentation only. Keep the raw value on every selectable point. A LibreView
// slot or late LibreLinkUp history point must not replace a live sample in the
// same minute. Never reintroduce a minute omitted by conflict resolution.
// `quarters` replaces the drawn line by the sensor's quarter-hour values, and the cursor follows it (lineAt). The extremes and
// the last dot stay individual readings, so a short low between two quarters never disappears.
export function displayCurve(readings, minutes, settings, interruptions = [], quarters = null) {
  const live = new Map((minutes ?? []).map(([t, v, mean]) => [Math.floor(t / 60_000), { t, v, mean }]));
  const samples = [];
  for (const r of readings) {
    const point = live.get(Math.floor(r.t / 60_000)) ?? r;
    if (point !== samples.at(-1)) samples.push(point);
  }
  const { line, extra } = splitNearReadings(samples);
  const averaged = line.some(r => r.mean != null);
  const trend = averaged ? line.map(r => r.mean == null ? r : { t: r.t, v: r.mean }) : line;

  // Keep the true high and low plus the most extreme observation of each
  // excursion. Plateaus get a single marker, even in a 48-hour view.
  let high = null, low = null, extreme = null, side = 0, previous = null;
  const markers = new Set();
  for (const r of samples) {
    if (!high || r.v > high.v) high = r;
    if (!low || r.v < low.v) low = r;
    const next = r.v > settings.high ? 1 : r.v < settings.low ? -1 : 0;
    if (next !== side || (previous && breaksCurve(previous, r, interruptions))) {
      if (extreme) markers.add(extreme);
      extreme = null;
      side = next;
    }
    if (side && (!extreme || side * (r.v - extreme.v) > 0)) extreme = r;
    previous = r;
  }
  if (extreme) markers.add(extreme);
  if (high && high.v !== low.v) { markers.add(high); markers.add(low); }
  const quarter = quarters?.length > 1 ? quarters.map(([t, v]) => ({ t, v })) : null;
  return { samples, quarter, line, extra, trend, averaged, markers, high, low, interruptions };
}

// Presentation only: a centred mean over the readings within `half` on either side, never across a gap.
export function rollingMean(points, half, gap) {
  return points.map((p, i) => {
    let first = i, last = i;
    while (first && p.t - points[first - 1].t <= half && points[first].t - points[first - 1].t <= gap) first--;
    while (last + 1 < points.length && points[last + 1].t - p.t <= half && points[last + 1].t - points[last].t <= gap) last++;
    const near = points.slice(first, last + 1);
    return { t: p.t, v: near.reduce((sum, r) => sum + r.v, 0) / near.length };
  });
}
