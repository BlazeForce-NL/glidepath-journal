import { MIN, percentile, sensorWindow, type EventView } from "./compute.ts";
import { LIBRE_MATCH_MS, loadEvents, loadResolvedReadings, type Reading } from "./events.ts";
import { buildWindow, insulinUseLookup, loadRange, type Ctx } from "./dashboard.ts";
import { addDays, localStartUtc, toLocal } from "./time.ts";
import { listWorkouts, sleepNights } from "../wellness.ts";
import { workoutReport } from "../workout-links.ts";
import { sportHint } from "./workout-match.ts";
import { tr } from "../i18n.ts";
import { allDayEntries, namedIntervals } from "../journal.ts";
import { resolveReadings } from "../timeline.ts";
import { LIVE_POINT_SQL } from "./signal-gaps.ts";
import { chartFactors } from "../factor-context.ts";

const HOUR = 60 * MIN;
const GAP = 20 * MIN;
export const WINDOWS = ["1h", "3h", "6h", "12h", "24h", "48h", "today"];
export function displayWindow(range: string, anchor: string | null, tz: string, now: number) {
  if (!WINDOWS.includes(range) || (anchor !== null && !/^\d{12,13}$/.test(anchor))) return null;
  const at = anchor === null ? now : Number(anchor);
  if (at > now || at < Date.UTC(2000, 0, 1)) return null;
  const date = toLocal(at, tz).date;
  const from = range === "today" ? localStartUtc(date, tz) : at - parseInt(range) * HOUR;
  const to = range === "today" ? localStartUtc(addDays(date, 1), tz) : at;
  return { from, to, date, pinned: anchor !== null };
}

function firstAt(rs: Reading[], t: number) {
  let a = 0, b = rs.length;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (rs[mid]!.t < t) a = mid + 1;
    else b = mid;
  }
  return a;
}
function nearest(rs: Reading[], t: number, tolerance: number) {
  const i = firstAt(rs, t);
  const a = rs[i - 1], b = rs[i];
  const r = a && (!b || t - a.t <= b.t - t) ? a : b;
  return r && Math.abs(r.t - t) <= tolerance ? r : null;
}

// Display-only layer. Keep the resolved readings, header, event statistics and
// forecast inputs independent of these means. A delayed history point can have
// a very different value only seconds away from the original live reading.
export function minuteCurve(db: Ctx["db"], from: number, to: number) {
  const rows = db.prepare(`SELECT g.measured_at_utc AS t, g.value_mmol_l AS v
    FROM glucose_reading g JOIN source_record r ON r.id = g.source_record_id
    WHERE g.series = 'llu' AND g.measured_at_utc >= ? AND g.measured_at_utc < ?
      AND ${LIVE_POINT_SQL}
    ORDER BY g.measured_at_utc`).all(Math.floor(from / MIN) * MIN - 4 * MIN, to) as { t: number; v: number }[];

  // A point is anchored at the most recent actual reading of its clock minute.
  // Read four prior minutes for a consistent result across zoom levels, but
  // never return those earlier points or invent observations for missing minutes.
  const window = new Map<number, number>();
  const points: [time: number, measured: number, mean: number | null][] = [];
  for (let i = 0; i < rows.length; i++) {
    const { t, v } = rows[i]!;
    const minute = Math.floor(t / MIN);
    if (i + 1 < rows.length && Math.floor(rows[i + 1]!.t / MIN) === minute) continue;
    for (const key of window.keys()) if (key < minute - 4) window.delete(key);
    window.set(minute, v);
    if (t < from) continue;
    let sum = 0;
    for (const value of window.values()) sum += value;
    points.push([t, v, window.size >= 3 ? sum / window.size : null]);
  }
  return points;
}

/**
 * The sensor's own quarter-hour values, the ones LibreView exports and LibreLinkUp returns as graph history.
 * That history runs behind and can miss a slot: there an actual live reading stands in, and the line always
 * ends at the last reading. Nothing is averaged or interpolated here, and a real gap stays a gap.
 */
export function quarterCurve(db: Ctx["db"], from: number, to: number, readings: Reading[]) {
  const rows = db.prepare(`SELECT g.measured_at_utc AS t, g.value_mmol_l AS v, g.series
    FROM glucose_reading g JOIN source_record r ON r.id = g.source_record_id
    WHERE g.series IN ('historic', 'llu') AND g.measured_at_utc >= ? AND g.measured_at_utc < ?
      AND (g.series = 'historic' OR NOT COALESCE(${LIVE_POINT_SQL}, 0))
    ORDER BY g.measured_at_utc`).all(from - 15 * MIN, to + 15 * MIN) as { t: number; v: number; series: string }[];
  // The CSV wins from LibreLinkUp, and contradicting CSV values of one slot are left out (see resolveReadings).
  const csv = rows.filter(r => r.series === "historic").map(r => r.t);
  const history = resolveReadings(rows, true).rows.filter(r => r.t >= from && r.t < to &&
    (r.series === "historic" || !csv.some(t => Math.abs(t - r.t) < 7.5 * MIN)));
  const points: [time: number, value: number][] = [];
  let i = 0;
  const add = (p: { t: number; v: number }) => points.push([p.t, p.v]);
  for (const r of readings) {
    while (i < history.length && history[i]!.t <= r.t) add(history[i++]!);
    const last = points.at(-1), next = history[i];
    if ((!last || r.t - last[0] >= 14.5 * MIN) && (!next || next.t - r.t >= 7.5 * MIN)) add(r);
  }
  while (i < history.length) add(history[i++]!);
  const end = readings.at(-1);
  if (end && end.t > (points.at(-1)?.[0] ?? 0)) add(end);
  return points;
}

// Shared by the current arrow and each interval. Compare using mmol/L per minute,
// before converting display units. Round only to remove subtraction noise at the boundaries.
export function trendForRate(perMin: number): "rising_fast" | "rising" | "stable" | "falling" | "falling_fast" {
  const rate = Number(perMin.toFixed(9));
  if (rate >= 0.11) return "rising_fast";
  if (rate >= 0.06) return "rising";
  if (rate <= -0.11) return "falling_fast";
  if (rate <= -0.06) return "falling";
  return "stable";
}

/** Same observed interval for Today and the personal read-only interface. */
export function currentTrend(recent: Reading[], now: number, freshMs: number) {
  const last = recent.at(-1);
  if (last && last.t <= now && now - last.t <= freshMs) {
    const prev = [...recent].reverse().find(r => last.t - r.t >= 10 * MIN && last.t - r.t <= 20 * MIN);
    if (prev) {
      const minutes = (last.t - prev.t) / MIN;
      const ratePerMin = (last.v - prev.v) / minutes;
      return {ratePerMin,trend:trendForRate(ratePerMin),trendMinutes:Math.round(minutes)};
    }
  }
  return {ratePerMin:null,trend:null,trendMinutes:null};
}

// How long the current reading has been in, above or below range. Only an observed change counts as the
// start; a measurement gap or the edge of the data makes it a minimum. Descriptive, never carried forward.
export function rangeStreak(recent: Reading[], low: number, high: number, now: number, freshMs: number) {
  const last = recent.at(-1);
  if (!last || last.t > now || now - last.t > freshMs) return null;
  const level = (v: number) => v < low ? "lo" : v > high ? "hi" : "within";
  const state = level(last.v);
  let first = last, atLeast = true;
  for (let i = recent.length - 2; i >= 0; i--) {
    const r = recent[i]!;
    if (first.t - r.t > GAP) break;
    if (level(r.v) !== state) { atLeast = false; break; }
    first = r;
  }
  return { state, since: first.t, minutes: Math.round((last.t - first.t) / MIN), atLeast };
}

// The latest sample is the anchor even when the user is browsing a different day.
// No extrapolation across a break, no carry-forward and no quarter-hour proxy for a 5 min change.
export function recentChanges(rs: Reading[], now: number, freshMs: number) {
  const last = rs.at(-1);
  return [5, 15, 30, 60].map(minutes => {
    const prev = last && last.t <= now && now - last.t <= freshMs ?
      nearest(rs, last.t - minutes * MIN, (minutes === 5 ? 1 : 2) * MIN) : null;
    if (prev && last && !extremes(rs, prev.t, last.t).gap) {
      const delta = last.v - prev.v;
      return { minutes, from: prev.t, delta, trend: trendForRate(delta / ((last.t - prev.t) / MIN)) };
    }
    return { minutes, from: null, delta: null, trend: null };
  });
}

// Extrema and timing come only from samples, independent of the display curve.
// Never weight summary statistics by the number of near-simultaneous polls.
export function extremes(rows: Reading[], from: number, end: number) {
  const lo = firstAt(rows, from), hi = firstAt(rows, end + 1);
  let peak: Reading | null = null, low: Reading | null = null, last = from, gap = 0;
  let dense = 0;
  for (let i = lo; i < hi; i++) {
    const r = rows[i]!;
    if (i > lo && r.t - last <= 90_000) dense++;
    gap = Math.max(gap, r.t - last);
    last = r.t;
    if (!peak || peak.v < r.v) peak = r;
    if (!low || low.v > r.v) low = r;
  }
  return { peak, low, count: hi - lo, dense: dense > 0, gap: Math.max(gap, end - last) > GAP };
}

// A moment belongs to its start window, but its shading follows elapsed time
// across zoom boundaries and midnight. Manual entries last at most 1440 min.
export function chartEvents({ db, settings, tz }: Ctx, from: number, to: number, now: number) {
  const until = Math.min(now, to);
  if (until < from) return { activities: [], events: [] };
  // Keep the matching context at the right edge, so zooming in cannot split
  // a nearby manual registration and its watch activity into separate bands.
  const rows = loadEvents(db, tz, from - 24 * HOUR, Math.min(now + 1, to + LIBRE_MATCH_MS), {
    includeLibre: settings.includeLibreCarbsInsulin, lunchWalkMinutes: settings.lunchWalkMinutes,
    insulinUse: insulinUseLookup(db), lang: settings.language, overlappingWorkouts: true,
  });
  const activities = rows.flatMap(e => {
    if (e.sameAs || e.t >= until) return [];
    const end = e.workoutStats?.endUtc ?? e.t + (e.exerciseMin ?? 0) * MIN;
    if (end <= e.t || end <= from) return [];
    const label = e.workoutStats?.label || e.exerciseType || (e.exerciseEstimated ? tr(settings.language, "sportName.walking") : null);
    return [{ key: e.key, start: e.t, end, label, estimated: !!e.exerciseEstimated,
      ...(e.activityId ? {activityId:e.activityId,description:e.description} : {}) }];
  });
  return { activities, events: rows.filter(e => e.t >= from && e.t < to && e.t <= now) };
}

export function timelineDetails(ctx: Ctx, events: EventView[], rs: Reading[], from: number, to: number, now: number) {
  const end = Math.min(now, to);
  const nightRows = sleepNights(ctx.db, toLocal(from, ctx.tz).date, addDays(toLocal(end, ctx.tz).date, 2));
  const sleep = [...nightRows.values()].flatMap(n => n.intervals
    .filter(([a, b]) => a < end && b > from && b <= now).map(([a, b]) => ({ from: a, to: b })));
  const extra = Math.max(0, Math.min(now - to, ctx.settings.windowHours * HOUR));
  const points = extra > 0 ? rs.concat(loadResolvedReadings(ctx.db, to, to + extra + 1, true).readings) : rs;
  const {activities} = chartEvents(ctx, from, to, now);
  const visible = new Set(activities.map(p=>p.key));
  const moments = workoutReport(events).filter(e => e.kind !== "measurement" &&
    !(e.kind === "exercise" && e.workoutLink && e.sameAs && visible.has(e.sameAs))).map(e => {
    const stop = e.t + ctx.settings.windowHours * HOUR;
    const observed = !e.sameAs && (e.kind === "meal" || e.kind === "exercise") ? extremes(points, e.t, Math.min(now, stop)) : null;
    return {
      key: e.key, t: e.t, kind: e.kind, localMinute: e.localMinute, localDate: e.localDate, description: e.description,
      ...(e.editable ? { editable: e.editable } : {}),
      basalPending: e.basalPending === true, carbs: e.carbs, carbsQuality: e.carbsQuality ?? null, bolus: e.bolus, basal: e.basal,
      otherInsulin: e.otherInsulin, exerciseMin: e.exerciseMin, exerciseEstimated: e.exerciseEstimated ?? false,
      endUtc: e.workoutStats?.endUtc ?? null, activityId: e.activityId, overlap: e.overlap,
      peak: observed?.peak?.v ?? null, observed, ongoing: stop > now,
    };
  });
  return { sleep, moments, activities, factors:chartFactors(ctx.db,ctx.tz,from,to,now), intervals: namedIntervals(ctx.db,from,end), dayEntries:allDayEntries(ctx.db,ctx.tz,from,to,now) };
}

// A morning recap covers yesterday and the sleep ending today. Later in the day,
// describe the elapsed day only. No draft or health values persist outside the app.
export function dailyRecap(ctx: Ctx, now: number) {
  const local = toLocal(now, ctx.tz);
  const date = local.minute < 12 * 60 ? addDays(local.date, -1) : local.date;
  const start = localStartUtc(date, ctx.tz);
  const end = Math.min(now, localStartUtc(addDays(date, 1), ctx.tz));
  const day = buildWindow(ctx, start, end, now);
  const actual = loadResolvedReadings(ctx.db, start, end, true).readings;
  const nights = sleepNights(ctx.db, addDays(local.date, -14), addDays(local.date, 1));
  const night = nights.get(local.date);
  let sleep = null;
  if (night && night.endUtc <= now && night.intervals.length) {
    const all = loadResolvedReadings(ctx.db, night.startUtc, night.endUtc, true).readings;
    const during = all.filter(r => night.intervals.some(([a, b]) => a <= r.t && r.t < b));
    const complete = night.intervals.every(([a, b]) => sensorWindow(during, a, b).adequate && !extremes(during, a, b).gap);
    const previous = [...nights.values()].filter(n => n.wakeDate < local.date && n.intervals.length &&
      n.endUtc <= night.startUtc && n.durationS > 0);
    // Another brand measures HRV in another way.
    const previousHrv = previous.flatMap(n => n.provider === night.provider && n.hrvAvg != null && n.hrvAvg > 0 ? [n.hrvAvg] : []);
    const baseline = previousHrv.length >= 5 && night.hrvAvg != null && night.hrvAvg > 0
      ? { nights: previousHrv.length, hrv: median(previousHrv) } : null;
    sleep = {
      from: night.startUtc, to: night.endUtc, minutes: Math.round(night.durationS / 60), manual: Math.round(night.manualS / 60), provider: night.provider,
      hr: night.hrAvg, hrv: night.hrvAvg, complete, baseline,
      low: complete ? extremes(during, night.startUtc, night.endUtc).low : null
    };
  }
  const meals = day.events.filter(e => e.kind === "meal");
  const workouts = day.events.filter(e => e.kind === "exercise" && !e.sameAs);
  return {
    date, sleep, meals: meals.length, workouts: workouts.length, minutes: day.totals.exerciseMin,
    estimated: day.totals.estimatedExerciseMin, measured: day.quality.share,
    inRange: day.quality.representative ? day.stats.inRange : null, observed: extremes(actual, start, end),
    overlap: meals.filter(e => e.overlap).length,
    lastTraining: workouts.filter(e => e.activityId).at(-1)?.activityId ?? null
  };
}

// Shared alignment grid. Every value is a real observation within 8 min of
// the checkpoint. Each measurement can only be used once.
export function align(rs: Reading[], t: number, now: number) {
  let used = -Infinity;
  return Array.from({ length: 9 }, (_, i) => {
    const at = t + i * 15 * MIN;
    if (at > now) return null;
    const p = nearest(rs, at, 8 * MIN);
    if (!p || p.t > now || p.t <= used) return null;
    used = p.t;
    return p;
  });
}
type Meal = { id: number; meal: number | null; portion: number; carbs: number | null; extra: number; items: string | null };
type Example = { key: string; at: number; date: string; distance: number; points: Reading[]; walk: boolean; portion: number | null; exercise: boolean; insulin: boolean };
const median = (a: number[]) => percentile(a.sort((x, y) => x - y), 0.5);
const ratio = (x: number, y: number) => Math.abs(x - y) / Math.max(x, y, 0.001);
function summarize(examples: Example[]) {
  if (examples.length < 3) return { count: examples.length, curve: null, dates: [] };
  const curve = Array.from({ length: 9 }, (_, i) => {
    const values = examples.map(e => e.points[i]!.v);
    return { min: Math.min(...values), max: Math.max(...values), median: median(values)! };
  });
  return { count: examples.length, dates: examples.map(e => e.date), curve };
}

// Local nearest-neighbour retrieval, no prompts, treatment advice or forecast.
// Only match a real logged recipe or a workout of known type. Uniform sampling
// prevents minute-rich days from outweighing LibreView history.
export function compareMoment(ctx: Ctx, key: string, at: number, now = Date.now()) {
  const local = toLocal(at, ctx.tz);
  const loaded = loadRange(ctx, addDays(local.date, -90), addDays(local.date, 2));
  const events = loaded.events.filter(e => !e.sameAs && e.t <= now);
  const target = events.find(e => e.key === key && e.t === at);
  if (!target || (target.kind !== "meal" && target.kind !== "exercise")) return null;
  const meal = target.kind === "meal";
  const { db } = ctx;
  const meals = new Map((db.prepare(`SELECT id,meal_id AS meal,COALESCE(portion,1) AS portion,
    carbs_meal_g AS carbs,COALESCE(carbs_extra_g,0) AS extra,meal_items_json AS items FROM log_entry
    WHERE occurred_utc BETWEEN ? AND ? AND meal_id IS NOT NULL`).all(loaded.fromUtc, at) as Meal[]).map(r => [r.id, r]));
  const workouts = new Map(listWorkouts(db, loaded.fromUtc, at + 1, ctx.settings.language).map(w => [w.id, w]));
  const recipe = meals.get(target.logEntryId ?? -1);
  const training = workouts.get(target.activityId ?? -1);
  const family = (e: EventView) => e.sportHint?.family || sportHint(e.workoutStats?.label ?? e.description, e.exerciseMin).family;
  const group = family(target);
  // Select the closest real minute, even when later CSV history is available.
  const detail = (t: number, until: number) =>
    loadResolvedReadings(db, t - 8 * MIN, Math.min(until, t + 2 * HOUR + 8 * MIN) + 1, true).readings;
  const sample = detail(at, now);
  const points = align(sample, at, now);
  const start = points[0];
  const actual = extremes(sample, at, Math.min(now, at + 2 * HOUR));
  // First observed return near start *after* a recorded rise. Don't cross gaps.
  const back = start && !actual.gap && actual.peak && actual.peak.v > start.v + 0.5
    ? sample.find(p => p.t <= at + 2 * HOUR && p.t > actual.peak!.t && Math.abs(p.v - start.v) <= 0.5) : null;
  const after = (e: EventView) => events.filter(x => x.t >= e.t && x.t < e.t + 2 * HOUR);
  const overlap = (e: EventView) => meal && (e.overlap || after(e).some(x => x.kind === "meal" && x.key !== e.key));
  const category = (e: EventView) => {
    const movements = events.filter(x => x.key !== e.key && x.kind === "exercise" && x.t < e.t + 2 * HOUR &&
      (x.t >= e.t || (x.workoutStats?.endUtc ?? x.t + (x.exerciseMin ?? 0) * MIN) > e.t));
    return {
      walk: movements.some(x => family(x) === "walk"),
      exercise: movements.length > 0,
      insulin: events.some(x => x.t >= e.t - 30 * MIN && x.t < e.t + 2 * HOUR && (x.bolus || x.otherInsulin))
    };
  };
  const features = category(target);
  const result = {
    key, at, kind: target.kind, points, actual, features, returnAt: back?.t ?? null,
    samples: sample.filter(p => p.t >= at && p.t <= at + 2 * HOUR),
    ongoing: now < at + 2 * HOUR, estimated: target.carbsQuality === "estimated" || !!target.exerciseEstimated
  };
  const reason = meal && (!recipe?.items || recipe.items === "[]" || recipe.carbs === null || target.carbsQuality === "suggested" || target.carbsQuality === "lower_bound" || target.unverified)
    ? "recipe" : !meal && (!group || !target.exerciseMin || target.exerciseEstimated) ? "workout" :
      !start ? "start" : overlap(target) ? "overlap" : null;
  const excluded = { overlap: 0, incomplete: 0, context: 0, repeated: 0 };
  const candidates: Example[] = [];
  if (!reason && start) for (const e of events) {
    if (e.kind !== target.kind || e.t >= at || e.localDate === target.localDate) continue;
    const m = meals.get(e.logEntryId ?? -1);
    if (meal ? (!recipe || !m || m.meal !== recipe.meal) : family(e) !== group) continue;
    if (overlap(e)) { excluded.overlap++; continue; }
    const age = Math.abs(e.localMinute - target.localMinute);
    const clock = Math.min(age, 1440 - age);
    const workout = workouts.get(e.activityId ?? -1);
    if (clock > 180 || (meal && (e.dayPart !== target.dayPart || e.unverified || e.carbsQuality === "lower_bound" ||
      e.carbsQuality === "suggested" || m!.items !== recipe!.items || m!.carbs !== recipe!.carbs ||
      Math.abs(m!.extra - recipe!.extra) > 5)) ||
      (!meal && (!e.exerciseMin || e.exerciseEstimated || ratio(e.exerciseMin, target.exerciseMin!) > 0.25 ||
        (training?.distanceKm && workout?.distanceKm && ratio(training.distanceKm, workout.distanceKm) > 0.25) ||
        (training?.avgHr && workout?.avgHr && Math.abs(training.avgHr - workout.avgHr) > 15)))) {
      excluded.context++; continue;
    }
    const history = detail(e.t, at - 1);
    const row = align(history, e.t, at - 1);
    if (e.t + 2 * HOUR >= at || !row.every((p): p is Reading => p !== null) || extremes(history, e.t, e.t + 2 * HOUR).gap || row.some((p, i) => i > 0 && p.t - row[i - 1]!.t > GAP)) {
      excluded.incomplete++; continue;
    }
    const baseline = Math.abs(row[0]!.v - start.v);
    if (baseline > 2) { excluded.context++; continue; }
    const f = category(e);
    const duration = meal ? ratio(m!.portion, recipe!.portion) : ratio(e.exerciseMin!, target.exerciseMin!);
    const distance = clock / 180 + baseline / 2 + duration * 4 + Number(f.insulin !== features.insulin)
      + Number(f.exercise !== features.exercise) * 0.5 + Number(f.walk !== features.walk) * 0.5;
    candidates.push({ key:e.key, at:e.t, date: e.localDate, distance, points: row, portion: m?.portion ?? null, ...f });
  }
  const days = new Set<string>();
  const distinct = candidates.sort((a, b) => a.distance - b.distance || b.date.localeCompare(a.date)).filter(c => {
    if (days.has(c.date)) { excluded.repeated++; return false; }
    days.add(c.date); return true;
  });
  const comparable = distinct.filter(c => !meal || ratio(c.portion!, recipe!.portion) <= 0.2);
  excluded.context += distinct.length - comparable.length;
  const best = comparable.slice(0, 12);
  const groups = meal && recipe ? {
    walk: summarize(comparable.filter(c => c.walk)),
    rest: summarize(comparable.filter(c => !c.exercise)),
    smaller: summarize(distinct.filter(c => c.portion! < recipe.portion * 0.8)),
    larger: summarize(distinct.filter(c => c.portion! > recipe.portion * 1.25))
  } : null;
  return {
    ...result, zone: ctx.tz, reason, excluded, matches: summarize(best), groups, total: distinct.length,
    related: best.map(({key,at,date}) => ({key,at,date})),
    // At low counts show measured examples by date, never a purported pattern.
    examples: best.length < 3 ? best.map(e => ({ date: e.date, points: e.points })) : [],
    withInsulin: best.filter(c => c.insulin).length, withExercise: best.filter(c => c.exercise).length
  };
}
