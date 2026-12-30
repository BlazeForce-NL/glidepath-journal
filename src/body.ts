import type { Db } from "./db.ts";
import { RefDataError } from "./reference.ts";
import { toLocal } from "./analytics/time.ts";
import type { Profile } from "./settings.ts";

/**
 * Body measurements (docs/body.md): a weighing with optional body composition from a home scale or a
 * professional analysis (for example a Tanita in a sports clinic), and blood pressure.
 *
 * A weighing is still a journal entry of kind "weight"; its extra values live in the same data object, so
 * corrections, deletes, the export and the assistant's proposals work as before. Values that can be worked
 * out from others (fat mass from fat % and weight, BMI from height) are computed here and never stored, so a
 * correction of the weight cannot leave a stale derived value behind.
 *
 * Reference ranges are indicative and named with their source. Devices measure body composition differently
 * (bio-impedance depends on device, hydration and time of day), so composition changes are only compared
 * between measurements of the same device.
 */

export type BodyGroup = "basic" | "fat" | "muscle" | "water" | "metabolism" | "size" | "heart" | "segments";

export interface BodyField {
  key: string;
  min: number;
  max: number;
  int?: boolean;
  /** Decimals shown and stored. */
  digits: number;
  unit: "kg" | "%" | "kcal" | "years" | "bpm" | "cm" | "deg" | "index" | "lminm2";
  group: BodyGroup;
}

/** Optional values on a weighing, in the order the form shows them. */
export const BODY_FIELDS: readonly BodyField[] = [
  { key: "fatPct", min: 2, max: 75, digits: 1, unit: "%", group: "fat" },
  { key: "fatMassKg", min: 0.5, max: 250, digits: 1, unit: "kg", group: "fat" },
  { key: "subcutaneousFatPct", min: 1, max: 70, digits: 1, unit: "%", group: "fat" },
  { key: "visceralFat", min: 1, max: 59, digits: 1, unit: "index", group: "fat" },
  { key: "fatFreeMassKg", min: 15, max: 250, digits: 1, unit: "kg", group: "muscle" },
  { key: "muscleMassKg", min: 10, max: 200, digits: 1, unit: "kg", group: "muscle" },
  { key: "skeletalMuscleKg", min: 5, max: 120, digits: 1, unit: "kg", group: "muscle" },
  { key: "skeletalMusclePct", min: 10, max: 80, digits: 1, unit: "%", group: "muscle" },
  { key: "boneMassKg", min: 0.5, max: 10, digits: 1, unit: "kg", group: "muscle" },
  { key: "proteinPct", min: 5, max: 35, digits: 1, unit: "%", group: "muscle" },
  { key: "proteinKg", min: 2, max: 60, digits: 1, unit: "kg", group: "muscle" },
  { key: "waterPct", min: 20, max: 80, digits: 1, unit: "%", group: "water" },
  { key: "waterKg", min: 10, max: 150, digits: 1, unit: "kg", group: "water" },
  { key: "ecwKg", min: 3, max: 70, digits: 1, unit: "kg", group: "water" },
  { key: "icwKg", min: 5, max: 90, digits: 1, unit: "kg", group: "water" },
  { key: "bmrKcal", min: 500, max: 5000, int: true, digits: 0, unit: "kcal", group: "metabolism" },
  { key: "metabolicAge", min: 10, max: 110, int: true, digits: 0, unit: "years", group: "metabolism" },
  { key: "phaseAngle", min: 1, max: 15, digits: 1, unit: "deg", group: "metabolism" },
  { key: "waistCm", min: 40, max: 250, digits: 1, unit: "cm", group: "size" },
  { key: "hipCm", min: 50, max: 250, digits: 1, unit: "cm", group: "size" },
  { key: "heartRateBpm", min: 30, max: 220, int: true, digits: 0, unit: "bpm", group: "heart" },
  { key: "cardiacIndex", min: 0.5, max: 10, digits: 1, unit: "lminm2", group: "heart" },
  { key: "muscleArmRKg", min: 0.3, max: 20, digits: 1, unit: "kg", group: "segments" },
  { key: "muscleArmLKg", min: 0.3, max: 20, digits: 1, unit: "kg", group: "segments" },
  { key: "muscleLegRKg", min: 1, max: 40, digits: 1, unit: "kg", group: "segments" },
  { key: "muscleLegLKg", min: 1, max: 40, digits: 1, unit: "kg", group: "segments" },
  { key: "muscleTrunkKg", min: 5, max: 90, digits: 1, unit: "kg", group: "segments" },
  { key: "fatArmRKg", min: 0.1, max: 30, digits: 1, unit: "kg", group: "segments" },
  { key: "fatArmLKg", min: 0.1, max: 30, digits: 1, unit: "kg", group: "segments" },
  { key: "fatLegRKg", min: 0.1, max: 40, digits: 1, unit: "kg", group: "segments" },
  { key: "fatLegLKg", min: 0.1, max: 40, digits: 1, unit: "kg", group: "segments" },
  { key: "fatTrunkKg", min: 0.5, max: 120, digits: 1, unit: "kg", group: "segments" },
];

export const BODY_KEYS: readonly string[] = BODY_FIELDS.map((f) => f.key);
/** Keys a weighing may carry besides weightKg. */
export const WEIGHT_KEYS: readonly string[] = ["weightKg", "device", ...BODY_KEYS];
export const BLOOD_PRESSURE_KEYS: readonly string[] = ["systolic", "diastolic", "pulse", "arm"];
const MAX_DEVICE = 40;

const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

/** Validates the optional body values of a weighing and adds them to out. */
export function validateBodyValues(raw: Record<string, unknown>, out: Record<string, number | string>): void {
  for (const f of BODY_FIELDS) {
    const v = raw[f.key];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < f.min || v > f.max || (f.int && !Number.isInteger(v))) {
      throw new RefDataError(`${f.key} moet ${f.int ? "een heel getal " : ""}tussen ${f.min} en ${f.max} liggen`);
    }
    out[f.key] = round(v, f.digits);
  }
  const dev = raw.device;
  if (dev !== undefined && dev !== null && dev !== "") {
    if (typeof dev !== "string") throw new RefDataError("device moet tekst zijn");
    const clean = dev.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (clean.length > MAX_DEVICE) throw new RefDataError(`Apparaat is langer dan ${MAX_DEVICE} tekens`);
    if (clean) out.device = clean;
  }
  const w = typeof out.weightKg === "number" ? out.weightKg : null;
  const lessThanWeight = ["fatMassKg", "fatFreeMassKg", "muscleMassKg", "waterKg", "proteinKg", "skeletalMuscleKg"];
  for (const k of lessThanWeight) {
    const v = out[k];
    if (w !== null && typeof v === "number" && v >= w) throw new RefDataError(`${k} kan niet zwaarder zijn dan je gewicht`);
  }
}

/** Blood pressure: systolic and diastolic required (mmHg), pulse and arm optional. */
export function validateBloodPressure(raw: Record<string, unknown>, out: Record<string, number | string>): void {
  const int = (key: string, min: number, max: number, label: string): number | undefined => {
    const v = raw[key];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new RefDataError(`${label} moet een heel getal tussen ${min} en ${max} liggen`);
    return v;
  };
  const sys = int("systolic", 60, 260, "Bovendruk");
  const dia = int("diastolic", 30, 160, "Onderdruk");
  const pulse = int("pulse", 30, 220, "Hartslag");
  if (sys === undefined || dia === undefined) throw new RefDataError("Vul je bovendruk en onderdruk in (mmHg)");
  if (dia >= sys) throw new RefDataError("De onderdruk moet lager zijn dan de bovendruk");
  out.systolic = sys;
  out.diastolic = dia;
  if (pulse !== undefined) out.pulse = pulse;
  if (raw.arm !== undefined && raw.arm !== null && raw.arm !== "") {
    if (raw.arm !== "left" && raw.arm !== "right") throw new RefDataError("arm moet left of right zijn");
    out.arm = raw.arm;
  }
}

export type Status = "low" | "ok" | "high" | "veryHigh";

/** Age in whole years on a local date. */
export function ageOn(birthDate: string, date: string): number {
  const [by, bm, bd] = birthDate.split("-").map(Number) as [number, number, number];
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** WHO adult BMI classes. */
export function bmiStatus(bmi: number): Status {
  return bmi < 18.5 ? "low" : bmi < 25 ? "ok" : bmi < 30 ? "high" : "veryHigh";
}

/**
 * Healthy body fat % for adults by sex and age, Gallagher et al., Am J Clin Nutr 2000;72:694-701 (the ranges
 * Tanita prints too). Returns [low below, healthy below, high below]; above the last is very high.
 * Null outside 18-89 years or without sex.
 */
export function fatBands(sex: Profile["sex"], age: number | null): [number, number, number] | null {
  if (!sex || age === null || age < 18 || age > 89) return null;
  const band = age < 40 ? 0 : age < 60 ? 1 : 2;
  const men: [number, number, number][] = [[8, 20, 25], [11, 22, 28], [13, 25, 30]];
  const women: [number, number, number][] = [[21, 33, 39], [23, 34, 40], [24, 36, 42]];
  return (sex === "male" ? men : women)[band]!;
}

const bandStatus = (v: number, [lo, ok, hi]: [number, number, number]): Status => (v < lo ? "low" : v < ok ? "ok" : v < hi ? "high" : "veryHigh");

/**
 * Blood pressure class for one reading, ESC 2024 guideline: below 120/70 not elevated, up to 139/89
 * elevated, from 140/90 the hypertension range. One reading says little; the screen says so.
 */
export function bpStatus(sys: number, dia: number): Status {
  if (sys >= 140 || dia >= 90) return "veryHigh";
  if (sys >= 120 || dia >= 70) return "high";
  return "ok";
}

export interface Derived {
  bmi?: number;
  fatPct?: number;
  fatMassKg?: number;
  fatFreeMassKg?: number;
  proteinKg?: number;
  waterKg?: number;
  waterPct?: number;
  muscleRatePct?: number;
  ffmi?: number;
  appendicularMuscleKg?: number;
  smi?: number;
  ecwPct?: number;
  waistToHeight?: number;
  waistToHip?: number;
}

/** Values worked out from a weighing and the profile. Measured values always win over derived ones. */
export function derive(d: Record<string, unknown>, heightCm: number | null): Derived {
  const n = (k: string): number | null => (typeof d[k] === "number" ? (d[k] as number) : null);
  const w = n("weightKg");
  const out: Derived = {};
  if (w === null) return out;
  const m = heightCm ? heightCm / 100 : null;
  if (m) out.bmi = round(w / (m * m), 1);
  const fatPct = n("fatPct") ?? (n("fatMassKg") !== null ? (n("fatMassKg")! / w) * 100 : null);
  const fatKg = n("fatMassKg") ?? (fatPct !== null ? (w * fatPct) / 100 : null);
  if (fatPct !== null) out.fatPct = round(fatPct, 1);
  if (fatKg !== null) out.fatMassKg = round(fatKg, 1);
  const ffm = n("fatFreeMassKg") ?? (fatKg !== null ? w - fatKg : null);
  if (ffm !== null) out.fatFreeMassKg = round(ffm, 1);
  const protein = n("proteinKg") ?? (n("proteinPct") !== null ? (w * n("proteinPct")!) / 100 : null);
  if (protein !== null) out.proteinKg = round(protein, 1);
  const ecw = n("ecwKg"), icw = n("icwKg");
  const waterKg = n("waterKg") ?? (n("waterPct") !== null ? (w * n("waterPct")!) / 100 : ecw !== null && icw !== null ? ecw + icw : null);
  if (waterKg !== null) out.waterKg = round(waterKg, 1);
  const waterPct = n("waterPct") ?? (waterKg !== null ? (waterKg / w) * 100 : null);
  if (waterPct !== null) out.waterPct = round(waterPct, 1);
  if (n("muscleMassKg") !== null) out.muscleRatePct = round((n("muscleMassKg")! / w) * 100, 1);
  if (m && ffm !== null) out.ffmi = round(ffm / (m * m), 1);
  const limbs = ["muscleArmRKg", "muscleArmLKg", "muscleLegRKg", "muscleLegLKg"].map(n);
  if (limbs.every((x) => x !== null)) {
    const asm = (limbs as number[]).reduce((a, b) => a + b, 0);
    out.appendicularMuscleKg = round(asm, 1);
    if (m) out.smi = round(asm / (m * m), 1);
  }
  if (ecw !== null && icw !== null) out.ecwPct = round((ecw / (ecw + icw)) * 100, 1);
  if (n("waistCm") !== null && heightCm) out.waistToHeight = round(n("waistCm")! / heightCm, 2);
  if (n("waistCm") !== null && n("hipCm") !== null) out.waistToHip = round(n("waistCm")! / n("hipCm")!, 2);
  return out;
}

/** Indicative status per value that has a well-known adult reference. */
export function statuses(v: Record<string, unknown>, profile: { sex: Profile["sex"]; age: number | null }): Record<string, Status> {
  const out: Record<string, Status> = {};
  const n = (k: string): number | null => (typeof v[k] === "number" ? (v[k] as number) : null);
  if (n("bmi") !== null) out.bmi = bmiStatus(n("bmi")!);
  const bands = fatBands(profile.sex, profile.age);
  if (bands && n("fatPct") !== null) out.fatPct = bandStatus(n("fatPct")!, bands);
  // Tanita visceral fat rating 1-59: 1-12 healthy, 13+ high. Other brands use their own scale.
  if (n("visceralFat") !== null) out.visceralFat = n("visceralFat")! <= 12.5 ? "ok" : "high";
  // Waist-to-height ratio: below 0.5 healthy, 0.5-0.59 raised, 0.6+ high (Ashwell; NICE 2022).
  if (n("waistToHeight") !== null) out.waistToHeight = n("waistToHeight")! < 0.5 ? "ok" : n("waistToHeight")! < 0.6 ? "high" : "veryHigh";
  if (n("metabolicAge") !== null && profile.age !== null) out.metabolicAge = n("metabolicAge")! <= profile.age ? "ok" : "high";
  return out;
}

export interface Measurement {
  id: number;
  date: string;
  time: string;
  occurredUtc: number;
  device: string | null;
  text: string;
  /** Measured values plus derived ones (derived only where nothing was measured). */
  values: Record<string, number>;
  /** Keys that were computed, not measured. */
  derived: string[];
  status: Record<string, Status>;
}

export interface BloodPressureReading {
  id: number;
  date: string;
  time: string;
  systolic: number;
  diastolic: number;
  pulse: number | null;
  text: string;
  status: Status;
}

export interface BodySummary {
  profile: Profile & { age: number | null };
  /** Healthy weight for the height (BMI 18.5-25), null without height. */
  healthyWeight: { min: number; max: number } | null;
  measurements: Measurement[];
  latest: Measurement | null;
  /** Previous measurement with the same device as the latest, for changes in composition. */
  previousSameDevice: Measurement | null;
  /** Previous weighing on any device (weight is comparable between scales). */
  previousWeight: { date: string; kg: number } | null;
  devices: string[];
  bloodPressure: {
    readings: BloodPressureReading[];
    average: { systolic: number; diastolic: number; pulse: number | null; count: number; status: Status } | null;
  };
}

type Row = { id: number; t: number; kind: string; text: string; data_json: string };

/** Body measurements and blood pressure in [fromUtc, toUtc), newest first. */
export function bodySummary(db: Db, tz: string, fromUtc: number, toUtc: number, profile: Profile, today: string): BodySummary {
  const age = profile.birthDate ? ageOn(profile.birthDate, today) : null;
  const rows = db
    .prepare(
      `SELECT id, occurred_utc AS t, kind, text, data_json FROM journal_entry
        WHERE kind IN ('weight', 'blood_pressure') AND deleted_at IS NULL AND occurred_utc >= ? AND occurred_utc < ?
        ORDER BY occurred_utc DESC LIMIT 2000`,
    )
    .all(fromUtc, toUtc) as Row[];
  const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
  const measurements: Measurement[] = [];
  const readings: BloodPressureReading[] = [];
  for (const r of rows) {
    const d = JSON.parse(r.data_json) as Record<string, unknown>;
    const loc = toLocal(r.t, tz);
    if (r.kind === "blood_pressure") {
      if (typeof d.systolic !== "number" || typeof d.diastolic !== "number") continue;
      readings.push({
        id: r.id, date: loc.date, time: hhmm(loc.minute), systolic: d.systolic, diastolic: d.diastolic,
        pulse: typeof d.pulse === "number" ? d.pulse : null, text: r.text, status: bpStatus(d.systolic, d.diastolic),
      });
      continue;
    }
    if (typeof d.weightKg !== "number") continue;
    const values: Record<string, number> = {};
    for (const [k, v] of Object.entries(d)) if (typeof v === "number") values[k] = v;
    const der = derive(d, profile.heightCm);
    const derived: string[] = [];
    for (const [k, v] of Object.entries(der)) {
      if (values[k] === undefined && typeof v === "number") {
        values[k] = v;
        derived.push(k);
      }
    }
    const measuredAge = profile.birthDate ? ageOn(profile.birthDate, loc.date) : null;
    measurements.push({
      id: r.id, date: loc.date, time: hhmm(loc.minute), occurredUtc: r.t,
      device: typeof d.device === "string" ? d.device : null, text: r.text, values, derived,
      status: statuses(values, { sex: profile.sex, age: measuredAge }),
    });
  }
  const latest = measurements[0] ?? null;
  const previousSameDevice = latest ? measurements.slice(1).find((m) => m.device === latest.device) ?? null : null;
  const prevW = measurements[1];
  const m = profile.heightCm ? profile.heightCm / 100 : null;
  let average: BodySummary["bloodPressure"]["average"] = null;
  if (readings.length) {
    const avg = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const pulses = readings.map((r) => r.pulse).filter((p): p is number => p !== null);
    const s = avg(readings.map((r) => r.systolic)), di = avg(readings.map((r) => r.diastolic));
    average = { systolic: s, diastolic: di, pulse: pulses.length ? avg(pulses) : null, count: readings.length, status: bpStatus(s, di) };
  }
  return {
    profile: { ...profile, age },
    healthyWeight: m ? { min: round(18.5 * m * m, 1), max: round(24.9 * m * m, 1) } : null,
    measurements,
    latest,
    previousSameDevice,
    previousWeight: prevW ? { date: prevW.date, kg: prevW.values.weightKg! } : null,
    devices: [...new Set(measurements.map((x) => x.device).filter((x): x is string => x !== null))],
    bloodPressure: { readings, average },
  };
}
