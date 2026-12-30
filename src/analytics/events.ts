import type { Db } from "../db.ts";
import { localToUtc } from "../lib/time.ts";
import { resolveReadings, type SlotConflict } from "../timeline.ts";
import type { UseKind } from "../reference.ts";
import { matchWorkouts, sportHint, type SportHint } from "./workout-match.ts";
import { applyLunchWalks, isWalkNote } from "./lunch-walk.ts";
import { listWorkouts } from "../wellness.ts";
import { fmtNum, tr, type Lang } from "../i18n.ts";
import { workoutRef, type Provider } from "../wearables/providers.ts";

/** Existing basal schedule matching window, also used to flag competing records. */
export const LIBRE_MATCH_MS = 4 * 3_600_000;

/**
 * Loads glucose readings and "moments" (Excel tab Gebeurtenissen) from three
 * sources, without changing any of them:
 * - LibreView rows of type 4 (insulin), 5 (food) and 6 (note), kept as raw
 *   source records by the importer;
 * - logbook entries the user adds in Glidepath (optionally annotating one Libre row);
 * - journal entries confirmed from AI proposals (MCP);
 * - workouts from the watch (Suunto or Garmin).
 */

export interface Reading {
  t: number;
  v: number;
}

/** Neutral codes (API values); the app shows them in the user's language. */
export type EventKind = "meal" | "insulin" | "exercise" | "note" | "measurement";

export interface RawEvent {
  key: string;
  source: "libre" | "log" | "journal" | Provider;
  t: number;
  kind: EventKind;
  description: string;
  carbs: number | null;
  /** Insulin units by use; bolus = rapid/meal/correction. */
  bolus: number | null;
  /** Recorded by the schedule, still awaiting confirmation. */
  basalPending?: boolean;
  basal: number | null;
  otherInsulin: number | null;
  exerciseMin: number | null;
  /** Explicitly recorded activity name, separate from free text and food on the same row. */
  exerciseType?: string;
  /** Derived for display and totals only. Never used to infer workout links. */
  exerciseEstimated?: boolean;
  libreRecordId: number | null;
  logEntryId: number | null;
  /** Only a person's own entry can be changed. Its key may differ from the displayed sensor key. */
  editable?: { store: "logbook" | "journal"; id: number; version: number; workoutLink?: number };
  /** Glucose the user measured themselves (finger prick) in a logbook entry. */
  loggedGlucose: number | null;
  /** Libre values that a linked logbook entry overrides (kept for transparency). */
  libreCarbs?: number | null;
  /** Suunto workout (activity table) behind this moment. */
  activityId?: number;
  workoutStats?: { label: string; endUtc: number; energyKcal: number | null; pte: number | null; peakEpoc: number | null };
  sportHint?: SportHint;
  workoutLink?: number;
  /** Libre row whose meaning is not verified (record type 3): shown, flagged, blocks the dose helper. */
  unverified?: boolean;
  possibleDuplicateOf?: string[];
  /** Same session as this Suunto workout (key); its exercise is counted there (GP-017). */
  sameAs?: string;
  /** How sure the carbs value is (GP-005). null when there are no carbs. */
  carbsQuality?: CarbsQuality | null;
  /** Original text for meal suggestions, independent of later annotations. */
  libreMealNote?: string;
}

/**
 * confirmed: entered or confirmed by the user (or a Libre number); lower_bound: a meal with ingredients
 * without a carbs value (the real value is higher); suggested: filled in from a meal suggestion.
 * estimated: a logged meal with an estimated portion or unreviewed recipe.
 */
export type CarbsQuality = "confirmed" | "lower_bound" | "suggested" | "estimated";

// LibreView column positions (Dutch export; same order in every locale seen so far).
const F = { ts: 2, type: 3, rapid: 7, carbs: 9, long: 12, note: 13, mealIns: 16, corrIns: 17 } as const;

// Dutch and English words both apply, whatever the app language: notes in the Libre app are typed in
// whatever language the user thinks in at that moment, and a language switch must not reclassify history.
const EXERCISE = [
  "oefening", "hardlopen", "hardloop", "wandel", "sport", "fiets", "mtb", "krachttraining", "zwem", "fitness", "training",
  "crossfit", "cross-fit", "wod$", "roeien", "yoga", "padel", "tennis", "hiking",
  "exercise", "run$", "running", "walk", "cycling", "bike", "ride$", "swim", "gym", "workout", "strength",
];
const MEAL = [
  "ontbijt", "lunch", "avondeten", "diner", "gegeten", "maaltijd", "eten", "broodje", "boterham",
  "breakfast", "dinner", "supper", "ate$", "eaten", "meal", "snack", "sandwich",
];

/**
 * Keywords must start a word: the Excel used plain "contains", which made
 * "vergeten" a meal (it contains "eten"). A trailing "$" also requires the word
 * to end there, for short English words that start Dutch ones ("run" in
 * "rundvlees", "ate" in "atelier", "ride" in "ridder").
 */
const has = (text: string, words: string[]): boolean => {
  const l = text.toLowerCase();
  return words.some((w) => {
    const whole = w.endsWith("$");
    return new RegExp(`(^|[^\\p{L}])${whole ? w.slice(0, -1) : w}${whole ? "(?![\\p{L}])" : ""}`, "u").test(l);
  });
};

const num = (s: string | undefined): number | null => {
  if (!s || !s.trim()) return null;
  const n = Number(s.trim().replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

/**
 * Excel rules with one fix: insulin by record type; a food row (type 5) is
 * always a meal (the Excel turned "Eiwitreep voor t sporten" into exercise);
 * then exercise words, then meal words.
 */
export function classifyLibre(recordType: string, note: string): EventKind {
  if (recordType === "4") return "insulin";
  if (recordType === "3") return "insulin";
  if (recordType === "5") return "meal";
  if (has(note, EXERCISE)) return "exercise";
  if (has(note, MEAL)) return "meal";
  return "note";
}

/** LibreView device timestamp, DD-MM-YYYY HH:MM with optional :SS (same rule as the importer, GP-003). */
const TS = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;

export function libreTimestampUtc(s: string, timeZone: string): number | null {
  return libreTime(s, timeZone)?.utcMs ?? null;
}

function libreTime(s: string, timeZone: string) {
  const m = TS.exec(s.trim());
  if (!m) return null;
  return localToUtc(
    { year: Number(m[3]), month: Number(m[2]), day: Number(m[1]), hour: Number(m[4]), minute: Number(m[5]), second: Number(m[6] ?? 0) },
    timeZone,
  );
}

export function loadReadings(db: Db, fromUtc: number, toUtc: number): Reading[] {
  return loadResolvedReadings(db, fromUtc, toUtc).readings;
}

/** Sensor readings with one value per slot, plus the slots left out because sources disagree (GP-009). */
export function loadResolvedReadings(db: Db, fromUtc: number, toUtc: number, live = false): { readings: Reading[]; conflicts: SlotConflict[] } {
  // Read one slot of margin on both sides so duplicates and LibreLinkUp fill are judged the same at the edges.
  const margin = 15 * 60_000;
  const rows = db
    .prepare(
      `SELECT series, measured_at_utc AS t, value_mmol_l AS v FROM glucose_reading
        WHERE series IN ('historic', 'llu') AND measured_at_utc >= ? AND measured_at_utc < ? ORDER BY measured_at_utc`,
    )
    .all(fromUtc - margin, toUtc + margin) as { series: string; t: number; v: number }[];
  // Extra rows outside the requested window are for historical conflict checks only.
  const r = resolveReadings(rows.filter(r => r.series === "historic" || (r.t >= fromUtc && r.t < toUtc)), live);
  return {
    readings: r.rows.filter((x) => x.t >= fromUtc && x.t < toUtc).map((x) => ({ t: x.t, v: x.v })),
    conflicts: r.conflicts.filter((c) => c.t >= fromUtc && c.t < toUtc),
  };
}

export function lastReadingUtc(db: Db): number | null {
  const r = db.prepare("SELECT MAX(measured_at_utc) AS t FROM glucose_reading WHERE series IN ('historic', 'llu')").get() as { t: number | null };
  return r.t;
}

export interface LibreEventRecord {
  id: number;
  t: number;
  recordType: string;
  note: string;
  carbs: number | null;
  rapid: number | null;
  long: number | null;
  /** Record type 3: meaning of its insulin/carbs columns is not verified yet. */
  unverified: boolean;
  ambiguousTime?: boolean;
}

/** Moment of one LibreView row (UTC), or null when it has no valid timestamp. */
export function libreRecordTime(db: Db, id: number, timeZone: string): number | null {
  const r = db.prepare("SELECT payload_json AS payload FROM source_record WHERE id = ? AND source_type = 'libreview_csv'").get(id) as { payload: string } | undefined;
  if (!r) return null;
  const f = (JSON.parse(r.payload) as { fields: string[] }).fields;
  return libreTimestampUtc(f[F.ts] ?? "", timeZone);
}

/**
 * Parsed Libre rows per database, rebuilt only when source records change (review GP-028). The
 * dashboard loads several ranges per request; parsing every JSON payload each time was the hot path.
 */
const libreCache = new WeakMap<Db, { key: string; rows: LibreEventRecord[] }>();
// Evidence checks must see an in-place replacement even when count and max id
// are unchanged. Reuse the freshly parsed rows for the rest of the request.
export function refreshLibreEvents(db: Db) { libreCache.delete(db); }

function allLibreEvents(db: Db, timeZone: string): LibreEventRecord[] {
  const stamp = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS m FROM source_record
        WHERE source_type = 'libreview_csv' AND record_kind IN ('insulin_or_carbs', 'long_acting_insulin', 'food', 'note')`,
    )
    .get() as { n: number; m: number };
  const key = `${stamp.n}:${stamp.m}:${timeZone}`;
  const hit = libreCache.get(db);
  if (hit && hit.key === key) return hit.rows;
  const rows = db
    .prepare(
      `SELECT sr.id, sr.payload_json AS payload FROM source_record sr
        WHERE sr.source_type = 'libreview_csv' AND sr.record_kind IN ('insulin_or_carbs', 'long_acting_insulin', 'food', 'note')`,
    )
    .all() as { id: number; payload: string }[];
  const out: LibreEventRecord[] = [];
  for (const r of rows) {
    const f = (JSON.parse(r.payload) as { fields: string[] }).fields;
    const time = libreTime(f[F.ts] ?? "", timeZone);
    if (!time) continue;
    const t = time.utcMs;
    const recordType = (f[F.type] ?? "").trim();
    const note = (f[F.note] ?? "").trim();
    // Excel: a note row only counts when it has text.
    if (recordType === "6" && !note) continue;
    const rapid = num(f[F.rapid]) ?? (num(f[F.mealIns]) !== null || num(f[F.corrIns]) !== null ? (num(f[F.mealIns]) ?? 0) + (num(f[F.corrIns]) ?? 0) : null);
    const carbs = num(f[F.carbs]);
    const long = num(f[F.long]);
    // Type 3 without any value carries no information.
    if (recordType === "3" && rapid === null && carbs === null && long === null && !note) continue;
    out.push({ id: r.id, t, recordType, note, carbs, rapid, long, unverified: recordType === "3",
      ...(time.resolution !== "exact" ? { ambiguousTime:true } : {}) });
  }
  out.sort((a, b) => a.t - b.t || a.id - b.id);
  libreCache.set(db, { key, rows: out });
  return out;
}

/** LibreView food/insulin/note rows in [fromUtc, toUtc), sorted by time. */
export function loadLibreEvents(db: Db, timeZone: string, fromUtc = -Infinity, toUtc = Infinity): LibreEventRecord[] {
  const all = allLibreEvents(db, timeZone);
  if (fromUtc === -Infinity && toUtc === Infinity) return all.slice();
  let lo = 0, hi = all.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (all[mid]!.t < fromUtc) lo = mid + 1;
    else hi = mid;
  }
  const out: LibreEventRecord[] = [];
  for (let i = lo; i < all.length && all[i]!.t < toUtc; i++) out.push(all[i]!);
  return out;
}

interface LogRow {
  id: number;
  updatedAt: number;
  t: number;
  moment: string | null;
  glucose: number | null;
  mealName: string | null;
  portion: number | null;
  carbsMeal: number | null;
  carbsExtra: number | null;
  insulinName: string | null;
  insulinUse: UseKind | null;
  units: number | null;
  exerciseMin: number | null;
  exerciseType: string | null;
  factor: string | null;
  note: string | null;
  libreRecordId: number | null;
  /** 0 when the meal snapshot had ingredients without a carbs value. */
  carbsComplete: number | null;
  /** 'auto' = logged by the insulin schedule and not confirmed yet (src/basal-schedule.ts). */
  basalStatus: string | null;
  estimated: number | null;
  hasKnown: number;
}

function loadLogRows(db: Db, fromUtc: number, toUtc: number): LogRow[] {
  return db
    .prepare(
      `SELECT l.id, l.updated_at AS updatedAt, l.occurred_utc AS t, l.moment, l.glucose_mmol_l AS glucose, l.meal_name AS mealName, l.portion,
              l.carbs_meal_g AS carbsMeal, l.carbs_extra_g AS carbsExtra, l.insulin_name AS insulinName, l.insulin_use AS insulinUse,
              l.insulin_units AS units, l.exercise_min AS exerciseMin, l.exercise_type AS exerciseType, f.name AS factor, l.note,
              l.libre_record_id AS libreRecordId, l.carbs_complete AS carbsComplete,
              (SELECT b.status FROM basal_day b WHERE b.log_entry_id = l.id) AS basalStatus,
              EXISTS (SELECT 1 FROM json_each(l.meal_items_json) i WHERE json_extract(i.value, '$.estimated') = 1) AS estimated,
              EXISTS (SELECT 1 FROM json_each(l.meal_items_json) i WHERE json_extract(i.value, '$.carbs') IS NOT NULL) AS hasKnown
         FROM log_entry l LEFT JOIN factor f ON f.id = l.factor_id
        WHERE l.occurred_utc >= ? AND l.occurred_utc < ? ORDER BY l.occurred_utc`,
    )
    .all(fromUtc, toUtc) as unknown as LogRow[];
}

const logCarbsQuality = (l: LogRow): CarbsQuality => (l.carbsComplete === 0 ? "lower_bound" : l.estimated ? "estimated" : "confirmed");

const logCarbs = (l: LogRow): number | null =>
  (l.carbsMeal === null || (l.carbsComplete === 0 && !l.hasKnown && l.carbsMeal === 0)) && l.carbsExtra === null ? null : Math.round(((l.carbsMeal ?? 0) * (l.portion ?? 1) + (l.carbsExtra ?? 0)) * 10) / 10;

/** The user's own words stay as typed; only the words Glidepath adds follow the app language. */
function logDescription(l: LogRow, lang: Lang): string {
  const parts: string[] = [];
  if (l.mealName) parts.push(l.portion && l.portion !== 1 ? `${l.mealName} (${fmtNum(l.portion, lang, 2)}×)` : l.mealName);
  if (l.exerciseMin) parts.push(`${l.exerciseType ?? tr(lang, "event.exercise")} ${l.exerciseMin} min`);
  else if (l.exerciseType && isWalkNote("", l.exerciseType)) parts.push(l.exerciseType);
  if (l.units) parts.push(tr(lang, "event.units", { units: fmtNum(l.units, lang, 2), name: l.insulinName ?? tr(lang, "event.insulin") }));
  if (l.basalStatus === "auto") parts.push(tr(lang, "event.basalAuto"));
  if (l.factor) parts.push(l.factor);
  if (l.note) parts.push(l.note);
  return parts.join(" · ") || tr(lang, l.glucose !== null ? "event.measurement" : "event.empty");
}

function units(use: UseKind | null, n: number | null) {
  return {
    bolus: use === "bolus" ? n : null,
    basal: use === "basal" ? n : null,
    otherInsulin: use === "mix" || use === "other" || (use === null && n !== null) ? n : null,
  };
}

/**
 * Loads every moment in [fromUtc, toUtc). A complement annotates the Libre row,
 * keeping the original carbs for display. An explicit meal merge keeps the log row instead.
 */
export function loadEvents(
  db: Db,
  timeZone: string,
  fromUtc: number,
  toUtc: number,
  opts: { includeLibre: boolean; insulinUse: (name: string) => UseKind | null; lang?: Lang; lunchWalkMinutes?: number; overlappingWorkouts?: boolean },
): RawEvent[] {
  const lang = opts.lang ?? "nl";
  // A merged meal belongs to the manual entry's time. A narrow query may contain only
  // the sensor time, so don't rely on the log rows in this range to suppress duplicates.
  const merged = db.prepare("SELECT libre_record_id AS id FROM log_entry WHERE merged_libre_utc >= ? AND merged_libre_utc < ?")
    .all(fromUtc, toUtc);
  const mergedIds = new Set(merged.map((r) => r.id));
  const libre = loadLibreEvents(db, timeZone, fromUtc, toUtc).filter((r) => !mergedIds.has(r.id));
  const logs = loadLogRows(db, fromUtc, toUtc);
  const linked = new Map(logs.filter((l) => l.libreRecordId !== null).map((l) => [l.libreRecordId!, l]));
  const out: RawEvent[] = [];
  const walks: RawEvent[] = [];

  for (const r of libre) {
    const l = linked.get(r.id);
    const kind = classifyLibre(r.recordType, `${r.note} ${l?.note ?? ""} ${l?.mealName ?? ""}`);
    const libreCarbs = opts.includeLibre ? r.carbs : null;
    const lc = l ? logCarbs(l) : null;
    const ev: RawEvent = {
      key: `libre:${r.id}`,
      source: "libre",
      t: r.t,
      kind: l?.exerciseMin ? "exercise" : kind,
      description: [r.note || (r.recordType === "5" ? tr(lang, "event.foodNoNote") : r.recordType === "4" ? tr(lang, "event.insulinNoNote") : ""), l ? logDescription(l, lang) : ""]
        .filter(Boolean)
        .join(" · "),
      carbs: lc ?? libreCarbs,
      bolus: opts.includeLibre ? r.rapid : null,
      basal: opts.includeLibre ? r.long : null,
      otherInsulin: null,
      exerciseMin: l?.exerciseMin ?? null,
      ...(l?.exerciseType ? { exerciseType: l.exerciseType } : {}),
      libreRecordId: r.id,
      logEntryId: l?.id ?? null,
      ...(l ? { editable: { store: "logbook" as const, id: l.id, version: l.updatedAt } } : {}),
      loggedGlucose: l?.glucose ?? null,
      libreCarbs: r.carbs,
      libreMealNote: r.note,
    };
    // Only actual sport notes or their complements. Never absorb Libre food or insulin.
    if (ev.kind === "exercise" && r.recordType === "6" && r.rapid === null && r.long === null && r.carbs === null) {
      ev.sportHint = sportHint(l?.exerciseType || r.note, l?.exerciseMin ?? null, l?.updatedAt);
    }
    if (l?.units) {
      // The user's own insulin entry on this row replaces every Libre insulin value, so nothing is counted twice.
      const u = units(l.insulinUse, l.units);
      ev.bolus = u.bolus;
      ev.basal = u.basal;
      ev.otherInsulin = u.otherInsulin;
    }
    if (ev.kind === "note" && (ev.carbs != null || l?.mealName)) ev.kind = "meal";
    if (r.unverified) {
      ev.unverified = true;
      if (!l?.units && r.rapid === null && r.long === null && r.carbs !== null) ev.kind = "meal";
    }
    ev.carbsQuality = ev.carbs === null ? null : lc !== null ? logCarbsQuality(l!) : "confirmed";
    if (opts.lunchWalkMinutes && r.recordType === "6" && isWalkNote(r.note, l?.exerciseType, l?.note)) walks.push(ev);
    out.push(ev);
  }

  for (const l of logs) {
    if (l.libreRecordId !== null && libre.some((r) => r.id === l.libreRecordId)) continue;
    const carbs = logCarbs(l);
    const walk = isWalkNote("", l.exerciseType);
    const kind: EventKind = carbs !== null || l.mealName ? "meal" : l.exerciseMin || walk ? "exercise" : l.units ? "insulin" : l.glucose !== null && !l.note && !l.factor ? "measurement" : "note";
    const ev: RawEvent = {
      key: `log:${l.id}`,
      source: "log",
      t: l.t,
      kind,
      description: logDescription(l, lang),
      ...(l.basalStatus === "auto" ? { basalPending: true } : {}),
      carbs,
      carbsQuality: carbs === null ? null : logCarbsQuality(l),
      ...units(l.insulinUse, l.units),
      exerciseMin: l.exerciseMin,
      ...(l.exerciseType ? { exerciseType: l.exerciseType } : {}),
      ...((l.exerciseMin || (walk && l.exerciseMin === null)) && !l.libreRecordId ? { sportHint: sportHint(l.exerciseType || l.note || "", l.exerciseMin, l.updatedAt) } : {}),
      libreRecordId: null,
      logEntryId: l.id,
      editable: { store: "logbook", id: l.id, version: l.updatedAt },
      loggedGlucose: l.glucose,
    };
    out.push(ev);
    if (opts.lunchWalkMinutes && !l.libreRecordId && (l.exerciseType || kind === "note") &&
        isWalkNote(l.note ?? "", l.exerciseType)) walks.push(ev);
  }

  const journal = db
    // Deleted entries and states (weight, wellbeing, blood pressure) are not moments with a glucose reaction.
    .prepare(`SELECT id, kind, occurred_utc AS t, text, data_json, COALESCE(updated_at,created_at) AS version FROM journal_entry
               WHERE occurred_utc >= ? AND occurred_utc < ? AND deleted_at IS NULL AND kind NOT IN ('weight', 'wellbeing', 'blood_pressure')`)
    .all(fromUtc, toUtc) as { id: number; kind: string; t: number; text: string; data_json: string; version: number }[];
  for (const j of journal) {
    const d = JSON.parse(j.data_json) as { carbsG?: number; insulinUnits?: number; insulinType?: string; topic?: string; condition?: string; intervalEndUtc?: number; allDay?: number; factorId?:number };
    if (d.allDay) continue; // Day context has no time or post-event glucose response.
    const use = d.insulinUnits !== undefined ? (opts.insulinUse(d.insulinType ?? "") ?? null) : null;
    // Naming an interval "Na het hardlopen" must not create a second workout.
    const kind: EventKind = d.intervalEndUtc || d.topic || d.condition || d.factorId || j.kind==="stress" ? "note" : j.kind === "meal" ? (has(j.text, EXERCISE) ? "exercise" : "meal") : j.kind === "insulin" ? "insulin" : has(j.text, EXERCISE) ? "exercise" : "note";
    out.push({
      key: `journal:${j.id}`,
      editable: { store: "journal", id: j.id, version: j.version },
      source: "journal",
      t: j.t,
      kind,
      description: j.text,
      carbs: d.carbsG ?? null,
      carbsQuality: d.carbsG === undefined ? null : "confirmed",
      ...units(use, d.insulinUnits ?? null),
      exerciseMin: null,
      libreRecordId: null,
      logEntryId: null,
      loggedGlucose: null,
    });
  }
  const workouts = listWorkouts(db, fromUtc, toUtc, lang, opts.overlappingWorkouts).sort((a, b) => a.startUtc - b.startUtc);
  for (const w of workouts) {
    const parts = [w.label, `${Math.round(w.durationMin)} min`];
    if (w.distanceKm) parts.push(`${fmtNum(w.distanceKm, lang, 1)} km`);
    if (w.avgHr) parts.push(tr(lang, "event.avgHr", { hr: Math.round(w.avgHr) }));
    out.push({
      key: workoutRef(w.provider, w.id),
      source: w.provider,
      t: w.startUtc,
      kind: "exercise",
      description: parts.join(" · "),
      carbs: null,
      bolus: null,
      basal: null,
      otherInsulin: null,
      exerciseMin: Math.round(w.durationMin),
      libreRecordId: null,
      logEntryId: null,
      loggedGlucose: null,
      activityId: w.id,
      sportHint: sportHint(w.sport || w.title || "", w.durationMin),
      workoutStats: { label: w.label, endUtc: w.endUtc, energyKcal: w.energyKcal, pte: w.pte, peakEpoc: w.peakEpoc },
    });
  }
  // An existing Libre complement already has one canonical ref. Competing
  // records have to be reviewed, even if a scheduled dose has a different amount.
  const relevant=(e:RawEvent)=>!e.basalPending && (e.basal || e.bolus);
  const manual=out.filter(e=>e.source!=="libre" && relevant(e));
  const confirmedSchedule=new Set(logs.filter(l=>l.basalStatus==="confirmed").map(l=>l.id));
  for (const imported of out) {
    if (imported.source!=="libre" || !relevant(imported)) continue;
    for (const log of manual) {
      const gap=Math.abs(imported.t-log.t);
      const schedule=log.basal && imported.basal && confirmedSchedule.has(log.logEntryId??-1) && gap<=LIBRE_MATCH_MS;
      const sameAmount=log.basal && imported.basal===log.basal || log.bolus && imported.bolus===log.bolus;
      if (!schedule && !(gap<=10*60000 && sameAmount)) continue;
      (imported.possibleDuplicateOf??=[]).push(log.key);
      (log.possibleDuplicateOf??=[]).push(imported.key);
    }
  }
  const matched = matchWorkouts(db, out, timeZone);
  // Only an explicit link can carry the manual entry to a collapsed watch row.
  const leaders = new Map(out.filter(e => e.workoutLink && !e.sameAs).map(e => [e.key, e]));
  for (const e of out) {
    if (!e.workoutLink || !e.editable) continue;
    e.editable.workoutLink = e.workoutLink;
    const lead = e.sameAs && leaders.get(e.sameAs);
    if (lead && lead.workoutLink === e.workoutLink) lead.editable ??= e.editable;
  }
  for (const e of out) if (matched.has(e.key)) e.description += " · " + tr(lang, "event.alsoInLogbook");
  if (opts.lunchWalkMinutes && walks.length) applyLunchWalks(walks, out, timeZone, opts.lunchWalkMinutes);
  return out.sort((a, b) => a.t - b.t || a.key.localeCompare(b.key));
}
