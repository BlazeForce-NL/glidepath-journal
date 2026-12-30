import type { Ctx } from "./dashboard.ts";
import { toLocal } from "./time.ts";

const HOUR = 3_600_000;
/** Windows shorter than this show the last 24 hours: with one value per half hour there is no curve in three hours. */
const SHORTEST = 12 * HOUR;

export interface RecoveryPoint { t: number; v: number | null; state: number | null }

/**
 * Recovery and body stress next to the glucose curve of Today. Suunto: resources (0-100 %) with a state per half hour
 * (1 relaxing, 2 active, 3 passive, 4 stressful). Garmin: Body Battery on days Garmin was chosen; it has no such state.
 * These are different measures, so one answer never holds both: the brand of the newest value wins.
 */
export function recoveryWindow({ db, tz }: Ctx, from: number, to: number, now: number) {
  const until = Math.min(to, now + 1), start = to - from < SHORTEST ? until - 24 * HOUR : from;
  // The last value may be older than the chosen window; the watch syncs hourly.
  const since = Math.min(start, until - 24 * HOUR);
  const suunto = db.prepare(`SELECT start_utc AS t, balance AS v, NULLIF(state_code, 0) AS state FROM watch_sample
    WHERE provider = 'suunto' AND kind = 'recovery' AND start_utc >= ? AND start_utc < ? ORDER BY start_utc`).all(since, until) as unknown as RecoveryPoint[];
  const days = new Set((db.prepare("SELECT date FROM daily_wellness WHERE provider = 'garmin' AND date >= ? AND date <= ?")
    .all(toLocal(since, tz).date, toLocal(until, tz).date) as { date: string }[]).map((r) => r.date));
  const garmin = !days.size ? [] : (db.prepare(`SELECT t_utc AS t, value AS v, NULL AS state FROM wearable_sample
    WHERE provider = 'garmin' AND metric = 'body_battery' AND t_utc >= ? AND t_utc < ? ORDER BY t_utc`).all(since, until) as unknown as RecoveryPoint[])
    .filter((p) => days.has(toLocal(p.t, tz).date));
  const newest = (points: RecoveryPoint[]) => points.findLast((p) => p.v !== null) ?? null;
  const body = (newest(garmin)?.t ?? -1) > (newest(suunto)?.t ?? -1);
  const points = body ? garmin : suunto;
  return { measure: body ? "bodyBattery" as const : "resources" as const, from: start, to: until, latest: newest(points), points: points.filter((p) => p.t >= start) };
}
