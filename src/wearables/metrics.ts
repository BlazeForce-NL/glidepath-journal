/**
 * Values that belong to one brand's own way of measuring. They are stored and shown with their brand and are
 * never averaged or compared with another brand (docs/wearables.md). `scope` is the permission an assistant needs.
 */
export interface MetricInfo { unit: string; scope: "recovery" | "heart_rate" | "activity" | "sleep" | "nutrition" | "body"; digits: number; min: number; max: number; meaning: string }
const m = (unit: string, scope: MetricInfo["scope"], min: number, max: number, meaning: string, digits = 0): MetricInfo => ({ unit, scope, digits, min, max, meaning });

export const DAY_METRICS = {
  resting_hr: m("bpm", "heart_rate", 20, 200, "Resting heart rate the watch reports for the day."),
  body_battery_min: m("0-100", "recovery", 0, 100, "Lowest Body Battery of the day. Garmin's own estimate; not Suunto resources."),
  body_battery_max: m("0-100", "recovery", 0, 100, "Highest Body Battery of the day. Garmin's own estimate."),
  body_battery_charged: m("0-100", "recovery", 0, 500, "Body Battery gained during the day."),
  body_battery_drained: m("0-100", "recovery", 0, 500, "Body Battery used during the day."),
  stress_avg: m("0-100", "recovery", 0, 100, "Average Garmin stress level, estimated from heart rate variability. Not a mood."),
  stress_max: m("0-100", "recovery", 0, 100, "Highest Garmin stress level."),
  stress_rest_s: m("s", "recovery", 0, 90000, "Time Garmin counts as rest."),
  stress_low_s: m("s", "recovery", 0, 90000, "Time with low stress."),
  stress_medium_s: m("s", "recovery", 0, 90000, "Time with medium stress."),
  stress_high_s: m("s", "recovery", 0, 90000, "Time with high stress."),
  hrv_night_avg: m("ms", "recovery", 1, 500, "Average overnight HRV as Garmin computes it."),
  hrv_night_high: m("ms", "recovery", 1, 500, "Highest 5 minute average HRV of the night."),
  hrv_week_avg: m("ms", "recovery", 1, 500, "Garmin's average HRV of the last 7 nights."),
  hrv_baseline_low: m("ms", "recovery", 1, 500, "Lower bound of Garmin's balanced HRV range."),
  hrv_baseline_high: m("ms", "recovery", 1, 500, "Upper bound of Garmin's balanced HRV range."),
  hrv_status: m("label", "recovery", 0, 0, "Garmin's label for the 7 day HRV against its own baseline."),
  sleep_score: m("0-100", "sleep", 0, 100, "Garmin's sleep score. Another scale than Suunto's sleep quality."),
  sleep_stress: m("0-100", "sleep", 0, 100, "Average Garmin stress level during sleep.", 1),
  sleep_respiration: m("breaths/min", "sleep", 2, 60, "Average breathing rate during sleep.", 1),
  respiration_avg: m("breaths/min", "recovery", 2, 60, "Average breathing rate of the day.", 1),
  spo2_min: m("%", "recovery", 50, 100, "Lowest blood oxygen of the day. A wearable estimate, not a medical measurement."),
  vo2max_running: m("ml/kg/min", "activity", 5, 100, "Garmin's VO2max estimate for running and walking.", 1),
  vo2max_cycling: m("ml/kg/min", "activity", 5, 100, "Garmin's VO2max estimate for cycling.", 1),
  fitness_age: m("years", "activity", 10, 120, "Garmin's fitness age.", 1),
  fitness_age_achievable: m("years", "activity", 10, 120, "The fitness age Garmin considers within reach.", 1),
  floors_up: m("floors", "activity", 0, 2000, "Floors climbed."),
  distance_m: m("m", "activity", 0, 500000, "Distance on foot over the whole day."),
  intensity_moderate_min: m("min", "activity", 0, 1440, "Minutes of moderate intensity."),
  intensity_vigorous_min: m("min", "activity", 0, 1440, "Minutes of vigorous intensity, not doubled."),
  active_kcal: m("kcal", "activity", 0, 20000, "Energy used by moving, without rest metabolism."),
  hydration_ml: m("ml", "nutrition", 0, 20000, "Drinks logged in Garmin Connect. Says nothing about dehydration."),
  food_kcal: m("kcal", "nutrition", 0, 20000, "Food logged in Garmin Connect. Kept apart from the GlidePath meals and never added to them."),
  food_carbs_g: m("g", "nutrition", 0, 3000, "Carbohydrates logged in Garmin Connect, apart from the GlidePath meals.", 1),
  food_protein_g: m("g", "nutrition", 0, 1000, "Protein logged in Garmin Connect, apart from the GlidePath meals.", 1),
  food_fat_g: m("g", "nutrition", 0, 1000, "Fat logged in Garmin Connect, apart from the GlidePath meals.", 1),
  weight_goal_kg: m("kg", "body", 25, 300, "Target weight set in Garmin Connect. Not a GlidePath goal.", 1),
  hr_zones: m("bpm floors", "heart_rate", 0, 0, "Heart rate zones as set in Garmin on this date, per sport. Your GlidePath zones are not changed by it."),
} as const satisfies Record<string, MetricInfo>;
export type DayMetric = keyof typeof DAY_METRICS;

export const SAMPLE_METRICS = {
  body_battery: m("0-100", "recovery", 0, 100, "Body Battery level as reported during the day."),
  hrv: m("ms", "recovery", 1, 500, "HRV readings during the night, about every 5 minutes."),
  spo2: m("%", "recovery", 50, 100, "Blood oxygen, hourly averages. A wearable estimate."),
} as const satisfies Record<string, MetricInfo>;
export type SampleMetric = keyof typeof SAMPLE_METRICS;
