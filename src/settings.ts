import { requireAvailable } from "./insulin.ts";
import type { Db } from "./db.ts";
import { GLUCOSE_UNITS, LANGUAGES, type GlucoseUnit, type Lang } from "./i18n.ts";

/**
 * Personal settings (Excel tab "Instellingen"). Stored as one JSON document in
 * app_setting so a new setting only needs a default here, not a migration.
 *
 * The dose calculator settings (Excel "Voorgestelde dosis") are off by default.
 * The user chose (2026-12-17) to keep the Excel calculator as an opt-in aid that
 * only works with ratios entered by hand; see src/dose.ts.
 */
export interface Settings {
  /** Glucose thresholds in mmol/L (international consensus, Battelino et al. 2019). */
  veryLow: number;
  low: number;
  high: number;
  veryHigh: number;
  /** Upper bound of the tight range (TITR, 3.9-7.8). */
  tightHigh: number;
  /** Visual offsets inside the target range, in mmol/L. Only for the change tiles. */
  changeLowMargin: number;
  changeHighMargin: number;
  /**
   * Dashed guide lines in the glucose curves, in mmol/L. Display only; null follows low/high. The lower one is
   * never below `low`, so a low value always shows under the line.
   */
  lineLow: number | null;
  lineHigh: number | null;
  /** Fasting window, local "HH:MM". Mean sensor value in this window = fasting glucose. */
  fastingFrom: string;
  fastingTo: string;
  /** Window after eating/exercise in which peak and lowest value are searched. */
  windowHours: number;
  /** Rise after eating counted as a big peak (big_peak); half of it as a moderate rise (moderate_rise). */
  bigRise: number;
  /** Eating within this many hours after other eating counts as overlapping. */
  overlapHours: number;
  /** Optional fallback for recorded lunch walks without a measured duration. */
  lunchWalkMinutes: number;
  /** Duration of rapid-acting insulin, only used for the "insulin still active" notice. */
  rapidActionHours: number;
  /** Count carbs and insulin logged in the Libre app. Off when you log the same in Glidepath (else double). */
  includeLibreCarbsInsulin: boolean;
  /** Meal suggested for a Libre food event per part of day when the note names no known meal. */
  defaultMeals: DefaultMeals;
  mealWindows: Record<keyof DefaultMeals, {enabled:boolean; from:string; to:string}>;
  /**
   * Fill in the suggested meal for Libre food moments that have no logbook entry
   * yet (Excel "Standaardmaaltijd automatisch invullen"); its carbs then count,
   * marked as suggested. Off = only meals you confirm count.
   */
  prefillMeals: boolean;
  /** Weekly and daily check of the nutritional data (docs/nutrition-quality.md). Only prepares, never changes. */
  nutritionCheck: boolean;
  /** Daily check of the Libre and Suunto data (docs/source-audit.md). */
  sourceCheck: boolean;
  mealAssistant: MealAssistantSettings;
  /** Dose calculator (opt-in). */
  dose: DoseSettings;
  /** Fixed long-acting insulin dose that Glidepath logs every day at a set time (opt-in, src/basal-schedule.ts). */
  basalSchedule: BasalSchedule;
  /** Language of server texts (insights, descriptions) and of the app. */
  language: Lang;
  /**
   * Unit glucose is shown in. Display only: every stored value and every threshold above stays in
   * mmol/L, so switching never rewrites data (docs/i18n-server.md).
   */
  glucoseUnit: GlucoseUnit;
  /** Body profile for BMI, healthy ranges and age (src/body.ts). Every field is optional. */
  profile: Profile;
}

export interface Profile {
  /** YYYY-MM-DD; age is worked out from it, so it never goes stale. */
  birthDate: string | null;
  heightCm: number | null;
  /** Only used to pick the right body fat reference range. */
  sex: "male" | "female" | null;
  targetWeightKg: number | null;
}

export interface MealAssistantSettings {
  provider: "openai" | "anthropic";
  photoRecipe: boolean;
  quickSave: boolean;
}

export interface DefaultMeals {
  breakfast: string | null;
  lunch: string | null;
  dinner: string | null;
}

/**
 * defaultMeals used Dutch part-of-day names as keys until 2026-12 (Ontbijt, Lunch, Avondeten). Stored
 * settings and older clients may still send them, so both spellings are read; only the new ones are written.
 */
const OLD_MEAL_KEYS: Record<string, keyof DefaultMeals> = { Ontbijt: "breakfast", Lunch: "lunch", Avondeten: "dinner" };

const mealKey = (k: string): keyof DefaultMeals | null =>
  k === "breakfast" || k === "lunch" || k === "dinner" ? k : Object.hasOwn(OLD_MEAL_KEYS, k) ? OLD_MEAL_KEYS[k]! : null;

function migrateMeals(stored: unknown): Partial<DefaultMeals> {
  if (typeof stored !== "object" || stored === null) return {};
  const out: Partial<DefaultMeals> = {};
  const pairs = Object.entries(stored as Record<string, unknown>);
  const isOld = ([k]: [string, unknown]): boolean => Object.hasOwn(OLD_MEAL_KEYS, k);
  // Old keys first, so a new key stored next to an old one wins.
  for (const [k, v] of [...pairs.filter(isOld), ...pairs.filter((p) => !isOld(p))]) {
    const key = mealKey(k);
    if (key && (v === null || typeof v === "string")) out[key] = v;
  }
  return out;
}

export interface DoseRatio {
  /** Local "HH:MM" from which this ratio applies. The first must be 00:00. */
  from: string;
  /** Grams of carbs covered by 1 unit. */
  carbRatio: number | null;
  /** mmol/L drop per 1 unit. */
  correction: number | null;
}

export interface BasalSchedule {
  enabled: boolean;
  /** Insulin type from the catalogue; must be a long-acting (basal) type. */
  insulinTypeId: number | null;
  units: number | null;
  /** Local "HH:MM". */
  time: string;
  /** When the schedule was switched on: doses planned before this moment are never logged. */
  sinceUtc: number | null;
}

export interface DoseSettings {
  enabled: boolean;
  targetGlucose: number | null;
  roundTo: number;
  maxDose: number | null;
  negativeCorrection: boolean;
  ratios: DoseRatio[];
}

export const DEFAULT_SETTINGS: Settings = {
  veryLow: 3.0,
  low: 3.9,
  high: 10.0,
  veryHigh: 13.9,
  tightHigh: 7.8,
  changeLowMargin: 1.5,
  changeHighMargin: 1,
  lineLow: null,
  lineHigh: null,
  fastingFrom: "05:30",
  fastingTo: "07:00",
  windowHours: 3,
  bigRise: 4,
  overlapHours: 1.5,
  lunchWalkMinutes: 0,
  rapidActionHours: 4,
  includeLibreCarbsInsulin: true,
  defaultMeals: { breakfast: null, lunch: null, dinner: null },
  mealWindows: {
    breakfast:{enabled:true,from:"06:00",to:"10:30"},
    lunch:{enabled:true,from:"11:30",to:"14:30"},
    dinner:{enabled:true,from:"17:00",to:"20:30"},
  },
  prefillMeals: true,
  nutritionCheck: true,
  sourceCheck: true,
  mealAssistant: { provider: "openai", photoRecipe: false, quickSave: false },
  dose: {
    enabled: false,
    targetGlucose: null,
    roundTo: 0.5,
    maxDose: null,
    negativeCorrection: false,
    ratios: [
      { from: "00:00", carbRatio: null, correction: null },
      { from: "06:00", carbRatio: null, correction: null },
      { from: "11:00", carbRatio: null, correction: null },
      { from: "17:00", carbRatio: null, correction: null },
    ],
  },
  basalSchedule: { enabled: false, insulinTypeId: null, units: null, time: "22:00", sinceUtc: null },
  language: "nl",
  glucoseUnit: "mmol",
  profile: { birthDate: null, heightCm: null, sex: null, targetWeightKg: null },
};

export class SettingsError extends Error {}

const KEY = "settings";
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function hhmmToMinutes(s: string): number {
  const m = HHMM.exec(s);
  if (!m) throw new SettingsError(`invalid time "${s}", expected HH:MM`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function getSettings(db: Db, base: Partial<Settings> = {}): Settings {
  const row = db.prepare("SELECT value_json FROM app_setting WHERE key = ?").get(KEY) as { value_json: string } | undefined;
  const stored = row ? (JSON.parse(row.value_json) as Partial<Settings>) : {};
  const settings = {
    ...DEFAULT_SETTINGS,
    ...base,
    ...stored,
    mealAssistant: { ...DEFAULT_SETTINGS.mealAssistant, ...stored.mealAssistant },
    defaultMeals: { ...DEFAULT_SETTINGS.defaultMeals, ...migrateMeals(stored.defaultMeals) },
    mealWindows: { ...DEFAULT_SETTINGS.mealWindows, ...stored.mealWindows },
    dose: { ...DEFAULT_SETTINGS.dose, ...(stored.dose ?? {}) },
    basalSchedule: { ...DEFAULT_SETTINGS.basalSchedule, ...(stored.basalSchedule ?? {}) },
    profile: { ...DEFAULT_SETTINGS.profile, ...(stored.profile ?? {}) },
  };
  // An existing narrow target range may not fit the new visual defaults.
  // Keep the entire range neutral until the user chooses smaller margins.
  if (stored.changeLowMargin === undefined && stored.changeHighMargin === undefined && !hasNeutralBand(settings)) {
    settings.changeLowMargin = settings.changeHighMargin = 0;
  }
  return settings;
}

function hasNeutralBand(s: Settings) {
  return Math.round((s.low + s.changeLowMargin) * 100) < Math.round((s.high - s.changeHighMargin) * 100);
}

const optNum = (v: unknown, field: string, min: number, max: number): number | null =>
  v === null || v === undefined || v === "" ? null : num(v, field, min, max);

function parseDose(v: unknown): DoseSettings {
  if (typeof v !== "object" || v === null) throw new SettingsError("dose must be an object");
  const o = v as Record<string, unknown>;
  if (typeof o.enabled !== "boolean") throw new SettingsError("dose.enabled must be true or false");
  if (typeof o.negativeCorrection !== "boolean") throw new SettingsError("dose.negativeCorrection must be true or false");
  const roundTo = num(o.roundTo, "dose.roundTo", 0.1, 2);
  if (!Array.isArray(o.ratios) || o.ratios.length === 0 || o.ratios.length > 8) throw new SettingsError("dose.ratios must have 1 to 8 rows");
  const ratios = o.ratios.map((r, i): DoseRatio => {
    if (typeof r !== "object" || r === null) throw new SettingsError(`dose.ratios[${i}] is invalid`);
    const x = r as Record<string, unknown>;
    if (typeof x.from !== "string") throw new SettingsError(`dose.ratios[${i}].from must be HH:MM`);
    hhmmToMinutes(x.from);
    return { from: x.from, carbRatio: optNum(x.carbRatio, `dose.ratios[${i}].carbRatio`, 1, 100), correction: optNum(x.correction, `dose.ratios[${i}].correction`, 0.2, 20) };
  });
  if (ratios[0]!.from !== "00:00") throw new SettingsError("the first ratio row must start at 00:00");
  for (let i = 1; i < ratios.length; i++) {
    if (hhmmToMinutes(ratios[i]!.from) <= hhmmToMinutes(ratios[i - 1]!.from)) throw new SettingsError("ratio rows must be in increasing time order");
  }
  return {
    enabled: o.enabled,
    targetGlucose: optNum(o.targetGlucose, "dose.targetGlucose", 4, 12),
    roundTo,
    maxDose: optNum(o.maxDose, "dose.maxDose", 1, 100),
    negativeCorrection: o.negativeCorrection,
    ratios,
  };
}

function parseBasal(db: Db, v: unknown, cur: BasalSchedule, now: number): BasalSchedule {
  if (typeof v !== "object" || v === null) throw new SettingsError("basalSchedule must be an object");
  const o = v as Record<string, unknown>;
  if (typeof o.enabled !== "boolean") throw new SettingsError("basalSchedule.enabled must be true or false");
  if (typeof o.time !== "string") throw new SettingsError("basalSchedule.time must be HH:MM");
  hhmmToMinutes(o.time);
  const units = optNum(o.units, "basalSchedule.units", 0.5, 100);
  const id = o.insulinTypeId === null || o.insulinTypeId === undefined || o.insulinTypeId === "" ? null : Number(o.insulinTypeId);
  if (id !== null) {
    const t = Number.isSafeInteger(id) ? db.prepare("SELECT use_kind AS u FROM insulin_type WHERE id = ?").get(id) as { u: string } | undefined : undefined;
    if (!t) throw new SettingsError("basalSchedule: unknown insulin type");
    if (t.u !== "basal") throw new SettingsError("basalSchedule: choose a long-acting (basal) insulin");
    if (id!==cur.insulinTypeId || (o.enabled && (!cur.enabled || units!==cur.units || o.time!==cur.time)))
      requireAvailable(db,id,"basal");
  }
  if (o.enabled && (id === null || units === null)) throw new SettingsError("basalSchedule: choose the insulin and the units");
  // Switching on starts a new period: only doses planned from now on are logged, never history.
  const sinceUtc = o.enabled ? (cur.enabled && cur.sinceUtc !== null ? cur.sinceUtc : now) : null;
  return { enabled: o.enabled, insulinTypeId: id, units, time: o.time, sinceUtc };
}

function parseProfile(v: unknown, now: number): Profile {
  if (typeof v !== "object" || v === null) throw new SettingsError("profile must be an object");
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["birthDate", "heightCm", "sex", "targetWeightKg"].includes(k)) throw new SettingsError(`unknown profile field ${k}`);
  let birthDate: string | null = null;
  if (o.birthDate !== null && o.birthDate !== undefined && o.birthDate !== "") {
    const s = o.birthDate;
    const d = typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new SettingsError("profile.birthDate must be a date (YYYY-MM-DD)");
    const years = (now - d.getTime()) / (365.25 * 86_400_000);
    if (years < 10 || years > 110) throw new SettingsError("profile.birthDate must be between 10 and 110 years ago");
    birthDate = s as string;
  }
  if (o.sex !== null && o.sex !== undefined && o.sex !== "" && o.sex !== "male" && o.sex !== "female") throw new SettingsError("profile.sex must be male, female or empty");
  return {
    birthDate,
    heightCm: optNum(o.heightCm, "profile.heightCm", 100, 250),
    sex: o.sex === "male" || o.sex === "female" ? o.sex : null,
    targetWeightKg: optNum(o.targetWeightKg, "profile.targetWeightKg", 30, 250),
  };
}

const num = (v: unknown, field: string, min: number, max: number): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new SettingsError(`${field} must be a number between ${min} and ${max}`);
  }
  return Math.round(v * 100) / 100;
};

/** Validate a partial update against the current settings and store the result. */
export function updateSettings(db: Db, patch: Record<string, unknown>, base: Partial<Settings> = {}, now = Date.now()): Settings {
  const cur = getSettings(db, base);
  const next: Settings = { ...cur, defaultMeals: { ...cur.defaultMeals }, dose: { ...cur.dose } };
  const known = new Set(Object.keys(DEFAULT_SETTINGS));
  for (const [k, v] of Object.entries(patch)) {
    if (!known.has(k)) throw new SettingsError(`unknown setting ${k}`);
    switch (k) {
      case "veryLow": case "low": case "high": case "veryHigh": case "tightHigh":
        next[k] = num(v, k, 2, 25);
        break;
      case "changeLowMargin": case "changeHighMargin":
        next[k] = num(v, k, 0, 23);
        break;
      case "lineLow": case "lineHigh":
        next[k] = v === null ? null : num(v, k, 2, 25);
        break;
      case "fastingFrom": case "fastingTo":
        if (typeof v !== "string") throw new SettingsError(`${k} must be HH:MM`);
        hhmmToMinutes(v);
        next[k] = v;
        break;
      case "windowHours": next.windowHours = num(v, k, 1, 6); break;
      case "bigRise": next.bigRise = num(v, k, 1, 10); break;
      case "overlapHours": next.overlapHours = num(v, k, 0, 4); break;
      case "lunchWalkMinutes":
        if (!Number.isInteger(v)) throw new SettingsError("lunchWalkMinutes must be whole minutes");
        next.lunchWalkMinutes = num(v, k, 0, 180);
        break;
      case "rapidActionHours": next.rapidActionHours = num(v, k, 1, 8); break;
      case "includeLibreCarbsInsulin": case "prefillMeals": case "nutritionCheck": case "sourceCheck":
        if (typeof v !== "boolean") throw new SettingsError(`${k} must be true or false`);
        next[k] = v;
        break;
      case "mealAssistant": {
        const a = v as Record<string, unknown>;
        if (!a || typeof a !== "object" || Object.keys(a).length !== 3 ||
            (a.provider !== "openai" && a.provider !== "anthropic") ||
            typeof a.photoRecipe !== "boolean" || typeof a.quickSave !== "boolean" ||
            (a.photoRecipe && a.provider !== "openai")) throw new SettingsError("invalid meal assistant preferences");
        next.mealAssistant = { provider: a.provider, photoRecipe: a.photoRecipe, quickSave: a.quickSave };
        break;
      }
      case "dose":
        next.dose = parseDose(v);
        break;
      case "basalSchedule":
        next.basalSchedule = parseBasal(db, v, cur.basalSchedule, now);
        break;
      case "mealWindows": {
        if (!v || typeof v!=="object" || Array.isArray(v)) throw new SettingsError("invalid meal windows");
        for(const [part,range] of Object.entries(v)) {
          if(!Object.hasOwn(DEFAULT_SETTINGS.mealWindows,part) || !range || typeof range.enabled!=="boolean" ||
            typeof range.from!=="string" || typeof range.to!=="string" || hhmmToMinutes(range.from)>=hhmmToMinutes(range.to))
            throw new SettingsError("invalid meal window");
          next.mealWindows[part as keyof DefaultMeals]={enabled:range.enabled,from:range.from,to:range.to};
        }
        let last=0;
        for (const slot of [next.mealWindows.breakfast,next.mealWindows.lunch,next.mealWindows.dinner]) if(slot.enabled){
          if (hhmmToMinutes(slot.from)<last) throw new SettingsError("meal windows overlap");
          last=hhmmToMinutes(slot.to);
        }
        break;
      }
      case "defaultMeals": {
        if (typeof v !== "object" || v === null) throw new SettingsError("defaultMeals must be an object");
        for (const [part, name] of Object.entries(v)) {
          const key = mealKey(part);
          if (!key) throw new SettingsError(`unknown part of day ${part}`);
          if (name !== null && (typeof name !== "string" || name.length > 120)) throw new SettingsError(`defaultMeals.${part} must be a meal name or null`);
          next.defaultMeals[key] = name === "" ? null : (name as string | null);
        }
        break;
      }
      case "profile":
        next.profile = parseProfile(v, now);
        break;
      case "language":
        if (!(LANGUAGES as readonly unknown[]).includes(v)) throw new SettingsError(`language must be one of ${LANGUAGES.join(", ")}`);
        next.language = v as Lang;
        break;
      case "glucoseUnit":
        if (!(GLUCOSE_UNITS as readonly unknown[]).includes(v)) throw new SettingsError(`glucoseUnit must be one of ${GLUCOSE_UNITS.join(", ")}`);
        next.glucoseUnit = v as GlucoseUnit;
        break;
    }
  }
  if (!(next.veryLow < next.low && next.low < next.tightHigh && next.tightHigh <= next.high && next.high < next.veryHigh)) {
    throw new SettingsError("thresholds must increase: very low < low < tight upper bound <= high < very high");
  }
  if ((next.lineLow ?? next.low) < next.low) throw new SettingsError("the lower chart line cannot be below the lower limit");
  if ((next.lineLow ?? next.low) >= (next.lineHigh ?? next.high)) throw new SettingsError("the lower chart line must be below the upper chart line");
  if (!hasNeutralBand(next)) throw new SettingsError("colour margins must leave a neutral interval inside the target range");
  if (hhmmToMinutes(next.fastingFrom) >= hhmmToMinutes(next.fastingTo)) throw new SettingsError("fasting window must start before it ends");
  db.prepare(
    "INSERT INTO app_setting (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
  ).run(KEY, JSON.stringify(next), now);
  return next;
}
