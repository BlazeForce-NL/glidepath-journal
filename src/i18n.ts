import { nl, type MessageKey } from "./i18n/nl.ts";
import { en } from "./i18n/en.ts";

/**
 * Server-side text in the user's language (Dutch or British English) and glucose unit.
 *
 * Data values (event kinds, assessments, parts of day, exclusion codes) are neutral codes; only prose
 * meant for display goes through tr(). The language and unit come from the stored settings and are
 * passed along explicitly (no module state), so two requests can never mix languages.
 *
 * All glucose is stored and computed in mmol/L. mg/dL exists only at the edge, in the formatting below.
 */

export const LANGUAGES = ["nl", "en"] as const;
export type Lang = (typeof LANGUAGES)[number];
export const GLUCOSE_UNITS = ["mmol", "mgdl"] as const;
export type GlucoseUnit = (typeof GLUCOSE_UNITS)[number];
export type { MessageKey };

export const CATALOGS: Record<Lang, Record<MessageKey, string>> = { nl, en };

export type Params = Record<string, string | number>;

/** Text for `key` with {placeholders} filled in. An unknown language falls back to Dutch, the original. */
export function tr(lang: Lang, key: MessageKey, params: Params = {}): string {
  const s = (CATALOGS[lang] ?? nl)[key] ?? nl[key];
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(params, k) ? String(params[k]) : m));
}

export const locale = (lang: Lang): string => (lang === "en" ? "en-GB" : "nl-NL");

const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

/** Rounded to at most `d` decimals, trailing zeros dropped ("7", "7,5"). */
export const fmtNum = (x: number, lang: Lang, d = 1): string => round(x, d).toLocaleString(locale(lang));

/** Exactly `d` decimals ("7,0"). */
export const fmtFixed = (x: number, lang: Lang, d = 1): string =>
  x.toLocaleString(locale(lang), { minimumFractionDigits: d, maximumFractionDigits: d });

/** A share 0-1 as a percentage ("71,4%"). */
export const fmtPct = (share: number, lang: Lang, d = 1): string => `${fmtNum(share * 100, lang, d)}%`;

/** Signed change without a double sign: "+1,2", "−0,8", "0". */
export function fmtSigned(x: number, lang: Lang, d = 1, fixed = false): string {
  const v = round(x, d);
  if (v === 0) return "0";
  return `${v > 0 ? "+" : "−"}${fixed ? fmtFixed(Math.abs(v), lang, d) : fmtNum(Math.abs(v), lang, d)}`;
}

/** "18-12" in Dutch, "18/12" in English (day and month, as in the insights). */
export const fmtDayMonth = (date: string, lang: Lang): string =>
  `${Number(date.slice(8, 10))}${lang === "en" ? "/" : "-"}${Number(date.slice(5, 7))}`;

// ---------- glucose units ----------

/** mg/dL per mmol/L for glucose (molar mass 180.16 g/mol). */
export const MGDL_PER_MMOL = 18.016;

/**
 * Consensus thresholds (Battelino et al. 2019) are published as fixed pairs. Plain conversion would turn
 * 7.8 into 141 and 140 into 7.77; these pairs keep both directions on the published values.
 */
const CONSENSUS: [mmol: number, mgdl: number][] = [[3.0, 54], [3.9, 70], [7.8, 140], [10.0, 180], [13.9, 250]];
const EPS = 1e-9;

/** Absolute glucose value mmol/L → mg/dL (unrounded, except the consensus thresholds). */
export function toMgdl(mmol: number): number {
  const hit = CONSENSUS.find(([a]) => Math.abs(a - mmol) < EPS);
  return hit ? hit[1] : mmol * MGDL_PER_MMOL;
}

/** Absolute glucose value mg/dL → mmol/L (unrounded, except the consensus thresholds). */
export function fromMgdl(mgdl: number): number {
  const hit = CONSENSUS.find(([, b]) => Math.abs(b - mgdl) < EPS);
  return hit ? hit[0] : mgdl / MGDL_PER_MMOL;
}

export const glucoseUnitLabel = (unit: GlucoseUnit): string => (unit === "mgdl" ? "mg/dL" : "mmol/L");

/** An absolute glucose value (stored in mmol/L) for display: mmol/L with one decimal, mg/dL as an integer. */
export const fmtGlucose = (mmol: number, unit: GlucoseUnit, lang: Lang): string =>
  unit === "mgdl" ? fmtFixed(Math.round(toMgdl(mmol)), lang, 0) : fmtFixed(round(mmol, 1), lang, 1);

/**
 * A difference (rise, drop, SD) for display. Differences convert with the factor only: the consensus
 * pairs are points on the scale, not distances.
 */
export function fmtGlucoseDelta(mmol: number, unit: GlucoseUnit, lang: Lang, signed = false): string {
  const v = unit === "mgdl" ? Math.round(mmol * MGDL_PER_MMOL) : round(mmol, 1);
  const d = unit === "mgdl" ? 0 : 1;
  if (signed) return fmtSigned(v, lang, d, true);
  return fmtFixed(v === 0 ? 0 : v, lang, d);
}

/**
 * Glucose Management Indicator for display: in mg/dL mode the percentage comes first (as in US
 * reports), in mmol/L mode mmol/mol (as in Dutch and UK reports).
 */
export function fmtGmi(gmiPercent: number, gmiMmolMol: number, unit: GlucoseUnit, lang: Lang): string {
  const pct = `${fmtFixed(gmiPercent, lang, 1)}%`;
  const mol = `${fmtFixed(gmiMmolMol, lang, 0)} mmol/mol`;
  return unit === "mgdl" ? `${pct} (${mol})` : `${mol} (${pct})`;
}

/** Everything a formatter needs from the settings. */
export interface Fmt {
  lang: Lang;
  unit: GlucoseUnit;
}

export const fmtFrom = (s: { language: Lang; glucoseUnit: GlucoseUnit }): Fmt => ({ lang: s.language, unit: s.glucoseUnit });
