import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inTransaction, type Db } from "../db.ts";
import { deletedPeriods } from "../tombstone.ts";
import { localStartUtc, toLocal } from "../analytics/time.ts";
import { resolveWatches } from "../wearables/resolve.ts";
import { parseOffsetMinutes } from "../lib/time.ts";

/**
 * Suunto data as returned by the Suunto connector (suunto.mcp.visin.ch, official Suunto Cloud API),
 * passed on by Claude through the import_suunto_data MCP tool or uploaded as a bundle file.
 * See docs/suunto.md.
 *
 * The input uses the connector's own field names, so Claude can pass results on unchanged:
 * - workouts:        suunto_get_workout results (or suunto_list_workouts items), optional samples
 * - daily_activity:  suunto_daily_activity "days"
 * - activity_days:   suunto_activity_samples points with resolution "day"
 * - activity_hours:  suunto_activity_samples points with resolution "hour"
 * - activity_samples: suunto_activity_samples points with resolution "raw" (heart rate only)
 * - movement_samples and recovery_samples: separate original watch timestamps
 * - recovery_days:   suunto_recovery points with resolution "day"
 * - recovery_hours:  suunto_recovery points with resolution "hour"
 * - sleeps:          suunto_sleep "sleeps"
 *
 * Metric units only. Identifiers (device serial, exercise id) and positions (GPS) are removed before
 * anything is stored, including the raw copy.
 */
export const SUUNTO_API_IMPORTER_VERSION = "suunto-mcp/3";
export const SUUNTO_BUNDLE_FORMAT = "glidepath-suunto-bundle/1";

export const SECTIONS = ["workouts", "daily_activity", "activity_days", "activity_hours", "activity_samples", "movement_samples", "recovery_samples", "recovery_days", "recovery_hours", "sleeps"] as const;
export type Section = (typeof SECTIONS)[number];
export const MAX_ITEMS: Record<Section, number> = {
  workouts: 60,
  daily_activity: 400,
  activity_days: 400,
  activity_hours: 24 * 31,
  activity_samples: 600,
  movement_samples: 5000,
  recovery_samples: 2000,
  recovery_days: 400,
  recovery_hours: 24 * 31,
  sleeps: 600,
};
const STREAMS = ["altitude", "speed", "cadence", "power", "temperature", "distance", "pace"] as const;
const MAX_STREAM_POINTS = 5000;
const MATCH_JSON_WINDOW_MS = 2 * 60_000;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export class SuuntoInputError extends Error {}

export interface SuuntoImportSummary {
  jobId: number;
  sourceType: "suunto_api";
  fileName: string;
  status: "ok" | "partial" | "failed";
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  rowsRejected: number;
  report: {
    workouts: { new: number; enriched: number; updated: number; unchanged: number };
    days: number;
    hours: number;
    heartRateSamples: number;
    movementSamples: number;
    recoverySamples: number;
    sleeps: { new: number; updated: number };
    rejected: { section: string; index: number; reason: string }[];
    warnings: string[];
    /** Items in a period deleted for good, not imported. */
    skippedDeleted?: number;
  };
}

// ---------- sanitising ----------

const DROP = /serial|position|location|latitude|longitude|^lat$|^lon$|^lng$|exercise_id|^gear_id$/i;

/** Removes identifiers and positions at any depth. */
export function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!isObj(value)) return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROP.test(k)) continue;
    out[k] = sanitize(v);
  }
  return out;
}

// ---------- field helpers ----------

class ItemError extends Error {}

function num(o: Json, key: string, min: number, max: number): number | null {
  const v = o[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ItemError(`${key} is not a number`);
  if (v < min || v > max) throw new ItemError(`${key} ${v} outside ${min}..${max}`);
  return v;
}

function int(o: Json, key: string, min: number, max: number): number | null {
  const v = num(o, key, min, max);
  return v === null ? null : Math.round(v);
}

function str(o: Json, key: string, max = 200): string | null {
  const v = o[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new ItemError(`${key} is not text`);
  return v.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, max) || null;
}

/** ISO 8601 with an explicit offset; the connector always sends one. */
function instant(o: Json, key: string): { utc: number; offset: number; local: string } {
  const v = o[key];
  if (typeof v !== "string") throw new ItemError(`${key} missing`);
  const offset = parseOffsetMinutes(v);
  const utc = Date.parse(v);
  if (offset === null || !Number.isFinite(utc)) throw new ItemError(`${key} must be ISO 8601 with offset, got "${v.slice(0, 40)}"`);
  return { utc, offset, local: v.replace(/(Z|[+-]\d{2}:?\d{2})$/, "") };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function date(o: Json, key: string): string {
  const v = o[key];
  if (typeof v !== "string" || !DATE.test(v)) throw new ItemError(`${key} must be YYYY-MM-DD`);
  return v;
}

function sub(o: Json, key: string): Json {
  const v = o[key];
  return isObj(v) ? v : {};
}

/**
 * Only metric bundles are accepted (review GP-020). A units marker that is not an object, or any
 * non-metric value, refuses the item instead of reading miles as kilometres.
 */
function checkUnits(o: Json): void {
  const u = o["units"];
  if (u === undefined || u === null) return;
  if (typeof u === "string") {
    if (u.toLowerCase() !== "metric") throw new ItemError("only metric units are supported");
    return;
  }
  if (!isObj(u)) throw new ItemError("units must be an object or \"metric\"");
  const allowed: Record<string, string[]> = { distance: ["km"], temperature: ["°C", "C"], speed: ["km/h"], altitude: ["m"], ascent: ["m"], system: ["metric"] };
  for (const [k, v] of Object.entries(u)) {
    const ok = allowed[k];
    if (ok && !ok.includes(String(v))) throw new ItemError(`only metric units are supported (${k} in ${ok[0]})`);
    if (!ok && /mile|mi\b|ft|feet|yard|°f|fahrenheit|imperial|lb/i.test(String(v))) throw new ItemError(`only metric units are supported (${k})`);
  }
}

/** Stream points: [{t, v}] (connector) or [[t, v]] (compact). t = seconds from the start. */
function points(raw: unknown, min: number, max: number): { t: number; v: number }[] {
  const list = isObj(raw) ? raw["points"] : raw;
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_STREAM_POINTS) throw new ItemError(`stream has more than ${MAX_STREAM_POINTS} points`);
  const out: { t: number; v: number }[] = [];
  for (const p of list) {
    const t = Array.isArray(p) ? p[0] : isObj(p) ? p["t"] : undefined;
    const v = Array.isArray(p) ? p[1] : isObj(p) ? p["v"] : undefined;
    if (typeof t !== "number" || typeof v !== "number" || !Number.isFinite(t) || !Number.isFinite(v)) continue;
    if (t < 0 || t > 7 * 86400 || v < min || v > max) continue;
    out.push({ t, v });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------- parsing per section ----------

export interface ParsedWorkout {
  key: string;
  sport: string | null;
  activityCode: number | null;
  title: string | null;
  start: { utc: number; offset: number; local: string };
  durationS: number;
  /** Start to end incl. pauses, only when longer than durationS. */
  elapsedS: number | null;
  distanceM: number | null;
  ascentM: number | null;
  descentM: number | null;
  energyKcal: number | null;
  steps: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgSpeed: number | null;
  maxSpeed: number | null;
  avgPower: number | null;
  avgCadence: number | null;
  avgTemp: number | null;
  pte: number | null;
  peakEpoc: number | null;
  feeling: number | null;
  recoveryH: number | null;
  vo2max: number | null;
  deviceModel: string | null;
  deviceSw: string | null;
  details: Json;
  hr: { t: number; v: number }[];
  streams: Partial<Record<(typeof STREAMS)[number], { t: number; v: number }[]>>;
  hasDetails: boolean;
}

const STREAM_RANGE: Record<(typeof STREAMS)[number], [number, number]> = {
  altitude: [-500, 9000],
  speed: [0, 200],
  cadence: [0, 300],
  power: [0, 3000],
  temperature: [-40, 70],
  pace: [0, 1440],
  distance: [0, 2000],
};

export function parseWorkout(o: Json): ParsedWorkout {
  checkUnits(o);
  const key = str(o, "workout_key", 40);
  if (!key || !/^[0-9a-f]{24}$/.test(key)) throw new ItemError("workout_key must be 24 hex characters");
  const start = instant(o, "start");
  let durationS = num(o, "duration_s", 0, 7 * 86400);
  // Elapsed time (start to end, pauses included) is kept apart from the active duration (GP-020).
  const endUtc = typeof o["end"] === "string" ? instant(o, "end").utc : null;
  if (endUtc !== null && endUtc < start.utc) throw new ItemError("end is before start");
  const elapsedS = endUtc !== null ? (endUtc - start.utc) / 1000 : null;
  if (durationS === null) durationS = elapsedS;
  if (durationS === null || durationS < 0) throw new ItemError("duration_s missing");
  const summary = sub(o, "summary");
  const fitness = sub(o, "fitness");
  const gear = sub(summary, "gear");
  const samples = sub(o, "samples");
  const hrRaw = samples["heart_rate"] ?? o["hr"];
  const streams: ParsedWorkout["streams"] = {};
  for (const s of STREAMS) {
    const raw = samples[s];
    if (isObj(raw) && (s === "pace" || s === "distance") && raw.unit != null && raw.unit !== (s === "pace" ? "min/km" : "km")) throw new ItemError("unexpected stream unit");
    if (raw === undefined) continue;
    const pts = points(raw, ...STREAM_RANGE[s]);
    if (pts.length) streams[s] = pts;
  }
  const distanceKm = num(o, "distance", 0, 2000);
  const details: Json = {};
  for (const k of ["description", "min_altitude", "max_altitude", "avg_cadence", "max_cadence", "avg_pace", "summary", "intensity", "fitness", "weather", "dive", "swimming", "ski", "laps", "available_data"]) {
    if (o[k] !== undefined) details[k] = o[k];
  }
  if (isObj(details["summary"])) delete (details["summary"] as Json)["gear"];
  const hasDetails = ["summary", "intensity", "fitness", "laps"].some((k) => o[k] !== undefined);
  return {
    key,
    sport: str(o, "sport", 60),
    activityCode: int(o, "activity_id", 0, 10_000),
    title: str(o, "name", 120),
    start,
    durationS,
    elapsedS: elapsedS !== null && elapsedS > durationS ? elapsedS : null,
    distanceM: distanceKm === null ? null : Math.round(distanceKm * 1000),
    ascentM: num(o, "ascent", 0, 20_000),
    descentM: num(o, "descent", 0, 20_000),
    energyKcal: num(o, "energy_kcal", 0, 30_000),
    steps: int(o, "steps", 0, 500_000),
    avgHr: num(o, "avg_hr", 20, 250),
    maxHr: num(o, "max_hr", 20, 260),
    avgSpeed: num(o, "avg_speed", 0, 300),
    maxSpeed: num(o, "max_speed", 0, 400),
    avgPower: num(summary, "avg_power_w", 0, 3000),
    avgCadence: num(o, "avg_cadence", 0, 300) ?? num(summary, "avg_cadence_rpm", 0, 300),
    avgTemp: num(summary, "avg_temperature", -40, 70),
    pte: num(summary, "pte", 0, 6),
    peakEpoc: num(summary, "peak_epoc", 0, 1000),
    feeling: int(summary, "feeling", 1, 5),
    recoveryH: num(o, "recovery_time_h", 0, 500),
    vo2max: num(fitness, "vo2_max", 5, 100) ?? num(fitness, "estimated_vo2_max", 5, 100),
    deviceModel: str(gear, "name", 60),
    deviceSw: str(gear, "software_version", 40),
    details: sanitize(details) as Json,
    hr: points(hrRaw, 20, 250),
    streams,
    hasDetails,
  };
}

interface DayValues {
  date: string;
  steps?: number | null;
  energy_kcal?: number | null;
  hr_avg?: number | null;
  hr_min?: number | null;
  hr_max?: number | null;
  spo2_pct?: number | null;
  hrv_ms?: number | null;
  balance_min?: number | null;
  balance_avg?: number | null;
  balance_max?: number | null;
  stress_relaxing?: number | null;
  stress_active?: number | null;
  stress_passive?: number | null;
  stress_stressful?: number | null;
}

function activityValues(o: Json): Omit<DayValues, "date"> {
  return {
    hr_avg: num(o, "hr_avg", 20, 250),
    hr_min: num(o, "hr_min", 20, 250),
    hr_max: num(o, "hr_max", 20, 260),
    steps: int(o, "steps", 0, 500_000),
    energy_kcal: num(o, "energy_kcal", 0, 30_000),
    spo2_pct: num(o, "spo2_pct", 50, 100),
    hrv_ms: num(o, "hrv_ms", 1, 500),
  };
}

function recoveryValues(o: Json): Omit<DayValues, "date"> {
  const st = sub(o, "stress_states");
  return {
    balance_min: num(o, "balance_pct_min", 0, 100),
    balance_avg: num(o, "balance_pct_avg", 0, 100),
    balance_max: num(o, "balance_pct_max", 0, 100),
    stress_relaxing: int(st, "relaxing", 0, 10_000) ?? 0,
    stress_active: int(st, "active", 0, 10_000) ?? 0,
    stress_passive: int(st, "passive", 0, 10_000) ?? 0,
    stress_stressful: int(st, "stressful", 0, 10_000) ?? 0,
  };
}

export interface ParsedSleep {
  start: { utc: number; offset: number; local: string };
  endUtc: number;
  wakeDate: string;
  isNap: boolean;
  durationS: number;
  deepS: number | null;
  lightS: number | null;
  remS: number | null;
  hrAvg: number | null;
  hrMin: number | null;
  hrvAvg: number | null;
  spo2Max: number | null;
  quality: number | null;
  feeling: number | null;
  onsetS: number | null;
  awakeS: number | null;
}

export function parseSleep(o: Json): ParsedSleep {
  const start = instant(o, "bedtime_start");
  const end = instant(o, "bedtime_end");
  if (end.utc <= start.utc || end.utc - start.utc > 24 * 3600_000) throw new ItemError("bedtime_end must be after bedtime_start, within 24 hours");
  const wake = typeof o["date"] === "string" ? date(o, "date") : end.local.slice(0, 10);
  return {
    start,
    endUtc: end.utc,
    wakeDate: wake,
    isNap: o["is_nap"] === true,
    durationS: num(o, "duration_s", 0, 86400) ?? (end.utc - start.utc) / 1000,
    deepS: num(o, "deep_s", 0, 86400),
    lightS: num(o, "light_s", 0, 86400),
    remS: num(o, "rem_s", 0, 86400),
    hrAvg: num(o, "hr_avg", 20, 250),
    hrMin: num(o, "hr_min", 20, 250),
    hrvAvg: num(o, "hrv_avg_ms", 1, 500),
    spo2Max: num(o, "spo2_max_pct", 50, 100),
    quality: num(o, "quality_score", 0, 100),
    feeling: int(o, "feeling", 1, 5),
    onsetS: num(o, "sleep_onset_latency_s", 0, 86400),
    awakeS: num(o, "awake_after_sleep_onset_s", 0, 86400),
  };
}

// ---------- import ----------

export interface SuuntoImportOptions {
  rawDir: string;
  timeZone: string;
  /** Shown in the import history, e.g. "mcp:import_suunto_data" or the uploaded file name. */
  fileName: string;
  now?: () => number;
}

/** Validates the top level and returns the sections that are present. */
export function readBundle(input: unknown): Partial<Record<Section, Json[]>> {
  if (!isObj(input)) throw new SuuntoInputError("expected an object with sections");
  const out: Partial<Record<Section, Json[]>> = {};
  let any = false;
  for (const s of SECTIONS) {
    const v = input[s];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v)) throw new SuuntoInputError(`${s} must be an array`);
    if (v.length > MAX_ITEMS[s]) throw new SuuntoInputError(`${s}: at most ${MAX_ITEMS[s]} items per call`);
    // Non-objects are kept here and rejected item by item, so they are counted (GP-019).
    out[s] = v as Json[];
    any = any || v.length > 0;
  }
  if (!any) throw new SuuntoInputError(`nothing to import: pass at least one of ${SECTIONS.join(", ")}`);
  return out;
}

export function looksLikeSuuntoBundle(text: string): boolean {
  return /^\s*\{/.test(text) && text.slice(0, 2048).includes(SUUNTO_BUNDLE_FORMAT);
}

const DAY_COLS = ["steps", "energy_kcal", "hr_avg", "hr_min", "hr_max", "spo2_pct", "hrv_ms", "balance_min", "balance_avg", "balance_max", "stress_relaxing", "stress_active", "stress_passive", "stress_stressful"] as const;

export function importSuuntoData(db: Db, input: unknown, opts: SuuntoImportOptions): SuuntoImportSummary {
  const now = opts.now ?? Date.now;
  const sections = readBundle(input);
  const gone = deletedPeriods(db);
  const clean = sanitize({ format: SUUNTO_BUNDLE_FORMAT, ...sections, activity_samples: undefined, movement_samples: undefined, recovery_samples: undefined }) as Json;
  const report: SuuntoImportSummary["report"] = {
    workouts: { new: 0, enriched: 0, updated: 0, unchanged: 0 },
    days: 0,
    hours: 0,
    heartRateSamples: 0,
    movementSamples: 0,
    recoverySamples: 0,
    sleeps: { new: 0, updated: 0 },
    rejected: [],
    warnings: [],
  };
  let total = 0;
  // The count covers every rejected item; only the first 50 are listed (GP-019).
  let rejectedCount = 0;
  const reject = (section: string, index: number, err: unknown) => {
    if (!(err instanceof ItemError)) throw err;
    rejectedCount++;
    if (report.rejected.length < 50) report.rejected.push({ section, index, reason: err.message });
    else if (rejectedCount === 51) report.warnings.push("more rejected items not listed; see the count");
  };
  for (const sec of SECTIONS) {
    const list = sections[sec];
    if (!list) continue;
    const objs: Json[] = [];
    list.forEach((o, i) => {
      if (isObj(o)) objs.push(o);
      else {
        total++;
        reject(sec, i, new ItemError("item is not an object"));
      }
    });
    sections[sec] = objs;
  }

  // Parse everything before writing, so a bad item never leaves half a job behind.
  const workouts: ParsedWorkout[] = [];
  (sections.workouts ?? []).forEach((o, i) => {
    total++;
    try {
      workouts.push(parseWorkout(o));
    } catch (e) {
      reject("workouts", i, e);
    }
  });
  const sleeps: ParsedSleep[] = [];
  (sections.sleeps ?? []).forEach((o, i) => {
    total++;
    try {
      sleeps.push(parseSleep(o));
    } catch (e) {
      reject("sleeps", i, e);
    }
  });
  const days = new Map<string, DayValues>();
  const merge = (d: string, v: Omit<DayValues, "date">) => days.set(d, { ...(days.get(d) ?? { date: d }), ...stripNull(v) });
  (sections.daily_activity ?? []).forEach((o, i) => {
    total++;
    try {
      merge(date(o, "date"), { steps: int(o, "steps", 0, 500_000), energy_kcal: num(o, "energy_kcal", 0, 30_000) });
    } catch (e) {
      reject("daily_activity", i, e);
    }
  });
  (sections.activity_days ?? []).forEach((o, i) => {
    total++;
    try {
      const v = activityValues(o);
      const d = instant(o, "start").local.slice(0, 10);
      // Steps and energy from suunto_daily_activity win; fill them from here only when missing.
      const prev = days.get(d);
      merge(d, { ...v, steps: prev?.steps ?? v.steps, energy_kcal: prev?.energy_kcal ?? v.energy_kcal });
    } catch (e) {
      reject("activity_days", i, e);
    }
  });
  (sections.recovery_days ?? []).forEach((o, i) => {
    total++;
    try {
      merge(instant(o, "start").local.slice(0, 10), recoveryValues(o));
    } catch (e) {
      reject("recovery_days", i, e);
    }
  });
  const heart = new Map<number, { avg: number; min: number | null; max: number | null }>();
  (sections.activity_samples ?? []).forEach((o, i) => {
    total++;
    try {
      const start = instant(o, "start").utc;
      if (o["end"] != null || o["samples"] !== 1) throw new ItemError("expected one raw watch sample");
      const avg = num(o, "hr_avg", 20, 250);
      if (avg === null) throw new ItemError("missing hr_avg");
      if (heart.has(start)) throw new ItemError("duplicate sample time in this bundle");
      heart.set(start, { avg, min: num(o, "hr_min", 20, 250), max: num(o, "hr_max", 20, 260) });
    } catch (e) {
      reject("activity_samples", i, e);
    }
  });
  // The provider may return movement without a heart rate at that instant.
  // Never synthesize one signal from the other or retain arbitrary raw fields.
  const detail: {utc:number; kind:"movement"|"recovery"; steps:number|null; kcal:number|null; balance:number|null; code:number|null}[] = [];
  for (const section of ["movement_samples","recovery_samples"] as const) {
    const seen = new Set<number>();
    const movement = section === "movement_samples";
    const copy: Json[] = [];
    for (const [i,o] of (sections[section] ?? []).entries()) {
      total++;
      try {
        const utc = instant(o,"start").utc;
        if(o.samples !== 1 || o.end != null || seen.has(utc)) throw new ItemError("expected a single unique raw point");
        const steps = movement ? int(o,"steps",0,500000) : null;
        const kcal = movement ? num(o,"energy_kcal",0,30000) : null;
        const balance = !movement ? num(o,"balance_pct_avg",0,100) : null;
        const code = !movement ? num(o,"stress_state",0,4) : null;
        if ((code !== null && !Number.isInteger(code)) || [steps,kcal,balance,code].every(x=>x===null)) throw new ItemError("missing or invalid watch value");
        seen.add(utc);
        detail.push({utc,kind:movement?"movement":"recovery",steps,kcal,balance,code});
        if(!gone.has(utc)) copy.push({start:new Date(utc).toISOString(),samples:1,...(movement?{steps,energy_kcal:kcal}:{balance_pct_avg:balance,stress_state:code})});
      } catch(e) { reject(section,i,e); }
    }
    if (sections[section]) clean[section] = copy;
  }
  const hours = new Map<number, DayValues & { local: string }>();
  const mergeHour = (o: Json, v: Omit<DayValues, "date">) => {
    const st = instant(o, "start");
    const prev = hours.get(st.utc);
    hours.set(st.utc, { ...(prev ?? { date: st.local.slice(0, 10), local: st.local }), ...stripNull(v) });
  };
  (sections.activity_hours ?? []).forEach((o, i) => {
    total++;
    try {
      mergeHour(o, activityValues(o));
    } catch (e) {
      reject("activity_hours", i, e);
    }
  });
  (sections.recovery_hours ?? []).forEach((o, i) => {
    total++;
    try {
      mergeHour(o, recoveryValues(o));
    } catch (e) {
      reject("recovery_hours", i, e);
    }
  });

  // Raw samples can include unrelated activity metrics. Retain only validated
  // watch HR fields, excluding deleted periods even in the protected copy.
  if (sections.activity_samples) {
    clean.activity_samples = [...heart].filter(([utc]) => !gone.has(utc)).map(([utc, p]) => ({
      start: new Date(utc).toISOString(), hr_avg: p.avg, hr_min: p.min, hr_max: p.max, samples: 1,
    }));
  }
  const text = JSON.stringify(clean);
  const sha = createHash("sha256").update(text).digest("hex");
  mkdirSync(opts.rawDir, { recursive: true, mode: 0o700 });
  const rawPath = join(opts.rawDir, `${sha}.suunto.json`);
  if (!existsSync(rawPath)) {
    writeFileSync(rawPath, text, { mode: 0o600 });
    chmodSync(rawPath, 0o600);
  }

  return inTransaction(db, () => {
    const t = now();
    const job = db
      .prepare(
        `INSERT INTO import_job (source_type, file_name, file_sha256, raw_path, importer_version, imported_at, status)
         VALUES ('suunto_api', ?, ?, ?, ?, ?, 'ok')`,
      )
      .run(opts.fileName.slice(0, 120), sha, rawPath, SUUNTO_API_IMPORTER_VERSION, t);
    const jobId = Number(job.lastInsertRowid);
    const insertRecord = db.prepare(
      `INSERT OR IGNORE INTO source_record (source_type, source_key, import_job_id, record_kind, source_line, payload_json)
       VALUES ('suunto_api', ?, ?, ?, NULL, ?)`,
    );
    const recordId = db.prepare("SELECT id FROM source_record WHERE source_type = 'suunto_api' AND source_key = ?");
    const record = (key: string, kind: string, payload: unknown): number => {
      insertRecord.run(key, jobId, kind, JSON.stringify(payload));
      return (recordId.get(key) as { id: number }).id;
    };

    let fresh = 0;
    let unchanged = 0;

    // Data in a period the user deleted for good stays out; counted as unchanged and reported.
    let skipped = 0;
    const keep = <T>(list: T[], inGone: (x: T) => boolean): T[] => list.filter((x) => {
      if (!inGone(x)) return true;
      skipped++;
      return false;
    });
    workouts.splice(0, workouts.length, ...keep(workouts, (w) => gone.has(w.start.utc)));
    sleeps.splice(0, sleeps.length, ...keep(sleeps, (x) => gone.has(x.start.utc)));
    for (const d of [...days.keys()]) if (gone.hasDate(d)) { days.delete(d); skipped++; }
    for (const u of [...hours.keys()]) if (gone.has(u)) { hours.delete(u); skipped++; }
    for (const u of heart.keys()) if (gone.has(u)) { heart.delete(u); skipped++; }
    const keptDetails=keep(detail,x=>gone.has(x.utc));
    unchanged += skipped;
    report.skippedDeleted = skipped;

    for (const w of workouts) {
      const outcome = upsertWorkout(db, w, record, t, opts.timeZone);
      report.workouts[outcome]++;
      if (outcome === "unchanged") unchanged++;
      else fresh++;
    }

    for (const s of sleeps) {
      const rid = record(`sleep:${s.start.utc}`, "sleep", s);
      const existed = db.prepare("SELECT 1 FROM sleep_session_all WHERE provider = 'suunto' AND start_utc = ?").get(s.start.utc) !== undefined;
      db
        .prepare(
          `INSERT INTO sleep_session_all (source_record_id, start_utc, end_utc, utc_offset_minutes, wake_date, is_nap, duration_s, deep_s, light_s,
             rem_s, hr_avg, hr_min, hrv_avg_ms, spo2_max_pct, quality_score, feeling, onset_latency_s, awake_s, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (start_utc, provider) DO UPDATE SET end_utc = excluded.end_utc, wake_date = excluded.wake_date, is_nap = excluded.is_nap,
             duration_s = excluded.duration_s, deep_s = COALESCE(excluded.deep_s, deep_s), light_s = COALESCE(excluded.light_s, light_s), rem_s = COALESCE(excluded.rem_s, rem_s),
             hr_avg = COALESCE(excluded.hr_avg, hr_avg), hr_min = COALESCE(excluded.hr_min, hr_min), hrv_avg_ms = COALESCE(excluded.hrv_avg_ms, hrv_avg_ms), spo2_max_pct = COALESCE(excluded.spo2_max_pct, spo2_max_pct),
             quality_score = COALESCE(excluded.quality_score, quality_score), feeling = COALESCE(excluded.feeling, feeling), onset_latency_s = COALESCE(excluded.onset_latency_s, onset_latency_s),
             awake_s = COALESCE(excluded.awake_s, awake_s), updated_at = excluded.updated_at`,
        )
        .run(
          rid, s.start.utc, s.endUtc, s.start.offset, s.wakeDate, s.isNap ? 1 : 0, s.durationS, s.deepS, s.lightS, s.remS,
          s.hrAvg, s.hrMin, s.hrvAvg, s.spo2Max, s.quality, s.feeling, s.onsetS, s.awakeS, t,
        );
      if (existed) {
        report.sleeps.updated++;
        unchanged++;
      } else {
        report.sleeps.new++;
        fresh++;
      }
    }

    const setCols = DAY_COLS.map((c) => `${c} = COALESCE(excluded.${c}, ${c})`).join(", ");
    const insDay = db.prepare(
      `INSERT INTO daily_wellness_all (date, ${DAY_COLS.join(", ")}, import_job_id, updated_at)
       VALUES (?, ${DAY_COLS.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT (date, provider) DO UPDATE SET ${setCols}, import_job_id = excluded.import_job_id, updated_at = excluded.updated_at`,
    );
    const dayExists = db.prepare("SELECT 1 FROM daily_wellness_all WHERE provider = 'suunto' AND date = ?");
    for (const d of days.values()) {
      const existed = dayExists.get(d.date) !== undefined;
      insDay.run(d.date, ...DAY_COLS.map((c) => d[c] ?? null), jobId, t);
      report.days++;
      if (existed) unchanged++;
      else fresh++;
    }
    const insHour = db.prepare(
      `INSERT INTO wellness_hour_all (start_utc, local_date, local_hour, ${DAY_COLS.join(", ")}, import_job_id, updated_at)
       VALUES (?, ?, ?, ${DAY_COLS.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT (start_utc, provider) DO UPDATE SET ${setCols}, import_job_id = excluded.import_job_id, updated_at = excluded.updated_at`,
    );
    const hourExists = db.prepare("SELECT 1 FROM wellness_hour_all WHERE provider = 'suunto' AND start_utc = ?");
    for (const [utc, h] of hours) {
      const existed = hourExists.get(utc) !== undefined;
      insHour.run(utc, h.date, Number(h.local.slice(11, 13)), ...DAY_COLS.map((c) => h[c] ?? null), jobId, t);
      report.hours++;
      if (existed) unchanged++;
      else fresh++;
    }

    if (heart.size) {
      const exists = db.prepare("SELECT 1 FROM wellness_hr_sample_all WHERE provider = 'suunto' AND start_utc = ?");
      const store = db.prepare(`INSERT INTO wellness_hr_sample_all (start_utc, hr_avg, hr_min, hr_max, import_job_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(start_utc, provider) DO UPDATE SET hr_avg = excluded.hr_avg, hr_min = COALESCE(excluded.hr_min, hr_min),
          hr_max = COALESCE(excluded.hr_max, hr_max), import_job_id = excluded.import_job_id, updated_at = excluded.updated_at`);
      for (const [utc, point] of heart) {
        if (exists.get(utc)) unchanged++;
        else fresh++;
        store.run(utc, point.avg, point.min, point.max, jobId, t);
        report.heartRateSamples++;
      }
    }

    if (keptDetails.length) {
      const have = db.prepare("SELECT 1 FROM watch_sample_all WHERE provider='suunto' AND start_utc=? AND kind=?");
      const save = db.prepare(`INSERT INTO watch_sample_all (start_utc,kind,steps,kcal,balance,state_code,import_job_id,updated_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(start_utc,kind,provider) DO UPDATE SET
          steps=coalesce(excluded.steps,steps),kcal=coalesce(excluded.kcal,kcal),
          balance=coalesce(excluded.balance,balance),state_code=coalesce(excluded.state_code,state_code),
          import_job_id=excluded.import_job_id,updated_at=excluded.updated_at`);
      for(const p of keptDetails){
        if(p.kind==="movement")report.movementSamples++;
        else report.recoverySamples++;
        if(have.get(p.utc,p.kind)) unchanged++;
        else fresh++;
        save.run(p.utc,p.kind,p.steps,p.kcal,p.balance,p.code,jobId,t);
      }
    }
    const touched = [...workouts.map((w) => w.start.utc), ...sleeps.flatMap((x) => [x.start.utc, x.endUtc]), ...hours.keys(), ...heart.keys(),
      ...keptDetails.map((x) => x.utc), ...[...days.keys()].map((d) => localStartUtc(d, opts.timeZone))];
    if (touched.length) resolveWatches(db, opts.timeZone, { fromUtc: touched.reduce((a, b) => Math.min(a, b)), toUtc: touched.reduce((a, b) => Math.max(a, b)) + 1 });
    const rejected = rejectedCount;
    const status = rejected === 0 ? "ok" : rejected >= total ? "failed" : "partial";
    db.prepare(
      `UPDATE import_job SET status = ?, rows_total = ?, rows_new = ?, rows_duplicate = ?, rows_rejected = ?, report_json = ? WHERE id = ?`,
    ).run(status, total, fresh, unchanged, rejected, JSON.stringify(report), jobId);
    return {
      jobId, sourceType: "suunto_api", fileName: opts.fileName, status,
      rowsTotal: total, rowsNew: fresh, rowsDuplicate: unchanged, rowsRejected: rejected, report,
    };
  });
}

function stripNull<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;
}

type Outcome = "new" | "enriched" | "updated" | "unchanged";

/** A keyed workout counts as corrected when start, duration or distance really changed (GP-016). */
const CORRECTION_S = 60;

function upsertWorkout(db: Db, w: ParsedWorkout, record: (key: string, kind: string, payload: unknown) => number, t: number, tz: string): Outcome {
  const { hr, streams, ...summary } = w;
  const payload = { ...summary, hrPoints: hr.length };
  // Each distinct version of a workout is kept as its own source record (revision history).
  const version = createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
  const rid = record(`workout:${w.key}:${version}`, "workout", payload);
  const byKey = db
    .prepare(
      `SELECT id, hr_source AS hrSource, hr_samples AS hrSamples, details_json AS details, start_utc AS startUtc, duration_s AS durationS,
              distance_m AS distanceM, elapsed_s AS elapsedS FROM activity_all WHERE suunto_workout_key = ?`,
    )
    .get(w.key) as
    | { id: number; hrSource: string | null; hrSamples: number; details: string; startUtc: number; durationS: number; distanceM: number | null; elapsedS: number | null }
    | undefined;
  let id: number;
  let outcome: Outcome;
  let corrected = false;
  if (byKey) {
    id = byKey.id;
    const hasStreams = (db.prepare("SELECT COUNT(*) AS n FROM activity_stream WHERE activity_id = ?").get(id) as { n: number }).n;
    corrected =
      Math.abs(byKey.startUtc - w.start.utc) > CORRECTION_S * 1000 ||
      Math.abs(byKey.durationS - w.durationS) > CORRECTION_S ||
      (w.distanceM !== null && byKey.distanceM !== null && Math.abs(byKey.distanceM - w.distanceM) > Math.max(50, byKey.distanceM * 0.01)) ||
      (w.elapsedS ?? null) !== (byKey.elapsedS ?? null);
    const adds = (hr.length > 0 && byKey.hrSource !== "suunto_json" && hr.length > byKey.hrSamples) || (Object.keys(streams).length > 0 && !hasStreams) || (w.hasDetails && byKey.details === "{}");
    outcome = corrected || adds ? "updated" : "unchanged";
    if (corrected) {
      // The connector reports a corrected workout: take over time, duration and distance, and move
      // the stored heart rate with the start so every window stays on the new interval.
      const shift = w.start.utc - byKey.startUtc;
      // A corrected start on another day cannot keep a same-day link. Release the
      // sources instead of hiding one of them across logbook or privacy boundaries.
      if (toLocal(byKey.startUtc, tz).date !== toLocal(w.start.utc, tz).date) {
        db.prepare("DELETE FROM workout_link WHERE activity_id = ?").run(id);
      } else {
        db.prepare("UPDATE workout_link SET start_utc = ? WHERE activity_id = ?").run(w.start.utc, id);
      }
      db.prepare(
        `UPDATE activity_all SET start_utc = ?, start_local = ?, utc_offset_minutes = ?, duration_s = ?, elapsed_s = ?,
           distance_m = COALESCE(?, distance_m), ascent_m = COALESCE(?, ascent_m) WHERE id = ?`,
      ).run(w.start.utc, w.start.local, w.start.offset, w.durationS, w.elapsedS, w.distanceM, w.ascentM, id);
      if (shift !== 0 && hr.length === 0) db.prepare("UPDATE hr_sample SET t_utc = t_utc + ? WHERE activity_id = ?").run(shift, id);
    }
  } else {
    const match = db
      .prepare(
        `SELECT id FROM activity_all WHERE provider = 'suunto' AND suunto_workout_key IS NULL AND ABS(start_utc - ?) <= ? ORDER BY ABS(start_utc - ?) LIMIT 1`,
      )
      .get(w.start.utc, MATCH_JSON_WINDOW_MS, w.start.utc) as { id: number } | undefined;
    if (match) {
      id = match.id;
      outcome = "enriched";
    } else {
      const ins = db
        .prepare(
          `INSERT INTO activity_all (source_record_id, activity_type_code, start_utc, start_local, utc_offset_minutes, duration_s, elapsed_s, distance_m, ascent_m,
             device_model, device_sw, hr_samples, hr_duplicate_times, hr_max_gap_s)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL)`,
        )
        .run(rid, w.activityCode, w.start.utc, w.start.local, w.start.offset, w.durationS, w.elapsedS, w.distanceM, w.ascentM, w.deviceModel, w.deviceSw);
      id = Number(ins.lastInsertRowid);
      outcome = "new";
    }
  }

  // Summary values: a later call may lack details (e.g. a list item); keep what is already there.
  db.prepare(
    `UPDATE activity_all SET suunto_workout_key = ?, api_source_record_id = ?, sport = COALESCE(?, sport), title = COALESCE(?, title),
       activity_type_code = COALESCE(activity_type_code, ?), distance_m = COALESCE(distance_m, ?), ascent_m = COALESCE(ascent_m, ?),
       descent_m = COALESCE(?, descent_m), energy_kcal = COALESCE(?, energy_kcal), steps = COALESCE(?, steps),
       avg_hr = COALESCE(?, avg_hr), max_hr = COALESCE(?, max_hr), avg_speed_kmh = COALESCE(?, avg_speed_kmh),
       max_speed_kmh = COALESCE(?, max_speed_kmh), avg_power_w = COALESCE(?, avg_power_w), avg_cadence = COALESCE(?, avg_cadence),
       avg_temp_c = COALESCE(?, avg_temp_c), pte = COALESCE(?, pte), peak_epoc = COALESCE(?, peak_epoc), feeling = COALESCE(?, feeling),
       recovery_time_h = COALESCE(?, recovery_time_h), vo2max = COALESCE(?, vo2max), device_model = COALESCE(device_model, ?),
       device_sw = COALESCE(device_sw, ?), details_json = CASE WHEN ? THEN ? ELSE details_json END, updated_at = ?
     WHERE id = ?`,
  ).run(
    w.key, rid, w.sport, w.title, w.activityCode, w.distanceM, w.ascentM, w.descentM, w.energyKcal, w.steps, w.avgHr, w.maxHr,
    w.avgSpeed, w.maxSpeed, w.avgPower, w.avgCadence, w.avgTemp, w.pte, w.peakEpoc, w.feeling, w.recoveryH, w.vo2max,
    w.deviceModel, w.deviceSw, w.hasDetails ? 1 : 0, JSON.stringify(w.details), t, id,
  );

  // Heart rate: the 1-second series from a Suunto app JSON wins; otherwise keep the densest API series.
  const cur = db.prepare("SELECT hr_source AS src, hr_samples AS n FROM activity_all WHERE id = ?").get(id) as { src: string | null; n: number };
  // A corrected workout replaces its API heart rate even when the new series is shorter.
  if (hr.length > 0 && cur.src !== "suunto_json" && (hr.length > cur.n || corrected)) {
    db.prepare("DELETE FROM hr_sample WHERE activity_id = ?").run(id);
    const ins = db.prepare("INSERT INTO hr_sample (activity_id, seq, t_utc, bpm, source_value, source_unit) VALUES (?, ?, ?, ?, ?, 'bpm')");
    hr.forEach((p, i) => ins.run(id, i, w.start.utc + Math.round(p.t * 1000), p.v, p.v));
    let maxGap = 0;
    for (let i = 1; i < hr.length; i++) maxGap = Math.max(maxGap, hr[i]!.t - hr[i - 1]!.t);
    db.prepare("UPDATE activity_all SET hr_source = 'suunto_api', hr_samples = ?, hr_duplicate_times = 0, hr_max_gap_s = ? WHERE id = ?").run(
      hr.length, hr.length > 1 ? maxGap : null, id,
    );
  }
  for (const [name, pts] of Object.entries(streams)) {
    const have = (db.prepare("SELECT COUNT(*) AS n FROM activity_stream WHERE activity_id = ? AND stream = ?").get(id, name) as { n: number }).n;
    if (pts.length <= have && !corrected) continue;
    if(outcome==="unchanged") outcome="updated";
    db.prepare("DELETE FROM activity_stream WHERE activity_id = ? AND stream = ?").run(id, name);
    const ins = db.prepare("INSERT INTO activity_stream (activity_id, stream, seq, t_offset_s, value) VALUES (?, ?, ?, ?, ?)");
    pts.forEach((p, i) => ins.run(id, name, i, p.t, p.v));
  }
  return outcome;
}
