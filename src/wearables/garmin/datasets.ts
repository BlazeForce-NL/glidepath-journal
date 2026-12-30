import { addDays } from "../../analytics/time.ts";
import type { GarminReader } from "./cloud.ts";
import { GarminError } from "./cloud.ts";
import { mapActivities, mapBodyBattery, mapDaily, mapFitnessAge, mapFood, mapHeartRate, mapHrv, mapSleep, mapSpo2, mapVo2max, mapWeight, mapWeightGoal, mapZones, type Batch } from "./map.ts";

/**
 * What is fetched, from which documented call, and in which steps. Every date in Garmin's calls is a local day
 * and both ends are included; GlidePath's own ranges leave the last day out, so `to` here is the last day itself.
 */
export interface Dataset {
  name: string;
  endpoint: string;
  /** Days in one question. Per-day calls take one, and history goes in steps of `step` days. */
  step: number;
  perDay: boolean;
  /** Only the present state is offered: no history to fetch. */
  current?: boolean;
  /** Hardly changes: asked once a day instead of every run. */
  slow?: boolean;
  /** History is fetched once every so many days, for values that hardly change. */
  every?: number;
  fetch(r: GarminReader, from: string, to: string): Promise<Batch[]>;
}
const PAGE = 50, MAX_PAGES = 40;

async function activities(r: GarminReader, from: string, to: string): Promise<Batch[]> {
  const out: Batch[] = [], seen = new Set<string>();
  // Oldest first, so an activity that arrives in between moves nothing on the pages still to come.
  for (let page = 0; page < MAX_PAGES; page++) {
    const raw = await r.json("/activitylist-service/activities/search/activities", { start: page * PAGE, limit: PAGE, startDate: from, endDate: to, sortOrder: "asc" });
    const list = raw ?? [];
    if (!Array.isArray(list)) throw new GarminError("invalid");
    const b = mapActivities(list), fresh = b.trainings.filter((t) => !seen.has(t.externalId));
    fresh.forEach((t) => seen.add(t.externalId));
    out.push({ ...b, trainings: fresh });
    if (list.length < PAGE) return out;
    // The same page again would go on for ever.
    if (!fresh.length) throw new GarminError("invalid");
  }
  throw new GarminError("invalid");
}

const range = (name: string, endpoint: string, step: number, call: (r: GarminReader, a: string, b: string) => Promise<unknown>, map: (raw: unknown) => Batch): Dataset =>
  ({ name, endpoint, step, perDay: false, fetch: async (r, a, b) => [map(await call(r, a, b))] });
const daily = (name: string, endpoint: string, call: (r: GarminReader, d: string) => Promise<unknown>, map: (raw: unknown, d: string) => Batch, more: Partial<Dataset> = {}): Dataset =>
  ({ name, endpoint, step: 7, perDay: true, ...more, fetch: async (r, d) => [map(await call(r, d), d)] });

/** In order of importance. `daily` goes first: it tells on which days the watch was worn at all. */
export const DATASETS: readonly Dataset[] = [
  range("daily", "/usersummary-service/v2/dailysummaries", 30, (r, a, b) => r.json("/usersummary-service/v2/dailysummaries", { startDate: a, endDate: b }), mapDaily),
  { name: "activities", endpoint: "/activitylist-service/activities/search/activities", step: 30, perDay: false, fetch: activities },
  range("sleep", "/sleep-service/sleep/dailySleepSummariesByDate", 28, (r, a, b) => r.json("/sleep-service/sleep/dailySleepSummariesByDate", { startDate: a, endDate: b }), mapSleep),
  daily("heart_rate", "/wellness-service/wellness/dailyHeartRate", (r, d) => r.json("/wellness-service/wellness/dailyHeartRate", { date: d }), mapHeartRate),
  daily("hrv", "/hrv-service/hrv/{date}", (r, d) => r.json("/hrv-service/hrv/" + d), mapHrv),
  range("body_battery", "/wellness-service/wellness/bodyBattery/reports/daily", 28, (r, a, b) => r.json("/wellness-service/wellness/bodyBattery/reports/daily", { startDate: a, endDate: b }), mapBodyBattery),
  range("vo2max", "/metrics-service/metrics/maxmet/daily/{from}/{to}", 28, (r, a, b) => r.json(`/metrics-service/metrics/maxmet/daily/${a}/${b}`), mapVo2max),
  daily("zones", "/biometric-service/heartRateZones/v2", (r) => r.json("/biometric-service/heartRateZones/v2"), mapZones, { current: true, slow: true }),
  range("weight", "/weight-service/weight/range/{from}/{to}", 30, (r, a, b) => r.json(`/weight-service/weight/range/${a}/${b}`, { includeAll: true }), mapWeight),
  daily("fitness_age", "/fitnessage-service/fitnessage/v2/{date}", (r, d) => r.json("/fitnessage-service/fitnessage/v2/" + d), mapFitnessAge, { every: 7, slow: true }),
  daily("spo2", "/wellness-service/wellness/daily/spo2acclimation/{date}", (r, d) => r.json("/wellness-service/wellness/daily/spo2acclimation/" + d), mapSpo2),
  daily("food", "/nutrition-service/food/logs/{date}", (r, d) => r.json("/nutrition-service/food/logs/" + d), mapFood, { slow: true }),
  daily("weight_goal", "/goal-service/goal/user/effective/weightgoal/{date}/{date}", (r, d) => r.json(`/goal-service/goal/user/effective/weightgoal/${d}/${d}`), mapWeightGoal, { current: true, slow: true }),
];
export const dataset = (name: string): Dataset | undefined => DATASETS.find((d) => d.name === name);
/** Original files are a queue of their own, one per training. */
export const FILES = { name: "files", endpoint: "/download-service/files/activity/{id}" } as const;
export const daysOf = (from: string, to: string): string[] => { const out: string[] = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };
