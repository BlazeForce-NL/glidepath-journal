import { movementPoints, recoveryPoints } from "./coaching.ts";
import { loadResolvedReadings } from "../events.ts";
import { toLocal } from "../time.ts";
import { coverage, MIN, SLOT_MS } from "../compute.ts";
import { type Query, days, iso, layers } from "./model.ts";
import { series } from "./series.ts";
import { legacyFactors } from "./context.ts";
import { chartEvents } from "../live-insights.ts";
import { signalGaps } from "../signal-gaps.ts";
import {
  activity,
  journal,
  meals,
  insulin,
  medication,
  logbook,
  workouts,
  sleep,
  recovery,
  movementHours,
  recoveryHours,
} from "./records.ts";
import { usedProviders, watchTable, type Provider } from "../../wearables/providers.ts";

export function context(q: Query) {
  return [...journal(q).filter((j) => q.allow.includes(layers[j.layer])), ...legacyFactors(q)].sort(
    (a, b) => a.at.localeCompare(b.at) || a.ref.localeCompare(b.ref),
  );
}
export function minuteInterruptions(q: Query) {
  return signalGaps(q.db, q.a, q.b, q.now, q.liveIntervalMin).map((g) => ({
    kind: "signal_gap",
    ref: "gap:" + g.start,
    at: iso(g.start)!,
    end: iso(g.end)!,
    durationMin: (g.end - g.start) / MIN,
    open: g.open,
    status: g.status,
    expectedMinutes: g.expected,
    restoredMinutes: g.restored,
    missingMinutes: g.expected - g.restored,
    historicalPoints: g.history,
  }));
}
export function entriesWithContext(q: Query) {
  const logged = logbook(q);
  const known = new Set(logged.map((l) => l.ref));
  return [...logged, ...context(q).filter((j) => !known.has(j.ref))].sort((a, b) => a.at.localeCompare(b.at));
}
// Keep explicitly labelled hourly summaries for periods predating detailed
// watch imports. Never mix a summary with raw points from the same hour.
function withFallback<T extends {at:string}, H extends {at:string;end:string}>(points:T[], hours:H[]):(T|H)[]{
  return [...points,...hours.filter(h=>!points.some(p=>p.at>=h.at&&p.at<h.end))];
}
export function timeline(q: Query) {
  const has = (k: keyof typeof layers) => q.include.includes(k);
  // A grant can be broader than this call. Restrict nested HR, HRV and free text as well.
  q = {
    ...q,
    allow: q.allow.filter((k) => (k === "notes:read" ? has("notes") : q.include.some((layer) => layers[layer] === k))),
  };
  const logs = has("notes")
    ? logbook(q).filter((x) => x.kind === "note" || (x.kind === "measurement" && has("glucose")))
    : [];
  const marks = q.include.some((k) => ["notes", "meals", "symptoms", "weight"].includes(k))
    ? context(q).filter((j) => has(j.layer) && j.layer !== "insulin" && j.layer !== "medication" && j.kind !== "meal")
    : [];
  const knownLogs = new Set(logs.map((l) => l.ref));
  const activityChart = has("activity") ? chartEvents(q, q.a, q.b, q.now) : null;
  const exercise = activityChart
    ? [
        ...activityChart.activities
          .filter((a) => !a.activityId)
          .map((a) => ({
            at: iso(a.start)!,
            end: iso(a.end),
            kind: "movement",
            ref: a.key,
            durationMin: (a.end - a.start) / MIN,
            estimated: a.estimated,
          })),
        ...activityChart.events
          .filter((e) => !e.sameAs && !e.activityId && e.kind === "exercise" && !e.exerciseMin)
          .map((e) => ({
            at: iso(e.t)!,
            end: null,
            kind: "movement",
            ref: e.key,
            durationMin: null,
            estimated: false,
          })),
      ]
    : [];
  const measured = has("recovery")
    ? sleep(q).filter((s) => !s.nap && s.end && Date.parse(s.end) >= q.a && Date.parse(s.end) < q.b)
    : [];
  const hrv = measured
    .map((s) => ({
      kind: "recovery",
      ref: s.ref,
      at: s.end!,
      estimated: true,
      nightHrvMs: s.hrvMs,
      date: toLocal(Date.parse(s.end!), q.tz).date,
    }))
    .filter((s) => s.nightHrvMs != null);
  return [
    ...(has("glucose") ? series(q, "glucose") : []),
    ...(has("heart_rate") ? series(q, "heart_rate") : []),
    ...(has("sleep") ? sleep(q) : []),
    ...(has("activity") ? workouts(q) : []),
    ...exercise,
    ...(has("meals")
      ? meals(q).map(({ ingredients, ...m }) => ({ ...m, ingredientsCount: ingredients?.length ?? null }))
      : []),
    ...(has("medication") ? medication(q) : []),
    ...(has("insulin") ? insulin(q) : []),
    ...logs,
    ...marks.filter((m) => !knownLogs.has(m.ref)),
    ...(has("signal_gaps") ? minuteInterruptions(q) : []),
    ...hrv,
    ...(has("activity") ? (q.resolution==="raw" ? withFallback(movementPoints(q),movementHours(q)) : movementHours(q)) : []),
    ...(has("recovery") ? (q.resolution==="raw" ? withFallback(recoveryPoints(q),recoveryHours(q)) : recoveryHours(q)) : []),
  ].sort(
    (a, b) => a.at.localeCompare(b.at) || String(a.ref).localeCompare(String(b.ref)) || a.kind.localeCompare(b.kind),
  );
}
type Source = readonly [name: string, table: string, time: string, kind: string, where: string];
const watch = (p: Provider): Source[] => [
  [p + "_activity", watchTable("activity", p), "start_utc", "workout", "1"],
  [p + "_movement_recovery_hour", watchTable("wellness_hour", p), "start_utc", "activity_or_recovery", "steps IS NOT NULL OR hrv_ms IS NOT NULL"],
  [p + "_sleep", watchTable("sleep_session", p), "start_utc", "wearable_estimate", "1"],
  [p + "_hour", watchTable("wellness_hour", p), "start_utc", "hourly_aggregate", "1"],
  [p + "_movement_samples", watchTable("watch_sample", p), "start_utc", "watch_sample", "kind='movement'"],
  [p + "_recovery_samples", watchTable("watch_sample", p), "start_utc", "wearable_estimate", "kind='recovery'"],
  [p + "_hr", watchTable("wellness_hr_sample", p), "start_utc", "watch_sample", "1"],
  [p + "_workout_hr", "hr_sample", "t_utc", "watch_sample", `activity_id IN (SELECT id FROM activity_all WHERE provider='${p}')`],
  // Suunto's own estimates are in the rows above.
  ...(p === "suunto" ? [] : [
    [p + "_metric_samples", "wearable_sample", "t_utc", "wearable_estimate", `provider='${p}'`],
  ] as Source[]),
];
/** Suunto stays listed when nothing came in, as before. Another brand appears once it delivered something. */
export const watchBrands = (q: Pick<Query, "db" | "provider">): Provider[] => (q.provider ? [q.provider] : [...new Set<Provider>(["suunto", ...usedProviders(q.db)])]);
export function availability(q: Query) {
  const sources: Source[] = [
    ["libre", "glucose_reading", "measured_at_utc", "sensor", "series='historic'"],
    ["libre_scan", "glucose_reading", "measured_at_utc", "scan", "series='scan'"],
    ["librelinkup", "glucose_reading", "measured_at_utc", "sensor", "series='llu'"],
    ...watchBrands(q).flatMap(watch),
    ["logbook", "log_entry", "occurred_utc", "self_report", "1"],
    ["journal", "journal_entry", "occurred_utc", "self_report", "deleted_at IS NULL"],
  ];
  // All SQL identifiers come from the constant lists above.
  return sources.map(([source, table, field, kind, where]) => {
    const row = q.db
      .prepare(`SELECT min(${field}) a,max(${field}) b,count(*) n FROM ${table} WHERE ${where}`)
      .get() as {
      a: number | null;
      b: number | null;
      n: number;
    };
    return {
      source,
      kind,
      first: iso(row.a),
      latest: iso(row.b),
      records: row.n,
      ageMin: row.b == null ? null : (q.now - row.b) / MIN,
    };
  });
}
export function sync(q: Query) {
  const state = q.db.prepare(
    `SELECT json_extract(state_json,'$.lastSuccess') atTime,
    json_extract(state_json,'$.error') IS NOT NULL failed FROM connector_state WHERE name=?`,
  );
  const poller = (name: string) => {
    const status = state.get(name);
    return status ? { lastSuccessAt: typeof status.atTime === "number" ? status.atTime : null, failed: !!status.failed } : null;
  };
  const garmin = poller("garmin");
  const stmt = q.db.prepare(`SELECT MAX(imported_at) last, MAX(CASE WHEN status='ok' THEN imported_at END) ok,
    MAX(CASE WHEN status='partial' THEN imported_at END) partial, MAX(CASE WHEN status='failed' THEN imported_at END) failed
    FROM import_job WHERE source_type=?`);
  return ["libreview_csv", "librelinkup", "suunto_api", "suunto_json", ...(garmin || watchBrands(q).includes("garmin") ? ["garmin_api"] : [])].map((source) => {
    const row = stmt.get(source) as {
      last: number | null;
      ok: number | null;
      partial: number | null;
      failed: number | null;
    };
    const poll = source === "librelinkup" ? q.sync : source === "suunto_api" ? poller("suunto_hourly") : source === "garmin_api" ? garmin : null;
    return {
      source,
      lastImport: iso(row.last),
      lastFullImport: iso(row.ok),
      lastPartial: iso(row.partial),
      lastFailure: iso(row.failed),
      lastSuccessfulPoll: iso(poll?.lastSuccessAt),
      pollFailed: poll?.failed ?? null,
      ageSinceFullImportMin: row.ok == null ? null : (q.now - row.ok) / MIN,
    };
  });
}
export function quality(q: Query) {
  const resolved = loadResolvedReadings(q.db, q.a, q.b);
  const slots = new Set(resolved.readings.map((r) => Math.floor(r.t / SLOT_MS)));
  const cov = coverage(resolved.readings, q.a, q.b, q.now);
  const duplicates = q.db
    .prepare(
      `SELECT coalesce(sum(n-1),0) n FROM (SELECT count(*) n FROM glucose_reading
    WHERE measured_at_utc>=? AND measured_at_utc<? GROUP BY measured_at_utc,value_mmol_l)`,
    )
    .get(q.a, q.b);
  const gaps: { start: string; end: string }[] = [];
  for (let i = Math.ceil(q.a / SLOT_MS), end = i + cov.elapsed; i < end; ) {
    if (slots.has(i)) {
      i++;
      continue;
    }
    const start = i;
    while (i < end && !slots.has(i)) i++;
    gaps.push({ start: iso(start * SLOT_MS)!, end: iso(i * SLOT_MS)! });
  }
  const interruptions = minuteInterruptions(q);
  const ws = workouts(q),
    sl = sleep(q),
    daily = activity(q),
    rec = recovery(q);
  const dates = days(q).map((d) => d.date);
  const missing = (rows: { date: string }[]) => dates.filter((d) => !rows.some((r) => r.date === d));
  return [
    {
      coverage: cov,
      conflicts: resolved.conflicts.length,
      duplicateTimestampAndValue: Number(duplicates?.n),
      sensorChanges: null,
      reportedSensorChanges: q.allow.includes("notes:read")
        ? journal(q)
            .filter((x) => x.layer === "notes" && x.tags?.includes("sensor_change"))
            .map((x) => x.ref)
        : null,
      gapCount: gaps.length,
      gapResolution: "15m",
      minuteGapCount: interruptions.length,
      minuteGaps: interruptions.slice(0, 50),
      minuteGapsTruncated: interruptions.length > 50,
      feedIntervalMin: q.liveIntervalMin ?? null,
      firstGaps: gaps.slice(0, 100),
      gapsTruncated: gaps.length > 100,
      workouts: ws.length,
      workoutsWithoutSamples: ws.filter((w) => !w.hrSamples).length,
      missingActivityDays: missing(daily),
      missingSleepWakeDates: missing(sl.filter((x) => !x.nap).map((x) => toLocal(Date.parse(x.end!), q.tz))),
      missingHrvDates: missing(rec.filter((r) => r.dailyHrvMs != null || r.nightHrvMs != null)),
    },
  ];
}
