import { type Query, iso } from "./model.ts";
import { compass } from "../compass.ts";
import { careOverview } from "../../care.ts";
import { trialOverview } from "../../trials.ts";

/** The compass, check-ups and experiments as the app shows them. Read only, one source of truth per screen. */
export function healthCompass(q: Query) {
  const c = compass(q, q.now);
  const action = (a: { key: string; domain: string; goal: { metric: string; target: number } | null }) =>
    ({ key: a.key, domain: a.domain, goalMetric: a.goal?.metric ?? null, goalTarget: a.goal?.target ?? null });
  return [{
    calculatedAt:c.calculatedAt, timeZone:c.timeZone, from: c.from, today: c.today, days: c.days, illnessDays: c.illnessDays, pausedByIllness: c.paused, openInjury: c.injured,
    domains: c.domains.map(({ key, metrics, lastDate, ageDays, certainty, freshness }) => ({
      key: String(key), lastDate, ageDays, certainty: String(certainty), freshness:freshness??null,
      metrics: metrics.map(({ key: name, value, previous, n }) => ({ name, value, previous, n })),
    })),
    action: c.action && action(c.action), otherActions: c.others.map(action),
    activeGoals: c.goals.map(({ title, metric, target, until }) => ({ title, metric, target, until })),
    overdueChecks: c.care.overdue, soonChecks: c.care.soon,
  }];
}

export function carePlan(q: Query) {
  const c = careOverview(q.db, q.tz, q.now);
  return [{
    today: c.today,
    labs: c.labs.filter((l) => l.last || l.target).map((l) => ({
      test: String(l.test), unit: String(l.unit), ageDays: l.ageDays,
      agreedTarget: l.target?.value ?? null, targetDate: l.target?.date ?? null, withinAgreedTarget: l.withinTarget,
      results: l.results.slice(-10).map(({ ref, date, value, note, corrected }) => ({ ref, date, value, note, corrected })),
    })),
    checks: c.checks.map(({ item, last, next, note, state }) => ({ item: String(item), last, next, note, state: String(state) })),
    questions: c.questions.map(({ date, text }) => ({ date, text })),
  }];
}

export function experiments(q: Query) {
  // Medians stay hidden until both variants are complete, as in the app: looking early makes chance look like an effect.
  return trialOverview(q, q.now).trials.map((t) => ({
    ref: "trial:" + t.id, kind: String(t.kind), title: t.title, variantA: t.a, variantB: t.b, perVariant: t.perVariant,
    start: t.start, closedAt: iso(t.closedAt), decision: t.decision as string | null, decisionNote: t.decisionNote,
    countedA: t.sides.a.n, countedB: t.sides.b.n, ready: t.ready, verdict: String(t.verdict), runsWithLowReading: t.lows,
    medianRiseA: t.ready ? t.sides.a.rise : null, medianRiseB: t.ready ? t.sides.b.rise : null,
    difference: t.difference?.value ?? null, differenceLow: t.difference?.low ?? null, differenceHigh: t.difference?.high ?? null,
    runs: t.runs.map((r) => ({
      meal: "log:" + r.entryId, at: iso(r.response?.t), variant: String(r.variant), counted: r.counted, reasons: r.reasons,
      rise: t.ready ? (r.response?.rise ?? null) : null,
    })),
  }));
}

export function mealRanking(q: Query) {
  // Complaints after a meal are symptoms, so they follow that permission.
  const symptoms = q.allow.includes("symptoms:read");
  return trialOverview(q, q.now).cards.map(({ recipe, name, members, times, n, rise, min, max, start, aboveMin, peakMin, carbs, carbsMin, carbsMax, certainty, tolerance: t }) => ({
    mealId: recipe, name, countedTogether: members.map((m) => ({ mealId: m.id, name: m.name })), times, usable: n, medianRise: rise, minRise: min, maxRise: max, medianStart: start,
    medianMinutesAboveTarget: aboveMin, medianPeakMin: peakMin, medianCarbs: carbs, lowestCarbs: carbsMin, highestCarbs: carbsMax, certainty,
    rated: t.rated, ratedGood: t.good, ratedOk: t.ok, ratedBad: t.bad, toleranceScore: t.score,
    complaints: symptoms ? t.complaints.map((c) => ({ complaint: String(c.key), times: c.count })) : null,
  }));
}
