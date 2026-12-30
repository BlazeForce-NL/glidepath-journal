import type { Ctx } from "./dashboard.ts";
import { buildDayOverview } from "./dashboard.ts";
import { loadReadings } from "./events.ts";
import { addDays, localStartUtc, toLocal } from "./time.ts";
import { percentile, windowValues, sensorWindow } from "./compute.ts";
import {
  activeMinutesIn, listWorkouts, sleepNights, wellnessDays, workoutGlucose,
  type SleepNight, type WellnessDay, type WorkoutGlucose, type WorkoutRow,
} from "../wellness.ts";
import { fmtFixed, fmtGlucose, fmtGlucoseDelta, glucoseUnitLabel, tr, type Fmt, type MessageKey, type Params } from "../i18n.ts";
import { oneBrand } from "../wearables/providers.ts";

/**
 * "Sport & herstel": Suunto workouts, sleep and 24/7 values next to glucose.
 * Insights only describe what happened in the user's own data (no advice); with
 * few days they say so.
 */

export interface SportWorkout extends WorkoutRow {
  localDate: string;
  localMinute: number;
  glucose: WorkoutGlucose;
}

export interface SportDay {
  date: string;
  glucose: { n: number; mean: number | null; inRange: number | null; belowRange: number | null; nightLowest: number | null; fasting: number | null };
  wellness: WellnessDay | null;
  sleep: (SleepNight & { glucoseMean: number | null; glucoseMin: number | null; glucoseReadings: number }) | null;
  workouts: { n: number; minutes: number; kcal: number; labels: string[] };
  /** Suunto data exists for this day (24/7 values or a workout). Without it, training is unknown, not rest (GP-021). */
  dayType: "watch" | "other" | "noTrainingLogged" | "unknown";
  dayAdequate: boolean;
  sleepAdequate: boolean;
  synced: boolean;
}

export interface SportOverview {
  from: string;
  to: string;
  workouts: SportWorkout[];
  days: SportDay[];
  summary: {
    workouts: number;
    minutes: number;
    kcal: number;
    distanceKm: number;
    trainingDays: number;
    days: number;
    stepsAvg: number | null;
    sleepHoursAvg: number | null;
    sleepQualityAvg: number | null;
    sleepHrvAvg: number | null;
    sleepHrAvg: number | null;
    balanceAvg: number | null;
    vo2max: number | null;
    /** Brand behind the night averages, and nights of another brand that are left out of them. */
    nightWatch: string | null;
    otherWatchNights: number;
  };
  bySport: {
    label: string; n: number; minutes: number; glucoseChangeAvg: number | null; withGlucose: number;
    /** Median and middle half (IQR) of the change, over workouts with complete glucose (GP-021). */
    glucoseChangeMedian: number | null; glucoseChangeP25: number | null; glucoseChangeP75: number | null;
  }[];
  insights: string[];
}

const mean = (xs: (number | null | undefined)[]): number | null => {
  const v = xs.filter((x): x is number => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
const r1 = (v: number | null): number | null => (v === null ? null : Math.round(v * 10) / 10);

export function buildSport(ctx: Ctx, from: string, to: string): SportOverview {
  const fromUtc = localStartUtc(from, ctx.tz);
  const toUtc = localStartUtc(to, ctx.tz);
  const overlapping = listWorkouts(ctx.db, fromUtc, toUtc, ctx.settings.language, true);
  const readings = loadReadings(ctx.db, Math.min(fromUtc, ...overlapping.map(w => w.startUtc)) - 24 * 3600_000,
    Math.max(toUtc, ...overlapping.map(w => w.endUtc)) + 8 * 3600_000);
  const glucoseDays = new Map(buildDayOverview(ctx, addDays(from, -1), to).map((d) => [d.date, d]));
  const well = wellnessDays(ctx.db, from, to);
  const nights = sleepNights(ctx.db, from, to);

  const lang = ctx.settings.language;
  const workouts: SportWorkout[] = overlapping.map((w) => {
    const loc = toLocal(w.startUtc, ctx.tz);
    return { ...w, localDate: loc.date, localMinute: loc.minute, glucose: workoutGlucose(readings, w.startUtc, w.endUtc, lang) };
  });
  // The evening before the first day matters for its night (GP-018).
  const prevDay = addDays(from, -1);
  const prevFrom = localStartUtc(prevDay, ctx.tz);
  const prevWorkouts = listWorkouts(ctx.db, prevFrom, fromUtc, lang, true);
  const prevSynced = prevWorkouts.length > 0 || (wellnessDays(ctx.db, prevDay, from).has(prevDay) && !glucoseDays.get(prevDay)?.otherActivity);
  const days: SportDay[] = [];
  for (let d = from; d < to; d = addDays(d, 1)) {
    const g = glucoseDays.get(d);
    const night = nights.get(d);
    const dayFrom = localStartUtc(d, ctx.tz);
    const dayTo = localStartUtc(addDays(d, 1), ctx.tz);
    const ws = workouts.filter((w) => w.startUtc < dayTo && w.endUtc > dayFrom);
    let sleep: SportDay["sleep"] = null;
    if (night) {
      // Only the sleep periods themselves, not the awake time between them (GP-018).
      const vs = night.intervals.flatMap(([a, b]) => windowValues(readings, a, b));
      sleep = { ...night, glucoseMean: r1(mean(vs)), glucoseMin: vs.length ? r1(Math.min(...vs)) : null, glucoseReadings: vs.length };
    }
    days.push({
      date: d,
      glucose: {
        n: g?.sensor.n ?? 0,
        mean: g?.sensor.mean ?? null,
        inRange: g?.sensor.inRange ?? null,
        belowRange: g?.sensor.belowRange ?? null,
        nightLowest: g?.nightLowest ?? null,
        fasting: g?.fasting ?? null,
      },
      wellness: well.get(d) ?? null,
      sleep,
      workouts: {
        n: ws.length,
        minutes: Math.round(ws.reduce((a, w) => a + activeMinutesIn(w, dayFrom, dayTo), 0)),
        kcal: Math.round(ws.filter(w => w.localDate === d).reduce((a, w) => a + (w.energyKcal ?? 0), 0)),
        labels: [...new Set(ws.map((w) => w.label))],
      },
      dayType: ws.length ? "watch" : g?.otherActivity ? "other" : well.has(d) ? "noTrainingLogged" : "unknown",
      dayAdequate: g?.dayAdequate ?? false,
      sleepAdequate: !!night?.intervals.length && night.intervals.every(([a, b]) => sensorWindow(readings, a, b).adequate),
      synced: ws.length > 0 || well.has(d),
    });
  }

  const sleeps = days.map((d) => d.sleep).filter((s): s is NonNullable<SportDay["sleep"]> => s !== null && s.periods > 0);
  const sports = new Map<string, SportWorkout[]>();
  for (const w of workouts) sports.set(w.label, [...(sports.get(w.label) ?? []), w]);
  const bySport = [...sports].map(([label, ws]) => {
    const perDate = new Map<string, number[]>();
    for (const w of ws) {
      if (w.glucose.change === null || !sensorWindow(readings, w.startUtc, w.endUtc).adequate) continue;
      const changes = perDate.get(w.localDate) ?? [];
      changes.push(w.glucose.change);
      perDate.set(w.localDate, changes);
    }
    const changes = [...perDate.values()].map(vs => percentile(vs.sort((a, b) => a - b), 0.5)!);
    const sorted = [...changes].sort((a, b) => a - b);
    return {
      label, n: ws.length, minutes: ws.reduce((a, w) => a + activeMinutesIn(w, fromUtc, toUtc), 0), glucoseChangeAvg: r1(mean(changes)), withGlucose: changes.length,
      glucoseChangeMedian: r1(percentile(sorted, 0.5)), glucoseChangeP25: r1(percentile(sorted, 0.25)), glucoseChangeP75: r1(percentile(sorted, 0.75)),
    };
  }).sort((a, b) => b.n - a.n);
  // Averages of what each brand measures in its own way: only the newest brand of the period.
  const comparable = oneBrand(sleeps, (s) => s.provider, ["quality", "hrvAvg", "hrAvg"]);
  const vo2 = workouts.find((w) => w.vo2max !== null)?.vo2max ?? null;

  const overview: SportOverview = {
    from,
    to,
    workouts,
    days,
    summary: {
      workouts: workouts.length,
      minutes: days.reduce((a, d) => a + d.workouts.minutes, 0),
      kcal: days.reduce((a, d) => a + d.workouts.kcal, 0),
      distanceKm: Math.round(workouts.filter(w => w.startUtc >= fromUtc).reduce((a, w) => a + (w.distanceKm ?? 0), 0) * 10) / 10,
      trainingDays: days.filter((d) => d.workouts.n > 0).length,
      days: days.length,
      stepsAvg: (() => {
        const v = mean(days.map((d) => d.wellness?.steps));
        return v === null ? null : Math.round(v);
      })(),
      sleepHoursAvg: r1(mean(sleeps.map((s) => s.durationS / 3600))),
      sleepQualityAvg: r1(mean(comparable.rows.map((s) => s.quality))),
      sleepHrvAvg: r1(mean(comparable.rows.map((s) => s.hrvAvg))),
      sleepHrAvg: r1(mean(comparable.rows.map((s) => s.hrAvg))),
      balanceAvg: r1(mean(days.map((d) => d.wellness?.balanceAvg))),
      vo2max: vo2,
      nightWatch: comparable.provider,
      otherWatchNights: comparable.left,
    },
    bySport,
    insights: [],
  };
  const prevTrained = prevWorkouts.length > 0;
  overview.insights = sportInsights(overview, ctx.settings.low, { trained: prevTrained, synced: prevSynced }, { lang, unit: ctx.settings.glucoseUnit });
  return overview;
}

/**
 * Exploratory comparisons within the period (GP-021). Each sentence names its groups and n; days
 * without watch data are unknown, not rest days. Only shown when both groups have enough days.
 */
export function sportInsights(
  o: SportOverview,
  low: number,
  before: { trained: boolean; synced: boolean } = { trained: false, synced: false },
  fmt: Fmt = { lang: "nl", unit: "mmol" },
): string[] {
  const out: string[] = [];
  const t = (key: MessageKey, params?: Params): string => tr(fmt.lang, key, params);
  const unit = glucoseUnitLabel(fmt.unit);
  const pct0 = (v: number): string => fmtFixed(v, fmt.lang, 0);
  const g = (v: number): string => fmtGlucose(v, fmt.unit, fmt.lang);
  const signed = (v: number): string => fmtGlucoseDelta(v, fmt.unit, fmt.lang, true);
  const withSensor = o.days.filter((d) => d.dayAdequate && d.glucose.inRange !== null);
  const train = withSensor.filter((d) => d.workouts.n > 0);
  const rest = withSensor.filter((d) => d.dayType === "noTrainingLogged");
  const unknown = withSensor.filter((d) => d.dayType === "unknown").length;
  const light = withSensor.filter(d => d.dayType === "other");
  if (o.days.some(d => d.synced || d.glucose.n || d.dayType === "other")) out.push(t("sport.cohorts", { watch: train.length, other: light.length, none: rest.length, unknown, missing: o.days.length - withSensor.length }));
  if (light.length >= 3 && rest.length >= 3) {
    out.push(t("sport.otherCompare", { a: pct0(mean(light.map(d => d.glucose.inRange))! * 100), b: pct0(mean(rest.map(d => d.glucose.inRange))! * 100) }));
  }
  if (train.length >= 3 && rest.length >= 3) {
    const a = mean(train.map((d) => d.glucose.inRange))! * 100;
    const b = mean(rest.map((d) => d.glucose.inRange))! * 100;
    out.push(t("sport.trainVsRest", {
      a: pct0(a), na: train.length, b: pct0(b), nb: rest.length,
      tail: unknown ? t("sport.trainVsRestUnknown", { n: unknown }) : t("sport.trainVsRestEnd"),
    }));
  }
  for (const s of o.bySport) {
    if (s.withGlucose >= 3 && s.glucoseChangeMedian !== null) {
      out.push(t("sport.perSport", {
        label: s.label, with: s.withGlucose, n: s.n, median: signed(s.glucoseChangeMedian), unit,
        p25: signed(s.glucoseChangeP25!), p75: signed(s.glucoseChangeP75!),
      }));
    }
  }
  // Night after a training day (wake date = next day) versus nights after a synced day without training.
  const byDate = new Map(o.days.map((d) => [d.date, d]));
  const prevState = (date: string): "trained" | "rest" | "unknown" => {
    const p = byDate.get(addDays(date, -1));
    if (!p) return addDays(date, -1) === addDays(o.from, -1) ? (before.trained ? "trained" : before.synced ? "rest" : "unknown") : "unknown";
    return p.workouts.n > 0 ? "trained" : p.dayType === "noTrainingLogged" ? "rest" : "unknown";
  };
  const nights = o.days.filter((d) => d.sleep && d.sleep.glucoseMin !== null && d.sleep.glucoseReadings >= 8 && d.sleepAdequate);
  const after = nights.filter((d) => prevState(d.date) === "trained");
  const other = nights.filter((d) => prevState(d.date) === "rest");
  if (after.length >= 3 && other.length >= 3) {
    const a = mean(after.map((d) => d.sleep!.glucoseMin))!;
    const b = mean(other.map((d) => d.sleep!.glucoseMin))!;
    out.push(t("sport.nightAfter", { a: g(a), unit, na: after.length, b: g(b), nb: other.length }));
    const lows = after.filter((d) => d.sleep!.glucoseMin! < low).length;
    if (lows > 0) out.push(t("sport.nightLows", { lows, n: after.length, low: g(low), unit }));
  }
  const fullDay = (d: SportDay) => d.glucose.inRange !== null && d.dayAdequate;
  const shortNights = nights.filter((d) => d.sleep!.durationS < 6 * 3600 && fullDay(d));
  const longNights = nights.filter((d) => d.sleep!.durationS >= 7 * 3600 && fullDay(d));
  const middle = nights.filter((d) => d.sleep!.durationS >= 6 * 3600 && d.sleep!.durationS < 7 * 3600).length;
  if (shortNights.length >= 3 && longNights.length >= 3) {
    const a = mean(shortNights.map((d) => d.glucose.inRange))! * 100;
    const b = mean(longNights.map((d) => d.glucose.inRange))! * 100;
    out.push(t("sport.sleep", { a: pct0(a), na: shortNights.length, b: pct0(b), nb: longNights.length, middle }));
  }
  if (out.length) out.push(t("sport.caveat"));
  else out.push(t("sport.tooFew"));
  return out;
}
