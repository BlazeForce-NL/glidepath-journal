import { type Query, type Layer, sub, group, interval, delta, numbers } from "./model.ts";
import { evidence, HOUR, mean, MIN, runs } from "../reactions.ts";
import { samples as chartSamples } from "../interval-patterns.ts";
import { point, series } from "./series.ts";
import { timeline } from "./timeline.ts";

// Keep source streams separate. No interpolation or extrapolation from a
// watch hour, and no treating the five-minute display average as a reading.
function phase(q: Query, position: string) {
  const has = (l: Layer) => q.include.includes(l);
  const observations = q.chartBounds
    ? sub(q, q.a + Number(position === "after"), q.b + Number(position === "during"))
    : q;
  const samples = has("glucose") ? chartSamples(observations, observations.a, observations.b - 1) : [];
  const result = evidence(samples, observations.a, observations.b);
  const first = samples[0],
    last = samples.at(-1);
  const events = timeline({
    ...observations,
    // Preserve the hourly summary here. Large sample streams have their own tools.
    resolution:"5m",
    include: q.include.filter((l) => l !== "glucose" && l !== "heart_rate"),
  }).filter(
    (e) => !("end" in e && e.end && Date.parse(e.at) >= q.b) && !("allDay" in e && e.allDay && Date.parse(e.at) >= q.b),
  );
  const hr = has("heart_rate") ? series({ ...observations, resolution: "5m" }, "heart_rate") : [];
  const gaps = events.filter((e) => e.kind === "signal_gap");
  return {
    ...interval(q),
    phase: position,
    pointBounds: q.chartBounds
      ? position === "during"
        ? "closed"
        : position === "after"
          ? "open"
          : "half_open"
      : "half_open",
    durationMin: (q.b - q.a) / MIN,
    completePeriod: q.b <= q.now + 1,
    glucose: has("glucose")
      ? {
          samples: samples.length,
          first: point(first),
          last: point(last),
          lowest: point(result.low),
          highest: point(result.high),
          change: first && last && first.t < last.t ? delta(first.v, last.v) : null,
          mean: mean(samples.map((r) => r.v)),
          maxGapMin: samples.length ? result.maxGapMin : null,
          segments: runs(samples).length,
          unit: "mmol/L",
          method: "chart_minute_points",
        }
      : null,
    heartRate: has("heart_rate")
      ? group([...hr], (p) => p.source).map(([source, rows]) => {
          const total = rows.reduce((n, r) => n + (r.n ?? 1), 0);
          const lows = numbers(rows.map((r) => r.min)),
            highs = numbers(rows.map((r) => r.max));
          return {
            source,
            unit: "bpm",
            estimated: true,
            method: rows[0]!.method,
            n: total,
            mean: rows.reduce((n, r) => n + r.value * (r.n ?? 1), 0) / total,
            lowest: lows.length ? Math.min(...lows) : null,
            highest: highs.length ? Math.max(...highs) : null,
          };
        })
      : null,
    minuteGapCount: has("signal_gaps") ? gaps.length : null,
    eventCount: events.length,
    eventsTruncated: events.length > 48,
    events: events.slice(0, 48).map((e) => ({
      ref: e.ref,
      at: e.at,
      kind: e.kind,
      end: "end" in e ? e.end : null,
      label: ("label" in e ? e.label : "name" in e ? e.name : null)?.slice(0, 90) ?? null,
      condition: "condition" in e ? e.condition : null,
      allDay: "allDay" in e ? e.allDay : false,
      until: "until" in e ? e.until : null,
      ongoing: "ongoing" in e ? e.ongoing : false,
      historicalPoints: "historicalPoints" in e ? e.historicalPoints : null,
      missingMinutes: "missingMinutes" in e ? e.missingMinutes : null,
      factor: "factorCode" in e ? e.factorCode : null,
      carbsG: "carbsG" in e ? e.carbsG : null,
      quality: "confidence" in e ? e.confidence : null,
      status: "status" in e ? e.status : null,
      overlapMin:
        "end" in e && e.end
          ? Math.max(0, Math.min(q.b, Date.parse(e.end)) - Math.max(q.a, Date.parse(e.at))) / MIN
          : null,
    })),
    detailsVia: "get_health_timeline",
    causalityEstablished: false,
  };
}
export function timeWindow(q: Query) {
  const margin = q.hours * HOUR;
  return [phase(sub(q, q.a - margin, q.a), "before"), phase(q, "during"), phase(sub(q, q.b, q.b + margin), "after")];
}
