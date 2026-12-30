import { coverage, glucoseStats, SLOT_MS } from "./compute.ts";
import type { Ctx, Dashboard } from "./dashboard.ts";
import { loadResolvedReadings } from "./events.ts";
import { gmiStory } from "./gmi.ts";
import { excursions } from "./reactions.ts";
import { addDays, dateRange, localStartUtc, toLocal } from "./time.ts";

/**
 * The four questions at the top of the glucose figures: time in range per day, the average day (the
 * dashboard's own profile), lows by hour of the day and GMI. Describes sensor values only (docs/overview.md).
 */
export function glucosePicture(ctx: Ctx, d: Pick<Dashboard, "period" | "source">, now = Date.now()) {
  const s = ctx.settings, at = (date: string) => localStartUtc(date, ctx.tz);
  const load = (from: string, to: string) => {
    const a = at(from), b = at(to);
    return loadResolvedReadings(ctx.db, a, b).readings.filter((r) => r.t >= a && r.t < b);
  };
  const readings = d.source === "sensor" ? load(d.period.start, d.period.end) : [];
  const byDay = new Map<string, typeof readings>();
  for (const r of readings) {
    const date = toLocal(r.t, ctx.tz).date;
    (byDay.get(date) ?? byDay.set(date, []).get(date)!).push(r);
  }
  const days = dateRange(d.period.start, d.period.end).map((date) => {
    const rows = byDay.get(date) ?? [], from = at(date), to = at(addDays(date, 1));
    const st = glucoseStats(rows.map((r) => r.v), s);
    return {
      date, open: to > now, n: st.n, mean: st.mean,
      // Of the whole day, so a day that has just begun is not shown as a full one.
      measured: coverage(rows, from, to, to).measured / Math.round((to - from) / SLOT_MS),
      shares: st.n ? { veryLow: st.veryLow, low: st.low, inRange: st.inRange, high: st.high, veryHigh: st.veryHigh } : null,
    };
  });

  // One low = consecutive values below the limit; it counts in the hour in which it starts.
  const episodes = excursions(readings, s.low, s.high).filter((e) => e.side === "below").map((e) => {
    const start = toLocal(e.first, ctx.tz);
    return { date: start.date, minute: start.minute, hour: Math.floor(start.minute / 60), lowest: e.extreme.v, veryLow: e.extreme.v < s.veryLow };
  });
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const here = episodes.filter((e) => e.hour === hour);
    return { hour, low: here.filter((e) => !e.veryLow).length, veryLow: here.filter((e) => e.veryLow).length, dates: [...new Set(here.map((e) => e.date))] };
  });
  const bottom = readings.length ? readings.reduce((a, b) => (b.v < a.v ? b : a)) : null, when = bottom && toLocal(bottom.t, ctx.tz);

  return {
    days,
    lows: {
      total: episodes.length, veryLow: episodes.filter((e) => e.veryLow).length, days: new Set(episodes.map((e) => e.date)).size,
      night: episodes.filter((e) => e.hour < 6).length, measuredDays: byDay.size, hours,
      lowest: bottom && when ? { value: bottom.v, date: when.date, minute: when.minute } : null,
    },
    gmi: gmiStory(ctx, d.period.start, d.period.end, now),
  };
}
