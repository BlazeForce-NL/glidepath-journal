// Use the session's local calendar date and thresholds. The chart's time
// controls change neither the next day nor the food and insulin windows.
import { fmtDate, gl, glu, grams, n, pct, t } from "./lib.js";

export function nextDaySummary(day, { low, high }) {
  return {
    value: pct(day.inRange),
    date: t("sportglucose.nextDayDate", { date: fmtDate(day.date) }),
    range: `${gl(low)}–${glu(high)}`,
    note: [
      day.inRange == null && t("sportglucose.noDayData"),
      day.training && t("sportglucose.alsoTraining"),
    ].filter(Boolean).join(" · "),
  };
}

export function phaseFood({ grams: amount, missing, estimated }) {
  if (amount == null) return missing
    ? t("sportglucose.intake.missing", { count: missing })
    : t("sportglucose.intake.notLogged");
  const total = `${grams(amount)} g`;
  const value = estimated ? t("sportglucose.intake.estimated", { value: total }) : total;
  if (!missing) return value;
  return t("sportglucose.intake.partial", { value }) + " · " +
    t("sportglucose.intake.incomplete", { count: missing });
}

export const bolusText = (units) => units == null
  ? t("sportglucose.intake.unknownBolus")
  : `${n(units, 1)} ${t("sportglucose.unitU")}`;
