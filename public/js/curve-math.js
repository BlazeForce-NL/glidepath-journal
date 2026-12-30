// Calculations behind the small curves, without a page, so tests can run them.
/** Path through the known values; a missing value lifts the pen. A lone value becomes a dot. */
export function curvePath(values, x, y) {
  return values.map((v, i) => {
    if (v === null) return "";
    const lone = (values[i - 1] ?? null) === null && (values[i + 1] ?? null) === null;
    return `${(values[i - 1] ?? null) === null ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}${lone ? "h.1" : ""}`;
  }).join("");
}

/** Closed areas between the curve and one limit, only on the outer side of that limit. */
export function outsidePath(values, limit, side, x, y) {
  const out = v => side === "high" ? v > limit : v < limit;
  let d = "", open = false;
  const base = y(limit).toFixed(1);
  const close = at => { if (open) d += `L${at.toFixed(1)},${base}Z`; open = false; };
  values.forEach((v, i) => {
    const prev = values[i - 1] ?? null;
    if (v === null) { if (prev !== null) close(x(i - 1)); return; }
    // The point where the line crosses the limit.
    const cross = prev === null ? x(i) : x(i - 1) + (x(i) - x(i - 1)) * (limit - prev) / (v - prev);
    if (out(v)) {
      if (!open) { d += `M${(prev === null ? x(i) : cross).toFixed(1)},${base}`; open = true; }
      d += `L${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    } else close(cross);
  });
  close(x(values.length - 1));
  return d;
}

/** Share of a day that must be measured before it counts in a comparison. */
export const FULL = 0.7;
export const noon = date => new Date(date + "T12:00:00Z");
/** Monday = 0. */
export const weekdayIndex = date => (noon(date).getUTCDay() + 6) % 7;

/** Mean of the day means on weekdays and at the weekend; null with fewer than four well measured days in a group. */
export function weekendMeans(days) {
  const groups = [[], []];
  for (const d of days) if (d.sensor.mean !== null && d.measuredSlots / 96 >= FULL) groups[weekdayIndex(d.date) > 4 ? 1 : 0].push(d.sensor.mean);
  return groups.some(g => g.length < 4) ? null : groups.map(g => g.reduce((a, b) => a + b, 0) / g.length);
}

/** Pooled mean per three hours from the half-hour profile: every reading counts once. */
export function threeHourMeans(profile) {
  return Array.from({ length: 8 }, (_, i) => {
    const rows = profile.slice(i * 6, i * 6 + 6).filter((b) => b.n > 0), count = rows.reduce((a, b) => a + b.n, 0);
    return count ? rows.reduce((a, b) => a + b.mean * b.n, 0) / count : null;
  });
}
