import { MIN } from "./compute.ts";
import { workoutRef } from "../wearables/providers.ts";
import { chartFactors } from "../factor-context.ts";
import type { Ctx } from "./dashboard.ts";
import { loadResolvedReadings, type Reading } from "./events.ts";
import { chartEvents, minuteCurve, quarterCurve } from "./live-insights.ts";
import { signalGaps } from "./signal-gaps.ts";
import { groupSessions } from "./sport-glucose.ts";
import { addDays, localStartUtc } from "./time.ts";
import { listWorkouts, wellnessHours } from "../wellness.ts";
import { allDayEntries, namedIntervals } from "../journal.ts";

const HOUR = 60 * MIN;

type Selection = { mode: "night" | "day"; date: string } | { mode: "training"; id: number };

// Use the same session boundaries as the main Sport & glucose report. Local
// midnights must be resolved separately across the two clock changes.
function bounds({ db, tz, settings }: Ctx, pick: Selection) {
  if (pick.mode === "training") {
    const groups = groupSessions(listWorkouts(db, -8640000000000000, 8640000000000000, settings.language));
    const group = groups.find(parts => parts.some(w => w.id === pick.id));
    if (!group) return null;
    const from = group[0]!.startUtc - HOUR;
    const to = Math.max(...group.map(w => w.endUtc)) + 2 * HOUR;
    return to > from && to - from <= 48 * HOUR ? { from, to } : null;
  }
  if (pick.mode === "day") return {
    from: localStartUtc(pick.date, tz), to: localStartUtc(addDays(pick.date, 1), tz),
  };
  // The chosen date is the morning. Include evening and waking context even
  // before the watch syncs. Expand for early bedtimes and late wake-ups.
  const evening = localStartUtc(addDays(pick.date, -1), tz, 21 * 60);
  const morning = localStartUtc(pick.date, tz, 9 * 60);
  const row = db.prepare(`SELECT MIN(start_utc) AS start, MAX(end_utc) AS end FROM sleep_session
    WHERE wake_date = ? AND is_nap = 0`)
    .get(pick.date) as { start: number | null; end: number | null };
  return {
    from: row.start === null ? evening : Math.min(evening, Math.floor(row.start / HOUR) * HOUR),
    to: row.end === null ? morning : Math.max(morning, Math.ceil(row.end / HOUR) * HOUR + 2 * HOUR),
  };
}

interface Period {
  start: number; end: number; nap: number; hr: number | null; hrv: number | null;
}

export function suuntoTimeline(ctx: Ctx, pick: Selection, now = Date.now()) {
  const range = bounds(ctx, pick);
  if (!range) return null;
  const { db, tz } = ctx;
  const { from, to } = range;
  const until = Math.min(now + 1, to);
  const readings = loadResolvedReadings(db, from, until, true).readings;
  const curveMinutes = minuteCurve(db, from, until), curveQuarters = quarterCurve(db, from, until, readings);
  // Individual records, not a joined nightly total. No fabricated sleep stages.
  const sleeps = (db.prepare(`SELECT start_utc AS start, end_utc AS end, is_nap AS nap,
      hr_avg AS hr, hrv_avg_ms AS hrv FROM sleep_session
      WHERE end_utc > ? AND start_utc < ? ORDER BY start_utc`).all(from, until) as unknown as Period[])
    .map(p => ({ ...p, nap: !!p.nap }));
  const heart = heartRateWindow(ctx, from, until);
  // Which brand's heart rate and sleep this window holds, for the label next to the line.
  const brands = (db.prepare(`SELECT provider FROM wellness_hr_sample WHERE start_utc >= ?1 AND start_utc < ?2 UNION SELECT provider FROM wellness_hour WHERE start_utc >= ?1 AND start_utc < ?2
      UNION SELECT provider FROM activity WHERE start_utc >= ?1 AND start_utc < ?2 ORDER BY 1`).all(from, until) as { provider: string }[]).map((r) => r.provider);
  const sync = db.prepare(`SELECT MAX(imported_at) AS at FROM import_job
    WHERE source_type IN ('suunto_api','garmin_api') AND status IN ('ok','partial')`).get() as { at: number | null };
  const { activities, events } = chartEvents(ctx, from, to, now);
  const intervals = namedIntervals(db,from,Math.min(now,to));
  const named = new Set(intervals.map(p=>p.key));
  const moments=events.filter(e=>!e.sameAs&&e.kind!=="measurement"&&!e.activityId&&!named.has(e.key))
    .map(e=>({t:e.t,kind:e.kind,label:e.description,pending:!!e.basalPending}));
  const interruptions = signalGaps(db,from,to,now,ctx.liveIntervalMin);
  return { ...range, now, timeZone: tz, readings, curveMinutes, curveQuarters, interruptions, sleeps, ...heart, activities, moments, intervals, factors:chartFactors(db,tz,from,to,now), dayEntries:allDayEntries(db,tz,from,to,now), synced: sync.at, brands };
}

// Keep Today and Insights on the same UTC window and source precedence.
function heartRateWindow({ db, settings }: Ctx, from: number, until: number) {
  const workouts = listWorkouts(db, from, until, settings.language, true).map(w => ({
    id: w.id, ref: workoutRef(w.provider, w.id), provider: w.provider, label: w.label, start: w.startUtc, end: w.endUtc, hr: w.avgHr,
  }));

  // Keep the sources distinct. A minute of training HR is a mean of samples
  // in that clock minute, plotted at their average timestamp. Do not mix
  // different workouts or replace missing intervals with a session mean.
  const minutes = db.prepare(`SELECT ROUND(AVG(t_utc)) AS t, ROUND(AVG(bpm), 1) AS v
    FROM hr_sample WHERE activity_id = ? AND t_utc >= ? AND t_utc < ?
    GROUP BY CAST(t_utc / 60000 AS INTEGER) ORDER BY t`);
  const training = workouts.map(w => ({
    id: w.id,
    points: minutes.all(w.id, Math.max(w.start, from), Math.min(w.end + 1, until)) as unknown as Reading[],
  })).filter(w => w.points.length);
  const occupied = new Set(training.flatMap(w => w.points.map(p => Math.floor(p.t / MIN))));
  const watch = (db.prepare(`SELECT start_utc AS t, hr_avg AS v FROM wellness_hr_sample
    WHERE start_utc >= ? AND start_utc < ? ORDER BY start_utc`).all(from, until) as unknown as Reading[])
    .filter(p => !occupied.has(Math.floor(p.t / MIN)));
  // A coarse average describes an entire hour. Only use it where there is
  // no finer source and display it as a bounded block, never a point.
  const fine = [...watch, ...training.flatMap(w => w.points)];
  const hours = wellnessHours(db, from - HOUR + 1, until).flatMap(h => {
    const start = h.startUtc, end = start + HOUR;
    if (h.hrAvg === null || fine.some(p => p.t >= start && p.t < end)) return [];
    return [{ start, end, v: h.hrAvg }];
  });
  return { workouts, watch, training, hours };
}

// The header always refers to the last individual observation in the past
// 24 hours, even while the chart is pinned to a different day. An hourly
// summary or workout average is never presented as a current observation.
export function todayHeartRate(ctx: Ctx, from: number, to: number, now: number) {
  const { db } = ctx;
  const { watch, training, hours } = heartRateWindow(ctx, from, Math.min(to, now + 1));
  const since = now - 24 * HOUR;
  const recentWatch = db.prepare(`SELECT start_utc AS t, hr_avg AS v, provider FROM wellness_hr_sample
    WHERE start_utc >= ? AND start_utc <= ? ORDER BY start_utc DESC LIMIT 1`).get(since, now) as (Reading & { provider: string }) | undefined;
  let latest: (Reading & { source: "watch" | "training"; provider: string }) | null =
    recentWatch ? { ...recentWatch, source: "watch" } : null;
  const lastSample = db.prepare(`SELECT t_utc AS t, bpm AS v FROM hr_sample
    WHERE activity_id = ? AND t_utc >= ? AND t_utc <= ? ORDER BY t_utc DESC LIMIT 1`);
  for (const w of listWorkouts(db, (recentWatch?.t ?? since) - 1, now + 1, ctx.settings.language, true)) {
    const r = lastSample.get(w.id, Math.max(w.startUtc, since), Math.min(w.endUtc, now)) as Reading | undefined;
    if (r && (!latest || r.t >= latest.t)) latest = { ...r, source: "training", provider: w.provider };
  }
  return { watch, training, hours, latest };
}
