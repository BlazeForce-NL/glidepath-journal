import type { Permission } from "../analytics/health/access.ts";
import type { Db } from "../db.ts";
import { CAPABILITIES, CAPABILITIES_VERSION, type Capability } from "./capabilities.ts";
import { DAY_METRICS, SAMPLE_METRICS, type DayMetric, type MetricInfo, type SampleMetric } from "./metrics.ts";
import { PROVIDERS, providerLabel, usedProviders, type Provider } from "./providers.ts";
import { watchChoices } from "./resolve.ts";

/** Reading what is particular to a brand: for the screens and for assistants (docs/wearables.md). */
const SCOPE: Record<MetricInfo["scope"], Permission> = { recovery: "recovery:read", heart_rate: "heart_rate:read", activity: "workouts:read", sleep: "sleep:read", nutrition: "nutrition:read", body: "weight:read" };
export const mayRead = (i: MetricInfo, allow: readonly Permission[]): boolean => allow.includes(SCOPE[i.scope]);
const isDay = (x: string): x is DayMetric => Object.hasOwn(DAY_METRICS, x);
const isSample = (x: string): x is SampleMetric => Object.hasOwn(SAMPLE_METRICS, x);
export const dayMetricNames = Object.keys(DAY_METRICS) as DayMetric[], sampleMetricNames = Object.keys(SAMPLE_METRICS) as SampleMetric[];

export interface MetricRow { date: string; provider: string; source: string; metric: string; value: number | null; text: string | null; unit: string; estimated: boolean; receivedAt: number }
/** Values of a day, each with its brand. Only what `allow` covers. */
export function dayMetrics(db: Db, from: string, to: string, allow: readonly Permission[], provider?: Provider, metrics?: readonly string[]): MetricRow[] {
  const rows = db.prepare(`SELECT date, provider, metric, value, text, updated_at receivedAt FROM wearable_metric WHERE date>=? AND date<? AND (?='' OR provider=?) ORDER BY date, metric, provider`)
    .all(from, to, provider ?? "", provider ?? "") as { date: string; provider: string; metric: string; value: number | null; text: string | null; receivedAt: number }[];
  return rows.flatMap((r) => {
    if (!isDay(r.metric) || (metrics && !metrics.includes(r.metric))) return [];
    const i: MetricInfo = DAY_METRICS[r.metric];
    return mayRead(i, allow) ? [{ ...r, source: providerLabel(r.provider), unit: i.unit, estimated: !MEASURED.has(r.metric) }] : [];
  });
}
/** Counted, set or typed in. Everything else is the watch's own calculation. */
const MEASURED = new Set<string>(["hydration_ml", "food_kcal", "food_carbs_g", "food_protein_g", "food_fat_g", "weight_goal_kg", "hr_zones"]);

export interface SampleRow { t: number; end: number | null; provider: string; source: string; metric: string; unit: string; value: number; min: number; max: number; n: number }
/** Single readings, or the mean of each filled block of `width` ms. Empty blocks stay away. */
export function metricSamples(db: Db, metric: SampleMetric, a: number, b: number, width: number, provider?: Provider): SampleRow[] {
  const w = width || 1;
  return (db.prepare(`SELECT MIN(t_utc) first, t_utc/${w}*${w} t, provider, AVG(value) value, MIN(value) min, MAX(value) max, COUNT(*) n FROM wearable_sample
      WHERE metric=? AND t_utc>=? AND t_utc<? AND (?='' OR provider=?) GROUP BY t_utc/${w}, provider ORDER BY t_utc/${w}, provider`)
    .all(metric, a, b, provider ?? "", provider ?? "") as { first: number; t: number; provider: string; value: number; min: number; max: number; n: number }[])
    .map(({ first, ...r }) => ({ ...r, t: width ? Math.max(r.t, a) : first, end: width ? Math.min(r.t + width, b) : null, value: Math.round(r.value * 100) / 100, source: providerLabel(r.provider), metric, unit: SAMPLE_METRICS[metric].unit }));
}

export interface DatasetStatus { dataset: string; state: string; from: string | null; newest: number | null; lastAttempt: number | null; lastSuccess: number | null; retryAt: number | null; error: string | null }
export const datasetStatus = (db: Db, provider: Provider): DatasetStatus[] =>
  db.prepare(`SELECT dataset, state, done_from "from", newest_utc newest, last_attempt lastAttempt, last_success lastSuccess, retry_at retryAt, error FROM wearable_dataset WHERE provider=? ORDER BY dataset`).all(provider) as unknown as DatasetStatus[];

/** The matrix, with what this account has shown so far. Nothing here is inferred from a brand's app. */
export function capabilities(db: Db, provider?: Provider) {
  const seen = new Map(datasetStatus(db, "garmin").map((d) => [d.dataset, d.state]));
  const observed = (c: Capability) => c.evidence === "not_offered" || c.evidence === "excluded" ? c.evidence : c.provider === "suunto" ? "see_coverage" : seen.get(c.dataset) ?? "not_tested";
  return CAPABILITIES.filter((c) => !provider || c.provider === provider).map((c) => ({ version: CAPABILITIES_VERSION, ...c, observed: observed(c) }));
}

/** Per brand: is it in use, how fresh is it, and which days were taken from it because the main watch had less. */
export function sourceStatus(db: Db, provider?: Provider) {
  const used = usedProviders(db), choices = watchChoices(db);
  const one = (sql: string, p: Provider) => (db.prepare(sql).get(p)?.v ?? null) as number | null;
  return (Object.keys(PROVIDERS) as Provider[]).filter((p) => !provider || p === provider).map((p) => ({
    provider: p, source: PROVIDERS[p].label, inUse: used.includes(p), mainFrom: choices.filter((c) => c.provider === p).map((c) => c.from),
    isDefault: p === "suunto",
    workouts: one("SELECT COUNT(*) v FROM activity_all WHERE provider=?", p) ?? 0,
    workoutsSameAsOther: one("SELECT COUNT(*) v FROM activity_all WHERE provider=? AND duplicate_of IS NOT NULL", p) ?? 0,
    days: one("SELECT COUNT(*) v FROM daily_wellness_all WHERE provider=?", p) ?? 0,
    daysNotUsed: one("SELECT COUNT(*) v FROM daily_wellness_all WHERE provider=? AND active=0", p) ?? 0,
    nights: one("SELECT COUNT(DISTINCT wake_date) v FROM sleep_session_all WHERE provider=? AND is_nap=0", p) ?? 0,
    nightsNotUsed: one("SELECT COUNT(DISTINCT wake_date) v FROM sleep_session_all WHERE provider=? AND is_nap=0 AND active=0", p) ?? 0,
    lastReceivedAt: one("SELECT MAX(v) v FROM (SELECT MAX(updated_at) v FROM activity_all WHERE provider=?1 UNION ALL SELECT MAX(updated_at) FROM daily_wellness_all WHERE provider=?1 UNION ALL SELECT MAX(updated_at) FROM sleep_session_all WHERE provider=?1)", p),
    datasets: datasetStatus(db, p),
  }));
}
export const sampleMetric = (x: unknown): x is SampleMetric => typeof x === "string" && isSample(x);
