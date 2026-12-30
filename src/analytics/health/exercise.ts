import { type Query, group, numbers, sub, delta } from "./model.ts";
import { readRows } from "../../athlete.ts";
import { addDays, localStartUtc, toLocal } from "../time.ts";
import { median, sliceAt, evidence, MIN, HOUR } from "../reactions.ts";
import { type Score, modelVersion, horizons, summarize, passes, criteria } from "../forecast.ts";
import { sleepNights } from "../../wellness.ts";
import { recovery, insulin, meals, journal, moments } from "./records.ts";
import { detail, quarters } from "./series.ts";
import { sessions, localQuery } from "./athlete.ts";
import type { Db } from "../../db.ts";
import { getSettings } from "../../settings.ts";
import { exerciseReactions } from "./responses.ts";
import { workoutId } from "../../wearables/providers.ts";

function observed(q: Query) {
  const expanded = sub(q, q.a - 24 * HOUR, q.b + 24 * HOUR);
  const all = sessions(expanded),
    ws = all.filter((w) => w.date >= q.from && w.date < q.to);
  const days = readRows(q.db, "readiness", expanded.from, expanded.to);
  const otherActivity = new Set(
    moments(expanded)
      .filter((m) => m.kind === "exercise" || m.exerciseMin != null)
      .map((m) => toLocal(m.t, q.tz).date),
  );
  const rest = days
    .filter(
      (d) =>
        d.values.dayType === "rest" &&
        !otherActivity.has(d.date) &&
        !all.some((w) => w.date === d.date || toLocal(Date.parse(w.end!), q.tz).date === d.date),
    )
    .map((d) => d.date);
  const events = journal(expanded);
  const sick = (date: string) =>
    events.some(
      (e) =>
        e.condition === "illness" &&
        e.localDate <= date &&
        (e.until ?? (e.ongoing ? toLocal(q.now, q.tz).date : e.localDate)) >= date,
    )
      ? "yes"
      : events.some((e) => e.localDate === date && e.tags?.includes("no_illness"))
        ? "no"
        : null;
  const food = meals(expanded);
  return { expanded, all, ws, days, rest, sick, food };
}
const distribution = (xs: number[]) => ({
  n: xs.length,
  median: median(xs),
  minimum: xs.length ? Math.min(...xs) : null,
  maximum: xs.length ? Math.max(...xs) : null,
});
export function minuteCoverage(rows: { t: number }[], start: number, end: number) {
  const buckets = new Set<number>();
  let gap = 0,
    previous = start;
  for (const r of rows) {
    if (r.t < start || r.t >= end) continue;
    buckets.add(Math.floor((r.t - start) / MIN));
    gap = Math.max(gap, r.t - previous);
    previous = r.t;
  }
  const maxGapMin = Math.max(gap, end - previous) / MIN;
  const fraction = buckets.size / Math.max(1, Math.ceil((end - start) / MIN));
  return { fraction, maxGapMin, adequate: buckets.size >= 3 && fraction >= 0.8 && maxGapMin <= 3 };
}
export const matchTolerance = {
  startGlucose: 1,
  mealAgoMin: 30,
  sleepMin: 60,
  stress: 2,
  insulinAgoMin: 60,
  carbsBeforeG: 10,
  carbsDuringG: 10,
  balance: 10,
  priorSessions: 0,
};
function select(q: Query) {
  const { expanded, all, ws, days, rest, sick, food } = observed(q);
  const doses = insulin(expanded).filter((e) => e.confirmed);
  const recover = recovery(expanded),
    nights = sleepNights(q.db, expanded.from, expanded.to);
  const responses = exerciseReactions(q),
    answers = readRows(q.db, "feedback", q.from, q.to);
  const plans = readRows(q.db, "plan");
  // Independent sensor series for short rates. The dashboard comparison stays on quarters.
  const qs = quarters(sub(q, q.a, q.b + 36 * HOUR)),
    readings = detail(sub(q, q.a - HOUR, Math.max(q.b, ...ws.map((s) => Date.parse(s.end!) + 1))));
  function night(date: string) {
    const start = localStartUtc(addDays(date, 1), q.tz),
      end = localStartUtc(addDays(date, 1), q.tz, 360);
    const e = evidence(qs, start, end);
    return e.adequate && end <= q.now ? (e.low?.v ?? null) : null;
  }
  const restLow = distribution(numbers(rest.filter((d) => d >= q.from && d < q.to).map(night)));
  return ws.map((w) => {
    const r = responses.find((r) => r.ref === w.ref)!;
    const start = Date.parse(w.at),
      end = Date.parse(w.end!);
    const before = sliceAt(readings, start - 20 * MIN, start + 1);
    const last = before.at(-1),
      first = before.find((p) => last && p.t <= last.t - 5 * MIN);
    const slope = first && last && start - last.t <= 10 * MIN ? ((last.v - first.v) * MIN) / (last.t - first.t) : null;
    const trend = slope == null ? null : slope < -0.05 ? "falling" : slope > 0.05 ? "rising" : "stable";
    const within = sliceAt(readings, start, end);
    const minute = minuteCoverage(within, start, end);
    const priorGlucose = last && start - last.t <= 15 * MIN ? last.v : null;
    const detailed = minute.adequate && priorGlucose != null && start - last!.t <= 3 * MIN;
    const duringQuality = detailed ? "sufficient" : r.duringQuality;
    const sourceResolution = detailed ? "detail" : "quarter";
    const endValue = detailed ? within.at(-1)!.v : r.glucose.end;
    const change = detailed ? delta(priorGlucose, endValue) : r.change;
    const declines = within
      .slice(1)
      .flatMap((b, i) => {
        const a = within[i]!,
          dt = (b.t - a.t) / MIN;
        return dt >= 0.5 && dt <= 5 && b.v < a.v
          ? [{ rate: (b.v - a.v) / dt, minutes: dt, at: new Date(b.t).toISOString() }]
          : [];
      })
      .sort((a, b) => a.rate - b.rate);
    const delayed = evidence(qs, end, end + 24 * HOUR),
      complete = delayed.adequate && end + 24 * HOUR <= q.now;
    const hx = days.find((d) => d.date === w.date)?.values;
    const a = answers.find((e) => e.activityId === workoutId(w.ref));
    const plan = plans.find((p) => p.id === a?.planId);
    const pre = food.filter((f) => Date.parse(f.at) >= start - 6 * HOUR && Date.parse(f.at) < start);
    const near = pre.filter((f) => Date.parse(f.at) >= start - 2 * HOUR);
    const during = food.filter((f) => Date.parse(f.at) >= start && Date.parse(f.at) < end);
    const carbs = (xs: typeof food) =>
      xs.length && xs.every((x) => x.carbsG != null) ? xs.reduce((s, f) => s + f.carbsG!, 0) : null;
    const logged = near.some(
      (f) => f.sportPhase === "before" || f.nutritionPurpose === "sport" || f.nutritionPurpose === "prevention",
    );
    const conflict = logged && a?.values.snack === "no";
    const snack = conflict ? null : (a?.values.snack ?? (logged ? "yes" : null));
    const dosesBefore = doses.filter((d) => Date.parse(d.at) >= start - 24 * HOUR && Date.parse(d.at) < start);
    const ago = (xs: { at: string }[]) => (xs.length ? Math.round((start - Date.parse(xs.at(-1)!.at)) / MIN) : null);
    const risk = all.filter((o) => o.ref !== w.ref && Date.parse(o.at) >= end && Date.parse(o.at) < end + 24 * HOUR);
    const prior = all.filter((o) => Date.parse(o.at) >= start - 24 * HOUR && Date.parse(o.at) < start);
    const hour = toLocal(start, q.tz).minute / 60;
    const eligible =
      !["exclude", "review"].includes(w.sport) &&
      duringQuality === "sufficient" &&
      change != null &&
      priorGlucose != null &&
      !r.otherSessions.length &&
      end <= q.now;
    const overnightLow = night(toLocal(end, q.tz).date);
    const describe = (xs: typeof food) =>
      xs.slice(-6).map((f) => ({
        at: f.at,
        ref: f.ref,
        phase: f.sportPhase,
        purpose: f.nutritionPurpose,
        carbsG: f.carbsG,
        confidence: f.confidence,
      }));
    const context = {
      sport: w.sport,
      durationMin: w.durationMin,
      intensity: w.intensity,
      startGlucose: priorGlucose,
      trend,
      part: hour < 6 ? "night" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening",
      mealAgoMin: ago(pre),
      snack,
      sleepMin:
        (nights.get(w.date)?.endUtc ?? Infinity) <= start
          ? (recover.find((d) => d.date === w.date)?.sleepMin ?? null)
          : null,
      stress: hx?.stress ?? null,
      insulinAgoMin: ago(dosesBefore),
      priorSessions: prior.length,
      illness: sick(w.date),
      carbsBeforeG: carbs(near),
      carbsDuringG: carbs(during),
      balance: recover.find((d) => d.date === addDays(w.date, -1))?.balance ?? null,
    };
    const tolerance: Partial<Record<keyof typeof context, number>> = {
      durationMin: Math.max(5, (q.match?.durationMin ?? 0) * 0.25),
      ...matchTolerance,
    };
    const rejected = Object.entries(q.match ?? {})
      .filter(([key, v]) => {
        const k = key as keyof typeof context,
          x = context[k];
        return typeof x === "number" && typeof v === "number" ? Math.abs(x - v) > (tolerance[k] ?? 0) : v !== x;
      })
      .map(([key]) => key);
    return {
      ref: w.ref,
      at: w.at,
      end: w.end,
      date: w.date,
      original: w.sourceSport,
      classificationReview: w.needsReview,
      manuallyClassified: w.manual,
      ...context,
      eligible,
      exclusions: [
        ...(w.sport === "review" ? ["verify_sport"] : w.sport === "exclude" ? ["manually_excluded"] : []),
        ...(duringQuality !== "sufficient" ? ["insufficient_during"] : []),
        ...(change == null || priorGlucose == null ? ["missing_endpoint"] : []),
        ...(r.otherSessions.length ? ["nearby_session"] : []),
        ...(end > q.now ? ["ongoing"] : []),
      ],
      matched: !rejected.length,
      rejected,
      change,
      lowestDuring: detailed ? Math.min(...within.map((p) => p.v)) : (r.minDuring?.mmolL ?? null),
      endGlucose: endValue,
      sourceResolution,
      preStartAt: priorGlucose != null ? new Date(last!.t).toISOString() : null,
      changeBaseline: detailed ? priorGlucose : r.glucose.start,
      quarterN: r.duringN,
      quarterCoverage: r.duringCoverage,
      quarterQuality: r.duringQuality,
      minuteCoverage: minute,
      fastestDrop: declines[0] ?? null,
      detailN: within.length,
      declineMethod: "Observed adjacent measurements 0.5–5 min apart. No interpolation.",
      duringQuality,
      duringN: detailed ? within.length : r.duringN,
      duringCoverage: detailed ? minute.fraction : r.duringCoverage,
      overallQuality: r.overallQuality,
      lower4h: r.after4hLow?.mmolL ?? null,
      complete4h: r.recoveryComplete,
      low24h: complete ? (delayed.low?.v ?? null) : null,
      deltaToLow24h: complete ? delta(endValue, delayed.low?.v ?? null) : null,
      coverage24h: delayed.fraction,
      complete24h: complete,
      subsequentSessions: risk.map((x) => x.ref),
      followingNightLow: overnightLow,
      explicitRestNightLows: restLow,
      nightVsRest: restLow.n >= 3 ? delta(restLow.median, overnightLow) : null,
      priorSessionRefs: prior.map((x) => x.ref),
      otherSessions: r.otherSessions,
      foodBefore: describe(near),
      foodDuring: describe(during),
      foodConflict: conflict,
      insulinBefore: dosesBefore.slice(-4).map((d) => ({ ref: d.ref, at: d.at, type: d.name })),
      preSlope: slope,
      expectedDelta: plan?.values.expectedDelta ?? null,
      reportedAgreement: a?.values.reaction ?? null,
      observedMinusExpected: eligible ? delta(plan?.values.expectedDelta ?? null, change) : null,
    };
  });
}
type Sample = ReturnType<typeof select>[number];
export function exerciseProfile(q: Query) {
  const all = select(q);
  const filtered = all.filter((w) => w.matched);
  return group(filtered, (w) => w.sport).flatMap(([sport, rows]) => {
    const valid = rows.filter((w) => w.eligible),
      sample = distribution(numbers(valid.map((w) => w.change)));
    const snack = (v: string) => distribution(numbers(valid.filter((w) => w.snack === v).map((w) => w.change)));
    const yes = snack("yes"),
      no = snack("no");
    const delayed = valid.filter((w) => w.complete24h && !w.subsequentSessions.length);
    const byIntensity = group(valid, (w) => w.intensity ?? "unknown").map(([intensity, g]) => ({
      intensity,
      delta: distribution(numbers(g.map((w) => w.change))),
    }));
    return rows.map((session) => ({
      sport,
      session,
      selectedCriteria: Object.keys(q.match ?? {}),
      periodSessions: all.length,
      matched: rows.length,
      excluded: rows.length - valid.length,
      deltaMmolL: sample,
      byIntensity,
      withSnack: yes,
      withoutSnack: no,
      unknownSnack: valid.length - yes.n - no.n,
      medianDifference: yes.n >= 3 && no.n >= 3 ? delta(no.median, yes.median) : null,
      delayedToLow24h: distribution(numbers(delayed.map((w) => w.deltaToLow24h))),
      confidence: valid.length < 3 ? "insufficient" : valid.length < 10 ? "limited" : "descriptive",
      limitations:
        "Only confirmed categories with adequate minute or quarter coverage, endpoints and no other activity within 4h contribute. Food, insulin, illness, intensity and later training can confound results. Absence of intake is unknown unless indicated. No causality or forecast.",
    }));
  });
}
type Observation = Pick<
  Sample,
  "eligible" | "sport" | "at" | "date" | "end" | "startGlucose" | "durationMin" | "change" | "trend"
>;
type Request = Pick<Observation, "sport" | "at" | "date" | "startGlucose" | "durationMin" | "trend">;
function analogues(history: Observation[], w: Request) {
  if (w.startGlucose == null || w.trend == null) return null;
  const previous = history.filter(
    (p) =>
      p.eligible &&
      p.change != null &&
      p.startGlucose != null &&
      p.sport === w.sport &&
      p.date < w.date &&
      p.end &&
      p.end <= w.at &&
      Math.abs(p.durationMin - w.durationMin) <= Math.max(5, w.durationMin * 0.25) &&
      Math.abs(p.startGlucose - w.startGlucose!) <= 1.5 &&
      p.trend === w.trend,
  );
  const independent = [...new Map(previous.map((p) => [p.date, p])).values()];
  if (independent.length < 8) return null;
  const changes = numbers(independent.map((p) => p.change)),
    center = median(changes)!;
  const errors = changes.map((d) => Math.abs(center - d)).sort((a, b) => a - b);
  return { n: changes.length, estimate: w.startGlucose + center, radius: errors[Math.ceil(0.9 * errors.length) - 1]! };
}
// Freeze once, independently of any realised workout. Never expose an unscored estimate via the app or MCP.
export function freezeExerciseTrial(db: Db, tz: string, now: number) {
  if (db.prepare("SELECT value_json FROM app_setting WHERE key='forecast'").get()?.value_json !== "true") return;
  const date = toLocal(now, tz).date;
  const plans = db
    .prepare(
      "SELECT id,updated_at revision,data_json payload FROM coach_record WHERE kind='plan' AND date=? AND trial_json IS NULL AND json_extract(data_json,'$.study')='yes'",
    )
    .all(date) as { id: number; revision: number; payload: string }[];
  for (const row of plans) {
    const p = JSON.parse(row.payload) as { time: string; sport: string; minutes: number };
    if (!p.time) continue;
    const minute = Number(p.time.slice(0, 2)) * 60 + Number(p.time.slice(3)),
      start = localStartUtc(date, tz, minute);
    if (start < now || start - now > 5 * MIN || toLocal(start, tz).minute !== minute || row.revision > now) continue;
    const readings = db
      .prepare(
        "SELECT measured_at_utc t,min(value_mmol_l) v FROM glucose_reading WHERE series='llu' AND measured_at_utc BETWEEN ? AND ? GROUP BY measured_at_utc HAVING min(value_mmol_l)=max(value_mmol_l) ORDER BY t",
      )
      .all(now - 20 * MIN, now) as { t: number; v: number }[];
    const last = readings.at(-1),
      first = readings.find((r) => last && r.t <= last.t - 5 * MIN);
    if (!last || !first || now - last.t > 3 * MIN || !minuteCoverage(readings, first.t, last.t + 1).adequate) continue;
    const slope = ((last.v - first.v) * MIN) / (last.t - first.t);
    const q = localQuery({ db, tz, settings: getSettings(db) }, addDays(date, -180), date, now);
    const prior = select(q)
      .filter((s) => s.end && Date.parse(s.end) + 4 * HOUR < now)
      .map((s) => ({ ...s, change: delta(s.startGlucose, s.endGlucose) }));
    const predicted = analogues(prior, {
      sport: p.sport,
      at: new Date(now).toISOString(),
      date,
      durationMin: p.minutes,
      startGlucose: last.v,
      trend: slope < -0.05 ? "falling" : slope > 0.05 ? "rising" : "stable",
    });
    // Even insufficient history is recorded once to avoid retrying an expensive comparison every minute.
    const trial = {
      version: 1,
      issued: now,
      planned: start,
      sport: p.sport,
      minutes: p.minutes,
      value: last.v,
      predicted,
    };
    db.prepare("UPDATE coach_record SET trial_json=? WHERE id=? AND updated_at=? AND trial_json IS NULL").run(
      JSON.stringify(trial),
      row.id,
      row.revision,
    );
  }
}
export function prospective(
  q: Query,
  data: Pick<Sample, "ref" | "date" | "sport" | "at" | "durationMin" | "eligible" | "endGlucose">[],
  sport: string,
) {
  const frozen = q.db
    .prepare(
      "SELECT p.trial_json trial,f.activity_id workout FROM coach_record p LEFT JOIN coach_record f ON f.plan_id=p.id AND f.kind='feedback' WHERE p.kind='plan' AND p.trial_json IS NOT NULL AND p.date>=? AND p.date<? AND json_extract(p.trial_json,'$.sport')=?",
    )
    .all(q.from, q.to, sport) as { trial: string; workout: number | null }[];
  const scores: Score[] = [];
  let insufficient = 0;
  for (const x of frozen) {
    const t = JSON.parse(x.trial) as {
      issued: number;
      planned: number;
      minutes: number;
      value: number;
      predicted: { estimate: number; radius: number } | null;
    };
    if (!t.predicted) {
      insufficient++;
      continue;
    }
    const s = data.find((w) => workoutId(w.ref) === x.workout);
    if (
      !s ||
      !s.eligible ||
      s.endGlucose == null ||
      s.sport !== sport ||
      Date.parse(s.at) <= t.issued ||
      Math.abs(Date.parse(s.at) - t.planned) > 15 * MIN ||
      Math.abs(s.durationMin - t.minutes) > Math.max(5, t.minutes * 0.25)
    )
      continue;
    scores.push({
      day: s.date,
      value: t.value,
      actual: s.endGlucose,
      estimate: t.predicted.estimate,
      radius: t.predicted.radius,
    });
  }
  const score = summarize(scores),
    days = new Set(scores.map((s) => s.day)).size;
  return {
    version: "sports-analogues-v1",
    attempts: frozen.length,
    insufficient,
    scored: scores.length,
    unpaired: frozen.length - insufficient - scores.length,
    days,
    mae: score?.mae ?? null,
    baselineMae: score?.reference ?? null,
    coverage: score?.coverage ?? null,
    gain: score?.gain ?? null,
    qualityThresholdMet:
      !!score &&
      days >= 20 &&
      score.gain >= 0.1 &&
      score.coverage >= 0.8 &&
      score.p90 <= score.reference90 &&
      scores.length >= 0.8 * (frozen.length - insufficient),
  };
}

// Walk-forward personal baseline. Pre-session features only. Do not select on future food or achieved intensity.
export function retrospective(
  rows: Pick<
    Sample,
    "eligible" | "sport" | "at" | "date" | "end" | "startGlucose" | "durationMin" | "change" | "trend"
  >[],
) {
  const scores: Score[] = [];
  const history = rows.filter((w) => w.eligible && w.startGlucose != null && w.change != null);
  for (const w of history) {
    const analysis = analogues(history, w);
    if (!analysis) continue;
    scores.push({
      day: w.date,
      value: w.startGlucose!,
      estimate: analysis.estimate,
      radius: analysis.radius,
      actual: w.startGlucose! + w.change!,
    });
  }
  const score = summarize(scores),
    days = new Set(scores.map((s) => s.day)).size;
  const eligibleForStudy =
    !!score && days >= 20 && score.gain >= 0.1 && score.coverage >= 0.8 && score.p90 <= score.reference90;
  return {
    method:
      "Earlier days only. ≥8 comparable starts per test. Realised duration as proxy for planned duration. Median delta and 90th percentile absolute deviation. Research only.",
    observed: history.length,
    heldOut: scores.length,
    days,
    mae: score?.mae ?? null,
    baselineMae: score?.reference ?? null,
    intervalCoverage: score?.coverage ?? null,
    gain: score?.gain ?? null,
    eligibleForStudy,
    needsProspectiveTrial: true,
    showForecast: false,
  };
}
export function validation(q: Query) {
  // Keep the published MCP contract stable. The owner dashboard also tracks
  // due but missing outcomes so sparse validation cannot look complete.
  return contextStudy(q).map(({quality: _quality,...row})=>row);
}
export function contextStudy(q: Query) {
  const { ws, food, sick, rest } = observed(q);
  const data = select(q);
  const rows = q.db
    .prepare(
      `SELECT origin,target,horizon,CASE WHEN scored<=? THEN actual END actual,value,estimate,radius
       FROM glucose_forecast WHERE version=? AND sampled=1 AND origin>=? AND target<?
         AND (target<=? OR (scored<=? AND actual IS NOT NULL)) ORDER BY origin`,
    )
    .all(q.now,modelVersion, q.a, q.b, q.now-2*MIN,q.now) as {
    origin: number;
    target: number;
    horizon: number;
    actual: number|null;
    value: number;
    estimate: number;
    radius: number;
  }[];
  // Classify each sampled timestamp once, even when it belongs to multiple contexts.
  const foodTimes=food.map(f=>Date.parse(f.at));
  const trainingTimes=ws.map(w=>({sport:w.sport,start:Date.parse(w.at),end:Date.parse(w.end!)}));
  const illness=new Map<string,boolean>();
  const classified=rows.map(r=>{
    const day=toLocal(r.origin,q.tz).date;
    if(!illness.has(day))illness.set(day,sick(day)==="yes");
    const tags=new Set<string>();
    for (const w of trainingTimes) if (w.start<=r.origin && w.end>=r.target) tags.add(w.sport);
    if(foodTimes.some(t=>t<=r.origin && t>r.origin-2*HOUR)) tags.add("post_meal");
    if(illness.get(day)) tags.add("illness");
    if(rest.includes(day)&&toLocal(r.target,q.tz).date===day) tags.add("rest");
    return {...r,day,tags};
  });
  const contexts = [
    "running",
    "strength",
    "cycling",
    "mtb",
    "swimming",
    "walking",
    "crossfit",
    "rest",
    "post_meal",
    "illness",
  ];
  return contexts.flatMap((context) => {
    const subset = data.filter((w) => w.sport === context);
    const personal =
      contexts.indexOf(context) < 7
        ? retrospective(subset.map((s) => ({ ...s, change: delta(s.startGlucose, s.endGlucose) })))
        : null;
    const liveTrial = personal ? prospective(q, subset, context) : null;
    return horizons.map((horizon) => {
      const due=classified.filter(r=>r.horizon===horizon&&r.tags.has(context));
      const points=due.flatMap(r=>r.actual==null?[]:[{...r,actual:r.actual}]);
      const score = summarize(points);
      return {
        context,
        horizonMin: horizon,
        model: modelVersion,
        n: points.length,
        quality:{due:due.length,missing:due.length-points.length,p90:score?.p90??null,
          baselineP90:score?.reference90??null,winningDays:score?.wins??0,eligibleDays:score?.days??0,
          matchedFraction:due.length ? points.length/due.length:null},
        days: new Set(points.map((p) => p.day)).size,
        mae: score?.mae ?? null,
        baselineMae: score?.reference ?? null,
        intervalCoverage: score?.coverage ?? null,
        gain: score?.gain ?? null,
        passed: passes(score),
        criteria,
        personalSessionModel: personal,
        prospectiveStudy: liveTrial,
        showForecast: false,
        limitations:
          "Only resolved sampled observations, both endpoints within sport. Contexts may overlap. No future glucose or dose.",
      };
    });
  });
}
