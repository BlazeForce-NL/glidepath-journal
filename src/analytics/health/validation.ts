import { coachEnabled } from "./coaching.ts";
import { forecastOverview } from "../../forecast-lab.ts";
import type { summarize } from "../forecast.ts";
import type { Query } from "./model.ts";
import { iso } from "./model.ts";
import { availability } from "./timeline.ts";

// Closed allow-list. Never pass the chart, individual trials, pending values,
// corrections, or fitted models to a client, even when a live gate has passed.
function score(s: ReturnType<typeof summarize>) {
  return (
    s && {
      n: s.n,
      mae: s.mae,
      baselineMae: s.reference,
      gain: s.gain,
      p90: s.p90,
      baselineP90: s.reference90,
      intervalCoverage: s.coverage,
      days: s.days,
      daysBetter: s.wins,
    }
  );
}
export function validation(q: Query) {
  const { enabled, calendar, series } = forecastOverview(q.db, q.tz, q.now);
  return series.map((s) => ({
    horizonMin: s.horizon,
    modelVersion: calendar.version,
    enabled,
    benchmark: "unchanged_last_reading",
    unit: "mmol/L",
    criteria: calendar.criteria,
    historical: {
      start: calendar.test,
      end: calendar.end,
      training: s.training,
      testing: s.testing,
      score: score(s.score),
      passed: s.passed,
    },
    retrospective: {
      start: iso(q.now - 7 * 86400000),
      end: iso(q.now),
      checked: s.live.checked,
      missingSamples: s.live.missedSamples,
      score: score(s.live.score),
      passed: s.live.ready,
    },
    status: !enabled ? "paused" : !s.passed ? "historical_gate" : !s.live.ready ? "live_gate" : "validated_window",
    limitations:
      "Sampled retrospective comparison only. Live gate also needs at least 90% of due sampled outcomes. No future glucose values.",
  }));
}

export function capabilities(q: Query) {
  return [
    {
      version: q.catalog.version,
      readOnly: !q.catalog.tools.some(t => ["prepare_research_changes","run_research_analysis","save_coaching_changes", "propose_journal_entry", "import_suunto_data"].includes(t)),
      researchRead:q.catalog.tools.includes("get_research_projects"),
      researchPropose:q.catalog.tools.includes("prepare_research_changes"),
      researchRun:q.catalog.tools.includes("run_research_analysis"),
      coachWriteEnabled: q.catalog.tools.includes("save_coaching_changes"),
      profileWriteEnabled: q.catalog.tools.includes("save_coaching_changes") && q.catalog.profileWriteEnabled === true,
      athleteEnabled: q.catalog.athleteEnabled === true,
      coachingEnabled: q.catalog.tools.includes("get_coaching_goals") && coachEnabled(q),
      tools: q.catalog.tools,
      permissions: q.allow,
      layers: q.catalog.layers,
      rawMaxDays: Math.min(q.maxDays, 2),
      aggregatedMaxDays: Math.min(q.maxDays, 14),
      calendarMaxDays: q.maxDays,
      windowMaxDays: Math.min(q.maxDays, 2),
      pageRows: 500,
      maxResponseBytes: 48000,
      comparisons: ["dashboard", "exact"],
      mealComparisonModes:q.catalog.tools.includes("compare_meal_responses")?["dashboard","exact","context","product"]:[],
      productHistory:q.catalog.tools.includes("get_insulin_use_history"),
      insulinReadOnly:true,
      mealAgreements:q.catalog.tools.includes("get_meal_insulin_agreements"),
      period: "[start,end) in the configured time zone unless explicit UTC offsets are supplied",
      freshnessVia: q.catalog.tools.includes("get_data_availability") ? "get_data_availability" : null,
      sources: q.catalog.tools.includes("get_data_availability")
        ? availability(q).map((s) => ({ source: s.source, latest: s.latest, ageMin: s.ageMin }))
        : null,
    },
  ];
}
