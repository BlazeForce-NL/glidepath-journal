import type { Db } from "../db.ts";
import type { Config } from "../config.ts";
import type { Scope } from "../oauth.ts";
import { localToUtc, zoneOffsetMinutes } from "../lib/time.ts";
import { listActivities, listImports, mergeHistoric } from "../timeline.ts";
import { BODY_FIELDS, bodySummary } from "../body.ts";
import { toLocal } from "../analytics/time.ts";
import { watchCoverage } from "../analytics/health/coaching.ts";
import { cleanText, createProposal, JOURNAL_KINDS, listEntries, listProposals, MAX_INTERVAL, MAX_INTERVAL_NAME, parseEntryBody, validateData, type JournalData, type JournalKind } from "../journal.ts";

/** Short meaning per body value for the assistant (units in brackets). */
const BODY_HINTS: Record<string, string> = {
  fatPct: "body fat (%)", fatMassKg: "fat mass (kg)", subcutaneousFatPct: "subcutaneous fat (%)", visceralFat: "visceral fat rating (index)",
  fatFreeMassKg: "fat-free mass (kg)", muscleMassKg: "muscle mass (kg)", skeletalMuscleKg: "skeletal muscle mass (kg)",
  skeletalMusclePct: "skeletal muscle (%)", boneMassKg: "bone mass (kg)", proteinPct: "protein (%)", proteinKg: "protein mass (kg)",
  waterPct: "body water (%)", waterKg: "body water (kg)", ecwKg: "extracellular water ECW (kg)", icwKg: "intracellular water ICW (kg)",
  bmrKcal: "basal metabolic rate (kcal/day)", metabolicAge: "metabolic or body age (years)", phaseAngle: "phase angle, whole body (degrees)",
  waistCm: "waist (cm)", hipCm: "hip (cm)", heartRateBpm: "heart rate measured by the scale (bpm)", cardiacIndex: "cardiac index (L/min/m2)",
  muscleArmRKg: "muscle right arm (kg)", muscleArmLKg: "muscle left arm (kg)", muscleLegRKg: "muscle right leg (kg)", muscleLegLKg: "muscle left leg (kg)",
  muscleTrunkKg: "muscle trunk (kg)", fatArmRKg: "fat right arm (kg)", fatArmLKg: "fat left arm (kg)", fatLegRKg: "fat right leg (kg)",
  fatLegLKg: "fat left leg (kg)", fatTrunkKg: "fat trunk (kg)",
};

function bodyArgs(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new ToolInputError("body must be an object");
  for (const k of Object.keys(v)) if (!BODY_FIELDS.some((f) => f.key === k)) throw new ToolInputError(`body.${k} is not a known body value`);
  return v as Record<string, unknown>;
}
import { RefDataError } from "../reference.ts";
import { importSuuntoData, MAX_ITEMS, SECTIONS, SuuntoInputError } from "../importers/suunto-api.ts";
import { listWorkouts, syncStatus, watchGaps } from "../wellness.ts";
import { buildSport } from "../analytics/sport.ts";
import { buildSportGlucose } from "../analytics/sport-glucose.ts";
import { getSettings } from "../settings.ts";
import { coverage } from "../analytics/compute.ts";
import { addDays, daysBetween, isDate } from "../analytics/time.ts";
import { providerLabel } from "../wearables/providers.ts";

/**
 * MCP tools. Data minimisation (ADR 0002): summaries by default, raw series
 * only on request and capped, short time windows, no identifiers (serials,
 * names, file paths). Each tool declares the scope it needs.
 */

export class ToolInputError extends Error {}

export interface ToolContext {
  db: Db;
  cfg: Config;
  clientId: string;
  subject?: string;
  now: () => number;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  scope: Scope;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: Record<string, boolean>;
  /** Arguments that are safe to keep in the audit log (no free text or health values). */
  auditKeys: string[];
  run: (args: Record<string, unknown>, ctx: ToolContext) => { result: unknown; items: number };
}

const DAY = 24 * 3600_000;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

// ---------- input helpers ----------

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * "2026-12-11" (start of that day, or start of the next day when endOfDay),
 * "2026-12-11T19:00" (local time in the configured zone) or an ISO time with offset.
 */
export function parseInstant(value: unknown, field: string, timeZone: string, endOfDay = false): number {
  if (typeof value !== "string") throw new ToolInputError(`${field} must be a date string like 2026-12-11 or 2026-12-11T19:00`);
  const m = DATE_RE.exec(value.trim());
  if (!m) throw new ToolInputError(`${field}: unrecognised date "${value.slice(0, 40)}"`);
  const [, y, mo, d, h, mi, s, off] = m;
  if (off) {
    const t = Date.parse(value.trim().replace(" ", "T"));
    if (!Number.isFinite(t)) throw new ToolInputError(`${field}: invalid date`);
    return t;
  }
  const wall = { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h ?? 0), minute: Number(mi ?? 0), second: Number(s ?? 0) };
  if (wall.month < 1 || wall.month > 12 || wall.day < 1 || wall.day > 31 || wall.hour > 23 || wall.minute > 59) {
    throw new ToolInputError(`${field}: invalid date`);
  }
  const t = localToUtc(wall, timeZone).utcMs;
  return endOfDay && h === undefined ? localToUtc({ ...wall, day: wall.day + 1 }, timeZone).utcMs : t;
}

function intArg(args: Record<string, unknown>, key: string, def: number, min: number, max: number): number {
  const v = args[key];
  if (v === undefined || v === null) return def;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new ToolInputError(`${key} must be an integer`);
  if (v < min || v > max) throw new ToolInputError(`${key} must be between ${min} and ${max}`);
  return v;
}

function numArg(args: Record<string, unknown>, key: string, min: number, max: number): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ToolInputError(`${key} must be a number`);
  if (v < min || v > max) throw new ToolInputError(`${key} must be between ${min} and ${max}`);
  return v;
}

function window(args: Record<string, unknown>, tz: string, maxMs: number, defaultDays: number, now: number): [number, number] {
  const to = args.to === undefined ? now : parseInstant(args.to, "to", tz, true);
  const from = args.from === undefined ? to - defaultDays * DAY : parseInstant(args.from, "from", tz);
  if (from >= to) throw new ToolInputError("from must be before to");
  if (to - from > maxMs) throw new ToolInputError(`window too large: at most ${Math.round(maxMs / 3600_000)} hours`);
  return [from, to];
}

// ---------- output helpers ----------

/** Local time with offset, e.g. "2026-12-11T19:00+01:00". */
export function fmtLocal(utcMs: number, timeZone: string): string {
  const off = zoneOffsetMinutes(utcMs, timeZone);
  const iso = new Date(utcMs + off * 60000).toISOString().slice(0, 16);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${iso}${sign}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}

const r1 = (v: number): number => Math.round(v * 10) / 10;

/** The user's own range from Instellingen, the same one the dashboard uses (review GP-012). */
function limits(db: Db, cfg: { targetLow: number; targetHigh: number }): { low: number; high: number } {
  const s = getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh });
  return { low: s.low, high: s.high };
}

interface Reading {
  t: number;
  v: number;
}

/** "historic" = LibreView historic values with LibreLinkUp filling gaps; "both" adds scans. */
function readings(db: Db, fromUtc: number, toUtc: number, series: "historic" | "both"): (Reading & { series: string })[] {
  const rows = db
    .prepare(
      `SELECT measured_at_utc AS t, value_mmol_l AS v, series FROM glucose_reading
        WHERE measured_at_utc >= ? AND measured_at_utc < ? ORDER BY measured_at_utc`,
    )
    .all(fromUtc, toUtc) as unknown as (Reading & { series: string })[];
  const merged = mergeHistoric(rows);
  if (series === "historic") return merged;
  return [...merged, ...rows.filter((r) => r.series === "scan")].sort((a, b) => a.t - b.t);
}

/** Stats over 15-minute historic readings. Percentages are of readings, so gaps do not count. */
export function glucoseStats(rs: Reading[], low: number, high: number) {
  if (rs.length === 0) return null;
  const vs = rs.map((r) => r.v);
  const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
  const sd = Math.sqrt(vs.reduce((a, b) => a + (b - mean) ** 2, 0) / vs.length);
  const pct = (f: (v: number) => boolean): number => r1((100 * vs.filter(f).length) / vs.length);
  return {
    readings: vs.length,
    meanMmolL: r1(mean),
    sdMmolL: r1(sd),
    cvPercent: r1((100 * sd) / mean),
    minMmolL: r1(Math.min(...vs)),
    maxMmolL: r1(Math.max(...vs)),
    percentBelow3_0: pct((v) => v < 3.0),
    percentBelowRange: pct((v) => v < low),
    percentInRange: pct((v) => v >= low && v <= high),
    percentAboveRange: pct((v) => v > high),
    percentAbove13_9: pct((v) => v > 13.9),
  };
}

function segment(rs: Reading[]) {
  if (rs.length === 0) return null;
  const first = rs[0]!;
  const last = rs[rs.length - 1]!;
  const vs = rs.map((r) => r.v);
  return {
    readings: rs.length,
    firstMmolL: r1(first.v),
    lastMmolL: r1(last.v),
    changeMmolL: r1(last.v - first.v),
    minMmolL: r1(Math.min(...vs)),
    maxMmolL: r1(Math.max(...vs)),
  };
}

// ---------- tools ----------

const dateProp = (what: string) => ({
  type: "string",
  description: `${what}. Either a date (2026-12-11), a local time in the user's zone (2026-12-11T19:00) or ISO 8601 with offset.`,
});

/** The end and remark of a named period, checked by the same rules as "Tijdvak benoemen" in the app. */
function periodData(args: Record<string, unknown>, start: number, name: string, tz: string, now: number): JournalData {
  for (const field of ["occurred_at", "ended_at"]) {
    if (!/[T ]\d{2}:\d{2}/.test(String(args[field]))) throw new ToolInputError(`${field} needs a date and a time for a period`);
  }
  const end = parseInstant(args.ended_at, "ended_at", tz);
  if (end <= start) throw new ToolInputError("ended_at must be after occurred_at; check the date if the period passed midnight");
  if (end > now) throw new ToolInputError("ended_at lies in the future; propose the period once it has ended");
  if (end - start > MAX_INTERVAL) throw new ToolInputError(`a period lasts at most ${MAX_INTERVAL / 3600_000} hours`);
  if (name.length > MAX_INTERVAL_NAME) throw new ToolInputError(`text is the name of the period, at most ${MAX_INTERVAL_NAME} characters; put the rest in remark`);
  return parseEntryBody({ kind: "note", startUtc: start, endUtc: end, text: name, intervalNote: args.remark }, tz, now).data;
}

export const TOOLS: ToolDef[] = [
  {
    name: "list_activities",
    title: "List workouts",
    description:
      "Lists imported workouts (Suunto or Garmin, one row per training) in a period, newest first, with sport, duration, distance, energy, heart rate, training effect, feeling, heart-rate sample count and how many glucose readings exist around each workout. Use the id with get_activity_context.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: {
        from: dateProp("Start of the period (default: 30 days before `to`)"),
        to: dateProp("End of the period, exclusive; a bare date includes that whole day (default: now)"),
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to", "limit"],
    run(args, { db, cfg, now }) {
      const [from, to] = window(args, cfg.timeZone, 366 * DAY, 30, now());
      const limit = intArg(args, "limit", 20, 1, 50);
      // Sport names follow the app language; tool descriptions and field names stay English.
      const lang = getSettings(db).language;
      const extra = new Map(listWorkouts(db, from, to, lang).map((w) => [w.id, w]));
      const items = listActivities(db, lang)
        .filter((a) => a.startUtc >= from && a.startUtc < to)
        .slice(0, limit)
        .map((a) => ({
          id: a.id,
          start: fmtLocal(a.startUtc, cfg.timeZone),
          sport: extra.get(a.id)?.label ?? null,
          source: extra.has(a.id) ? providerLabel(extra.get(a.id)!.provider) : null,
          suuntoWorkoutKey: extra.get(a.id)?.key ?? null,
          energyKcal: extra.get(a.id)?.energyKcal ?? null,
          avgHr: extra.get(a.id)?.avgHr ?? null,
          maxHr: extra.get(a.id)?.maxHr ?? null,
          peakTrainingEffect: extra.get(a.id)?.pte ?? null,
          feeling: extra.get(a.id)?.feeling ?? null,
          activityTypeCode: a.activityTypeCode,
          durationMin: r1(a.durationS / 60),
          distanceKm: a.distanceM === null ? null : r1(a.distanceM / 1000),
          hrSamples: a.hrSamples,
          glucoseReadingsAround: a.glucoseReadingsInWindow,
        }));
      return { result: { timeZone: cfg.timeZone, activities: items }, items: items.length };
    },
  },
  {
    name: "get_activity_context",
    title: "Glucose and heart rate around a workout",
    description:
      "Summarises sensor glucose before, during and after one workout (first/last/min/max/change per segment) and heart rate during it. Set include_series=true only when the user needs the individual points; the series is downsampled (glucose as stored, heart rate as 1-minute means). Sensor glucose lags blood glucose, more so during exercise.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: {
        activity_id: { type: "integer", minimum: 1 },
        minutes_before: { type: "integer", minimum: 0, maximum: 240, default: 60 },
        minutes_after: { type: "integer", minimum: 0, maximum: 240, default: 120 },
        include_series: { type: "boolean", default: false },
      },
      required: ["activity_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["activity_id", "minutes_before", "minutes_after", "include_series"],
    run(args, { db, cfg }) {
      const id = intArg(args, "activity_id", 0, 1, 1e12);
      const before = intArg(args, "minutes_before", 60, 0, 240);
      const after = intArg(args, "minutes_after", 120, 0, 240);
      if (args.include_series !== undefined && typeof args.include_series !== "boolean") throw new ToolInputError("include_series must be a boolean");
      const a = db
        .prepare("SELECT id, activity_type_code AS type, start_utc AS s, duration_s AS d, distance_m AS dist FROM activity_all WHERE id = ?")
        .get(id) as { id: number; type: number | null; s: number; d: number; dist: number | null } | undefined;
      if (!a) throw new ToolInputError(`no activity with id ${id}`);
      const end = a.s + Math.round(a.d * 1000);
      const from = a.s - before * 60000;
      const to = end + after * 60000;
      const all = readings(db, from, to, "both");
      const hist = all.filter((r) => r.series !== "scan");
      const hr = db
        .prepare(
          `SELECT (t_utc / 60000) * 60000 AS t, AVG(bpm) AS v, MAX(bpm) AS mx FROM hr_sample
            WHERE activity_id = ? GROUP BY t ORDER BY t`,
        )
        .all(id) as { t: number; v: number; mx: number }[];
      const hrAll = db.prepare("SELECT AVG(bpm) AS mean, MAX(bpm) AS mx, COUNT(*) AS n FROM hr_sample WHERE activity_id = ?").get(id) as {
        mean: number | null;
        mx: number | null;
        n: number;
      };
      const result: Record<string, unknown> = {
        timeZone: cfg.timeZone,
        activity: {
          id: a.id,
          activityTypeCode: a.type,
          start: fmtLocal(a.s, cfg.timeZone),
          end: fmtLocal(end, cfg.timeZone),
          durationMin: r1(a.d / 60),
          distanceKm: a.dist === null ? null : r1(a.dist / 1000),
        },
        glucose: {
          source: "FreeStyle Libre: LibreView export (historic 15-minute values, scans), gaps filled from LibreLinkUp",
          before: segment(all.filter((r) => r.t < a.s)),
          during: segment(all.filter((r) => r.t >= a.s && r.t <= end)),
          after: segment(all.filter((r) => r.t > end)),
          window: glucoseStats(hist, limits(db, cfg).low, limits(db, cfg).high),
          targetRangeMmolL: [limits(db, cfg).low, limits(db, cfg).high],
        },
        heartRate: hrAll.n ? { samples: hrAll.n, meanBpm: Math.round(hrAll.mean ?? 0), maxBpm: Math.round(hrAll.mx ?? 0) } : null,
        caveats: [
          "Glucose times come from local device time without offset; the zone above was assumed.",
          "Sensor glucose lags blood glucose by several minutes, more during fast changes such as exercise.",
        ],
      };
      let items = 1;
      if (args.include_series === true) {
        result.series = {
          glucose: all.slice(0, 300).map((r) => ({ time: fmtLocal(r.t, cfg.timeZone), mmolL: r1(r.v), series: r.series })),
          heartRatePerMinute: hr.slice(0, 600).map((h) => ({ time: fmtLocal(h.t, cfg.timeZone), meanBpm: Math.round(h.v), maxBpm: Math.round(h.mx) })),
        };
        items += Math.min(all.length, 300) + Math.min(hr.length, 600);
      }
      return { result, items };
    },
  },
  {
    name: "get_glucose_summary",
    title: "Glucose summary for a period",
    description:
      "Time in range, mean, variability (SD, CV) and per-day figures for up to 31 days, based on 15-minute historic sensor values. Use this instead of raw readings whenever a summary answers the question.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: {
        from: dateProp("Start of the period (default: 7 days before `to`)"),
        to: dateProp("End of the period, exclusive; a bare date includes that whole day (default: now)"),
        per_day: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to", "per_day"],
    run(args, { db, cfg, now }) {
      const [from, to] = window(args, cfg.timeZone, 31 * DAY + 3600_000, 7, now());
      const hist = readings(db, from, to, "historic");
      const lim = limits(db, cfg);
      const days: unknown[] = [];
      if (args.per_day !== false) {
        const byDay = new Map<string, Reading[]>();
        for (const r of hist) {
          const day = fmtLocal(r.t, cfg.timeZone).slice(0, 10);
          const list = byDay.get(day) ?? [];
          list.push(r);
          byDay.set(day, list);
        }
        for (const [day, rs] of byDay) {
          const s = glucoseStats(rs, lim.low, lim.high)!;
          days.push({ day, readings: s.readings, meanMmolL: s.meanMmolL, minMmolL: s.minMmolL, maxMmolL: s.maxMmolL, percentInRange: s.percentInRange, percentBelowRange: s.percentBelowRange });
        }
      }
      // Distinct 15-minute slots over the elapsed part of the window, as on the dashboard (GP-006).
      const cov = coverage(hist, from, to, now());
      return {
        result: {
          timeZone: cfg.timeZone,
          from: fmtLocal(from, cfg.timeZone),
          to: fmtLocal(to, cfg.timeZone),
          targetRangeMmolL: [lim.low, lim.high],
          coveragePercent: cov.share === null ? 0 : r1(100 * cov.share),
          overall: glucoseStats(hist, lim.low, lim.high),
          perDay: args.per_day === false ? undefined : days,
          note: "Percentages are of available readings. Low coverage makes them unreliable. For clinical decisions, use the LibreView report and your care team.",
        },
        items: days.length + 1,
      };
    },
  },
  {
    name: "get_glucose_readings",
    title: "Individual glucose readings",
    description:
      "Individual sensor readings (historic 15-minute values and scans) for a window of at most 24 hours. Prefer get_glucose_summary or get_activity_context; use this only when the user asks for the actual values.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: {
        from: dateProp("Start of the window"),
        to: dateProp("End of the window (at most 24 hours after from)"),
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to"],
    run(args, { db, cfg, now }) {
      const [from, to] = window(args, cfg.timeZone, DAY + 3600_000, 1, now());
      const rs = readings(db, from, to, "both");
      return {
        result: { timeZone: cfg.timeZone, readings: rs.map((r) => ({ time: fmtLocal(r.t, cfg.timeZone), mmolL: r1(r.v), series: r.series })) },
        items: rs.length,
      };
    },
  },
  {
    name: "list_journal",
    title: "Journal entries and open proposals",
    description: "Confirmed journal entries in a period (default last 7 days) and proposals still waiting for the user's confirmation.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: { from: dateProp("Start of the period"), to: dateProp("End of the period, exclusive") },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to"],
    run(args, { db, cfg, now }) {
      const [from, to] = window(args, cfg.timeZone, 92 * DAY, 7, now());
      const show = (e: { id: number; kind: string; occurredUtc: number; text: string; data: Record<string, unknown> }) => ({
        id: e.id,
        kind: e.kind,
        time: e.data.allDay ? toLocal(e.occurredUtc, cfg.timeZone).date : fmtLocal(e.occurredUtc, cfg.timeZone),
        text: e.text,
        ...(typeof e.data.intervalEndUtc === "number" ? { end: fmtLocal(e.data.intervalEndUtc, cfg.timeZone) } : {}),
        ...e.data,
      });
      const entries = listEntries(db, from, to, 200, cfg.timeZone, now()).map(show);
      const pending = listProposals(db, "pending").map(show);
      return { result: { timeZone: cfg.timeZone, entries, pendingProposals: pending }, items: entries.length + pending.length };
    },
  },
  {
    name: "list_imports",
    title: "Import history",
    description: "Which export files were imported, when, and how many rows were new, duplicate or rejected. Automatic imports are added up per source and day (runs), for the last 7 days. Useful to check whether data for a period exists.",
    scope: "glidepath.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
    auditKeys: [],
    run(_args, { db, cfg, now }) {
      const rows = listImports(db, cfg.timeZone, now()).map(({ fileName: _f, importedAt, ...r }) => ({
        ...r,
        importedAt: fmtLocal(importedAt, cfg.timeZone),
      }));
      const range = db.prepare("SELECT MIN(measured_at_utc) AS a, MAX(measured_at_utc) AS b FROM glucose_reading").get() as { a: number | null; b: number | null };
      const llu = db.prepare("SELECT state_json FROM connector_state WHERE name = 'librelinkup'").get() as { state_json: string } | undefined;
      const st = llu ? (JSON.parse(llu.state_json) as { lastSuccessAt: number | null; lastNewReadingsAt: number | null; lastError: string | null }) : null;
      return {
        result: {
          librelinkup: st && {
            lastSuccess: st.lastSuccessAt ? fmtLocal(st.lastSuccessAt, cfg.timeZone) : null,
            lastNewReadings: st.lastNewReadingsAt ? fmtLocal(st.lastNewReadingsAt, cfg.timeZone) : null,
            lastError: st.lastError,
          },
          imports: rows,
          glucoseDataRange: range.a === null ? null : { from: fmtLocal(range.a, cfg.timeZone), to: fmtLocal(range.b!, cfg.timeZone) },
        },
        items: rows.length,
      };
    },
  },
  {
    name: "get_body_measurements",
    title: "Weight, body composition and blood pressure",
    description:
      "The user's weighings with body composition (fat, muscle, water, visceral fat, metabolic values; measured and derived such as BMI) and blood pressure readings, for up to 400 days (default last 180), newest first. Reference statuses are indicative population ranges, not a diagnosis. Composition differs between devices: compare only measurements of the same device.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: { from: dateProp("Start of the period"), to: dateProp("End of the period, exclusive") },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to"],
    run(args, { db, cfg, now }) {
      const [from, to] = window(args, cfg.timeZone, 400 * DAY, 180, now());
      const s = bodySummary(db, cfg.timeZone, from, to, getSettings(db).profile, toLocal(now(), cfg.timeZone).date);
      const { birthDate: _b, ...profile } = s.profile;
      const measurements = s.measurements.slice(0, 60).map(({ id: _i, occurredUtc, date: _d, time: _t, ...m }) => ({ time: fmtLocal(occurredUtc, cfg.timeZone), ...m }));
      return {
        result: { timeZone: cfg.timeZone, profile, healthyWeight: s.healthyWeight, devices: s.devices, measurements, bloodPressure: s.bloodPressure },
        items: measurements.length + s.bloodPressure.readings.length,
      };
    },
  },
  {
    name: "propose_journal_entry",
    title: "Propose a journal entry",
    description:
      "Proposes one journal entry for something the user explicitly told you or showed you (a meal, a symptom, stress, their weight, how they feel, a note, a blood pressure reading). A weighing can carry the body composition values from the user's scale or body analysis report in body (copy only values shown, never estimate missing ones). It is saved as a proposal only; the user must confirm it in the Glidepath app before it counts. Record only what the user said, in their words. Never propose doses, corrections or treatment, and do not fill in values the user did not give. For something with a start and an end (a shower, shopping, a walk without a watch) use kind note with occurred_at as the start and ended_at as the end: it becomes one named period in the glucose chart.",
    scope: "glidepath.propose",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: JOURNAL_KINDS.filter(k=>k!=="insulin") },
        occurred_at: dateProp("When it happened, or when it started if ended_at is given"),
        ended_at: { type: "string", description: `note only: when it ended, with a time, such as 2026-12-11T19:10. Must have passed, at most ${MAX_INTERVAL / 3600_000} hours after occurred_at. occurred_at then needs a time too.` },
        text: { type: "string", minLength: 1, maxLength: 500, description: `Short description in the user's own words. With ended_at this is the name of the period, at most ${MAX_INTERVAL_NAME} characters, such as Douchen: use the same name every time so periods can be compared. Sleep the watch missed is named Slapen, a nap Dutje: only those exact names count as sleep, and only where the watch has none` },
        remark: { type: "string", maxLength: 500, description: "only with ended_at: what the user said about the period, apart from its name" },
        carbs_g: { type: "number", minimum: 0, maximum: 500, description: "meal only, if the user stated it" },
        severity: { type: "integer", minimum: 1, maximum: 5, description: "symptom or stress, 1 = mild, 5 = severe" },
        weight_kg: { type: "number", minimum: 25, maximum: 300, description: "weight only (required there): kilograms the user stated" },
        score: { type: "integer", minimum: 1, maximum: 5, description: "wellbeing only (required there): how the user feels, 1 = bad, 5 = very good" },
        energy: { type: "integer", minimum: 1, maximum: 5, description: "wellbeing only, if the user said it: energy, 1 = none, 5 = a lot" },
        device: { type: "string", maxLength: 40, description: "weight only: the scale or analyser, e.g. 'Weegschaal thuis' or 'Tanita MC-780'" },
        body: {
          type: "object",
          additionalProperties: false,
          description: "weight only: body composition values exactly as the scale or report shows them. Leave out anything not shown.",
          properties: Object.fromEntries(BODY_FIELDS.map((f) => [f.key, { type: f.int ? "integer" : "number", minimum: f.min, maximum: f.max, description: BODY_HINTS[f.key] ?? f.unit }])),
        },
        systolic: { type: "integer", minimum: 60, maximum: 260, description: "blood_pressure only (required there): upper value in mmHg" },
        diastolic: { type: "integer", minimum: 30, maximum: 160, description: "blood_pressure only (required there): lower value in mmHg" },
        pulse: { type: "integer", minimum: 30, maximum: 220, description: "blood_pressure only, if shown: pulse in bpm" },
      },
      required: ["kind", "occurred_at", "text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    auditKeys: ["kind"],
    run(args, { db, cfg, clientId, now }) {
      const kind = args.kind as JournalKind;
      if (kind==="insulin") throw new ToolInputError("Record insulin in the app.");
      if (!JOURNAL_KINDS.includes(kind)) throw new ToolInputError(`kind must be one of ${JOURNAL_KINDS.join(", ")}`);
      const occurred = parseInstant(args.occurred_at, "occurred_at", cfg.timeZone);
      if (occurred > now() + 3600_000) throw new ToolInputError("occurred_at lies in the future");
      if (occurred < now() - 366 * DAY) throw new ToolInputError("occurred_at is more than a year ago");
      const text = cleanText(args.text);
      if (!text || text.length > 500) throw new ToolInputError("text must be 1-500 characters");
      const isPeriod = args.ended_at !== undefined;
      if (isPeriod && kind !== "note") throw new ToolInputError("ended_at only belongs to kind note");
      if (!isPeriod && args.remark !== undefined) throw new ToolInputError("remark only belongs to a period with ended_at; put it in text");
      // Same rules as entries typed in the app (journal.ts); values that do not belong to the kind are refused.
      let data: JournalData;
      try {
        data = validateData(kind, {
          carbsG: args.carbs_g, insulinUnits: args.insulin_units, insulinType: args.insulin_type, severity: args.severity,
          weightKg: args.weight_kg, score: args.score, energy: args.energy, device: args.device,
          systolic: args.systolic, diastolic: args.diastolic, pulse: args.pulse,
          ...bodyArgs(args.body),
        });
        if (isPeriod) data = periodData(args, occurred, text, cfg.timeZone, now());
      } catch (e) {
        if (e instanceof RefDataError) throw new ToolInputError(`${e.message} (kind=${kind})`);
        throw e;
      }
      const id = createProposal(db, { kind, occurredUtc: occurred, timeZone: cfg.timeZone, text, data, proposedBy: `mcp:${clientId}` }, now());
      return {
        result: {
          proposalId: id,
          status: "pending",
          time: fmtLocal(occurred, cfg.timeZone),
          ...(typeof data.intervalEndUtc === "number" ? { end: fmtLocal(data.intervalEndUtc, cfg.timeZone) } : {}),
          message: "Saved as a proposal. Ask the user to confirm or reject it on the Vandaag screen of Glidepath; it does not count until then.",
        },
        items: 1,
      };
    },
  },
  {
    name: "get_sport_and_recovery",
    title: "Sport, sleep and recovery next to glucose",
    description:
      "Per day steps, energy, 24/7 heart rate, Suunto recovery balance and stress (empty for Garmin, whose Body Battery is another scale), sleep (duration, deep sleep, heart rate, HRV, quality, glucose during sleep) and workouts with their glucose reaction (start, end, change, lowest within 6 h, 2 h after), for up to 92 days. Includes per-sport averages and descriptive comparisons. These are associations in the user's own data, not advice.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "First day, YYYY-MM-DD (default: 13 days before `to`)" },
        to: { type: "string", description: "Last day, YYYY-MM-DD, included (default: today)" },
        include_days: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to", "include_days"],
    run(args, { db, cfg, now }) {
      const today = fmtLocal(now(), cfg.timeZone).slice(0, 10);
      const last = args.to === undefined ? today : String(args.to);
      const first = args.from === undefined ? addDays(last, -13) : String(args.from);
      if (!isDate(first) || !isDate(last)) throw new ToolInputError("from and to must be YYYY-MM-DD");
      const end = addDays(last, 1);
      const n = daysBetween(first, end);
      if (n < 1 || n > 92) throw new ToolInputError("period must be 1 to 92 days");
      const o = buildSport({ db, tz: cfg.timeZone, settings: getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh }) }, first, end);
      const result: Record<string, unknown> = {
        timeZone: cfg.timeZone,
        from: first,
        to: last,
        summary: o.summary,
        bySport: o.bySport,
        insights: o.insights,
        workouts: o.workouts.map((w) => ({
          id: w.id, source: providerLabel(w.provider), start: fmtLocal(w.startUtc, cfg.timeZone), sport: w.label, durationMin: w.durationMin, distanceKm: w.distanceKm,
          energyKcal: w.energyKcal, avgHr: w.avgHr, maxHr: w.maxHr, peakTrainingEffect: w.pte, feeling: w.feeling, recoveryTimeH: w.recoveryTimeH,
          glucoseMmolL: w.glucose,
        })),
      };
      if (args.include_days !== false) {
        result.days = o.days.map((d) => ({
          date: d.date,
          daySource: d.wellness ? providerLabel(d.wellness.provider) : null,
          nightSource: d.sleep ? providerLabel(d.sleep.provider) : null,
          glucose: d.glucose,
          steps: d.wellness?.steps ?? null,
          energyKcal: d.wellness?.energyKcal ?? null,
          heartRate24h: d.wellness ? { avg: d.wellness.hrAvg, min: d.wellness.hrMin, max: d.wellness.hrMax } : null,
          recoveryBalancePct: d.wellness ? { min: d.wellness.balanceMin, avg: d.wellness.balanceAvg, max: d.wellness.balanceMax } : null,
          stressSamples: d.wellness?.stress ?? null,
          sleep: d.sleep && {
            bedtime: d.sleep.periods ? fmtLocal(d.sleep.startUtc, cfg.timeZone) : null,
            wake: d.sleep.periods ? fmtLocal(d.sleep.endUtc, cfg.timeZone) : null,
            hours: r1(d.sleep.durationS / 3600), deepHours: d.sleep.deepS === null ? null : r1(d.sleep.deepS / 3600), periods: d.sleep.periods, manualHours: r1(d.sleep.manualS / 3600),
            hrAvg: d.sleep.hrAvg, hrMin: d.sleep.hrMin, hrvMs: d.sleep.hrvAvg, quality: d.sleep.quality, napMin: Math.round(d.sleep.napS / 60),
            glucoseMeanMmolL: d.sleep.glucoseMean, glucoseMinMmolL: d.sleep.glucoseMin,
          },
          workouts: d.workouts,
        }));
      }
      return { result, items: o.workouts.length + (args.include_days === false ? 0 : o.days.length) };
    },
  },
  {
    name: "get_sport_glucose_insights",
    title: "What training does to glucose: sessions and patterns",
    description:
      "Per training session (back-to-back workouts within 30 min are one session): sensor glucose at the start, trend before, lowest point and when, time to get back to the starting value, readings below the lower limit, the night after (00-06) and the next day, intensity (training effect, heart-rate zones), and logged carbs and bolus in the 3 hours before (independent windows, missing quantities are unknown). Plus patterns with n, median, a 90% interval and a confidence label (insufficient, indication, pattern), and a catalogue of which insights the data can already support. Up to 92 days. Descriptive associations in the user's own data, never treatment advice; report n and the confidence label with every pattern.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "First day, YYYY-MM-DD (default: 89 days before `to`)" },
        to: { type: "string", description: "Last day, YYYY-MM-DD, included (default: today)" },
        include_sessions: { type: "boolean", default: true },
        include_curves: { type: "boolean", default: false, description: "Median glucose change per 15 min from -60 to +240 min, per group" },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["from", "to", "include_sessions", "include_curves"],
    run(args, { db, cfg, now }) {
      const today = fmtLocal(now(), cfg.timeZone).slice(0, 10);
      const last = args.to === undefined ? today : String(args.to);
      const first = args.from === undefined ? addDays(last, -89) : String(args.from);
      if (!isDate(first) || !isDate(last)) throw new ToolInputError("from and to must be YYYY-MM-DD");
      for (const k of ["include_sessions", "include_curves"]) {
        if (args[k] !== undefined && typeof args[k] !== "boolean") throw new ToolInputError(`${k} must be a boolean`);
      }
      const end = addDays(last, 1);
      const n = daysBetween(first, end);
      if (n < 1 || n > 92) throw new ToolInputError("period must be 1 to 92 days");
      const o = buildSportGlucose({ db, tz: cfg.timeZone, settings: getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh }) }, first, end);
      const result: Record<string, unknown> = {
        timeZone: cfg.timeZone,
        from: first,
        to: last,
        glucoseUnit: "mmol/L",
        targetRangeMmolL: [o.low, o.high],
        dataQuality: o.dataQuality,
        patterns: o.patterns.map((p) => ({ id: p.id, metric: p.metric, confidence: p.confidence, groups: p.groups, difference: p.diff, correlation: p.rho, observationsStillNeeded: p.needed, text: p.text, method: p.detail })),
        catalogue: o.catalog,
        caveats: [
          "Sensor glucose lags blood glucose, more during exercise; the lowest point is searched until 4 h after the end.",
          "Associations in the user's own data, not causes; groups are not adjusted for food, insulin or starting value.",
          "Not a medical device. Never derive insulin, correction or carbohydrate advice from this.",
        ],
      };
      if (args.include_sessions !== false) {
        result.sessions = o.sessions.map((s) => ({
          id: s.id, workoutIds: s.workoutIds, start: fmtLocal(s.startUtc, cfg.timeZone), sport: s.label, durationMin: s.durationMin,
          energyKcal: s.kcal, peakTrainingEffect: s.pte, peakEpoc: s.peakEpoc, avgHr: s.avgHr, maxHr: s.maxHr,
          hrZoneSeconds: s.zones, shareZone4And5: s.hardShare, intensity: s.intensity, dayPart: s.dayPart,
          glucoseMmolL: s.glucose, loggedContext: s.context, nextDay: s.nextDay,
        }));
      }
      if (args.include_curves === true) {
        result.curves = { offsetsMin: o.offsets, fromStart: o.curves, fromEnd: o.curvesEnd };
      }
      return { result, items: o.sessions.length + o.patterns.length };
    },
  },
  {
    name: "get_suunto_sync_status",
    title: "What Suunto data Glidepath already has",
    description:
      "Check before syncing. Returns recent workout keys, daily, sleep, hourly, individual movement, recovery and heart-rate coverage plus available workout streams. Refresh yesterday and today, including raw suunto_activity_samples as activity_samples. Retry dates with hourly HR but no individual samples in windows of up to two days. Never turn hourly averages into samples.",
    scope: "glidepath.read",
    inputSchema: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 120, default: 14 } },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
    auditKeys: ["days"],
    run(args, { db, cfg, now }) {
      const days = intArg(args, "days", 14, 1, 120);
      const st = syncStatus(db);
      const recent = listWorkouts(db, now() - days * DAY, now() + DAY, getSettings(db).language, false, "suunto");
      const gaps = watchGaps(db,now()-days*DAY,now());
      const today=toLocal(now(),cfg.timeZone).date;
      const details=watchCoverage(db,cfg.timeZone,addDays(today,1-days),addDays(today,1));
      const streamList=db.prepare("SELECT DISTINCT stream FROM activity_stream WHERE activity_id=? ORDER BY stream");
      const state=db.prepare("SELECT state_json FROM connector_state WHERE name='suunto_hourly'").get();
      const hourly=state?JSON.parse(String(state.state_json)) as {lastSuccess?:number;error?:string;counts?:{samples:number}}:null;
      return {
        result: {
          timeZone: cfg.timeZone,
          today: fmtLocal(now(), cfg.timeZone).slice(0, 10),
          lastImport: st.lastImportAt ? fmtLocal(st.lastImportAt, cfg.timeZone) : null,
          workouts: { ...st.workouts, latestStart: st.workouts.latestStartUtc ? fmtLocal(st.workouts.latestStartUtc, cfg.timeZone) : null, latestStartUtc: undefined },
          dailyWellness: st.dailyWellness,
          sleep: st.sleep,
          hours: { count: st.hours.count, lastStart: st.hours.lastStartUtc ? fmtLocal(st.hours.lastStartUtc, cfg.timeZone) : null },
          heartRateSamples: { count: st.heartRateSamples.count, lastStart: st.heartRateSamples.lastStartUtc ? fmtLocal(st.heartRateSamples.lastStartUtc, cfg.timeZone) : null,
            hoursWithoutSamples: gaps.length, datesWithMissingSamples: [...new Set(gaps.map(t=>toLocal(t,cfg.timeZone).date))] },
          hourlySync:{lastSuccess:hourly?.lastSuccess?fmtLocal(hourly.lastSuccess,cfg.timeZone):null,
            lastSampleCount:hourly?.counts?.samples??0,failed:!!hourly?.error},
          details,
          recentWorkouts: recent.map((w) => ({ streams:streamList.all(w.id).map(r=>r.stream), start: fmtLocal(w.startUtc, cfg.timeZone), sport: w.label, workoutKey: w.key, hrSamples: w.hrSamples, hasDetails: w.pte !== null || w.feeling !== null })),
        },
        items: recent.length,
      };
    },
  },
  {
    name: "import_suunto_data",
    title: "Import Suunto data into Glidepath",
    description: [
      "Stores data from the Suunto connector in Glidepath. Pass the Suunto tool results unchanged (same field names, metric units); every section is optional.",
      "workouts: suunto_get_workout results. Ask suunto_get_workout for samples ['heart_rate','altitude','speed','cadence','power','temperature','pace','distance'] with max_points around 1 per second (max 1000); never 'location'. A suunto_list_workouts item works too but has no details.",
      "daily_activity: the `days` of suunto_daily_activity. activity_days / activity_hours: `points` of suunto_activity_samples with resolution day / hour.",
      "For the Sport & glucose timeline, include activity_samples with the raw points of suunto_activity_samples (resolution raw, up to 2 days, hr_avg present). Keep activity_hours separate.",
      "movement_samples: raw steps/energy points even without heart rate. recovery_samples: raw balance and stress state points. Both require samples=1, no end.",
      "recovery_days / recovery_hours: `points` of suunto_recovery with resolution day / hour. sleeps: the `sleeps` of suunto_sleep.",
      "Re-sending the same data is safe: workouts and sleeps are matched by key and start time, days and hours are refreshed. Serial numbers and positions are removed before storage.",
      "Use it only for the user's own Suunto data, fetched in this conversation or by their scheduled sync.",
    ].join(" "),
    scope: "glidepath.import",
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        SECTIONS.map((sct) => [sct, { type: "array", maxItems: MAX_ITEMS[sct], items: { type: "object" } }]),
      ),
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    auditKeys: [],
    run(args, { db, cfg }) {
      for (const k of Object.keys(args)) if (!(SECTIONS as readonly string[]).includes(k)) throw new ToolInputError(`unknown section ${k}; use ${SECTIONS.join(", ")}`);
      try {
        const s = importSuuntoData(db, args, { rawDir: cfg.rawDir, timeZone: cfg.timeZone, fileName: "mcp:import_suunto_data" });
        return {
          result: { importJobId: s.jobId, status: s.status, items: s.rowsTotal, ...s.report },
          items: s.rowsTotal,
        };
      } catch (e) {
        if (e instanceof SuuntoInputError) throw new ToolInputError(e.message);
        throw e;
      }
    },
  },
];
