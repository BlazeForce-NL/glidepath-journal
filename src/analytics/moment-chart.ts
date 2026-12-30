import { type Ctx, buildWindow } from "./dashboard.ts";
import { timelineDetails, minuteCurve, quarterCurve } from "./live-insights.ts";
import { todayHeartRate } from "./suunto-timeline.ts";
import { loadResolvedReadings } from "./events.ts";
import { toLocal } from "./time.ts";
import { listWorkouts } from "../wellness.ts";
import { signalGaps } from "./signal-gaps.ts";
import { workoutRef } from "../wearables/providers.ts";

const MIN = 60_000;

// A comparison is aligned to the start, a training view includes the full session.
// Only the server determines the actual end and the identity of the selected event.
export function momentChart(ctx: Ctx, key: string, at: number, before: number, after: number, workout: boolean, now = Date.now()) {
  const from = at - before * MIN;
  let anchor = at;
  if (workout) {
    const w = listWorkouts(ctx.db, at, at+1, ctx.settings.language).find(w => key === workoutRef(w.provider, w.id));
    if (!w || w.endUtc < at || w.endUtc > at + 7*24*60*MIN) return null;
    anchor = w.endUtc;
  }
  const to = anchor + after * MIN + 1;
  const w = buildWindow(ctx, from, to, now);
  if (!w.events.some(e => e.key === key && e.t === at && !e.sameAs && (e.kind === "meal" || e.kind === "exercise"))) return null;
  const end = Math.min(to, now + 1);
  const readings = loadResolvedReadings(ctx.db, from, end, true).readings;
  const { moments, ...rest } = timelineDetails(ctx, w.events, readings, from, to, now);
  const interruptions = signalGaps(ctx.db,from,to,now,ctx.liveIntervalMin);
  return { ...rest, events:moments, readings, curveMinutes:minuteCurve(ctx.db,from,end), curveQuarters:quarterCurve(ctx.db,from,end,readings), interruptions, heart:todayHeartRate(ctx,from,to,now),
    settings:ctx.settings, timeZone:ctx.tz, now, from, to, today:toLocal(now,ctx.tz).date, pinned:true, focusKey:key, focusAt:at };
}
