import { agreements,library } from "../../insulin.ts";
import { mealHistory, mealResponses, productComparison } from "./baseline.ts";
import { historyRows } from "./exposure.ts";
import * as athlete from "./athlete.ts"
import * as exercise from "./exercise.ts"
import * as coach from "./coaching.ts";
import { type Query } from "./model.ts";
import * as glucose from "./series.ts";
import * as records from "./records.ts";
import * as analysis from "./insights.ts";
import * as responses from "./responses.ts";
import * as reports from "./reports.ts";
import * as data from "./timeline.ts";

import * as plans from "./plans.ts";
import * as sources from "./sources.ts";
import * as factors from "./factors.ts";
import * as comparison from "./comparisons.ts";
import { validation, capabilities } from "./validation.ts";
import { timeWindow } from "./window.ts";
import * as wearable from "./wearables.ts";

export const operations = {
  get_health_timeline: data.timeline,
  get_current_glucose: glucose.current,
  get_glucose_history: (q: Query) => glucose.series(q, "glucose"),
  get_glucose_statistics: (q: Query) => [glucose.statistics(q)],
  get_glucose_events: glucose.events,
  get_daily_glucose_profiles: glucose.daily,
  get_ambulatory_glucose_profile: glucose.agp,
  get_meal_history: mealHistory,
  get_meal_details: mealHistory,
  get_meal_glucose_response: mealResponses,
  compare_meal_responses: (q:Query) => q.mode==="product" ? productComparison(q) : comparison.mealsComparison(q),
  get_food_response_patterns: analysis.foodPatterns,
  get_medication_history: records.medication,
  get_insulin_types:(q:Query)=>library(q.db).insulins.filter(i=>!q.enabledOnly||i.enabledForEntry)
    .map(({id,name,useKind,enabledForEntry})=>({id,name,useKind,enabledForEntry})),
  get_meal_insulin_agreements:(q:Query)=>{
    const current=new Map(agreements(q.db).map(a=>[a.id,a.version]));
    return agreements(q.db,true).filter(a=>a.effectiveFrom<q.to&&(!a.effectiveUntil||a.effectiveUntil>=q.from))
      .map(a=>({...a,currentVersion:current.get(a.id)===a.version}));
  },
  get_insulin_use_history: historyRows,
  get_insulin_history: records.insulin,
  get_medication_schedule: (q: Query) => [
    ...records.schedule(q),
    ...records.medication(q).filter((m) => m.state === "planned"),
  ],
  get_medication_adherence: (q: Query) => {
    const totals=records.insulinTotals(q);
    const rows=[...records.adherence(q), ...records.medication(q)];
    return [...rows,...(totals.confirmedCount||totals.uncertain?[{kind:"period_insulin_totals",totals}]:[])];
  },
  compare_medication_periods: reports.medicationComparison,
  get_workout_history: records.workouts,
  get_workout_details: (q: Query) => records.workouts(q).filter((w) => w.ref === q.id)
    .map(w=>({...w,recentBolus:records.recentInjections(q,Date.parse(w.at))})),
  get_activity_history: records.activity,
  get_workout_glucose_response: responses.exerciseReactions,
  compare_workouts: comparison.sportsComparison,
  get_fitness_trends: analysis.fitness,
  get_sleep_history: records.sleep,
  get_heart_rate_history: (q: Query) => glucose.series(q, "heart_rate"),
  get_hrv_history: (q: Query) => [...records.recovery(q), ...records.recoveryHours(q).filter((h) => h.hrvMs != null)],
  get_recovery_statistics: analysis.recoverySummary,
  get_night_analysis: analysis.nights,
  get_recovery_trends: records.recovery,
  get_logbook_entries: data.entriesWithContext,
  get_symptom_history: (q: Query) => data.context(q).filter((j) => j.layer === "symptoms"),
  get_daily_context: data.context,
  get_weight_history: (q: Query) => records.journal(q).filter((j) => j.layer === "weight"),
  get_daily_health_summary: reports.report,
  get_morning_glucose_analysis: (q: Query) =>
    analysis.nights(q).map((n) => ({
      date: n.date,
      wake: n.wake,
      wakeGlucose: n.wakeGlucose,
      beforeWake: n.preWakeChange,
      aroundWake: n.aroundWakeChange,
      morningHigh: n.morningHigh,
      complete: n.morningComplete,
      firstFood: n.firstFood,
      exercise: n.movementAroundWaking,
      coverage: n.coverage,
      status: n.status,
      estimated: true,
    })),
  get_personal_baselines: analysis.baseline,
  compare_periods: reports.compare,
  get_correlation_analysis: analysis.correlations,
  get_recurring_patterns: analysis.recurring,
  get_anomalies: analysis.anomalies,
  get_personal_insights: analysis.insights,
  get_weekly_health_summary: reports.report,
  get_monthly_health_summary: reports.report,
  get_healthcare_summary: reports.report,
  get_health_trends: reports.trends,
  get_data_sources: (q: Query) =>
    data.availability(q).map(({ source, kind, records }) => ({ source, kind, available: records > 0 })),
  get_data_availability: data.availability,
  get_data_quality: data.quality,
  get_sync_status: data.sync,
  get_source_inventory: sources.inventory,
  get_source_days: sources.inventoryDays,
  get_source_issues: sources.issues,
  get_capabilities: capabilities,
  get_factor_analysis: factors.factorAnalysis,
  get_signal_gaps: data.minuteInterruptions,
  get_time_window_summary: timeWindow,
  get_similar_moments: comparison.similar,
  get_wearable_capabilities: wearable.wearableCapabilities,
  get_wearable_source_status: wearable.wearableStatus,
  get_wearable_daily_metrics: wearable.wearableDays,
  get_wearable_metric_samples: wearable.wearableSamples,
  get_wearable_activity_sources: wearable.activitySources,
  get_forecast_validation: validation,
  get_pattern_explanations: factors.explanations,
  get_treatment_burden: reports.treatmentBurden,
  get_daily_coaching_context: athlete.briefing,
  get_training_load:athlete.trainingLoad,
  get_athlete_profile:athlete.profile,
  get_training_plan:athlete.plans,
  get_strength_training_history:athlete.strength,
  get_exercise_glucose_profile:exercise.exerciseProfile,
  get_exercise_forecast_validation:exercise.validation,
  get_coaching_goals: coach.goals,
  get_coaching_checkins: coach.notes,
  get_coaching_review: coach.review,
  get_health_compass: plans.healthCompass,
  get_care_plan: plans.carePlan,
  get_personal_experiments: plans.experiments,
  get_meal_ranking: plans.mealRanking,
  get_suunto_coverage: coach.coverage,
  get_movement_samples: coach.movementPoints,
  get_recovery_samples: coach.recoveryPoints,
  get_workout_streams: coach.streams,
} satisfies Record<string, (q: Query) => unknown[]>;

export type Operation = keyof typeof operations;
export type Rows = { [K in Operation]: ReturnType<(typeof operations)[K]>[number] };
