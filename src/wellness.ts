import type { Db } from "./db.ts";
import { MANUAL } from "./manual-sleep.ts";
import type { Reading } from "./analytics/events.ts";
import { MIN, windowValues } from "./analytics/compute.ts";
import { tr, type Lang, type MessageKey } from "./i18n.ts";
import { watchTable, type Provider } from "./wearables/providers.ts";

/**
 * Read side for watch data: workouts with their glucose reaction, and per day
 * steps, energy, 24/7 heart rate, recovery, stress and sleep. Pure reads; the
 * importers are src/importers/suunto-api.ts and src/wearables/garmin/. Everything here is
 * the one chosen watch per day and night, unless a brand is asked for (src/wearables/resolve.ts).
 */

/** Suunto sport names with a translation in src/i18n (key sportName.<name with underscores>). */
const KNOWN_SPORTS = new Set([
  "running", "trail running", "treadmill running", "track running", "walking", "hiking", "cycling", "indoor cycling",
  "mountain biking", "gravel cycling", "swimming", "open water swimming", "crossfit", "weight training", "strength training",
  "gym", "yoga", "rowing", "indoor rowing", "snowboarding", "alpine skiing", "cross-country skiing", "climbing", "scuba diving",
  "sports",
]);

/** Label for a Suunto sport name in the app language; unknown names are shown as Suunto sends them. */
export function sportLabel(sport: string | null, code: number | null = null, lang: Lang = "nl"): string {
  if (sport) {
    const l = sport.toLowerCase();
    return KNOWN_SPORTS.has(l) ? tr(lang, `sportName.${l.replace(/[ -]/g, "_")}` as MessageKey) : sport;
  }
  return code === null ? tr(lang, "sportName.unknown") : tr(lang, "sportName.unknownType", { code });
}

const avg = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

export interface WorkoutRow {
  id: number;
  key: string | null;
  sport: string | null;
  label: string;
  title: string | null;
  startUtc: number;
  endUtc: number;
  startLocal: string;
  durationMin: number;
  elapsedKnown?: boolean;
  distanceKm: number | null;
  ascentM: number | null;
  energyKcal: number | null;
  steps: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgSpeedKmh: number | null;
  avgPowerW: number | null;
  pte: number | null;
  peakEpoc: number | null;
  feeling: number | null;
  recoveryTimeH: number | null;
  vo2max: number | null;
  hrSamples: number;
  hrSource: string | null;
  source: "suunto_json" | "suunto_api" | "both" | "garmin_api";
  provider: Provider;
}

// One clock boundary for timeline, overlaps, nutrition and glucose windows.
// Only literal SQL aliases may be used, never a request parameter.
export function workoutEndSql(prefix: "" | "a." = ""): string {
  return `${prefix}start_utc + ROUND(COALESCE(${prefix}elapsed_s, ${prefix}duration_s) * 1000)`;
}

/** Cumulative rounding preserves the total across local day boundaries.
 * For pauses without timestamps, apportion active minutes by elapsed time. */
export function activeMinutesIn(w: WorkoutRow, from: number, to: number): number {
  const elapsed = w.endUtc - w.startUtc;
  if (elapsed <= 0) return 0;
  const through = (t: number) => Math.round(w.durationMin * Math.max(0, Math.min(1, (t - w.startUtc) / elapsed)));
  return through(to) - through(from);
}

export function listWorkouts(db: Db, fromUtc: number, toUtc: number, lang: Lang = "nl", overlap = false, provider?: Provider | null): WorkoutRow[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.provider, a.suunto_workout_key AS key, a.sport, a.activity_type_code AS code, a.title, a.start_utc AS startUtc,
              a.start_local AS startLocal, a.duration_s AS durationS, a.distance_m AS distanceM, a.ascent_m AS ascentM,
              a.energy_kcal AS energyKcal, a.steps, a.avg_hr AS avgHr, a.max_hr AS maxHr, a.avg_speed_kmh AS avgSpeedKmh,
              a.avg_power_w AS avgPowerW, a.pte, a.peak_epoc AS peakEpoc, a.feeling, a.recovery_time_h AS recoveryTimeH,
              a.vo2max, a.hr_samples AS hrSamples, a.hr_source AS hrSource, ${workoutEndSql("a.")} AS endUtc, a.elapsed_s IS NOT NULL AS elapsedKnown, s.source_type AS firstSource
         FROM ${watchTable("activity", provider)} a JOIN source_record s ON s.id = a.source_record_id
        WHERE ${overlap ? workoutEndSql("a.") + " > ?" : "a.start_utc >= ?"} AND a.start_utc < ? ORDER BY a.start_utc DESC`,
    )
    .all(fromUtc, toUtc) as unknown as (Omit<WorkoutRow, "label" | "elapsedKnown" | "durationMin" | "distanceKm" | "source"> & {
    code: number | null;
    durationS: number;
    distanceM: number | null;
    elapsedKnown: number;
    firstSource: string;
  })[];
  return rows.map(({ code, durationS, distanceM, firstSource, elapsedKnown, ...r }) => ({
    ...r,
    label: sportLabel(r.sport, code, lang),
    // End = start + elapsed time (pauses included) when known, else the active duration (GP-020).
    elapsedKnown: !!elapsedKnown,
    durationMin: Math.round(durationS / 6) / 10,
    distanceKm: distanceM === null ? null : Math.round(distanceM / 10) / 100,
    source: firstSource === "garmin_api" ? "garmin_api" : firstSource === "suunto_json" ? (r.key ? "both" : "suunto_json") : "suunto_api",
  }));
}

export interface WorkoutGlucose {
  /** Mean 20 min before to 5 min after the start (same window as other moments). */
  start: number | null;
  /** Mean 10 min before to 5 min after the end. */
  end: number | null;
  /** End minus start; only when there were readings during the workout too (GP-015). */
  change: number | null;
  /** Lowest value between start and end. */
  lowestDuring: number | null;
  /** Lowest value after the end, until 6 hours after the end (GP-015: the workout itself is not included). */
  lowestAfter6h: number | null;
  /** Kept for older clients: same as lowestAfter6h. */
  lowest6h: number | null;
  /** Mean 110-130 min after the end. */
  after2h: number | null;
  readingsDuring: number;
  readingsAfter6h: number;
  /** Why this workout is left out of group statements (null = usable), as a code ... */
  incompleteCode: "no_start" | "no_end" | "no_readings_during" | null;
  /** ... and as text in the app language. */
  incomplete: string | null;
}

export function workoutGlucose(rs: Reading[], startUtc: number, endUtc: number, lang: Lang = "nl"): WorkoutGlucose {
  const start = avg(windowValues(rs, startUtc - 20 * MIN, startUtc + 5 * MIN));
  const end = avg(windowValues(rs, endUtc - 10 * MIN, endUtc + 5 * MIN));
  const during = windowValues(rs, startUtc, endUtc);
  const after = windowValues(rs, endUtc, endUtc + 6 * 60 * MIN, true);
  // Inside points are needed when the workout is longer than one sensor slot.
  const needInside = endUtc - startUtc > 20 * MIN;
  const incompleteCode: WorkoutGlucose["incompleteCode"] =
    start === null ? "no_start" : end === null ? "no_end" : needInside && during.length === 0 ? "no_readings_during" : null;
  const incomplete = incompleteCode === null ? null : tr(lang, `workout.${incompleteCode}`);
  const lowestAfter = after.length ? r1(Math.min(...after)) : null;
  return {
    start: r1(start),
    end: r1(end),
    change: incomplete === null ? r1(end! - start!) : null,
    lowestDuring: during.length ? r1(Math.min(...during)) : null,
    lowestAfter6h: lowestAfter,
    lowest6h: lowestAfter,
    after2h: r1(avg(windowValues(rs, endUtc + 110 * MIN, endUtc + 130 * MIN))),
    readingsDuring: during.length,
    readingsAfter6h: after.length,
    incompleteCode,
    incomplete,
  };
}

export interface SleepNight {
  /** The watch this night was taken from: always one. `manual` when only the owner recorded it. */
  provider: Provider | typeof MANUAL;
  wakeDate: string;
  /** Earliest bedtime and latest wake time of the non-nap sleeps that end on this date. */
  startUtc: number;
  endUtc: number;
  /** The sleep periods themselves; awake time between them is not sleep (GP-018). */
  intervals: [number, number][];
  periods: number;
  durationS: number;
  deepS: number | null;
  lightS: number | null;
  remS: number | null;
  hrAvg: number | null;
  hrMin: number | null;
  hrvAvg: number | null;
  spo2Max: number | null;
  /** Weighted by the duration of each period. */
  quality: number | null;
  feeling: number | null;
  napS: number;
  /** Part of durationS that the owner added because the watch missed it. Heart rate, HRV, stages and score never cover it. */
  manualS: number;
}

interface SleepRow {
  provider: Provider | typeof MANUAL;
  wake: string;
  s: number;
  e: number;
  nap: number;
  dur: number;
  deep: number | null;
  light: number | null;
  rem: number | null;
  hr: number | null;
  hrMin: number | null;
  hrv: number | null;
  spo2: number | null;
  q: number | null;
  feel: number | null;
}

/** Being awake longer than this between two blocks makes them separate sleeps, not one interrupted night. */
const NIGHT_GAP_MS = 3 * 3_600_000;

/** The longest cluster of sleep blocks is the night. A doze on the sofa in the evening ends on the same date
 * but is a nap: it must not move the wake-up time or count as a fifteen-hour interruption. */
function splitNight(list: SleepRow[]): { main: SleepRow[]; naps: SleepRow[] } {
  const clusters: SleepRow[][] = [];
  let end = -Infinity;
  for (const r of list.filter((x) => !x.nap).sort((a, b) => a.s - b.s)) {
    if (r.s - end > NIGHT_GAP_MS) clusters.push([]);
    clusters.at(-1)!.push(r);
    end = Math.max(end, r.e);
  }
  const total = (rows: SleepRow[]) => rows.reduce((a, r) => a + r.dur, 0);
  const main = clusters.reduce<SleepRow[]>((best, c) => (total(c) > total(best) ? c : best), []);
  return { main, naps: list.filter((r) => !main.includes(r)) };
}

/** Times typed by hand are whole minutes. A gap this small next to such a block is rounding, not lying awake. */
const TYPED_GAP_MS = 2 * 60_000;
function joinTyped(main: SleepRow[]): [number, number][] {
  const out: { a: number; b: number; typed: boolean }[] = [];
  for (const r of [...main].sort((x, y) => x.s - y.s)) {
    const last = out.at(-1), typed = r.provider === MANUAL;
    if (last && (last.typed || typed) && r.s >= last.b && r.s - last.b <= TYPED_GAP_MS) { last.b = r.e; last.typed = typed; }
    else out.push({ a: r.s, b: r.e, typed });
  }
  return out.map((p) => [p.a, p.b]);
}

/** Suunto often splits one night into several periods; this combines them per wake-up date. */
export function sleepNights(db: Db, fromDate: string, toDate: string, provider?: Provider | null): Map<string, SleepNight> {
  const rows = db
    .prepare(
      `SELECT provider, wake_date AS wake, start_utc AS s, end_utc AS e, is_nap AS nap, duration_s AS dur, deep_s AS deep, light_s AS light,
              rem_s AS rem, hr_avg AS hr, hr_min AS hrMin, hrv_avg_ms AS hrv, spo2_max_pct AS spo2, quality_score AS q, feeling AS feel
         FROM ${watchTable("sleep_session", provider)} WHERE wake_date >= ? AND wake_date < ? ORDER BY start_utc`,
    )
    .all(fromDate, toDate) as unknown as SleepRow[];
  const out = new Map<string, SleepNight>();
  const weighted = (list: SleepRow[], f: (r: SleepRow) => number | null): number | null => {
    const xs = list.filter((r) => f(r) !== null);
    const w = xs.reduce((a, r) => a + r.dur, 0);
    return w ? r1(xs.reduce((a, r) => a + f(r)! * r.dur, 0) / w) : null;
  };
  const sumOrNull = (list: SleepRow[], f: (r: SleepRow) => number | null): number | null =>
    list.some((r) => f(r) !== null) ? list.reduce((a, r) => a + (f(r) ?? 0), 0) : null;
  const byDate = new Map<string, SleepRow[]>();
  for (const r of rows) byDate.set(r.wake, [...(byDate.get(r.wake) ?? []), r]);
  for (const [wake, list] of byDate) {
    const { main, naps } = splitNight(list);
    if (main.length === 0) {
      out.set(wake, { provider: list[0]!.provider, wakeDate: wake, startUtc: 0, endUtc: 0, intervals: [], periods: 0, durationS: 0, deepS: null, lightS: null, remS: null, hrAvg: null, hrMin: null, hrvAvg: null, spo2Max: null, quality: null, feeling: null, napS: naps.reduce((a, r) => a + r.dur, 0), manualS: 0 });
      continue;
    }
    const mins = main.map((r) => r.hrMin).filter((v): v is number => v !== null);
    const spo2 = main.map((r) => r.spo2).filter((v): v is number => v !== null);
    const feel = main.map((r) => r.feel).filter((v): v is number => v !== null);
    const intervals = joinTyped(main);
    out.set(wake, {
      provider: (main.find((r) => r.provider !== MANUAL) ?? main[0]!).provider,
      wakeDate: wake,
      startUtc: Math.min(...main.map((r) => r.s)),
      endUtc: Math.max(...main.map((r) => r.e)),
      intervals,
      periods: intervals.length,
      durationS: main.reduce((a, r) => a + r.dur, 0),
      deepS: sumOrNull(main, (r) => r.deep),
      lightS: sumOrNull(main, (r) => r.light),
      remS: sumOrNull(main, (r) => r.rem),
      hrAvg: weighted(main, (r) => r.hr),
      hrMin: mins.length ? Math.min(...mins) : null,
      hrvAvg: weighted(main, (r) => r.hrv),
      spo2Max: spo2.length ? Math.max(...spo2) : null,
      quality: weighted(main, (r) => r.q),
      feeling: feel.length ? feel[feel.length - 1]! : null,
      napS: naps.reduce((a, r) => a + r.dur, 0),
      manualS: main.reduce((a, r) => a + (r.provider === MANUAL ? r.dur : 0), 0),
    });
  }
  return out;
}

export interface WellnessDay {
  provider: Provider;
  date: string;
  steps: number | null;
  energyKcal: number | null;
  hrAvg: number | null;
  hrMin: number | null;
  hrMax: number | null;
  spo2: number | null;
  hrv: number | null;
  balanceMin: number | null;
  balanceAvg: number | null;
  balanceMax: number | null;
  stress: { relaxing: number; active: number; passive: number; stressful: number } | null;
}

export function wellnessDays(db: Db, fromDate: string, toDate: string, provider?: Provider | null): Map<string, WellnessDay> {
  const rows = db
    .prepare(
      `SELECT provider, date, steps, energy_kcal AS energyKcal, hr_avg AS hrAvg, hr_min AS hrMin, hr_max AS hrMax, spo2_pct AS spo2, hrv_ms AS hrv,
              balance_min AS balanceMin, balance_avg AS balanceAvg, balance_max AS balanceMax, stress_relaxing AS sr, stress_active AS sa,
              stress_passive AS sp, stress_stressful AS ss
         FROM ${watchTable("daily_wellness", provider)} WHERE date >= ? AND date < ? ORDER BY date`,
    )
    .all(fromDate, toDate) as unknown as (Omit<WellnessDay, "stress"> & { sr: number | null; sa: number | null; sp: number | null; ss: number | null })[];
  return new Map(
    rows.map(({ sr, sa, sp, ss, ...r }) => [
      r.date,
      { ...r, stress: sr === null && sa === null && sp === null && ss === null ? null : { relaxing: sr ?? 0, active: sa ?? 0, passive: sp ?? 0, stressful: ss ?? 0 } },
    ]),
  );
}

export interface WellnessHour {
  provider: Provider;
  startUtc: number;
  hour: number;
  hrAvg: number | null;
  hrMin: number | null;
  hrMax: number | null;
  steps: number | null;
  balanceAvg: number | null;
  stressful: number | null;
}

export function wellnessHours(db: Db, fromUtc: number, toUtc: number, provider?: Provider | null): WellnessHour[] {
  return db
    .prepare(
      `SELECT provider, start_utc AS startUtc, local_hour AS hour, hr_avg AS hrAvg, hr_min AS hrMin, hr_max AS hrMax, steps,
              balance_avg AS balanceAvg, stress_stressful AS stressful
         FROM ${watchTable("wellness_hour", provider)} WHERE start_utc >= ? AND start_utc < ? ORDER BY start_utc`,
    )
    .all(fromUtc, toUtc) as unknown as WellnessHour[];
}

// An hour with a reported mean can identify a missing detail import. A period
// without watch data says nothing about wear time and must stay unknown.
export function watchGaps(db:Db,from:number,until:number): number[] {
  return (db.prepare(`SELECT h.start_utc AS t FROM ${watchTable("wellness_hour", "suunto")} h
    WHERE h.start_utc>=? AND h.start_utc+3600000<=? AND h.hr_avg IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM wellness_hr_sample_all p
        WHERE p.provider='suunto' AND p.start_utc>=h.start_utc AND p.start_utc<h.start_utc+3600000)
    ORDER BY h.start_utc`).all(from,until) as {t:number}[]).map(r=>r.t);
}

export interface SyncStatus {
  lastImportAt: number | null;
  workouts: { total: number; fromApi: number; latestStartUtc: number | null; withoutHr: number };
  dailyWellness: { days: number; firstDate: string | null; lastDate: string | null };
  sleep: { sessions: number; lastWakeDate: string | null };
  hours: { count: number; lastStartUtc: number | null };
  heartRateSamples: { count: number; lastStartUtc: number | null };
}

/** What Suunto delivered, also on days another watch was chosen: this decides what the Suunto sync still has to fetch. */
export function syncStatus(db: Db): SyncStatus {
  const from = (table: Parameters<typeof watchTable>[0]) => watchTable(table, "suunto");
  const job = db.prepare("SELECT MAX(imported_at) AS t FROM import_job WHERE source_type = 'suunto_api'").get() as { t: number | null };
  const w = db
    .prepare(
      `SELECT COUNT(*) AS total, COUNT(suunto_workout_key) AS api, MAX(start_utc) AS latest,
              SUM(CASE WHEN hr_samples = 0 THEN 1 ELSE 0 END) AS noHr FROM ${from("activity")}`,
    )
    .get() as { total: number; api: number; latest: number | null; noHr: number | null };
  const d = db.prepare(`SELECT COUNT(*) AS n, MIN(date) AS a, MAX(date) AS b FROM ${from("daily_wellness")}`).get() as { n: number; a: string | null; b: string | null };
  const s = db.prepare(`SELECT COUNT(*) AS n, MAX(wake_date) AS b FROM ${from("sleep_session")}`).get() as { n: number; b: string | null };
  const h = db.prepare(`SELECT COUNT(*) AS n, MAX(start_utc) AS b FROM ${from("wellness_hour")}`).get() as { n: number; b: number | null };
  const hr = db.prepare(`SELECT COUNT(*) AS n, MAX(start_utc) AS b FROM ${from("wellness_hr_sample")}`).get() as { n: number; b: number | null };
  return {
    lastImportAt: job.t,
    workouts: { total: w.total, fromApi: w.api, latestStartUtc: w.latest, withoutHr: w.noHr ?? 0 },
    dailyWellness: { days: d.n, firstDate: d.a, lastDate: d.b },
    sleep: { sessions: s.n, lastWakeDate: s.b },
    hours: { count: h.n, lastStartUtc: h.b },
    heartRateSamples: { count: hr.n, lastStartUtc: hr.b },
  };
}
