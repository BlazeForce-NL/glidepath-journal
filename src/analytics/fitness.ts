import type { Ctx } from "./dashboard.ts";
import { addDays, dateRange, localStartUtc, toLocal } from "./time.ts";
import { loadDays, localQuery } from "./health/athlete.ts";
import { meals } from "./health/records.ts";
import { ageOn, bodySummary } from "../body.ts";
import { listJournal } from "../journal.ts";
import { listWorkouts, sleepNights, wellnessDays, wellnessHours, type SleepNight } from "../wellness.ts";
import type { Provider } from "../wearables/providers.ts";
import type { Profile } from "../settings.ts";

/**
 * Fitness, recovery and daily health over time (tabs Voortgang, Herstel and Dagelijks of Sport & herstel).
 * Descriptive only. The recovery status is Glidepath's own estimate with visible parts: Suunto does not share
 * its number or its weights. Unknown stays unknown; two watch brands are never compared with each other.
 */

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const known = (xs: (number | null | undefined)[]): number[] => xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
const round = (v: number | null, digits = 0): number | null => (v === null ? null : Math.round(v * 10 ** digits) / 10 ** digits);
const clamp = (v: number): number => Math.max(0, Math.min(100, v));

const WEEK = 7;
/** Nights needed in the week before an average says something. */
const MIN_NIGHTS = 4;
/** The nights before that week which make up someone's own normal, and how many of them are needed. */
const BASE_DAYS = 60;
const MIN_BASE = 14;
/** Below this a share of the fitness level is mostly noise. */
const MIN_FITNESS = 5;

export interface HrvState { avg: number; low: number | null; high: number | null; base: number | null; sd: number | null; nights: number }

/** The mean of a week of nights next to the own normal of the 60 nights before it, one brand only. */
export function hrvState(nights: Map<string, Pick<SleepNight, "hrvAvg" | "provider">>, date: string): HrvState | null {
  const week = dateRange(addDays(date, 1 - WEEK), addDays(date, 1)).map((d) => nights.get(d)).filter((x) => x && x.hrvAvg !== null);
  const brand = week.at(-1)?.provider;
  const values = known(week.filter((x) => x!.provider === brand).map((x) => x!.hrvAvg));
  if (values.length < MIN_NIGHTS) return null;
  const before = known(dateRange(addDays(date, 1 - WEEK - BASE_DAYS), addDays(date, 1 - WEEK))
    .map((d) => nights.get(d)).filter((x) => x?.provider === brand).map((x) => x!.hrvAvg));
  const out: HrvState = { avg: mean(values), low: null, high: null, base: null, sd: null, nights: values.length };
  if (before.length < MIN_BASE) return out;
  const base = mean(before), sd = Math.max(1, Math.sqrt(before.reduce((a, v) => a + (v - base) ** 2, 0) / (before.length - 1)));
  return { ...out, base, sd, low: base - 0.75 * sd, high: base + 0.75 * sd };
}

export interface StatusParts { hrv: number | null; sleep: number | null; form: number | null }

/**
 * Each part is 0-100 with 75 as "as usual": HRV on the own normal, seven hours of sleep, and a load that matches
 * the fitness level. The status is their plain mean and needs at least two of the three.
 */
export function recoveryStatus(hrv: HrvState | null, sleepH: number | null, formPct: number | null): { value: number | null; parts: StatusParts } {
  const parts: StatusParts = {
    hrv: hrv?.base != null ? round(clamp(75 + (50 * (hrv.avg - hrv.base)) / hrv.sd!)) : null,
    sleep: sleepH === null ? null : round(clamp(75 + 25 * (sleepH - 7))),
    form: formPct === null ? null : round(clamp(75 + (5 / 3) * formPct)),
  };
  const got = known(Object.values(parts));
  return { value: got.length >= 2 ? round(mean(got)) : null, parts };
}

/** Energy the body uses at rest per day: from a smart scale, else Mifflin-St Jeor from the profile and weight. */
export function restEnergy(ctx: Ctx, until: string): { kcal: number; source: "scale" | "formula" } | null {
  const profile: Profile = ctx.settings.profile;
  const { measurements } = bodySummary(ctx.db, ctx.tz, 0, localStartUtc(until, ctx.tz), profile, addDays(until, -1));
  const scale = measurements.find((m) => m.values.bmrKcal !== undefined && !m.derived.includes("bmrKcal"));
  if (scale) return { kcal: scale.values.bmrKcal!, source: "scale" };
  const kg = measurements[0]?.values.weightKg;
  if (!kg || !profile.heightCm || !profile.birthDate || !profile.sex) return null;
  const age = ageOn(profile.birthDate, addDays(until, -1));
  return { kcal: Math.round(10 * kg + 6.25 * profile.heightCm - 5 * age + (profile.sex === "male" ? 5 : -161)), source: "formula" };
}

export interface FitnessDay {
  date: string;
  /** The day is not over yet. */
  partial: boolean;
  load: number | null;
  fitness: number | null;
  fatigue: number | null;
  /** Fitness compared with a week earlier. */
  change7: number | null;
  form: number | null;
  formPct: number | null;
  minutes: number | null;
  hrv: number | null;
  hrv7: number | null;
  hrvLow: number | null;
  hrvHigh: number | null;
  sleepH: number | null;
  sleep7: number | null;
  status: number | null;
  parts: StatusParts;
  /** 1-5 on the watch after a training, and 1-5 in the diary. */
  feelTraining: number | null;
  feelDay: number | null;
  hrMin: number | null;
  hrAvg: number | null;
  hrMax: number | null;
  steps: number | null;
  /** Moving and training, without rest metabolism. Null when the watch only gives a total. */
  kcalActive: number | null;
  kcalRest: number | null;
  kcalTotal: number | null;
  /** Logged meals only. */
  eaten: number | null;
  meals: number;
  /** Meals without (all) energy values. The day was at least this much. */
  eatenPartial: boolean;
}

export function buildFitness(ctx: Ctx, from: string, to: string, now = Date.now()) {
  const { db, tz } = ctx, today = toLocal(now, tz).date;
  const end = to > addDays(today, 1) ? addDays(today, 1) : to;
  const dates = from < end ? dateRange(from, end) : [];
  // A week extra: the change in fitness over the first week of the period needs the week before it.
  const q = localQuery(ctx, addDays(from, -WEEK), end > from ? end : addDays(from, 1), now);
  const loads = loadDays(q), loadOf = new Map(loads.map((x) => [x.date, x]));
  const lead = addDays(from, -(BASE_DAYS + WEEK));
  const nights = sleepNights(db, lead, end), well = wellnessDays(db, from, end);
  const a = localStartUtc(from, tz), b = localStartUtc(end, tz);
  const workouts = listWorkouts(db, a, b, ctx.settings.language).map((w) => ({ ...w, date: toLocal(w.startUtc, tz).date }));
  const diary = dates.length ? listJournal(db, tz, a, b, { kinds: ["wellbeing"] }) : [];
  const rest = restEnergy(ctx, end);
  const eaten = new Map<string, { kcal: number; meals: number; known: number; partial: boolean }>();
  if (dates.length) for (const m of meals({ ...localQuery(ctx, from, end, now), allow: ["nutrition:read"] })) {
    const date = toLocal(Date.parse(m.at), tz).date, day = eaten.get(date) ?? { kcal: 0, meals: 0, known: 0, partial: false };
    day.meals++;
    if (m.kcal.value !== null) { day.kcal += m.kcal.value; day.known++; }
    if (m.kcal.value === null || m.kcal.partial) day.partial = true;
    eaten.set(date, day);
  }
  const active = new Map((db.prepare("SELECT date, provider, value FROM wearable_metric WHERE metric='active_kcal' AND date>=? AND date<?")
    .all(from, end) as { date: string; provider: Provider; value: number | null }[]).map((r) => [r.date + r.provider, r.value]));
  const passed = (now - localStartUtc(today, tz)) / (localStartUtc(addDays(today, 1), tz) - localStartUtc(today, tz));
  const days: FitnessDay[] = dates.map((date) => {
    const l = loadOf.get(date), lastWeek = loadOf.get(addDays(date, -WEEK))?.ctl42 ?? null, before = loadOf.get(addDays(date, -1))?.ctl42 ?? null;
    const form = l?.tsbPriorDay ?? null, formPct = form !== null && before !== null && before >= MIN_FITNESS ? (form / before) * 100 : null;
    const night = nights.get(date), hrv = hrvState(nights, date);
    const slept = dateRange(addDays(date, 1 - WEEK), addDays(date, 1)).map((d) => nights.get(d)).filter((x): x is SleepNight => !!x && x.periods > 0);
    const sleep7 = slept.length >= MIN_NIGHTS ? mean(slept.map((x) => x.durationS)) / 3600 : null;
    const status = recoveryStatus(hrv, sleep7, formPct);
    const w = well.get(date), food = eaten.get(date), partial = date === today;
    const share = rest ? rest.kcal * (partial ? passed : 1) : null;
    // Garmin's day value already holds the rest metabolism; Suunto's does not.
    const whole = w?.provider === "garmin";
    const moved = !w ? null : whole ? active.get(date + "garmin") ?? null : w.energyKcal;
    const total = !w || w.energyKcal === null ? null : whole ? w.energyKcal : share === null ? null : w.energyKcal + share;
    const felt = known(workouts.filter((x) => x.date === date).map((x) => x.feeling));
    const mood = known(diary.filter((x) => x.date === date).map((x) => x.data.score as number));
    return {
      date, partial,
      load: round(l?.zoneLoad ?? null, 1), fitness: round(l?.ctl42 ?? null, 1), fatigue: round(l?.atl7 ?? null, 1),
      change7: l?.ctl42 != null && lastWeek !== null ? round(l.ctl42 - lastWeek, 1) : null,
      form: round(form, 1), formPct: round(formPct), minutes: round(l?.minutes ?? null),
      hrv: night?.hrvAvg ?? null, hrv7: round(hrv?.avg ?? null, 1), hrvLow: round(hrv?.low ?? null, 1), hrvHigh: round(hrv?.high ?? null, 1),
      sleepH: night?.periods ? round(night.durationS / 3600, 2) : null, sleep7: round(sleep7, 2),
      status: status.value, parts: status.parts,
      feelTraining: felt.length ? round(mean(felt), 1) : null, feelDay: mood.length ? round(mean(mood), 1) : null,
      hrMin: w?.hrMin ?? null, hrAvg: w?.hrAvg ?? null, hrMax: w?.hrMax ?? null, steps: w?.steps ?? null,
      kcalActive: round(moved), kcalTotal: round(total),
      kcalRest: total === null ? null : whole ? (moved === null ? null : round(total - moved)) : round(share),
      eaten: food?.known ? round(food.kcal) : null, meals: food?.meals ?? 0, eatenPartial: food?.partial ?? false,
    };
  });
  const latest = days.findLast((d) => d.fitness !== null) ?? null;
  const estimates = workouts.filter((w) => w.vo2max !== null), brand = estimates[0]?.provider;
  // The averages start at zero, so the level is still filling up in the first months of data.
  const filled = latest ? loadOf.get(latest.date)!.buildUpDays : null;
  return {
    from, to, today, days,
    build: { date: latest?.date ?? null, days: filled, building: filled !== null && filled < 126 },
    vo2max: estimates.filter((w) => w.provider === brand).map((w) => ({ date: w.date, value: w.vo2max!, provider: w.provider })).reverse(),
    rest,
    withoutFeeling: workouts.filter((w) => w.feeling === null).slice(0, 5).map((w) => ({ id: w.id, label: w.label, date: w.date })),
    hours: dates.length === 1 ? wellnessHours(db, a, b).map(({ hour, hrAvg, hrMin, hrMax, steps }) => ({ hour, hrAvg, hrMin, hrMax, steps })) : null,
  };
}
export type Fitness = ReturnType<typeof buildFitness>;
