import type { DayMetric, SampleMetric } from "./metrics.ts";
import type { Provider } from "./providers.ts";

/**
 * What GlidePath can read per brand, and how sure that is (docs/garmin.md). Raise the version with every change.
 * `evidence`: "documented" = call and answer are in the brand's own description and were tested with made-up data;
 * "call_only" = only the call is described, the answer is read with care; "not_offered" = the brand's official
 * interface does not have it, whatever its own app shows; "excluded" = offered, and left out on purpose.
 */
export const CAPABILITIES_VERSION = "2026-12-26/1";
export type Evidence = "documented" | "call_only" | "not_offered" | "excluded";
export interface Capability {
  provider: Provider; dataset: string; evidence: Evidence; endpoint: string | null;
  /** Dates in the question and how many at once. */
  dates: string; paging: string; units: string; history: string; needs: string; note: string;
  dayMetrics: DayMetric[]; sampleMetrics: SampleMetric[];
}
const g = (dataset: string, evidence: Evidence, endpoint: string | null, more: Partial<Capability> = {}): Capability =>
  ({ provider: "garmin", dataset, evidence, endpoint, dates: "", paging: "none", units: "", history: "as far as Garmin has it", needs: "", note: "", dayMetrics: [], sampleMetrics: [], ...more });

export const CAPABILITIES: readonly Capability[] = [
  g("daily", "documented", "GET /usersummary-service/v2/dailysummaries", { dates: "startDate and endDate, local days, both included, at most 1 year; GlidePath asks 30 days", units: "steps, kcal, m, ms to s, bpm, ml",
    note: "A day that was not worn is left out. Zero drinks means unknown.", dayMetrics: ["resting_hr", "distance_m", "floors_up", "active_kcal", "intensity_moderate_min", "intensity_vigorous_min", "stress_avg", "stress_max", "stress_rest_s",
      "stress_low_s", "stress_medium_s", "stress_high_s", "body_battery_min", "body_battery_max", "body_battery_charged", "body_battery_drained", "respiration_avg", "spo2_min", "hydration_ml"] }),
  g("activities", "documented", "GET /activitylist-service/activities/search/activities", { dates: "startDate and endDate, local days, both included", paging: "start and limit, 50 per page, until a page is not full", units: "m, s, m/s to km/h, kcal, bpm",
    note: "Positions in the answer are dropped before anything is stored." }),
  g("files", "documented", "GET /download-service/files/activity/{id}", { dates: "per training", units: "FIT SDK units", needs: "a training recorded by a device",
    note: "ZIP with the original FIT file. Read for heart rate, laps and streams. Kept only when the owner asks, encrypted. Positions are never stored as data." }),
  g("sleep", "documented", "GET /sleep-service/sleep/dailySleepSummariesByDate", { dates: "startDate and endDate, both included, at most 31 days; GlidePath asks 28", units: "s, bpm, 0-100", needs: "a watch worn at night; REM needs a device that can see it",
    note: "Naps included. HRV of the night comes from its own call.", dayMetrics: ["sleep_score", "sleep_stress", "sleep_respiration"] }),
  g("heart_rate", "documented", "GET /wellness-service/wellness/dailyHeartRate", { dates: "one local day per question", units: "bpm, about every 2 minutes", note: "Moments without contact stay empty." }),
  g("hrv", "documented", "GET /hrv-service/hrv/{date}", { dates: "one night per question, by wake date", units: "ms", needs: "a watch with HRV status, worn at night; the baseline takes about 3 weeks",
    dayMetrics: ["hrv_night_avg", "hrv_night_high", "hrv_week_avg", "hrv_baseline_low", "hrv_baseline_high", "hrv_status"], sampleMetrics: ["hrv"] }),
  g("body_battery", "documented", "GET /wellness-service/wellness/bodyBattery/reports/daily", { dates: "startDate and endDate, both included, at most 31 days; GlidePath asks 28", units: "0-100", needs: "a watch with Body Battery",
    dayMetrics: ["body_battery_charged", "body_battery_drained"], sampleMetrics: ["body_battery"] }),
  g("vo2max", "call_only", "GET /metrics-service/metrics/maxmet/daily/{from}/{to}", { dates: "both included; GlidePath asks 28 days", units: "ml/kg/min", needs: "outdoor runs or walks with heart rate, or rides with a power meter",
    note: "Garmin does not describe the answer. An unknown shape is refused, not guessed.", dayMetrics: ["vo2max_running", "vo2max_cycling"] }),
  g("zones", "documented", "GET /biometric-service/heartRateZones/v2", { dates: "present setting only", units: "bpm floors per sport", history: "from the day of connecting, a new version when it changes", dayMetrics: ["hr_zones"], note: "Shown next to your own zones. GlidePath zones never change by themselves." }),
  g("weight", "documented", "GET /weight-service/weight/range/{from}/{to}", { dates: "both included; GlidePath asks 30 days", units: "kg or g, recognised by size; %", needs: "a Garmin scale or weight typed in Garmin Connect", note: "Becomes a normal measurement in the logbook, unless the same weight is already there." }),
  g("fitness_age", "documented", "GET /fitnessage-service/fitnessage/v2/{date}", { dates: "one day per question; history once a week", units: "years", dayMetrics: ["fitness_age", "fitness_age_achievable"] }),
  g("spo2", "documented", "GET /wellness-service/wellness/daily/spo2acclimation/{date}", { dates: "one day per question", units: "%", needs: "pulse oximeter switched on", dayMetrics: ["spo2_min"], sampleMetrics: ["spo2"], note: "Hourly averages." }),
  g("food", "documented", "GET /nutrition-service/food/logs/{date}", { dates: "one day per question", units: "kcal, g", needs: "food logged in Garmin Connect (may need Connect+)", note: "Day totals only, kept apart from GlidePath meals and never added to them.", dayMetrics: ["food_kcal", "food_carbs_g", "food_protein_g", "food_fat_g"] }),
  g("weight_goal", "documented", "GET /goal-service/goal/user/effective/weightgoal/{from}/{to}", { dates: "today", units: "g to kg", history: "from the day of connecting", dayMetrics: ["weight_goal_kg"], note: "Never becomes a GlidePath goal by itself." }),
  ...["training readiness", "training status", "recovery time", "endurance score", "race predictor", "lactate threshold"].map((d) => g(d, "not_offered", null, { note: "Visible in Garmin Connect, not in the official Personal API." })),
  g("menstrual cycle and pregnancy", "excluded", null, { note: "Offered by Garmin, never requested by GlidePath." }),
  g("positions of trainings", "excluded", null, { note: "Never stored as data and never available to an assistant." }),
  { provider: "suunto", dataset: "trainings, sleep, days and recovery", evidence: "documented", endpoint: null, dates: "", paging: "", units: "", history: "from the connected account", needs: "", note: "Unchanged. See get_suunto_coverage and docs/suunto.md. Resources and stress states stay Suunto's own values.", dayMetrics: [], sampleMetrics: [] },
];
