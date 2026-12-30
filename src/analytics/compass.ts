import { strengthRows } from "../strength.ts";
import type { Ctx } from "./dashboard.ts";
import { loadRange } from "./dashboard.ts";
import { glucoseStats, sensorWindow } from "./compute.ts";
import { addDays, dateRange, daysBetween, localStartUtc, toLocal } from "./time.ts";
import { mean, median, sliceAt } from "./reactions.ts";
import { localQuery, sessions } from "./health/athlete.ts";
import { occurrences } from "./health/context.ts";
import { sleepNights } from "../wellness.ts";
import { bodySummary } from "../body.ts";
import { readRows } from "../athlete.ts";
import { careOverview } from "../care.ts";

/**
 * The compass: six domains next to each other, each with its own trend, freshness and certainty, and one
 * suggested action for the week. There is no total score: a good night does not cancel out a missed check.
 * Actions are limited to habits and measuring. Anything about treatment belongs to the care team.
 */
export const DOMAINS = ["glucose", "heart", "fitness", "strength", "body", "sleep"] as const;
export type Domain = (typeof DOMAINS)[number];
type Certainty = "good" | "limited" | "few" | "none";
export interface Metric { key: string; value: number | null; previous: number | null; n: number }
export interface DomainView { freshness?:{latestAvailable:string|null;includedThrough:string|null;excluded:{date:string;reason:string}[]}; key: Domain; metrics: Metric[]; lastDate: string | null; ageDays: number | null; certainty: Certainty }
export interface Action {
  key: string;
  domain: Domain | "care";
  /** Values for the sentence in the client's language. */
  params: Record<string, number>;
  /** Ready to save as a coaching goal, or null when the action is a single step. */
  goal: { metric: "habit" | "minutes"; target: number } | null;
}
const PERIOD = 28;
const certainty = (n: number, good: number, limited: number): Certainty => (!n ? "none" : n >= good ? "good" : n >= limited ? "limited" : "few");
const known = (xs: (number | null | undefined)[]) => xs.filter((x): x is number => x != null);

export function compass(ctx: Ctx, now = Date.now()) {
  const { db, tz, settings } = ctx;
  const today = toLocal(now, tz).date, from = addDays(today, -PERIOD), before = addDays(from, -PERIOD);
  const at = (d: string) => localStartUtc(d, tz);
  const q = localQuery(ctx, before, addDays(today, 1), now);

  // Illness changes every number at once. Those days are left out of the trends and pause the action.
  const sick = occurrences(q).filter((f) => f.code === "illness");
  const ill = (d: string) => sick.some((f) => f.start < at(addDays(d, 1)) && (f.end ?? f.start + 1) > at(d));
  const recentIllness = dateRange(addDays(today, -2), addDays(today, 1)).some(ill);
  const split = <T extends { date: string }>(rows: T[]) => {
    const healthy = rows.filter((r) => !ill(r.date));
    return { now: healthy.filter((r) => r.date >= from), old: healthy.filter((r) => r.date < from) };
  };
  const view = (key: Domain, metrics: Metric[], last: string | null | undefined, sure: Certainty): DomainView =>
    ({ key, metrics, lastDate: last ?? null, ageDays: last ? daysBetween(last, today) : null, certainty: sure });
  const metric = (key: string, value: number | null, previous: number | null, n: number): Metric => ({ key, value, previous, n });

  // Glucose: complete, closed days only.
  const readings = loadRange(ctx, before, addDays(today,1)).readings;
  const glucoseDates=new Set<string>(), sleepDates=new Set<string>();
  const glucose = split(dateRange(before, today).flatMap((date) => {
    const a = at(date), b = at(addDays(date, 1)), points = sliceAt(readings, a, b);
    if(points.length)glucoseDates.add(date);
    return points.length && sensorWindow(points, a, b).adequate ? [{ date, values: points.map((p) => p.v) }] : [];
  }));
  const gNow = glucoseStats(glucose.now.flatMap((d) => d.values), settings), gOld = glucoseStats(glucose.old.flatMap((d) => d.values), settings);
  const enough = <T>(rows: unknown[], value: T) => (rows.length >= 5 ? value : null);
  const g = glucose.now.length;

  // Heart and vessels: averages over the period, never a single blood pressure reading.
  const body = bodySummary(db, tz, at(before), now + 1, settings.profile, today);
  const bp = split(body.bloodPressure.readings);
  const pressure = (rows: { systolic: number; diastolic: number }[], k: "systolic" | "diastolic") => mean(rows.map((r) => r[k]));
  const care = careOverview(db, tz, now);
  const ldl = care.labs.find((l) => l.test === "ldl")!;

  // Fitness: weekly averages. Zone shares only from sessions with enough heart rate data.
  const counted = sessions(q).filter((s) => s.sport !== "exclude"), training = split(counted);
  const weeks = PERIOD / 7;
  const isStrength = (s: { sport: string }) => s.sport === "strength" || s.sport === "crossfit";
  const minutes = (rows: typeof training.now) => rows.reduce((a, s) => a + s.durationMin, 0) / weeks;
  const hard = (rows: typeof training.now) => {
    const zones = rows.filter((s) => s.lowMin != null);
    const total = zones.reduce((a, s) => a + s.lowMin! + s.middleMin! + s.highMin!, 0);
    return zones.length >= 3 && total ? zones.reduce((a, s) => a + s.highMin!, 0) / total : null;
  };
  const firstTraining = training.old.length > 0;
  const lastTraining = [...training.old, ...training.now].map((s) => s.date).sort().at(-1);

  const allSets = strengthRows(db, tz, before, addDays(today, 1)).map((r) => ({ date: r.date, sets: r.values.sets ?? 0 })), sets = split(allSets);
  const strengthDays = (a: { date: string }[], b: typeof training.now) => new Set([...a.map((r) => r.date), ...b.filter(isStrength).map((s) => s.date)]);
  const sNow = strengthDays(sets.now, training.now), sOld = strengthDays(sets.old, training.old);

  const weights = split(body.measurements.map((m) => ({ date: m.date, kg: m.values.weightKg!, waist: m.values.waistCm ?? null })));
  const waists = [...weights.now, ...weights.old].flatMap((w) => (w.waist != null ? [{ date: w.date, cm: w.waist }] : []))
    .concat(readRows(db, "body", before, addDays(today, 1)).flatMap((r) => (r.values.waistCm != null ? [{ date: r.date, cm: r.values.waistCm }] : [])))
    .sort((x, y) => (x.date < y.date ? 1 : -1));
  const recentKg = weights.now.filter((w) => w.date > addDays(today, -7)), startKg = weights.now.filter((w) => w.date <= addDays(from, 7));

  const sleeps=[...sleepNights(db,before,addDays(today,1)).values()].filter(n=>n.periods>0);
  for(const n of sleeps)sleepDates.add(n.wakeDate);
  const nights = split(sleeps
    .map((n) => ({ date: n.wakeDate, hours: n.durationS / 3600, start: (n.startUtc - at(n.wakeDate)) / 60_000 })));
  // Spread of bedtime in minutes: median distance to the usual bedtime.
  const spread = (rows: typeof nights.now) => {
    const usual = median(rows.map((r) => r.start));
    return rows.length >= 5 && usual != null ? median(rows.map((r) => Math.abs(r.start - usual))) : null;
  };
  const hoursNow = enough(nights.now, median(nights.now.map((n) => n.hours)));

  const domains: DomainView[] = [
    view("glucose", [
      metric("tir", enough(glucose.now, gNow?.inRange ?? null), enough(glucose.old, gOld?.inRange ?? null), g),
      metric("mean", enough(glucose.now, gNow?.mean ?? null), enough(glucose.old, gOld?.mean ?? null), g),
      metric("low", enough(glucose.now, gNow ? gNow.low + gNow.veryLow : null), enough(glucose.old, gOld ? gOld.low + gOld.veryLow : null), g),
    ], [...glucose.old, ...glucose.now].at(-1)?.date, certainty(g, 14, 5)),
    view("heart", [
      metric("systolic", pressure(bp.now, "systolic"), pressure(bp.old, "systolic"), bp.now.length),
      metric("diastolic", pressure(bp.now, "diastolic"), pressure(bp.old, "diastolic"), bp.now.length),
      metric("ldl", ldl.last?.value ?? null, ldl.previous?.value ?? null, ldl.results.length),
    ], [body.bloodPressure.readings[0]?.date, ldl.last?.date].filter((d): d is string => !!d).sort().at(-1), bp.now.length ? certainty(bp.now.length, 6, 3) : ldl.last ? "few" : "none"),
    view("fitness", [
      metric("minutes", training.now.length ? minutes(training.now) : null, firstTraining ? minutes(training.old) : null, training.now.length),
      metric("hard", hard(training.now), hard(training.old), training.now.filter((s) => s.lowMin != null).length),
    ], lastTraining, certainty(training.now.length, 8, 3)),
    view("strength", [
      metric("days", sNow.size || sOld.size ? sNow.size / weeks : null, sOld.size ? sOld.size / weeks : null, sNow.size),
      metric("sets", sets.now.length ? sets.now.reduce((a, r) => a + r.sets, 0) / weeks : null, sets.old.length ? sets.old.reduce((a, r) => a + r.sets, 0) / weeks : null, sets.now.length),
    ], [...sNow, ...sOld].sort().at(-1), certainty(sNow.size, 6, 2)),
    view("body", [
      metric("weight", median(recentKg.map((w) => w.kg)) ?? weights.now[0]?.kg ?? null, median(startKg.map((w) => w.kg)), weights.now.length),
      metric("waist", waists[0]?.cm ?? null, waists[1]?.cm ?? null, waists.length),
    ], [body.latest?.date, waists[0]?.date].filter((d): d is string => !!d).sort().at(-1), certainty(weights.now.length, 8, 3)),
    view("sleep", [
      metric("hours", hoursNow, enough(nights.old, median(nights.old.map((n) => n.hours))), nights.now.length),
      metric("bedtime", spread(nights.now), spread(nights.old), nights.now.length),
    ], [...nights.old, ...nights.now].map((n) => n.date).sort().at(-1), certainty(nights.now.length, 14, 5)),
  ];

  const injured = readRows(db, "injury").some((i) => !i.values.resolved);
  const overdue = care.checks.filter((c) => c.state === "overdue").length;
  const perWeek = sNow.size / weeks, load = known([domains[2]!.metrics[0]!.value])[0] ?? 0, share = hard(training.now), wobble = spread(nights.now);
  const trial = db.prepare("SELECT id FROM trial WHERE closed_at IS NULL").get() !== undefined;
  const options: (Action | false)[] = [
    overdue > 0 && { key: "checkup", domain: "care", params: { count: overdue }, goal: null },
    !bp.now.length && { key: "bloodPressure", domain: "heart", params: { days: PERIOD }, goal: { metric: "habit", target: 3 } },
    hoursNow != null && hoursNow < 7 && { key: "sleep", domain: "sleep", params: { hours: hoursNow, nights: nights.now.length }, goal: { metric: "habit", target: 4 } },
    !injured && perWeek < 1.75 && { key: "strength", domain: "strength", params: { days: perWeek }, goal: { metric: "habit", target: perWeek < 0.75 ? 1 : 2 } },
    !injured && load > 0 && load < 150 && { key: "minutes", domain: "fitness", params: { minutes: load }, goal: { metric: "minutes", target: Math.min(150, Math.ceil((load * 1.15) / 10) * 10) } },
    share != null && share > 0.3 && { key: "easy", domain: "fitness", params: { share }, goal: { metric: "habit", target: 2 } },
    wobble != null && wobble > 45 && { key: "bedtime", domain: "sleep", params: { minutes: wobble }, goal: { metric: "habit", target: 5 } },
    !trial && g >= 5 && { key: "trial", domain: "glucose", params: {}, goal: null },
    !waists.length && { key: "waist", domain: "body", params: {}, goal: null },
  ];
  // Do not mistake the trend cutoff for a sync failure. A source may be
  // newer than the latest eligible day. Do not change trend membership.
  if(readings.some(p=>p.t>=at(today)&&p.t<=now))glucoseDates.add(today);
  for(const domain of domains){
    if(domain.key!=="glucose"&&domain.key!=="sleep")continue;
    const dates=domain.key==="glucose"?glucoseDates:sleepDates;
    const latestAvailable=[...dates].sort().at(-1)??null;
    const excluded=latestAvailable?dateRange(domain.lastDate?addDays(domain.lastDate,1):before,addDays(latestAvailable,1))
      .map(date=>({date,reason:!dates.has(date)?"missing":domain.key==="glucose"&&date===today?"open_day":
        ill(date)?"illness":"coverage"})):[];
    domain.freshness={latestAvailable,includedThrough:domain.lastDate,excluded};
  }
  // The other domains have no value for most days, so only days with a value that was left out are listed.
  const sparse: Partial<Record<Domain, { dates: string[]; always?: string[] }>> = {
    heart: { dates: body.bloodPressure.readings.map((r) => r.date), always: ldl.last ? [ldl.last.date] : [] },
    fitness: { dates: counted.map((s) => s.date) },
    strength: { dates: [...allSets.map((r) => r.date), ...counted.filter(isStrength).map((s) => s.date)] },
    body: { dates: body.measurements.map((m) => m.date), always: waists.map((w) => w.date) },
  };
  for (const domain of domains) {
    const d = sparse[domain.key];
    if (!d) continue;
    const used = [...d.dates.filter((x) => !ill(x)), ...(d.always ?? [])].sort().at(-1) ?? null;
    const latestAvailable = [...d.dates, ...(d.always ?? [])].sort().at(-1) ?? null;
    const excluded = [...new Set(d.dates)].filter((x) => ill(x) && (used === null || x > used)).sort().map((date) => ({ date, reason: "illness" }));
    domain.freshness = { latestAvailable, includedThrough: used, excluded };
  }
  const found = options.filter((x): x is Action => !!x);
  const active = db.prepare("SELECT id,title,metric,target,until FROM coach_goal WHERE archived=0 AND start<=? AND until>=? ORDER BY priority,id").all(today, today) as
    { id: number; title: string; metric: string; target: number; until: string }[];
  return {
    today, from, calculatedAt:new Date(now).toISOString(), timeZone:tz, days: PERIOD, domains, paused: recentIllness, injured,
    action: recentIllness ? null : (found[0] ?? { key: "keep", domain: "care", params: {}, goal: null } satisfies Action),
    others: recentIllness ? [] : found.slice(1, 4), goals: active, illnessDays: dateRange(from, addDays(today, 1)).filter(ill).length,
    care: { overdue, soon: care.checks.filter((c) => c.state === "soon").length },
  };
}
