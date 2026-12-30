import { wellnessHours } from "../../wellness.ts";
import { loadResolvedReadings, type Reading } from "../events.ts";
import { glucoseStats, coverage, halfHourProfile, MIN } from "../compute.ts";
import { DAY_MIN_COVERAGE, GMI_MIN_DAYS } from "../dashboard.ts";
import { median, excursions, movements, sliceAt, HOUR, runs } from "../reactions.ts";
import { recentChanges, currentTrend } from "../live-insights.ts";
import { toLocal } from "../time.ts";
import { type Query, iso, days, bucket, sub } from "./model.ts";
import { watchTable } from "../../wearables/providers.ts";

export function raw(q: Query, kind: "glucose" | "heart_rate") {
  const sql =
    kind === "glucose"
      ? `SELECT measured_at_utc t,value_mmol_l v,series source,'glucose:'||id ref,tz_resolution timing
     FROM glucose_reading WHERE measured_at_utc>=? AND measured_at_utc<?`
      : `SELECT start_utc t, hr_avg v, provider||'_sample' source, 'hr:'||start_utc ref,null timing
      FROM ${watchTable("wellness_hr_sample", q.provider)} WHERE start_utc>=? AND start_utc<?
      UNION ALL SELECT h.t_utc,h.bpm,a.provider||'_workout:'||h.activity_id,'workout-hr:'||h.activity_id||':'||h.seq,null
      FROM hr_sample h JOIN ${watchTable("activity", q.provider)} a ON a.id=h.activity_id WHERE h.t_utc>=? AND h.t_utc<?`;
  return q.db
    .prepare(sql + " ORDER BY t,ref")
    .all(...(kind === "glucose" ? [q.a, q.b] : [q.a, q.b, q.a, q.b])) as unknown as (Reading & {
    source: string;
    ref: string;
    timing: string | null;
  })[];
}
export function series(q: Query, kind: "glucose" | "heart_rate") {
  const width = bucket(q),
    unit = kind === "glucose" ? "mmol/L" : "bpm";
  if (!width)
    return raw(q, kind).map((p) => ({
      kind,
      unit,
      at: iso(p.t)!,
      end: null,
      source: p.source,
      ref: p.ref,
      timing: p.timing,
      method: "original",
      value: p.v,
      n: 1,
      min: p.v,
      max: p.v,
    }));
  // Resolve overlapping glucose sources like the app. Keep distinct HR streams separate.
  const input =
    kind === "glucose"
      ? loadResolvedReadings(q.db, q.a, q.b, true).readings.map((p) => ({ ...p, source: "resolved" }))
      : raw(q, kind);
  const bins = new Map<string, { t: number; source: string; sum: number; n: number; min: number; max: number }>();
  for (const p of input) {
    const t = Math.floor(p.t / width) * width,
      k = t + p.source;
    const bin = bins.get(k) ?? { t, source: p.source, sum: 0, n: 0, min: p.v, max: p.v };
    bin.n++;
    bin.sum += p.v;
    bin.min = Math.min(bin.min, p.v);
    bin.max = Math.max(bin.max, p.v);
    bins.set(k, bin);
  }
  const means = [...bins.values()].map(({ t, source, sum, n, min, max }) => ({
    kind,
    unit,
    at: iso(Math.max(t, q.a))!,
    end: iso(Math.min(t + width, q.b)),
    source,
    ref: kind + ":" + source + ":" + Math.max(t, q.a),
    timing: null,
    method: "arithmetic_mean",
    value: sum / n,
    n,
    min,
    max,
  }));
  if (kind !== "heart_rate") return means;
  // A watch hour without finer readings is a single bounded interval, never
  // twelve invented five-minute samples. Omit partial hours at query edges.
  const occupied = new Set(input.map((p) => Math.floor(p.t / HOUR)));
  const hours = wellnessHours(q.db, q.a, q.b, q.provider).flatMap((h) =>
    h.hrAvg == null || h.startUtc + HOUR > q.b || occupied.has(Math.floor(h.startUtc / HOUR))
      ? []
      : [
          {
            kind,
            unit,
            at: iso(h.startUtc)!,
            end: iso(h.startUtc + HOUR),
            source: h.provider + "_hour",
            ref: "hour:" + h.startUtc,
            timing: null,
            method: "hourly_summary",
            value: h.hrAvg,
            n: null,
            min: h.hrMin,
            max: h.hrMax,
          },
        ],
  );
  return [...means, ...hours].sort((a, b) => a.at.localeCompare(b.at) || a.ref.localeCompare(b.ref));
}
export const quarters = (q: Query) => loadResolvedReadings(q.db, q.a, q.b).readings;
export const detail = (q: Query) => loadResolvedReadings(q.db, q.a, q.b, true).readings;
export const point = (p?: Reading | null) => (p ? { at: iso(p.t)!, mmolL: p.v } : null);
export function thresholds(q: Query) {
  const { veryLow, low, high, veryHigh } = q.settings;
  return { veryLow, low, high, veryHigh };
}
export function current(q: Query) {
  const last = q.db
    .prepare(
      `SELECT measured_at_utc t,series source,id FROM glucose_reading WHERE series IN ('llu','historic') AND measured_at_utc<=?
    ORDER BY measured_at_utc DESC,id DESC LIMIT 1`,
    )
    .get(q.now) as { t: number; source: string; id: number } | undefined;
  const rs = last ? detail(sub(q, last.t - 24 * HOUR, last.t + 1)) : [],
    p = rs.at(-1);
  const conflict = !!last && (!p || p.t < last.t);
  const origin =
    p &&
    q.db
      .prepare(
        "SELECT id,series FROM glucose_reading WHERE series IN ('llu','historic') AND measured_at_utc=? AND value_mmol_l=? ORDER BY id DESC LIMIT 1",
      )
      .get(p.t, p.v);
  const age = p ? (q.now - p.t) / MIN : null,
    fresh = age != null && age <= q.staleMin;
  const changes = recentChanges(rs, q.now, q.staleMin * MIN);
  // Keep the rounded UI caption out of the existing MCP output contract.
  const { trendMinutes: _displayMinutes, ...trend } = currentTrend(rs, q.now, q.staleMin * MIN);
  const recent = rs.filter((r) => r.t >= q.now - HOUR);
  const syncFailed = q.sync.failed;
  return [
    {
      measurement: point(p),
      ref: origin ? "glucose:" + origin.id : null,
      source: origin ? String(origin.series) : null,
      sensorId: null,
      ageMin: age,
      staleAfterMin: q.staleMin,
      fresh,
      live:
        fresh &&
        !conflict &&
        q.live &&
        origin?.series === "llu" &&
        syncFailed === false &&
        q.sync.lastSuccessAt != null &&
        q.sync.lastSuccessAt <= q.now &&
        q.now - q.sync.lastSuccessAt <= q.staleMin * MIN,
      status: !p ? null : p.v < q.settings.low ? "below" : p.v > q.settings.high ? "above" : "in_range",
      ...trend,
      changes: changes.map((c) => ({ ...c, from: iso(c.from) })),
      lastHour: summary(q, recent),
      syncFailed,
      lastSync: iso(q.sync.lastSuccessAt),
      issues: [
        ...(conflict ? ["latest_conflict"] : []),
        ...(!p ? ["no_data"] : !fresh ? ["stale"] : []),
        ...(syncFailed ? ["sync_error"] : []),
        ...(!q.live ? ["polling_unavailable"] : []),
        ...(!trend.trend ? ["insufficient_trend_data"] : []),
      ],
    },
  ];
}
function summary(q: Query, rs: Reading[]) {
  const vs = rs.map((p) => p.v),
    s = glucoseStats(vs, q.settings);
  return {
    n: s.n,
    min: s.min,
    max: s.max,
    mean: s.mean,
    median: median(vs),
    sd: s.sd,
    cv: s.cv,
    inRange: s.n ? s.inRange : null,
    above: s.n ? s.high + s.veryHigh : null,
    below: s.n ? s.low + s.veryLow : null,
    veryLow: s.n ? s.veryLow : null,
    low: s.n ? s.low : null,
    high: s.n ? s.high : null,
    veryHigh: s.n ? s.veryHigh : null,
  };
}
export function statistics(q: Query, rs = quarters(q)) {
  const s = glucoseStats(
      rs.map((p) => p.v),
      q.settings,
    ),
    cov = coverage(rs, q.a, q.b, q.now);
  const adequate = cov.elapsed / 96 >= GMI_MIN_DAYS && (cov.share ?? 0) >= DAY_MIN_COVERAGE;
  const blocks = excursions(rs, q.settings.low, q.settings.high);
  const night: Reading[] = [],
    day: Reading[] = [];
  for (const p of rs) (toLocal(p.t, q.tz).minute < 360 ? night : day).push(p);
  return {
    ...summary(q, rs),
    gmiPercent: adequate ? s.gmiPercent : null,
    gmiMmolMol: adequate ? s.gmiMmolMol : null,
    coverage: cov,
    excursions: rs.length ? blocks.length : null,
    observedExcursionMin: rs.length ? blocks.reduce((n, x) => n + (x.last - x.first) / MIN, 0) : null,
    day: summary(q, day),
    night: summary(q, night),
  };
}
export function events(q: Query) {
  const rs = detail(q);
  return [
    ...runs(rs)
      .flatMap((p) => excursions(p, q.settings.low, q.settings.high))
      .map((x) => ({
        kind: x.side,
        start: iso(x.first)!,
        end: iso(x.last),
        durationMin: (x.last - x.first) / MIN,
        extreme: point(x.extreme),
        n: x.count,
        ratePerMin: null,
      })),
    ...runs(rs)
      .flatMap((p) => movements(p))
      .map((x) => ({
        kind: x.kind,
        start: iso(x.start.t)!,
        end: iso(x.end.t),
        durationMin: (x.end.t - x.start.t) / MIN,
        extreme: point(x.end),
        n: sliceAt(rs, x.start.t, x.end.t + 1).length,
        ratePerMin: ((x.end.v - x.start.v) * MIN) / (x.end.t - x.start.t),
      })),
  ].sort((a, b) => a.start.localeCompare(b.start));
}
export function daily(q: Query) {
  const rs = quarters(q);
  return days(q).map(({ date, a, b }) => ({ date, ...statistics(sub(q, a, b), sliceAt(rs, a, b)) }));
}
export const agp = (q: Query) => halfHourProfile(quarters(q), q.settings, q.tz);
