import { isDate } from "../../analytics/time.ts";
import { DAY_METRICS, SAMPLE_METRICS, type DayMetric, type MetricInfo, type SampleMetric } from "../metrics.ts";
import { GarminError } from "./cloud.ts";

/**
 * From Garmin's answers to GlidePath's own shape. Pure functions: no network, no database (docs/garmin.md has
 * the table of fields). A value outside its possible range is left out and counted, never corrected. An answer
 * of another shape than documented stops that kind of data with a clear reason. Raise the version when a
 * mapping changes.
 */
export const GARMIN_MAPPING = "garmin-map/1";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const obj = (x: unknown): Obj => (isObj(x) ? x : {});

export interface GarminTraining {
  externalId: string; sport: string; rawType: string | null; title: string | null;
  startUtc: number; startLocal: string; offsetMin: number; durationS: number; elapsedS: number | null;
  distanceM: number | null; ascentM: number | null; descentM: number | null; energyKcal: number | null; steps: number | null;
  avgHr: number | null; maxHr: number | null; avgSpeedKmh: number | null; maxSpeedKmh: number | null; avgPowerW: number | null;
  avgCadence: number | null; avgTempC: number | null; trainingEffect: number | null; vo2max: number | null; manual: boolean; details: Obj;
}
export interface GarminSleep {
  startUtc: number; endUtc: number; offsetMin: number; wakeDate: string; nap: boolean; durationS: number;
  deepS: number | null; lightS: number | null; remS: number | null; awakeS: number | null; hrAvg: number | null; spo2Max: number | null; score: number | null;
}
export interface GarminDay { date: string; steps?: number; energyKcal?: number; hrMin?: number; hrMax?: number; spo2?: number; hrv?: number }
export interface GarminWeight { utc: number; date: string; weightKg: number; body: Record<string, number> }
export interface Batch {
  trainings: GarminTraining[]; sleeps: GarminSleep[]; days: GarminDay[]; weights: GarminWeight[];
  heart: { t: number; bpm: number }[]; metrics: { date: string; metric: DayMetric; value: number | null; text: string | null }[];
  samples: { metric: SampleMetric; t: number; value: number }[];
  /** Items that could not be used, and single values outside their range. */
  rejected: number;
}
export const emptyBatch = (): Batch => ({ trainings: [], sleeps: [], days: [], weights: [], heart: [], metrics: [], samples: [], rejected: 0 });

class Mapper {
  readonly out = emptyBatch();
  /** Null for missing. A value that is there but impossible counts as rejected. */
  num(x: unknown, min: number, max: number): number | null {
    if (x === null || x === undefined) return null;
    if (typeof x !== "number" || !Number.isFinite(x) || x < min || x > max) { this.out.rejected++; return null; }
    return x;
  }
  metric(date: string, metric: DayMetric, x: unknown): void {
    const i: MetricInfo = DAY_METRICS[metric];
    // Garmin sends -1 or -2 for "not measured" in some stress and Body Battery fields.
    if (typeof x === "number" && x < 0 && i.min >= 0) return;
    const v = this.num(x, i.min, i.max);
    if (v !== null) this.out.metrics.push({ date, metric, value: Math.round(v * 10 ** i.digits) / 10 ** i.digits, text: null });
  }
  label(date: string, metric: DayMetric, x: unknown): void {
    if (typeof x === "string" && x && x.length <= 2000) this.out.metrics.push({ date, metric, value: null, text: x });
  }
  sample(metric: SampleMetric, t: number | null, x: unknown): void {
    const i: MetricInfo = SAMPLE_METRICS[metric];
    if (t === null || x === null || x === undefined || (typeof x === "number" && x <= 0 && metric !== "body_battery") || (typeof x === "number" && x < 0)) return;
    const v = this.num(x, i.min, i.max);
    if (v !== null) this.out.samples.push({ metric, t, value: v });
  }
  each(list: unknown, one: (o: Obj) => boolean): void {
    if (list === null || list === undefined) return;
    if (!Array.isArray(list)) throw new GarminError("invalid");
    for (const o of list) if (!isObj(o) || !one(o)) this.out.rejected++;
  }
}

const day = (x: unknown): string | null => { const s = typeof x === "string" ? x.slice(0, 10) : isObj(x) ? day(x.localDate ?? x.date) : null; return s && isDate(s) ? s : null; };
const PLAUSIBLE = [Date.UTC(2000, 0, 1), Date.UTC(2100, 0, 1)] as const;
const plausible = (t: number): number | null => (Number.isFinite(t) && t >= PLAUSIBLE[0] && t < PLAUSIBLE[1] ? t : null);
/** Garmin writes UTC times as text without a zone, with a zone, or as milliseconds in a number or text. */
export function gmt(x: unknown): number | null {
  if (typeof x === "number") return plausible(x);
  if (isObj(x)) return gmt(x.date);
  if (typeof x !== "string") return null;
  if (/^\d{12,14}$/.test(x)) return plausible(Number(x));
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(x)) return null;
  const iso = x.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  return plausible(Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : iso + "Z"));
}
const offsetOf = (local: number, utc: number): number | null => { const m = Math.round((local - utc) / 60_000); return m % 15 === 0 && Math.abs(m) <= 14 * 60 ? m : null; };
const localText = (utc: number, offsetMin: number): string => new Date(utc + offsetMin * 60_000).toISOString().slice(0, 19);
const title = (x: unknown): string | null => (typeof x === "string" ? x.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) || null : null);
/** Rows of numbers with a list that says which column is which. */
function table(rows: unknown, columns: unknown, index: string, key: string): Obj[] {
  if (rows === null || rows === undefined) return [];
  if (!Array.isArray(rows)) throw new GarminError("invalid");
  if (!rows.length) return [];
  const names = (Array.isArray(columns) ? columns : []).filter(isObj).map((c) => [c[key], c[index]] as const).filter((c): c is readonly [string, number] => typeof c[0] === "string" && Number.isInteger(c[1]));
  if (!names.length) throw new GarminError("invalid");
  return rows.filter(Array.isArray).map((r) => Object.fromEntries(names.map(([k, i]) => [k, (r as unknown[])[i]])));
}

/** Garmin activity types to the sport names GlidePath already knows. Anything else keeps its own name. */
const SPORTS: Record<string, string> = {
  running: "running", street_running: "running", indoor_running: "treadmill running", treadmill_running: "treadmill running", track_running: "track running",
  trail_running: "trail running", ultra_run: "trail running", virtual_run: "treadmill running", obstacle_run: "running",
  walking: "walking", casual_walking: "walking", speed_walking: "walking", indoor_walking: "walking", hiking: "hiking", rucking: "hiking",
  cycling: "cycling", road_biking: "cycling", commuting: "cycling", e_bike_fitness: "cycling", recumbent_cycling: "cycling", gravel_cycling: "gravel cycling",
  mountain_biking: "mountain biking", e_bike_mountain: "mountain biking", downhill_biking: "mountain biking", indoor_cycling: "indoor cycling", virtual_ride: "indoor cycling",
  lap_swimming: "swimming", swimming: "swimming", open_water_swimming: "open water swimming", strength_training: "strength training", yoga: "yoga",
  rowing: "rowing", rowing_v2: "rowing", indoor_rowing: "indoor rowing", rock_climbing: "climbing", indoor_climbing: "climbing", bouldering: "climbing", mountaineering: "climbing",
  resort_skiing_snowboarding_ws: "alpine skiing", resort_skiing: "alpine skiing", resort_snowboarding: "snowboarding", backcountry_snowboarding_ws: "snowboarding",
  cross_country_skiing_ws: "cross-country skiing", skate_skiing_ws: "cross-country skiing", scuba_diving: "scuba diving", single_gas_diving: "scuba diving", multi_gas_diving: "scuba diving",
};
export const sportOf = (typeKey: unknown): { sport: string; raw: string | null } => {
  const raw = typeof typeKey === "string" && /^[a-z0-9_]{1,60}$/i.test(typeKey) ? typeKey.toLowerCase() : null;
  return { sport: raw ? Object.hasOwn(SPORTS, raw) ? SPORTS[raw]! : raw.replace(/_/g, " ") : "sports", raw };
};
/** Cadence on foot is in steps per minute, elsewhere in revolutions. */
export const onFoot = (sport: string): boolean => /run|walk|hik/.test(sport);

export function mapActivities(raw: unknown): Batch {
  const m = new Mapper();
  m.each(raw, (a) => {
    const id = typeof a.activityId === "number" && Number.isSafeInteger(a.activityId) && a.activityId > 0 ? String(a.activityId) : null;
    const startUtc = gmt(a.startTimeGMT), local = gmt(a.startTimeLocal);
    if (!id || startUtc === null) return false;
    const durationS = m.num(a.duration, 0, 7 * 86_400) ?? m.num(a.elapsedDuration, 0, 7 * 86_400);
    if (!durationS) return false;
    const offset = local === null ? null : offsetOf(local, startUtc);
    if (offset === null) return false;
    const elapsed = m.num(a.elapsedDuration, 0, 7 * 86_400), end = gmt(a.endTimeGMT);
    const span = Math.max(elapsed ?? 0, end !== null && end > startUtc && end - startUtc < 7 * 86_400_000 ? (end - startUtc) / 1000 : 0);
    const { sport, raw: rawType } = sportOf(obj(a.activityType).typeKey);
    const zones = [1, 2, 3, 4, 5].map((z) => m.num(a["hrTimeInZone_" + z], 0, 7 * 86_400));
    const speed = (x: unknown) => { const v = m.num(x, 0, 110); return v === null ? null : Math.round(v * 360) / 100; };
    const extra: Obj = {};
    const keep = (k: string, x: unknown, min: number, max: number) => { const v = m.num(x, min, max); if (v !== null) extra[k] = v; };
    keep("anaerobic_training_effect", a.anaerobicTrainingEffect, 0, 5);
    keep("training_load", a.activityTrainingLoad, 0, 5000);
    keep("body_battery_change", a.differenceBodyBattery, -100, 100);
    keep("avg_respiration", a.avgRespirationRate, 2, 100);
    keep("normalized_power_w", a.normPower, 0, 3000);
    keep("avg_stride_length_cm", a.avgStrideLength, 0, 400);
    keep("avg_vertical_oscillation_cm", a.avgVerticalOscillation, 0, 50);
    keep("avg_ground_contact_ms", a.avgGroundContactTime, 0, 1000);
    if (typeof a.trainingEffectLabel === "string") extra.training_effect_label = a.trainingEffectLabel.slice(0, 60);
    const summary: Obj = {}, swim: Obj = {}, maxPower = m.num(a.maxPower, 0, 5000), swolf = m.num(a.averageSwolf, 0, 500);
    if (maxPower !== null) summary.max_power_w = maxPower;
    if (swolf !== null) swim.avg_swolf = swolf;
    const cadence = m.num(a.averageRunningCadenceInStepsPerMinute ?? a.averageBikingCadenceInRevPerMinute, 0, 300);
    const maxCadence = m.num(a.maxRunningCadenceInStepsPerMinute ?? a.maxBikingCadenceInRevPerMinute, 0, 400);
    m.out.trainings.push({
      externalId: id, sport, rawType, title: title(a.activityName), startUtc, startLocal: localText(startUtc, offset), offsetMin: offset, durationS,
      elapsedS: span > durationS ? Math.round(span * 1000) / 1000 : null,
      distanceM: m.num(a.distance, 0, 2_000_000), ascentM: m.num(a.elevationGain, 0, 20_000), descentM: m.num(a.elevationLoss, 0, 20_000),
      energyKcal: m.num(a.calories, 0, 30_000), steps: m.num(a.steps, 0, 500_000), avgHr: m.num(a.averageHR, 20, 250), maxHr: m.num(a.maxHR, 20, 260),
      avgSpeedKmh: speed(a.averageSpeed), maxSpeedKmh: speed(a.maxSpeed), avgPowerW: m.num(a.avgPower, 0, 3000), avgCadence: cadence,
      avgTempC: null, trainingEffect: m.num(a.aerobicTrainingEffect, 0, 5), vo2max: m.num(a.vO2MaxValue || null, 5, 100), manual: a.manualActivity === true || a.isManualActivity === true,
      details: {
        ...(zones.some((z) => z) ? { intensity: { heart_rate_zones: zones.map((z, i) => ({ zone: i + 1, time_s: z ?? 0 })) } } : {}),
        ...(Object.keys(summary).length ? { summary } : {}), ...(Object.keys(swim).length ? { swimming: swim } : {}), ...(maxCadence !== null ? { max_cadence: maxCadence } : {}),
        garmin: { type: rawType, ...extra },
      },
    });
    return true;
  });
  return m.out;
}

/** Daily summaries, version 2: steps, energy, heart rate, stress, Body Battery, drinks, breathing and oxygen. */
export function mapDaily(raw: unknown): Batch {
  const m = new Mapper();
  if (raw !== null && !Array.isArray(raw) && !Array.isArray(obj(raw).data)) throw new GarminError("invalid");
  m.each(Array.isArray(raw) ? raw : obj(raw).data, (s) => {
    const date = day(s.calendarDate);
    if (!date) return false;
    const move = obj(s.movement), kcal = obj(s.calories), hr = obj(s.heartRate), stress = obj(s.stress), bb = obj(s.bodyBattery), min = obj(s.intensityMinutes), ox = obj(s.pulseOx);
    const d: GarminDay = { date }, set = <K extends Exclude<keyof GarminDay, "date">>(k: K, x: unknown, lo: number, hi: number) => { const v = m.num(x, lo, hi); if (v !== null) d[k] = v; };
    // A summary without anything worn holds estimated energy only; that is not a measured day.
    const worn = s.includesWellnessData !== false;
    if (worn) {
      set("steps", obj(move.steps).value, 0, 500_000);
      set("energyKcal", kcal.burnedTotal, 0, 30_000);
      set("hrMin", hr.minValue, 20, 250);
      set("hrMax", hr.maxValue, 20, 260);
      set("spo2", ox.avgValue || null, 50, 100);
      m.metric(date, "resting_hr", hr.restingValue || null);
      m.metric(date, "distance_m", obj(move.steps).distanceInMeters);
      m.metric(date, "floors_up", obj(move.floorsAscended).value);
      m.metric(date, "active_kcal", kcal.burnedActive);
      m.metric(date, "intensity_moderate_min", min.moderate);
      m.metric(date, "intensity_vigorous_min", min.vigorous);
      m.metric(date, "stress_avg", stress.avgLevel);
      m.metric(date, "stress_max", stress.maxLevel);
      for (const [k, x] of [["stress_rest_s", stress.restDurationInMillis], ["stress_low_s", stress.lowStressDurationInMillis], ["stress_medium_s", stress.mediumStressDurationInMillis], ["stress_high_s", stress.highStressDurationInMillis]] as const)
        m.metric(date, k, typeof x === "number" ? x / 1000 : x);
      m.metric(date, "body_battery_min", bb.minValue);
      m.metric(date, "body_battery_max", bb.maxValue);
      m.metric(date, "body_battery_charged", bb.chargedValue);
      m.metric(date, "body_battery_drained", typeof bb.drainedValue === "number" ? Math.abs(bb.drainedValue) : bb.drainedValue);
      m.metric(date, "respiration_avg", obj(s.respiration).avgValue || null);
      m.metric(date, "spo2_min", ox.minValue || null);
    }
    // Garmin sends zero for a day without a drink logged. That is unknown, not zero.
    m.metric(date, "hydration_ml", obj(s.hydration).consumedInFractionalMl || null);
    if (Object.keys(d).length > 1) m.out.days.push(d);
    return true;
  });
  return m.out;
}

export function mapHeartRate(raw: unknown): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  if (!isObj(raw)) throw new GarminError("invalid");
  for (const r of table(raw.heartRateValues, raw.heartRateValueDescriptors, "index", "key")) {
    const t = gmt(r.timestamp), bpm = r.heartrate ?? r.heartRate;
    if (t === null) { m.out.rejected++; continue; }
    // Null is a moment without contact: a gap, never a value.
    const v = m.num(bpm, 20, 250);
    if (v !== null) m.out.heart.push({ t, bpm: v });
  }
  return m.out;
}

export function mapSleep(raw: unknown): Batch {
  const m = new Mapper();
  m.each(raw, (s) => {
    const date = day(s.calendarDate);
    if (!date) return false;
    const a = gmt(s.sleepStartTimestampGMT), b = gmt(s.sleepEndTimestampGMT), slept = m.num(s.sleepTimeSeconds, 0, 86_400);
    // A day without a night still comes back, with its times empty.
    if (a !== null && b !== null && slept) {
      const local = gmt(s.sleepEndTimestampLocal), offset = local === null ? null : offsetOf(local, b);
      if (b <= a || b - a > 86_400_000 || offset === null) return false;
      const part = (k: string) => m.num(s[k], 0, 86_400);
      const stages = [part("deepSleepSeconds"), part("lightSleepSeconds"), part("remSleepSeconds")] as const;
      // The device cannot always see REM: zero then means unknown.
      const rem = s.deviceRemCapable === false && !stages[2] ? null : stages[2];
      const score = m.num(obj(obj(s.sleepScores).overall).value, 0, 100);
      m.out.sleeps.push({ startUtc: a, endUtc: b, offsetMin: offset, wakeDate: date, nap: false, durationS: slept, deepS: stages[0], lightS: stages[1], remS: rem, awakeS: part("awakeSleepSeconds"),
        hrAvg: m.num(s.avgHeartRate || null, 20, 250), spo2Max: m.num(s.highestSpO2Value || null, 50, 100), score });
      m.metric(date, "sleep_score", score);
      m.metric(date, "sleep_stress", s.avgSleepStress);
      m.metric(date, "sleep_respiration", s.averageRespirationValue || null);
    }
    m.each(s.dailyNapDTOS, (n) => {
      const from = gmt(n.napStartTimestampGMT), to = gmt(n.napEndTimestampGMT), offset = m.num(n.napEndTimeOffset ?? n.napStartTimeOffset, -840, 840);
      if (from === null || to === null || to <= from || to - from > 86_400_000 || offset === null) return false;
      m.out.sleeps.push({ startUtc: from, endUtc: to, offsetMin: offset, wakeDate: day(n.calendarDate) ?? date, nap: true, durationS: m.num(n.napTimeSec, 0, 86_400) ?? (to - from) / 1000,
        deepS: null, lightS: null, remS: null, awakeS: null, hrAvg: null, spo2Max: null, score: null });
      return true;
    });
    return true;
  });
  return m.out;
}

/** One night: Garmin's summary and the readings, about every five minutes. */
export function mapHrv(raw: unknown): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  if (!isObj(raw)) throw new GarminError("invalid");
  const s = obj(raw.hrvSummary), date = day(s.calendarDate);
  if (date) {
    const night = m.num(s.lastNightAvg || null, 1, 500);
    if (night !== null) m.out.days.push({ date, hrv: night });
    const base = obj(s.baseline);
    m.metric(date, "hrv_night_avg", night);
    m.metric(date, "hrv_night_high", s.lastNight5MinHigh || null);
    m.metric(date, "hrv_week_avg", s.weeklyAvg || null);
    m.metric(date, "hrv_baseline_low", base.balancedLow || null);
    m.metric(date, "hrv_baseline_high", base.balancedUpper || null);
    if (s.status !== "NONE" && s.status !== "INVALID") m.label(date, "hrv_status", s.status);
  }
  m.each(raw.hrvReadings, (r) => {
    const t = gmt(r.readingTimeGMT);
    if (t === null) return false;
    m.sample("hrv", t, r.hrvValue);
    return true;
  });
  return m.out;
}

export function mapBodyBattery(raw: unknown): Batch {
  const m = new Mapper();
  m.each(raw, (d) => {
    const date = day(d.date);
    if (!date) return false;
    m.metric(date, "body_battery_charged", d.charged);
    m.metric(date, "body_battery_drained", d.drained);
    for (const r of table(d.bodyBatteryValuesArray, d.bodyBatteryValueDescriptorDTOList, "bodyBatteryValueDescriptorIndex", "bodyBatteryValueDescriptorKey"))
      m.sample("body_battery", gmt(r.timestamp), r.bodyBatteryLevel);
    return true;
  });
  return m.out;
}

export function mapSpo2(raw: unknown): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  if (!isObj(raw)) throw new GarminError("invalid");
  for (const r of table(raw.spO2HourlyAverages, raw.spO2HourlyAveragesDescriptorList, "spo2ValueDescIndex", "spo2ValueDescKey")) m.sample("spo2", gmt(r.timestamp), r.spo2Level);
  const date = day(raw.calendarDate);
  if (date) m.metric(date, "spo2_min", raw.lowestSpO2 || null);
  return m.out;
}

/** The answer is not in Garmin's published description, only the call is. Read what is recognised, refuse the rest. */
export function mapVo2max(raw: unknown): Batch {
  const m = new Mapper();
  m.each(raw, (r) => {
    let any = false;
    for (const [key, metric] of [["generic", "vo2max_running"], ["cycling", "vo2max_cycling"]] as const) {
      const v = obj(r[key]), date = day(v.calendarDate ?? r.calendarDate), x = v.vo2MaxPreciseValue ?? v.vo2MaxValue;
      if (!date || x === null || x === undefined) continue;
      any = true;
      m.metric(date, metric, x);
    }
    return any || (r.generic === null && r.cycling === null);
  });
  if (m.out.rejected && !m.out.metrics.length) throw new GarminError("invalid");
  return m.out;
}

export function mapFitnessAge(raw: unknown, date: string): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  const one = Array.isArray(raw) ? raw[0] : raw;
  if (one === undefined) return m.out;
  if (!isObj(one)) throw new GarminError("invalid");
  if (one.invalidReason) return m.out;
  m.metric(date, "fitness_age", one.fitnessAge);
  m.metric(date, "fitness_age_achievable", one.achievableFitnessAge);
  return m.out;
}

/** Garmin's zones have no history of their own, so each fetch is kept under its date. */
export function mapZones(raw: unknown, date: string): Batch {
  const m = new Mapper(), zones: Obj[] = [];
  m.each(raw, (z) => {
    const floors = [1, 2, 3, 4, 5].map((i) => m.num(z["zone" + i + "Floor"], 20, 260));
    if (floors.some((f, i) => f === null || (i > 0 && f <= floors[i - 1]!))) return false;
    zones.push({ sport: typeof z.sport === "string" ? z.sport.slice(0, 30) : "DEFAULT", method: typeof z.trainingMethod === "string" ? z.trainingMethod.slice(0, 40) : null, floors, maxHr: m.num(z.maxHeartRateUsed, 60, 260) });
    return true;
  });
  zones.sort((a, b) => String(a.sport).localeCompare(String(b.sport)));
  if (zones.length) m.label(date, "hr_zones", JSON.stringify(zones));
  return m.out;
}

/** The description says kilograms, examples show grams. No person weighs 1000 kg, so the size decides. */
const kg = (x: unknown): unknown => (typeof x === "number" && x >= 1000 ? x / 1000 : x);
export function mapWeight(raw: unknown): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  if (!isObj(raw)) throw new GarminError("invalid");
  m.each(raw.dailyWeightSummaries, (d) => {
    m.each(d.allWeightMetrics ?? (d.latestWeight ? [d.latestWeight] : []), (w) => {
      const utc = gmt(w.timestampGMT), date = day(w.calendarDate) ?? day(d.summaryDate), weightKg = m.num(kg(w.weight), 25, 300);
      if (utc === null || !date || weightKg === null) return false;
      const body: Record<string, number> = {};
      for (const [k, x, lo, hi] of [["fatPct", w.bodyFat, 2, 75], ["waterPct", w.bodyWater, 20, 80], ["boneMassKg", kg(w.boneMass), 0.5, 10], ["muscleMassKg", kg(w.muscleMass), 10, 200],
        ["visceralFat", w.visceralFat, 1, 59], ["metabolicAge", w.metabolicAge, 10, 110]] as const) {
        const v = m.num(x || null, lo, hi);
        if (v !== null && !(k === "muscleMassKg" && v >= weightKg)) body[k] = k === "metabolicAge" ? Math.round(v) : Math.round(v * 10) / 10;
      }
      m.out.weights.push({ utc, date, weightKg: Math.round(weightKg * 10) / 10, body });
      return true;
    });
    return true;
  });
  return m.out;
}

export function mapWeightGoal(raw: unknown, date: string): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  if (!isObj(raw)) throw new GarminError("invalid");
  const goals = Array.isArray(raw.userGoals) ? raw.userGoals.filter(isObj) : [];
  if (goals.length) m.metric(date, "weight_goal_kg", kg(goals.at(-1)!.goalValue));
  return m.out;
}

/** Day totals only. Meals stay in GlidePath; these numbers are a second opinion and never added to them. */
export function mapFood(raw: unknown, date: string): Batch {
  const m = new Mapper();
  if (raw === null) return m.out;
  if (!isObj(raw)) throw new GarminError("invalid");
  const c = obj(raw.dailyNutritionContent);
  // Nothing logged comes back as zeros.
  if (typeof c.calories !== "number" || c.calories <= 0) return m.out;
  m.metric(date, "food_kcal", c.calories);
  m.metric(date, "food_carbs_g", c.carbs);
  m.metric(date, "food_protein_g", c.protein);
  m.metric(date, "food_fat_g", c.fat);
  return m.out;
}
