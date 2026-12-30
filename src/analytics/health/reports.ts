import { legacyFactors, occurrences } from "./context.ts";
import { cohortReport } from "./baseline.ts";
import { dashboardSport } from "./comparisons.ts";
import { group } from "./model.ts";
import { toLocal } from "../time.ts";
import { type Query, interval, sub, delta } from "./model.ts";
import { events, statistics, daily } from "./series.ts";
import { adherence, insulin, insulinTotals, journal, meals, medication, workouts, recovery } from "./records.ts";
import { exerciseReactions, mealReactions, mealGroups, levelCounts } from "./responses.ts";
import { distribution, nights, recoverySummary } from "./insights.ts";

const when = ({
  at,
  localDate,
  allDay,
  until,
  ongoing,
}: Pick<ReturnType<typeof journal>[number], "at" | "localDate" | "allDay" | "until" | "ongoing">) => ({
  at,
  localDate,
  allDay,
  until,
  ongoing,
});

export function period(q: Query) {
  const ws = workouts(q),
    m = meals(q),
    med = medication(q),
    j = [...journal(q), ...legacyFactors(q)];
  const factors = occurrences(q);
  const illness = factors.filter((f) => f.code === "illness");
  const denied = j.filter((m) => m.layer === "notes" && "tags" in m && m.tags?.includes("no_illness"));
  const injections = insulin(q);
  return {
    period: interval(q),
    glucose: statistics(q),
    recovery: recoverySummary(q)[0]!,
    registeredWorkouts: ws.length,
    registeredMinutes: ws.length ? ws.reduce((a, w) => a + w.durationMin, 0) : null,
    registeredMeals: m.length,
    carbsPerMeal: distribution(m.filter((x) => x.confidence !== "suggested").map((x) => x.carbsG)),
    symptoms: j.filter((r) => r.layer === "symptoms").length,
    reportedIllness: illness.length > 0,
    illnessStatus: illness.length
      ? denied.length
        ? "mixed"
        : "reported"
      : denied.length
        ? "explicitly_denied"
        : "unknown",
    illnessDenialRefs: denied.slice(0, 12).map((m) => m.ref),
    illnessRefs: illness.slice(0, 12).map((f) => f.key),
    factorCounts: group(factors, (f) => f.code)
      .slice(0, 24)
      .map(([code, fs]) => ({ code, n: fs.length, refs: fs.slice(0, 5).map((f) => f.key) })),
    medicationRecords: med.length,
    reportedChanges: med.filter((r) => r.state === "change" || r.state === "stopped").map((r) => r.ref),
    insulinTotals:insulinTotals(q,injections),
    registeredBasal: distribution(
      injections.filter((r) => r.confirmed).map((r) => r.basal),
    ),
  };
}
export function compare(q: Query) {
  const a = period(q),
    b = period(sub(q, q.second!.a, q.second!.b));
  return [
    {
      first: a,
      second: b,
      secondMinusFirst: {
        mean: delta(a.glucose.mean, b.glucose.mean),
        tir: delta(a.glucose.inRange, b.glucose.inRange),
        // A change of watch is not a change of the body.
        hrv: a.recovery.nightWatch === b.recovery.nightWatch ? delta(a.recovery.hrvMs.median, b.recovery.hrvMs.median) : null,
        sleep: delta(a.recovery.sleepMin.median, b.recovery.sleepMin.median),
      },
      causalityEstablished: false,
    },
  ];
}
export function medicationComparison(q: Query) {
  return [q, sub(q, q.second!.a, q.second!.b)].map((x) => {
    const meds = medication(x),
      ins = insulin(x),
      sym = journal(x).filter((j) => j.condition === "sideEffect");
    return {
      ...period(x),
      reportedMedication: meds.slice(0, 20),
      basalRecords: ins.filter((i) => i.basal != null).slice(0, 20),
      sideEffects: sym.slice(0, 10).map((j) => ({ ref: j.ref, ...when(j), note: j.note })),
      fullHistoryVia: ["get_medication_history", "get_insulin_history", "get_symptom_history"],
      causalityEstablished: false,
    };
  });
}
export function trends(q: Query) {
  const rs = recovery(q),
    ws = workouts(q);
  return daily(q).map((d) => ({
    date: d.date,
    mean: d.mean,
    tir: d.inRange,
    cv: d.cv,
    coverage: d.coverage.share,
    recovery: rs.find((r) => r.date === d.date) ?? null,
    workouts: ws.filter((w) => toLocal(Date.parse(w.at), q.tz).date === d.date).map((w) => w.ref),
  }));
}
function burdenRows(j: ReturnType<typeof journal>) {
  return ["restriction", "extra_exercise", "monitoring", "preventive_carbs", "low_intervention"].map((category) => {
    const marks = j.filter((m) => m.layer !== "weight" && m.tags?.some((t) => t === category));
    return {
      category,
      reportedCount: marks.length || null,
      refs: marks.slice(0, 10).map((m) => m.ref),
      reportedDetails: marks.slice(0, 3).map((m) => ({ ...when(m), note: m.note?.slice(0, 140) ?? null })),
    };
  });
}

export function treatmentBurden(q: Query) {
  const logged = journal(q);
  const plan = adherence(q);
  const categories = burdenRows(logged);
  const scans = q.db
    .prepare(
      "SELECT count(DISTINCT measured_at_utc) n FROM glucose_reading WHERE series='scan' AND measured_at_utc>=? AND measured_at_utc<?",
    )
    .get(q.a, q.b);
  return [
    {
      period: interval(q),
      selfReports: categories,
      recordedScans: Number(scans?.n) || null,
      reportedDays:
        new Set(
          logged
            .filter((m) => m.layer !== "weight" && m.tags?.some((t) => categories.some((c) => c.category === t)))
            .map((m) => m.localDate),
        ).size || null,
      reportedSideEffects: logged.filter((j) => j.condition === "sideEffect").map((j) => j.ref),
      explicitSkippedBasal: plan.filter((p) => p.status === "skipped").map((p) => p.date),
      interpretation:
        "Only explicit reports count. Recorded scans are incomplete context, not a count of all checks. Missing effort is unknown. Time in range does not measure effort.",
      causalityEstablished: false,
    },
  ];
}

export function report(q: Query) {
  const ns = nights(q),
    j = journal(q),
    ex = events(q),
    food = mealReactions({...q,productId:undefined}),
    sport = exerciseReactions(q),
    med = medication(q),
    ins = insulin(q),
    sx = [...j, ...legacyFactors(q)].filter((m) => m.layer === "symptoms"),
    plan = adherence(q);
  const burden = burdenRows(j);
  const cohort = dashboardSport(q);
  const glucoseExcursions = ex.filter((e) => e.kind === "above" || e.kind === "below");
  const refs = (rows: { ref: string }[]) => rows.slice(0, 12).map((x) => x.ref);
  const doses = ins.filter((r) => r.basal != null && r.confirmed);
  const changes = doses.filter((r, i) => !i || doses[i - 1]!.basal !== r.basal);
  return [
    {
      ...period(q),
      excursions: { count: glucoseExcursions.length, examples: glucoseExcursions.slice(0, 8) },
      overnight: {
        n: ns.length,
        eligible: ns.filter((n) => n.status === "ok").length,
        preWake: distribution(ns.map((n) => n.preWakeChange)),
        overnightChange: distribution(ns.map((n) => n.change)),
        belowDates: ns.filter((n) => n.belowEpisodes).map((n) => n.date),
      },
      medications: {
        count: med.length,
        recent: med.slice(-8),
        insulinCount: ins.filter(r=>r.confirmed).length,
        registeredBasalSequence: changes.slice(-10),
        explicitlySkipped: plan.filter((p) => p.status === "skipped").map((p) => p.date),
        prescribedChangesVerified: false,
      },
      symptomCount: sx.length,
      symptomExamples: sx.slice(-8).map((x) => ({
        ref: x.ref,
        ...when(x),
        kind: x.kind,
        condition: x.condition,
        severity: x.severity,
        note: x.note?.slice(0, 180) ?? null,
      })),
      sideEffectRefs: refs(sx.filter((x) => x.condition === "sideEffect")),
      meals: {
        registered: food.length,
        ...(q.productId ? {productCohorts:cohortReport(q)} : {}),
        comparisonMode:"compare_meal_responses / context",
        groups:mealGroups(q,food).slice(0,5).map(({examples,...group})=>group),
        rise: distribution(food.filter((f) => f.eligible).map((f) => f.rise)),
        dataQuality: levelCounts(food),
        confounded: food.filter((f) => f.overlap || f.exercise.length).length,
        refs: refs(food),
      },
      workouts: {
        registered: sport.length,
        sessions: cohort.reduce((n, g) => n + g.registered, 0),
        dashboardEligible: cohort.reduce((n, g) => n + g.n, 0),
        change: distribution(sport.filter((s) => s.ratePerMin != null).map((s) => s.change)),
        refs: refs(sport),
      },
      treatmentBurden: {
        selfReports: burden,
        interpretation: "Unreported burden is unknown. Time in range does not measure effort.",
      },
      discussionTopics: [
        "Which meal restrictions, checks, additional activity or interventions were needed?",
        ...(sx.length ? ["Which symptoms and reported side effects need discussion?"] : []),
        ...(changes.length > 1 || med.some((m) => m.state === "change")
          ? ["Which medication changes were prescribed and which were recorded?"]
          : []),
        ...(glucoseExcursions.length ? ["How do recorded excursions relate to sleep, activity and meals?"] : []),
      ],
      detailsVia: [
        "get_glucose_events",
        "get_symptom_history",
        "get_insulin_history",
        "get_medication_history",
        "get_workout_glucose_response",
        "get_meal_glucose_response",
      ],
    },
  ];
}
