import { capabilities, dayMetrics, metricSamples, sourceStatus } from "../../wearables/read.ts";
import { sampleMetric } from "../../wearables/read.ts";
import { workoutId, workoutRef, type Provider } from "../../wearables/providers.ts";
import { trainingSources } from "../../wearables/resolve.ts";
import { toLocal } from "../time.ts";
import { bucket, iso, type Query } from "./model.ts";

/** What is particular to a watch brand, for assistants. Reads the local database only, never the brand's service. */
const brand = (q: Query): Provider | undefined => q.provider ?? undefined;

export const wearableCapabilities = (q: Query) => capabilities(q.db, brand(q));

export const wearableStatus = (q: Query) =>
  sourceStatus(q.db, brand(q)).map(({ lastReceivedAt, datasets, ...s }) => ({
    ...s,
    lastReceivedAt: iso(lastReceivedAt),
    datasets: datasets.map((d) => ({ ...d, newest: iso(d.newest), lastAttempt: iso(d.lastAttempt), lastSuccess: iso(d.lastSuccess), retryAt: iso(d.retryAt) })),
  }));

export const wearableDays = (q: Query) => {
  const today = toLocal(q.now, q.tz).date;
  return dayMetrics(q.db, q.from, q.to, q.allow, brand(q), q.metrics).map(({ receivedAt, estimated, ...r }) => ({
    ...r,
    estimated,
    dataQuality: r.date >= today ? "open_day" : estimated ? "watch_estimate" : "recorded",
    receivedAt: iso(receivedAt),
  }));
};

export const wearableSamples = (q: Query) =>
  sampleMetric(q.metric)
    ? metricSamples(q.db, q.metric, q.a, q.b, bucket(q), brand(q)).map(({ t, end, ...r }) => ({ at: iso(t)!, end: iso(end), method: end === null ? "original" : "arithmetic_mean", estimated: true, dataQuality: "watch_estimate", ...r }))
    : [];

/** The recordings of one training. Heart rate only with its own permission. */
export function activitySources(q: Query) {
  const id = workoutId(q.id), own = id === null ? null : trainingSources(q.db, id);
  if (!own) return [];
  const hr = q.allow.includes("heart_rate:read");
  const row = (x: { id: number; provider: string; start: number; end: number; sport: string | null; durationS: number; distanceM: number | null; avgHr: number | null; hrSamples: number; duplicateOf: number | null }) => ({
    ref: workoutRef(x.provider, x.id), provider: x.provider, at: iso(x.start)!, end: iso(x.end), sport: x.sport,
    durationMin: Math.round(x.durationS / 6) / 10, distanceKm: x.distanceM === null ? null : Math.round(x.distanceM / 10) / 100,
    avgHr: hr ? x.avgHr : null, hrSamples: hr ? x.hrSamples : null,
    // One recording of a training counts in totals, load and comparisons. The others are kept and left out.
    counts: x.duplicateOf === null,
  });
  return [
    { ...row(own), requested: true, sharedPart: null as number | null, sameTraining: true, decidedBy: null as string | null },
    ...own.others.map((o) => ({ ...row(o), requested: false, sharedPart: o.sharedPart, sameTraining: o.sameTraining, decidedBy: o.verdict ? "owner" : "overlap" })),
  ];
}
