/**
 * Data inventory, export and delete preview (review 2026-12-17, GP-031).
 *
 * Glidepath keeps data in several places: the SQLite database (normalized rows plus the original source
 * records), the raw import files, backups, and the sources it pulls from. Before anything can be deleted
 * The user needs to see all of them. This module only reads: the delete preview describes what a deletion would
 * touch and what could bring the data back, and changes nothing.
 */
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { PORTIE } from "./portions.ts";
import { NEVO } from "./nevo.ts";
import { inTransaction, type Db } from "./db.ts";
import { addDays, localStartUtc } from "./analytics/time.ts";
import { libreTimestampUtc, loadLibreEvents } from "./analytics/events.ts";
import { removeWatchFile } from "./wearables/files.ts";
import { resolveWatches } from "./wearables/resolve.ts";
import { tr, type Lang, type MessageKey } from "./i18n.ts";

type Category = "gezondheid" | "bron" | "referentie" | "assistent" | "toegang";

interface TableInfo {
  table: string;
  category: Category;
  /** SQL expression for the UTC time of a row, for range filters. Null for reference data. */
  time: string | null;
  /** Included in the export. Access secrets (only hashes are stored) are left out on purpose. */
  export: boolean;
}

const TABLES: TableInfo[] = [
  { table: "glucose_forecast", category: "gezondheid", time: "origin", export: true },
  { table: "glucose_reading", category: "gezondheid", time: "measured_at_utc", export: true },
  { table: "workout_link_note", category: "gezondheid", time: null, export: true },
  { table: "workout_link", category: "gezondheid", time: "start_utc", export: true },
  { table: "log_entry", category: "gezondheid", time: "occurred_utc", export: true },
  { table: "basal_day", category: "gezondheid", time: null, export: true },
  { table: "journal_entry", category: "gezondheid", time: "occurred_utc", export: true },
  { table: "journal_revision", category: "gezondheid", time: "changed_at", export: true },
  { table: "activity", category: "gezondheid", time: "start_utc", export: true },
  { table: "hr_sample", category: "gezondheid", time: "t_utc", export: true },
  { table: "activity_stream", category: "gezondheid", time: null, export: true },
  { table: "daily_wellness", category: "gezondheid", time: null, export: true },
  { table: "wellness_hour", category: "gezondheid", time: "start_utc", export: true },
  { table: "coach_goal", category: "gezondheid", time: null, export: true },
  { table: "coach_record", category: "gezondheid", time: null, export: true },
  { table: "care_record", category: "gezondheid", time: null, export: true },
  { table: "life_plan", category: "gezondheid", time: "start_utc", export: true },
  { table: "supply", category: "referentie", time: null, export: true },
  { table: "strength_program", category: "referentie", time: null, export: true },
  { table: "strength_program_version", category: "referentie", time: null, export: true },
  { table: "strength_proposal", category: "referentie", time: null, export: true },
  { table: "strength_exercise", category: "referentie", time: null, export: true },
  { table: "strength_session", category: "gezondheid", time: "start_utc", export: true },
  { table: "strength_set", category: "gezondheid", time: null, export: true },
  { table: "trial", category: "gezondheid", time: "created_at", export: true },
  { table: "trial_run", category: "gezondheid", time: "created_at", export: true },
  { table: "meal_rating", category: "gezondheid", time: "updated_at", export: true },
  { table: "meal_revision", category: "gezondheid", time: "changed_at", export: true },
  { table: "meal_group", category: "referentie", time: null, export: true },
  { table: "meal_group_member", category: "referentie", time: null, export: true },
  { table: "meal_group_skip", category: "referentie", time: null, export: true },
  { table: "coach_profile_review", category: "gezondheid", time: null, export: true },
  { table: "coach_note", category: "gezondheid", time: null, export: true },
  { table: "watch_sample", category: "gezondheid", time: "start_utc", export: true },
  { table: "wellness_hr_sample", category: "gezondheid", time: "start_utc", export: true },
  { table: "sleep_session", category: "gezondheid", time: "start_utc", export: true },
  { table: "wearable_metric", category: "gezondheid", time: null, export: true },
  { table: "watch_day", category: "bron", time: null, export: true },
  { table: "watch_choice", category: "referentie", time: null, export: true },
  { table: "wearable_sample", category: "gezondheid", time: "t_utc", export: true },
  { table: "wearable_dataset", category: "bron", time: null, export: true },
  { table: "wearable_event", category: "bron", time: "at", export: true },
  { table: "activity_pair", category: "referentie", time: null, export: true },
  { table: "activity_file", category: "bron", time: "fetched_at", export: true },
  { table: "source_record", category: "bron", time: null, export: true },
  { table: "import_job", category: "bron", time: "imported_at", export: true },
  { table: "deleted_period", category: "bron", time: "deleted_at", export: true },
  { table: "connector_state", category: "bron", time: null, export: false },
  { table: "ingredient", category: "referentie", time: null, export: true },
  { table: "ingredient_source", category: "referentie", time: null, export: true },
  { table: "ingredient_nutrient", category: "referentie", time: null, export: true },
  { table: "nutrition_batch", category: "assistent", time: "created_at", export: true },
  { table: "nutrition_finding", category: "referentie", time: null, export: true },
  { table: "nutrition_audit", category: "referentie", time: "at", export: true },
  { table: "source_audit", category: "bron", time: "at", export: true },
  { table: "source_issue", category: "bron", time: null, export: true },
  { table: "source_issue_event", category: "bron", time: "at", export: true },
  { table: "research_revision", category: "assistent", time: "changed", export: true },
  { table: "research_run", category: "assistent", time: "started", export: true },
  { table: "research_proposal", category: "assistent", time: "created", export: true },
  { table: "research_audit", category: "assistent", time: "at", export: true },
  { table: "meal", category: "referentie", time: null, export: true },
  { table: "photo_recipe_cache", category: "assistent", time: null, export: false },
  { table: "recipe_details", category: "referentie", time: null, export: true },
  { table: "meal_item", category: "referentie", time: null, export: true },
  { table: "insulin_type", category: "referentie", time: null, export: true },
  { table: "log_identity", category: "referentie", time: null, export: false },
  { table: "insulin_preferences", category: "referentie", time: null, export: true },
  { table: "insulin_choice", category: "referentie", time: null, export: true },
  // Contains private text, identity and request receipts. No generic export.
  { table: "insulin_use_history", category: "referentie", time: "changed_at", export: false },
  { table: "meal_agreement", category: "referentie", time: "updated_at", export: true },
  { table: "meal_context", category: "gezondheid", time: null, export: true },
  { table: "meal_injection", category: "gezondheid", time: null, export: true },
  { table: "meal_request", category: "referentie", time: "created_at", export: false },
  { table: "factor", category: "referentie", time: null, export: true },
  { table: "feedback", category: "referentie", time: "created_at", export: true },
  { table: "screen_use", category: "referentie", time: null, export: true },
  { table: "app_setting", category: "referentie", time: null, export: true },
  { table: "food_proposal", category: "assistent", time: "occurred_utc", export: true },
  { table: "journal_proposal", category: "assistent", time: "occurred_utc", export: true },
  { table: "mcp_audit", category: "assistent", time: "at", export: true },
  { table: "oauth_client", category: "toegang", time: null, export: false },
  { table: "oauth_token", category: "toegang", time: null, export: false },
  { table: "oauth_code", category: "toegang", time: null, export: false },
  { table: "oauth_pending", category: "toegang", time: null, export: false },
];

/** Names that show one watch at a time. An export, a count or a removal covers every watch (docs/wearables.md). */
const WATCH_VIEWS = new Set(["activity", "daily_wellness", "wellness_hour", "wellness_hr_sample", "watch_sample", "sleep_session"]);
const stored = (table: string): string => (WATCH_VIEWS.has(table) ? table + "_all" : table);

/** Label of a table for the Data screen, in the app language (key privacy.table.<table>). */
const tableLabel = (table: string, lang: Lang): string => tr(lang, `privacy.table.${table}` as MessageKey);

/** Copies outside the database that the app cannot list itself. Shown in inventory and delete preview. */
const outsideCopies = (lang: Lang): string[] =>
  (["backups", "libreview", "llu", "suunto", "garmin", "assistant"] as const).map((k) => tr(lang, `privacy.outside.${k}`));

export interface InventoryRow {
  table: string;
  label: string;
  category: Category;
  rows: number;
  firstUtc: number | null;
  lastUtc: number | null;
  inExport: boolean;
}

export interface Inventory {
  generatedAt: number;
  tables: InventoryRow[];
  rawFiles: { count: number; bytes: number; dir: string };
  outsideCopies: string[];
  reimportPolicy: string;
}

function hasTable(db: Db, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name = ?").get(name) !== undefined;
}

function rawFiles(rawDir: string): { count: number; bytes: number } {
  if (!existsSync(rawDir)) return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        count++;
        bytes += statSync(p).size;
      }
    }
  };
  walk(rawDir);
  return { count, bytes };
}

export function inventory(db: Db, rawDir: string, now = Date.now(), lang: Lang = "nl"): Inventory {
  const tables: InventoryRow[] = [];
  for (const t of TABLES) {
    if (!hasTable(db, t.table)) continue;
    const r = (t.time
      ? db.prepare(`SELECT COUNT(*) AS n, MIN(${t.time}) AS a, MAX(${t.time}) AS b FROM ${stored(t.table)}`).get()
      : db.prepare(`SELECT COUNT(*) AS n, NULL AS a, NULL AS b FROM ${stored(t.table)}`).get()) as { n: number; a: number | null; b: number | null };
    tables.push({ table: t.table, label: tableLabel(t.table, lang), category: t.category, rows: r.n, firstUtc: r.a, lastUtc: r.b, inExport: t.export });
  }
  return { generatedAt: now, tables, rawFiles: { ...rawFiles(rawDir), dir: "raw/" }, outsideCopies: outsideCopies(lang), reimportPolicy: tr(lang, "privacy.reimport") };
}

export interface Range {
  from: string; // local date, inclusive
  to: string; // local date, exclusive
}

/** Row filters for [fromUtc, toUtc) per table; tables without their own time follow their parent. */
function rangeFilters(fromUtc: number, toUtc: number, from: string, to: string): Record<string, { where: string; args: (number | string)[] }> {
  const t = (col: string) => ({ where: `${col} >= ? AND ${col} < ?`, args: [fromUtc, toUtc] });
  return {
    glucose_forecast: t("origin"),
    glucose_reading: t("measured_at_utc"),
    meal_context: {where:"meal_id IN (SELECT id FROM log_entry WHERE occurred_utc>=? AND occurred_utc<?)",args:[fromUtc,toUtc]},
    meal_injection: {where:"injection_id IN (SELECT id FROM log_entry WHERE occurred_utc>=? AND occurred_utc<?)",args:[fromUtc,toUtc]},
    log_entry: t("occurred_utc"),
    meal_rating: { where: "log_entry_id IN (SELECT id FROM log_entry WHERE occurred_utc >= ? AND occurred_utc < ?)", args: [fromUtc, toUtc] },
    meal_revision: { where: "log_entry_id IN (SELECT id FROM log_entry WHERE occurred_utc >= ? AND occurred_utc < ?)", args: [fromUtc, toUtc] },
    workout_link: t("start_utc"),
    workout_link_note: { where: "link_id IN (SELECT id FROM workout_link WHERE start_utc >= ? AND start_utc < ?)", args: [fromUtc, toUtc] },
    journal_entry: t("occurred_utc"),
    journal_proposal: t("occurred_utc"),
    food_proposal: t("occurred_utc"),
    journal_revision: { where: "entry_id IN (SELECT id FROM journal_entry WHERE occurred_utc >= ? AND occurred_utc < ?)", args: [fromUtc, toUtc] },
    activity: t("start_utc"),
    hr_sample: { where: "activity_id IN (SELECT id FROM activity_all WHERE start_utc >= ? AND start_utc < ?)", args: [fromUtc, toUtc] },
    activity_stream: { where: "activity_id IN (SELECT id FROM activity_all WHERE start_utc >= ? AND start_utc < ?)", args: [fromUtc, toUtc] },
    daily_wellness: { where: "date >= ? AND date < ?", args: [from, to] },
    basal_day: { where: "date >= ? AND date < ?", args: [from, to] },
    wellness_hour: t("start_utc"),
    watch_sample: t("start_utc"),
    coach_goal: { where: "start >= ? AND start < ?", args: [from,to] },
    coach_record: { where: "date >= ? AND date < ?", args: [from,to] },
    coach_profile_review: { where: "date >= ? AND date < ?", args: [from,to] },
    coach_note: { where: "date >= ? AND date < ?", args: [from,to] },
    care_record: { where: "date >= ? AND date < ?", args: [from,to] },
    life_plan: t("start_utc"),
    strength_session: t("start_utc"),
    strength_set: { where: "session_id IN (SELECT id FROM strength_session WHERE start_utc >= ? AND start_utc < ?)", args: [fromUtc,toUtc] },
    screen_use: { where: "day >= ? AND day < ?", args: [from,to] },
    trial: { where: "start >= ? AND start < ?", args: [from,to] },
    trial_run: { where: "log_entry_id IN (SELECT id FROM log_entry WHERE occurred_utc >= ? AND occurred_utc < ?) OR trial_id IN (SELECT id FROM trial WHERE start >= ? AND start < ?)", args: [fromUtc,toUtc,from,to] },
    wellness_hr_sample: t("start_utc"),
    sleep_session: t("start_utc"),
    wearable_metric: { where: "date >= ? AND date < ?", args: [from, to] },
    wearable_sample: t("t_utc"),
    watch_day: { where: "date >= ? AND date < ?", args: [from, to] },
    activity_file: { where: "activity_id IN (SELECT id FROM activity_all WHERE start_utc >= ? AND start_utc < ?)", args: [fromUtc, toUtc] },
    mcp_audit: t("at"),
  };
}

export interface DeletePreview {
  range: Range;
  fromUtc: number;
  toUtc: number;
  changesNothing: true;
  rows: { table: string; label: string; rows: number }[];
  sourceRecords: number;
  importJobs: { id: number; sourceType: string; fileName: string; importedAt: number; rawFile: string; alsoOutsideRange: boolean }[];
  notTouched: string[];
  outsideCopies: string[];
  reimportPolicy: string;
}

// Also remove derived values if a target, a sensor window or context overlaps
// the deleted period. No model parameters are stored outside this database.
function forecastDeletion(from: number, to: number) {
  return { where: "target + 60000 >= ? AND origin < ?", args: [from, to + 24 * 60 * 60_000] };
}

// Include monthly checks removed with their parent, even outside the selected dates.
function profileReviewDeletion(range: Range) {
  return {
    where: "(date >= ? AND date < ?) OR profile_id IN (SELECT id FROM coach_record WHERE date >= ? AND date < ?)",
    args: [range.from, range.to, range.from, range.to],
  };
}

/** What deleting [from, to) would touch. Read-only: runs SELECTs only. */
export function deletePreview(db: Db, tz: string, range: Range, lang: Lang = "nl"): DeletePreview {
  const fromUtc = localStartUtc(range.from, tz);
  const toUtc = localStartUtc(range.to, tz);
  const filters = rangeFilters(fromUtc, toUtc, range.from, range.to);
  filters.glucose_forecast = forecastDeletion(fromUtc, toUtc);
  filters.coach_profile_review = profileReviewDeletion(range);
  const rows: DeletePreview["rows"] = [];
  for (const t of TABLES) {
    const f = filters[t.table];
    if (!f || !hasTable(db, t.table)) continue;
    const r = db.prepare(`SELECT COUNT(*) AS n FROM ${stored(t.table)} WHERE ${f.where}`).get(...f.args) as { n: number };
    rows.push({ table: t.table, label: tableLabel(t.table, lang), rows: r.n });
  }

  // Source records behind the rows in range (including Libre food, insulin and note rows, which have no
  // table of their own), and the imports (raw files) they came from.
  const ids = sourceRecordIds(db, tz, fromUtc, toUtc);
  const jobIds = new Set<number>();
  const jobOf = db.prepare("SELECT import_job_id AS j FROM source_record WHERE id = ?");
  for (const id of ids) jobIds.add((jobOf.get(id) as { j: number }).j);
  for (const r of db.prepare(`SELECT import_job_id AS j FROM daily_wellness_all WHERE date >= ? AND date < ?
                              UNION SELECT import_job_id FROM wellness_hour_all WHERE start_utc >= ? AND start_utc < ?
                              UNION SELECT import_job_id FROM wellness_hr_sample_all WHERE start_utc >= ? AND start_utc < ?
                              UNION SELECT import_job_id FROM watch_sample_all WHERE start_utc >= ? AND start_utc < ?
                              UNION SELECT import_job_id FROM wearable_metric WHERE date >= ? AND date < ?
                              UNION SELECT import_job_id FROM wearable_sample WHERE t_utc >= ? AND t_utc < ?`)
    .all(range.from, range.to, fromUtc, toUtc, fromUtc, toUtc, fromUtc, toUtc, range.from, range.to, fromUtc, toUtc) as { j: number }[]) jobIds.add(r.j);
  // Only imports that have a file: LibreLinkUp measurements live in source_record alone.
  const hasFile = db.prepare("SELECT 1 FROM import_job WHERE id = ? AND raw_deleted_at IS NULL");
  const jobs = [...jobIds].filter((id) => hasFile.get(id)).sort((a, b) => a - b).map((id) => {
    const j = db.prepare("SELECT id, source_type AS sourceType, file_name AS fileName, imported_at AS importedAt, raw_path AS rawPath FROM import_job WHERE id = ?")
      .get(id) as { id: number; sourceType: string; fileName: string; importedAt: number; rawPath: string };
    const inJob = db.prepare("SELECT id FROM source_record WHERE import_job_id = ?").all(id) as { id: number }[];
    const outside = inJob.some((r) => !ids.has(r.id))
      || db.prepare("SELECT 1 FROM daily_wellness_all WHERE import_job_id = ? AND (date < ? OR date >= ?)").get(id, range.from, range.to) !== undefined
      || db.prepare("SELECT 1 FROM wearable_metric WHERE import_job_id = ? AND (date < ? OR date >= ?)").get(id, range.from, range.to) !== undefined
      || db.prepare("SELECT 1 FROM watch_sample_all WHERE import_job_id = ? AND (start_utc < ? OR start_utc >= ?)").get(id, fromUtc, toUtc) !== undefined
      || db.prepare("SELECT 1 FROM wellness_hr_sample_all WHERE import_job_id = ? AND (start_utc < ? OR start_utc >= ?)").get(id, fromUtc, toUtc) !== undefined;
    return { ...j, outside };
  });
  const sourceRecords = ids.size;

  return {
    range,
    fromUtc,
    toUtc,
    changesNothing: true,
    rows,
    sourceRecords,
    importJobs: jobs.map((j) => ({
      id: j.id, sourceType: j.sourceType, fileName: j.fileName, importedAt: j.importedAt,
      rawFile: j.rawPath.split(/[\\/]/).pop() ?? j.rawPath, alsoOutsideRange: j.outside,
    })),
    notTouched: (["reference", "access", "rawFiles", "audit"] as const).map((k) => tr(lang, `privacy.notTouched.${k}`)),
    outsideCopies: outsideCopies(lang),
    reimportPolicy: tr(lang, "privacy.reimport"),
  };
}

export interface ExportFile {
  format: "glidepath-export";
  version: 1;
  exportedAt: number;
  timeZone: string;
  range: Range | null;
  note: string;
  nevo: typeof NEVO;
  portie: typeof PORTIE;
  tables: Record<string, unknown[]>;
}

/**
 * Readable JSON export of everything Glidepath stores about the user, optionally limited to a period
 * (reference data and source records then follow the rows in range). Access secrets are never exported.
 */
export function exportData(db: Db, tz: string, range: Range | null, now = Date.now(), lang: Lang = "nl", options: { photos?: boolean; settings?: boolean } = {}): ExportFile {
  const tables: Record<string, unknown[]> = {};
  const filters = range ? rangeFilters(localStartUtc(range.from, tz), localStartUtc(range.to, tz), range.from, range.to) : null;
  for (const t of TABLES) {
    if (!t.export || !hasTable(db, t.table)) continue;
    if (!filters) {
      tables[t.table] = db.prepare(`SELECT * FROM ${stored(t.table)}${t.table === "glucose_forecast" ? " WHERE actual IS NOT NULL" : ""}`).all();
      continue;
    }
    // A period extract follows health records only, never the entire library,
    // draft proposals, audit metadata or unrelated configuration.
    const f = filters[t.table];
    if (f && t.category === "gezondheid") tables[t.table] = db.prepare(`SELECT * FROM ${stored(t.table)} WHERE ${f.where}${t.table === "glucose_forecast" ? " AND actual IS NOT NULL" : ""}`).all(...f.args);
  }
  if (filters && range) {
    const { where, args } = filters.log_entry!;
    const used = `SELECT meal_id FROM log_entry WHERE ${where}`;
    const foods = `SELECT ingredient_id FROM meal_item WHERE meal_id IN (${used})`;
    for (const [table, col, query] of [
      ["meal", "id", used], ["meal_item", "meal_id", used], ["recipe_details", "meal_id", used],
      ["ingredient", "id", foods], ["ingredient_source", "ingredient_id", foods], ["ingredient_nutrient", "ingredient_id", foods],
      ["insulin_type", "id", `SELECT insulin_type_id FROM log_entry WHERE ${where}`],
      ["factor", "id", `SELECT factor_id FROM log_entry WHERE ${where} UNION SELECT json_extract(data_json,'$.factorId') FROM journal_entry WHERE ${filters.journal_entry!.where}`],
    ] as const) {
      const fields = table === "recipe_details" && options.photos !== true
        ? "meal_id, servings, yield_g, yield_ml, source, preparation, estimated, estimated_portion_g" : "*";
      tables[table] = db.prepare(`SELECT ${fields} FROM ${table} WHERE ${col} IN (${query})`).all(...args, ...(table==="factor" ? filters.journal_entry!.args : []));
    }
    if (options.settings === true) tables.app_setting = db.prepare("SELECT * FROM app_setting").all();
    const ids = sourceRecordIds(db, tz, localStartUtc(range.from, tz), localStartUtc(range.to, tz));
    const one = db.prepare("SELECT * FROM source_record WHERE id = ?");
    tables.source_record = [...ids].sort((a, b) => a - b).map((id) => one.get(id)!);
  }
  return {
    format: "glidepath-export",
    nevo: NEVO,
    portie: PORTIE,
    version: 1,
    exportedAt: now,
    timeZone: tz,
    range,
    note: tr(lang, "privacy.exportNote"),
    tables,
  };
}

/** Ids of all source records whose data falls in [fromUtc, toUtc). */
function sourceRecordIds(db: Db, tz: string, fromUtc: number, toUtc: number): Set<number> {
  const rows = db.prepare(`
    SELECT source_record_id AS id FROM glucose_reading WHERE measured_at_utc >= ?1 AND measured_at_utc < ?2
    UNION SELECT source_record_id FROM activity_all WHERE start_utc >= ?1 AND start_utc < ?2
    UNION SELECT api_source_record_id FROM activity_all WHERE start_utc >= ?1 AND start_utc < ?2 AND api_source_record_id IS NOT NULL
    UNION SELECT source_record_id FROM sleep_session_all WHERE start_utc >= ?1 AND start_utc < ?2
    UNION SELECT id FROM source_record WHERE source_type = 'garmin_api' AND record_kind = 'weight' AND json_extract(payload_json, '$.utc') >= ?1 AND json_extract(payload_json, '$.utc') < ?2
    UNION SELECT libre_record_id FROM log_entry WHERE occurred_utc >= ?1 AND occurred_utc < ?2 AND libre_record_id IS NOT NULL`)
    .all(fromUtc, toUtc) as { id: number }[];
  const ids = new Set(rows.map((r) => r.id));
  for (const e of loadLibreEvents(db, tz, fromUtc, toUtc)) ids.add(e.id);
  return ids;
}

/** Validates an optional from/to pair (local dates, to exclusive) for export and preview. */
export function parseRange(from: string | null, to: string | null, isDate: (s: string) => boolean): Range | null {
  if (from === null && to === null) return null;
  if (!from || !to || !isDate(from) || !isDate(to) || from >= to) throw new RangeError("from/to must be YYYY-MM-DD with from < to");
  return { from, to };
}


export interface DeleteResult {
  range: Range;
  periodId: number;
  rows: Record<string, number>;
  sourceRecords: number;
  rawFilesRemoved: string[];
  rawFilesKept: { fileName: string; reason: string }[];
}

/** The phrase the user types to confirm, e.g. "2026-12-01 t/m 2026-12-03" (last day inclusive). */
export function confirmPhrase(range: Range): string {
  return `${range.from} t/m ${addDays(range.to, -1)}`;
}

/**
 * Deletes all time-bound health data in [from, to) for good (US-003, GP-031) and records the period as a
 * tombstone so importers skip it from now on. Reference data, access and the assistant's audit log (no
 * values) are not touched. An original import file is removed only when nothing of it remains; a file that
 * also holds other days is kept, and the result says so. Backups are outside reach and keep the data until
 * they rotate out.
 */
export function deleteRange(db: Db, tz: string, rawDir: string, range: Range, now = Date.now(), lang: Lang = "nl"): DeleteResult {
  const fromUtc = localStartUtc(range.from, tz);
  const toUtc = localStartUtc(range.to, tz);
  const preview = deletePreview(db, tz, range);

  const result = inTransaction(db, () => {
    const ids = sourceRecordIds(db, tz, fromUtc, toUtc);
    // Every LibreView row in the period, also kinds without a table of their own (strip glucose, ketones,
    // rows whose value was not plausible): their payload holds health values too.
    for (const r of db.prepare("SELECT id, payload_json AS p FROM source_record WHERE source_type = 'libreview_csv'").all() as { id: number; p: string }[]) {
      const t = libreTimestampUtc((JSON.parse(r.p) as { fields?: string[] }).fields?.[2] ?? "", tz);
      if (t !== null && t >= fromUtc && t < toUtc) ids.add(r.id);
    }
    db.exec("CREATE TEMP TABLE IF NOT EXISTS del_record (id INTEGER PRIMARY KEY); DELETE FROM del_record;");
    const addId = db.prepare("INSERT OR IGNORE INTO del_record (id) VALUES (?)");
    for (const id of ids) addId.run(id);

    const rows: Record<string, number> = {};
    const run = (table: string, sql: string, ...args: (number | string)[]) => {
      rows[table] = (rows[table] ?? 0) + Number(db.prepare(sql).run(...args).changes);
    };
    const r = [fromUtc, toUtc] as const;
    const acts = "SELECT id FROM activity_all WHERE start_utc >= ? AND start_utc < ?";
    run("workout_link_note", "DELETE FROM workout_link_note WHERE link_id IN (SELECT id FROM workout_link WHERE start_utc >= ? AND start_utc < ?)", ...r);
    run("workout_link", "DELETE FROM workout_link WHERE start_utc >= ? AND start_utc < ?", ...r);
    run("hr_sample", `DELETE FROM hr_sample WHERE activity_id IN (${acts})`, ...r);
    run("watch_sample", "DELETE FROM watch_sample_all WHERE start_utc >= ? AND start_utc < ?",...r);
    const notes=rangeFilters(fromUtc,toUtc,range.from,range.to).coach_note!;
    const reviews = profileReviewDeletion(range);
    run("coach_profile_review", "DELETE FROM coach_profile_review WHERE " + reviews.where, ...reviews.args);
    const own=rangeFilters(fromUtc,toUtc,range.from,range.to);
    for(const table of ["meal_rating","meal_revision","trial_run","trial","care_record","screen_use","life_plan","strength_set","strength_session"]) run(table,`DELETE FROM ${table} WHERE ${own[table]!.where}`,...own[table]!.args);
    run("coach_record","DELETE FROM coach_record WHERE "+notes.where,...notes.args);
    run("coach_note","DELETE FROM coach_note WHERE "+notes.where,...notes.args);
    run("coach_goal","DELETE FROM coach_goal WHERE start >= ? AND start < ?",range.from,range.to);
    run("activity_stream", `DELETE FROM activity_stream WHERE activity_id IN (${acts})`, ...r);
    // The original files go after the commit, like the imports.
    const files = (db.prepare(`SELECT file_name AS f FROM activity_file WHERE file_name IS NOT NULL AND activity_id IN (${acts})`).all(...r) as { f: string }[]).map((x) => x.f);
    run("activity_file", `DELETE FROM activity_file WHERE activity_id IN (${acts})`, ...r);
    for (const table of ["wearable_metric", "watch_day"]) run(table, `DELETE FROM ${table} WHERE date >= ? AND date < ?`, range.from, range.to);
    run("wearable_sample", "DELETE FROM wearable_sample WHERE t_utc >= ? AND t_utc < ?", ...r);
    run("activity", "DELETE FROM activity_all WHERE start_utc >= ? AND start_utc < ?", ...r);
    const forecasts = forecastDeletion(fromUtc, toUtc);
    run("glucose_forecast", `DELETE FROM glucose_forecast WHERE ${forecasts.where}`, ...forecasts.args);
    run("glucose_reading", "DELETE FROM glucose_reading WHERE (measured_at_utc >= ? AND measured_at_utc < ?) OR source_record_id IN (SELECT id FROM del_record)", ...r);
    run("sleep_session", "DELETE FROM sleep_session_all WHERE start_utc >= ? AND start_utc < ?", ...r);
    run("daily_wellness", "DELETE FROM daily_wellness_all WHERE date >= ? AND date < ?", range.from, range.to);
    run("wellness_hour", "DELETE FROM wellness_hour_all WHERE start_utc >= ? AND start_utc < ?", ...r);
    run("wellness_hr_sample", "DELETE FROM wellness_hr_sample_all WHERE start_utc >= ? AND start_utc < ?", ...r);
    if (hasTable(db, "basal_day")) run("basal_day", "DELETE FROM basal_day WHERE date >= ? AND date < ?", range.from, range.to);
    // Findings of the source audit about these days. They hold dates and counts of what is now gone.
    if (hasTable(db, "source_issue")) run("source_issue", "DELETE FROM source_issue WHERE date >= ? AND date < ?", range.from, range.to);
    // Tombstone retry keys for erased events. Leave unrelated retries intact.
    db.prepare(`UPDATE meal_request SET receipt='{}',digest='purged' WHERE
      json_extract(receipt,'$.mealRef') IN (SELECT 'log:'||id FROM log_entry WHERE (occurred_utc >= ? AND occurred_utc < ?) OR libre_record_id IN (SELECT id FROM del_record))
      OR json_extract(receipt,'$.injectionRef') IN (SELECT 'log:'||id FROM log_entry WHERE (occurred_utc >= ? AND occurred_utc < ?) OR libre_record_id IN (SELECT id FROM del_record))`)
      .run(...r,...r);
    run("log_entry", "DELETE FROM log_entry WHERE (occurred_utc >= ? AND occurred_utc < ?) OR libre_record_id IN (SELECT id FROM del_record)", ...r);
    const entries = "SELECT id FROM journal_entry WHERE occurred_utc >= ? AND occurred_utc < ?";
    if (hasTable(db, "journal_revision")) run("journal_revision", `DELETE FROM journal_revision WHERE entry_id IN (${entries})`, ...r);
    run("journal_entry", "DELETE FROM journal_entry WHERE occurred_utc >= ? AND occurred_utc < ?", ...r);
    run("food_proposal", "DELETE FROM food_proposal WHERE occurred_utc >= ? AND occurred_utc < ?", ...r);
    // A proposal whose confirmed entry was moved outside the period stays: the entry still points at it.
    run("journal_proposal", `DELETE FROM journal_proposal WHERE occurred_utc >= ? AND occurred_utc < ?
                               AND id NOT IN (SELECT proposal_id FROM journal_entry WHERE proposal_id IS NOT NULL)`, ...r);
    // Original source rows, unless a row outside the period still refers to one.
    const before = (db.prepare("SELECT COUNT(*) AS n FROM source_record").get() as { n: number }).n;
    db.prepare(`DELETE FROM source_record WHERE id IN (SELECT id FROM del_record)
                  AND id NOT IN (SELECT source_record_id FROM glucose_reading)
                  AND id NOT IN (SELECT source_record_id FROM activity_all)
                  AND id NOT IN (SELECT api_source_record_id FROM activity_all WHERE api_source_record_id IS NOT NULL)
                  AND id NOT IN (SELECT source_record_id FROM sleep_session_all)
                  AND id NOT IN (SELECT libre_record_id FROM log_entry WHERE libre_record_id IS NOT NULL)`).run();
    const sourceRecords = before - (db.prepare("SELECT COUNT(*) AS n FROM source_record").get() as { n: number }).n;
    db.exec("DELETE FROM del_record");

    // Raw files: remove only when no job using the file still has data.
    const remove: { jobId: number; path: string; fileName: string }[] = [];
    const kept: DeleteResult["rawFilesKept"] = [];
    const left = db.prepare(`SELECT (SELECT COUNT(*) FROM source_record WHERE import_job_id = ?1)
                                  + (SELECT COUNT(*) FROM daily_wellness_all WHERE import_job_id = ?1)
                                  + (SELECT COUNT(*) FROM wellness_hr_sample_all WHERE import_job_id = ?1)
                                  + (SELECT COUNT(*) FROM watch_sample_all WHERE import_job_id = ?1)
                                  + (SELECT COUNT(*) FROM wearable_metric WHERE import_job_id = ?1)
                                  + (SELECT COUNT(*) FROM wellness_hour_all WHERE import_job_id = ?1) AS n`);
    for (const j of preview.importJobs) {
      const job = db.prepare("SELECT raw_path AS p FROM import_job WHERE id = ?").get(j.id) as { p: string };
      const users = db.prepare("SELECT id FROM import_job WHERE raw_path = ?").all(job.p) as { id: number }[];
      const remaining = users.reduce((a, u) => a + (left.get(u.id) as { n: number }).n, 0);
      if (remaining > 0) {
        kept.push({ fileName: j.fileName, reason: tr(lang, "privacy.kept.otherDays") });
        continue;
      }
      if (!remove.some((x) => x.path === job.p)) remove.push({ jobId: j.id, path: job.p, fileName: j.fileName });
      db.prepare("UPDATE import_job SET raw_deleted_at = ? WHERE raw_path = ?").run(now, job.p);
    }

    const summary = { rows, sourceRecords, rawFilesRemoved: remove.length, rawFilesKept: kept.length };
    const p = db
      .prepare("INSERT INTO deleted_period (from_date, to_date, from_utc, to_utc, deleted_at, summary_json) VALUES (?, ?, ?, ?, ?, ?)")
      .run(range.from, range.to, fromUtc, toUtc, now, JSON.stringify(summary));
    resolveWatches(db, tz, { fromUtc, toUtc });
    return { periodId: Number(p.lastInsertRowid), rows, sourceRecords, remove, kept, files };
  });

  // Files go after the commit: a failed transaction must never cost an original.
  const removed: string[] = [];
  for (const name of result.files) {
    try {
      removeWatchFile(rawDir, name);
    } catch {
      result.kept.push({ fileName: name, reason: tr(lang, "privacy.kept.removeFailed") });
    }
  }
  for (const f of result.remove) {
    const name = f.path.split(/[\\/]/).pop() ?? f.path;
    const file = join(rawDir, name);
    try {
      if (existsSync(file)) unlinkSync(file);
      removed.push(f.fileName);
    } catch {
      result.kept.push({ fileName: f.fileName, reason: tr(lang, "privacy.kept.removeFailed") });
    }
  }
  return { range, periodId: result.periodId, rows: result.rows, sourceRecords: result.sourceRecords, rawFilesRemoved: removed, rawFilesKept: result.kept };
}

export function listDeletedPeriods(db: Db): { id: number; from: string; to: string; deletedAt: number; summary: unknown }[] {
  if (!hasTable(db, "deleted_period")) return [];
  return (db.prepare("SELECT id, from_date AS f, to_date AS t, deleted_at AS d, summary_json AS s FROM deleted_period ORDER BY deleted_at DESC").all() as {
    id: number; f: string; t: string; d: number; s: string;
  }[]).map((r) => ({ id: r.id, from: r.f, to: r.t, deletedAt: r.d, summary: JSON.parse(r.s) as unknown }));
}
