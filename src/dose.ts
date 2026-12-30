import { hhmmToMinutes, type Settings } from "./settings.ts";
import { fmtNum, glucoseUnitLabel, tr } from "./i18n.ts";

/**
 * Dose calculator from the Excel logbook ("Voorgestelde dosis"), opt-in.
 *
 * The user chose on 2026-12-17 to keep it as a calculation aid behind a switch.
 * Rules carried over from the Excel and kept deliberately conservative:
 * - off by default; only computes with the KH ratio, correction factor and
 *   target that the user enters (values from a diabetes team);
 * - below the low threshold (never lower than DOSE_FLOOR) it gives no number
 *   at all, also when any sensor reading around the moment is that low;
 * - without any glucose value it gives no number (a low cannot be ruled out);
 * - insulin still active (IOB) is NOT subtracted; a bolus within the action
 *   time is shown as a warning instead. Exercise, illness, alcohol and fat or
 *   protein are not taken into account either;
 * - the result is a suggestion shown with its full breakdown, never logged
 *   or sent anywhere by itself.
 *
 * Fail-closed guards added after the review of 2026-12-17 (GP-001/002/003/005):
 * - a result above the max dose gives no number, only the reason;
 * - carbs must be confirmed and complete (no unknown ingredients, no
 *   unconfirmed meal suggestion), otherwise no number;
 * - a Libre insulin row whose meaning is not verified within the action time
 *   blocks the number (the context is uncertain);
 * - only for a moment close to now: for an older or future moment the
 *   helper is descriptive only (hindsight is never a safety check).
 */

export type DoseResult =
  | { status: "off" }
  | { status: "nothing"; reason: string }
  | { status: "below_low"; glucose: number }
  | { status: "needs_glucose" }
  | { status: "missing_settings"; missing: string[] }
  /** Context is incomplete or uncertain: no number, only the reasons. */
  | { status: "blocked"; reasons: string[] }
  | {
      status: "ok";
      units: number;
      carbPart: number;
      correctionPart: number;
      carbRatio: number;
      correction: number;
      target: number;
      glucose: number;
      glucoseSource: "entered" | "sensor";
      warnings: string[];
    };

export interface DoseInput {
  /** Local minute of day of the moment. */
  minuteOfDay: number;
  carbs: number | null;
  enteredGlucose: number | null;
  /** Latest sensor reading at or before the moment (within 20 min), if any. */
  sensorGlucose: number | null;
  /** Lowest sensor reading around the moment (30 min before to 5 min after), if any. */
  sensorLowest: number | null;
  /** Rapid-acting doses already logged within the action time before (or at) this moment. */
  recentBolus: { minutesAgo: number; units: number }[];
  /** True only when the carbs are confirmed by the user and have no unknown ingredients. Defaults to false. */
  carbsComplete?: boolean;
  /** Libre insulin rows of unverified meaning within the action time. */
  uncertainInsulin?: number;
  /** Minutes between the moment and now (positive = in the past). */
  minutesFromNow?: number;
  /** Hard hold enforced by the API before any arithmetic, never user input. */
  holdReason?: string;
}

/** A number is only given for a moment at most this far from now. */
export const DOSE_CURRENT_MIN = 30;

/** Hard floor for the "no number" guard, whatever the low threshold is set to. */
export const DOSE_FLOOR = 3.9;

export function ratioAt(s: Settings, minuteOfDay: number) {
  let hit = s.dose.ratios[0]!;
  for (const r of s.dose.ratios) if (hhmmToMinutes(r.from) <= minuteOfDay) hit = r;
  return hit;
}

export function computeDose(s: Settings, input: DoseInput): DoseResult {
  if (!s.dose.enabled) return { status: "off" };
  // Reasons and warnings are shown as they are, so they follow the app language.
  const lang = s.language;
  const carbs = input.carbs ?? 0;
  const glucose = input.enteredGlucose ?? input.sensorGlucose;
  const glucoseSource = input.enteredGlucose !== null ? "entered" : "sensor";
  if (carbs <= 0 && glucose === null) return { status: "nothing", reason: tr(lang, "dose.nothing") };
  const guard = Math.max(s.low, DOSE_FLOOR);
  const lowest = [input.enteredGlucose, input.sensorGlucose, input.sensorLowest].filter((v): v is number => v !== null);
  if (lowest.length && Math.min(...lowest) < guard) return { status: "below_low", glucose: Math.min(...lowest) };
  if (glucose === null) return { status: "needs_glucose" };

  const r = ratioAt(s, input.minuteOfDay);
  const missing: string[] = [];
  if (r.carbRatio === null) missing.push(tr(lang, "dose.missingCarbRatio", { from: r.from }));
  if (r.correction === null) missing.push(tr(lang, "dose.missingCorrection", { from: r.from }));
  if (s.dose.targetGlucose === null) missing.push(tr(lang, "dose.missingTarget"));
  if (missing.length) return { status: "missing_settings", missing };

  const reasons: string[] = [];
  const age = input.minutesFromNow ?? 0;
  if (Math.abs(age) > DOSE_CURRENT_MIN) {
    reasons.push(tr(lang, age > 0 ? "dose.notNowPast" : "dose.notNowFuture", { min: Math.round(Math.abs(age)), window: DOSE_CURRENT_MIN }));
  }
  if (carbs > 0 && input.carbsComplete !== true) {
    reasons.push(tr(lang, "dose.carbsUnconfirmed"));
  }
  if ((input.uncertainInsulin ?? 0) > 0) {
    reasons.push(tr(lang, "dose.uncertainInsulin"));
  }
  if (input.holdReason) reasons.push(input.holdReason);
  if (reasons.length) return { status: "blocked", reasons };

  const carbPart = carbs / r.carbRatio!;
  let correctionPart = (glucose - s.dose.targetGlucose!) / r.correction!;
  if (!s.dose.negativeCorrection) correctionPart = Math.max(0, correctionPart);
  const step = s.dose.roundTo;
  const units = Math.max(0, Math.round((carbPart + correctionPart) / step) * step);

  if (s.dose.maxDose !== null && units > s.dose.maxDose) {
    return { status: "blocked", reasons: [tr(lang, "dose.aboveMax", { max: fmtNum(s.dose.maxDose, lang, 2), unit: glucoseUnitLabel(s.glucoseUnit) })] };
  }

  const warnings: string[] = [];
  if (input.recentBolus.length) {
    const total = Math.round(input.recentBolus.reduce((a, b) => a + b.units, 0) * 10) / 10;
    const last = Math.min(...input.recentBolus.map((b) => b.minutesAgo));
    warnings.push(tr(lang, "dose.recent", { total: fmtNum(total, lang), hours: fmtNum(s.rapidActionHours, lang, 2), last }));
  }
  if (glucoseSource === "sensor") warnings.push(tr(lang, "dose.sensorUsed"));

  return {
    status: "ok",
    units: Math.round(units * 100) / 100,
    carbPart: Math.round(carbPart * 10) / 10,
    correctionPart: Math.round(correctionPart * 10) / 10,
    carbRatio: r.carbRatio!,
    correction: r.correction!,
    target: s.dose.targetGlucose!,
    glucose,
    glucoseSource,
    warnings,
  };
}
