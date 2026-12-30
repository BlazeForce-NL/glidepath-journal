import { inTransaction, type Db } from "./db.ts";
import { localToUtc } from "./lib/time.ts";
import { RefDataError, mealCarbs, optNum, str, type MealItemSnapshot } from "./reference.ts";
import type { Settings } from "./settings.ts";
import { isWalkNote } from "./analytics/lunch-walk.ts";
import { dayPart, MIN } from "./analytics/compute.ts";
import { isDate, toLocal } from "./analytics/time.ts";
import { libreRecordTime, loadLibreEvents } from "./analytics/events.ts";
import { getRating, type Rating } from "./meal-rating.ts";
import { available, requireAvailable, units } from "./insulin.ts";

/**
 * Logbook entries (Excel tab Logboek). In the Excel every day had a fixed
 * block of rows so manual input stayed next to the right Libre row after a
 * new import; here an entry simply points at the Libre source record it
 * annotates, which is stable across re-imports.
 */

export const MOMENTS = [
  "Nuchter", "Voor ontbijt", "Na ontbijt", "Voor lunch", "Na lunch", "Voor avondeten", "Na avondeten",
  "Tussendoor", "Voor slapen", "Nacht", "Sport", "Correctie", "Hypo",
] as const;

export interface LogEntry {
  id: number;
  occurredUtc: number;
  date: string;
  time: string;
  moment: string | null;
  glucose: number | null;
  mealId: number | null;
  mealName: string | null;
  portion: number | null;
  carbsMeal: number | null;
  carbsExtra: number | null;
  carbsTotal: number | null;
  /** false when the meal snapshot had ingredients without carbs (carbsTotal is a lower bound); null = not recorded. */
  carbsComplete: boolean | null;
  /** Meal composition at save time (GP-030); null for entries saved before this was recorded. */
  mealItems: MealItemSnapshot[] | null;
  /** Food or drink around a workout; null when not given. */
  sportPhase: SportPhase | null;
  nutritionPurpose?: string | null;
  insulinTypeId: number | null;
  insulinName: string | null;
  insulinUse: string | null;
  insulinUnits: number | null;
  exerciseMin: number | null;
  exerciseType: string | null;
  factorId: number | null;
  glucose2h: number | null;
  note: string | null;
  libreRecordId: number | null;
  mergedLibreUtc: number | null;
  /** Set when the insulin schedule logged this entry: 'auto' until the user confirms, then 'confirmed'. */
  basalStatus: "auto" | "confirmed" | null;
  updatedAt: number;
  /** How the meal went down (src/meal-rating.ts); null when not said. */
  rating: Rating | null;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function getEntry(db: Db, id: number, tz: string): LogEntry | null {
  const r = db
    .prepare(
      `SELECT id, occurred_utc AS occurredUtc, moment, glucose_mmol_l AS glucose, meal_id AS mealId, meal_name AS mealName, portion,
              carbs_meal_g AS carbsMeal, carbs_extra_g AS carbsExtra, insulin_type_id AS insulinTypeId, insulin_name AS insulinName,
              insulin_use AS insulinUse, insulin_units AS insulinUnits, exercise_min AS exerciseMin, exercise_type AS exerciseType,
              factor_id AS factorId, glucose_2h_mmol_l AS glucose2h, note, libre_record_id AS libreRecordId,
              merged_libre_utc AS mergedLibreUtc, updated_at AS updatedAt,
              carbs_complete AS carbsComplete, meal_items_json AS mealItems, sport_phase AS sportPhase, nutrition_purpose AS nutritionPurpose,
              (SELECT status FROM basal_day WHERE log_entry_id = log_entry.id) AS basalStatus
         FROM log_entry WHERE id = ?`,
    )
    .get(id) as (Omit<LogEntry, "date" | "time" | "carbsTotal" | "carbsComplete" | "mealItems" | "rating"> & { carbsComplete: number | null; mealItems: string | null }) | undefined;
  return r
    ? decorate({
        ...r,
        carbsComplete: r.carbsComplete === null ? null : r.carbsComplete === 1,
        mealItems: r.mealItems === null ? null : (JSON.parse(r.mealItems) as MealItemSnapshot[]),
        rating: r.mealName === null ? null : getRating(db, r.id),
      }, tz)
    : null;
}

export function listEntries(db: Db, fromUtc: number, toUtc: number, tz: string): LogEntry[] {
  const ids = db.prepare("SELECT id FROM log_entry WHERE occurred_utc >= ? AND occurred_utc < ? ORDER BY occurred_utc").all(fromUtc, toUtc) as { id: number }[];
  return ids.map((x) => getEntry(db, x.id, tz)!);
}

function decorate(r: Omit<LogEntry, "date" | "time" | "carbsTotal">, tz: string): LogEntry {
  // carbsComplete only says something when there is a meal snapshot.
  if (r.mealName === null) r = { ...r, carbsComplete: null, mealItems: null };
  const loc = toLocal(r.occurredUtc, tz);
  const carbsTotal =
    r.carbsMeal === null && r.carbsExtra === null ? null : Math.round(((r.carbsMeal ?? 0) * (r.portion ?? 1) + (r.carbsExtra ?? 0)) * 10) / 10;
  return {
    ...r,
    date: loc.date,
    time: `${String(Math.floor(loc.minute / 60)).padStart(2, "0")}:${String(loc.minute % 60).padStart(2, "0")}`,
    carbsTotal,
  };
}

const MERGE_WINDOW = 15 * MIN;

/** Show the original source for a merged pair, or offer nearby unclaimed Libre food rows.
 * Time gives suggestions only. A matching name is not required and never implies consent. */
export function mealLinks(db: Db, entry: LogEntry, tz: string) {
  const merged = entry.mergedLibreUtc !== null;
  if (!merged && (entry.libreRecordId !== null || (entry.mealName === null && entry.carbsTotal === null))) return [];
  if (entry.exerciseMin && db.prepare("SELECT 1 FROM workout_link WHERE log_entry_id = ?").get(entry.id)) return [];
  const t = entry.occurredUtc;
  const taken = db.prepare("SELECT 1 FROM log_entry WHERE libre_record_id = ?");
  return loadLibreEvents(db, tz, t - MERGE_WINDOW, t + MERGE_WINDOW + 1)
    .filter((r) => merged ? r.id === entry.libreRecordId :
      r.recordType === "5" && r.rapid === null && r.long === null &&
      toLocal(r.t, tz).date === entry.date && !taken.get(r.id))
    .sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))
    .map((r) => ({ id: r.id, t: r.t, minute: toLocal(r.t, tz).minute, note: r.note, carbs: r.carbs }));
}

/** Link in place without re-saving meal/insulin snapshots. Undo changes only the link. */
export function changeMealLink(db: Db, body: Record<string, unknown>, tz: string) {
  const { logEntryId, libreRecordId, updatedAt, action } = body;
  if (typeof logEntryId !== "number" || !Number.isSafeInteger(logEntryId) || logEntryId <= 0 ||
      typeof libreRecordId !== "number" || !Number.isSafeInteger(libreRecordId) || libreRecordId <= 0 ||
      !Number.isSafeInteger(updatedAt) || (action !== "merge" && action !== "unlink")) {
    throw new RefDataError("invalid meal link");
  }
  return inTransaction(db, () => {
    const entry = getEntry(db, logEntryId, tz);
    const conflict = new RefDataError("meal link changed", 409);
    if (!entry || entry.updatedAt !== updatedAt) throw conflict;
    let sensorTime = null;
    if (action === "merge") {
      if (entry.libreRecordId !== null) throw conflict;
      const candidate = mealLinks(db, entry, tz).find((r) => r.id === libreRecordId);
      if (!candidate) throw conflict;
      sensorTime = candidate.t;
    } else if (entry.mergedLibreUtc === null || entry.libreRecordId !== libreRecordId) {
      throw conflict;
    }
    db.prepare(`UPDATE log_entry SET libre_record_id = ?, merged_libre_utc = ?, updated_at = ? WHERE id = ?`)
      .run(action === "merge" ? libreRecordId : null, sensorTime, Math.max(Date.now(), entry.updatedAt + 1), entry.id);
    return { id: entry.id };
  });
}

export interface EatenMeal { name: string; items: MealItemSnapshot[] }

/** Known carbs of a composition, rounded like a recipe, and how many ingredients have no carb value. */
export function itemTotals(items: { carbs: number | null }[]): { carbs: number; unknown: number } {
  return { carbs: Math.round(items.reduce((s, i) => s + (i.carbs ?? 0), 0) * 10) / 10, unknown: items.filter((i) => i.carbs === null).length };
}

interface Snapshot {
  insulinUnits: number | null;
  occurredUtc: number;
  libreRecordId: number | null;
  mergedLibreUtc: number | null;
  mealId: number | null;
  mealName: string | null;
  carbsMeal: number | null;
  carbsComplete: number | null;
  mealItems: string | null;
  insulinTypeId: number | null;
  insulinName: string | null;
  insulinUse: string | null;
}

export const SPORT_PHASES = ["before", "during", "after"] as const;
export type SportPhase = (typeof SPORT_PHASES)[number];

/**
 * Validates the body and returns column values. Meal carbs and insulin use are snapshotted when the
 * meal or insulin type is chosen. On an update the existing snapshot is kept as long as the same meal
 * or insulin type stays selected, so editing a note never rewrites history (GP-004). Send
 * refreshSnapshot: true to take the current catalogue values on purpose. `eaten` is a composition the
 * server resolved itself (src/food-proposal.ts); it never comes from a request body.
 */
function fields(db: Db, b: Record<string, unknown>, tz: string, prev: Snapshot | null, eaten?: EatenMeal) {
  const date = str(b, "date", 10, true)!;
  const time = str(b, "time", 5, true)!;
  const dm = DATE.exec(date);
  const tm = HHMM.exec(time);
  if (!dm || !isDate(date)) throw new RefDataError("date must be an existing date (YYYY-MM-DD)");
  if (!tm) throw new RefDataError("time must be HH:MM");
  const instant = localToUtc(
    { year: Number(dm[1]), month: Number(dm[2]), day: Number(dm[3]), hour: Number(tm[1]), minute: Number(tm[2]) },
    tz,
  );
  const occurredUtc=instant.utcMs;
  if (occurredUtc > Date.now() + 36 * 3_600_000) throw new RefDataError("date is in the future");

  const moment = str(b, "moment", 40);
  if (moment !== null && !(MOMENTS as readonly string[]).includes(moment)) throw new RefDataError("unknown moment");

  const mealId = b.mealId === null || b.mealId === undefined || b.mealId === "" ? null : Number(b.mealId);
  const refresh = b.refreshSnapshot === true;
  let mealName: string | null = null;
  let carbsMeal: number | null = null;
  let carbsComplete: number | null = null;
  let mealItems: string | null = null;
  if (eaten) {
    if (mealId !== null && !db.prepare("SELECT 1 FROM meal WHERE id = ?").get(mealId)) throw new RefDataError("unknown meal");
    mealName = eaten.name;
    const totals = itemTotals(eaten.items);
    carbsMeal = totals.carbs;
    carbsComplete = totals.unknown ? 0 : 1;
    mealItems = JSON.stringify(eaten.items);
  } else if (mealId !== null && prev && prev.mealId === mealId && !refresh) {
    ({ mealName, carbsMeal, carbsComplete, mealItems } = prev);
  } else if (mealId !== null) {
    const m = Number.isInteger(mealId) ? mealCarbs(db, mealId) : null;
    if (!m) throw new RefDataError("unknown meal");
    mealName = m.name;
    carbsMeal = m.carbs;
    carbsComplete = m.complete ? 1 : 0;
    mealItems = JSON.stringify(m.items);
  } else if (prev && prev.mealId === null && prev.mealName !== null && b.clearMeal !== true) {
    // The meal was deleted from the catalogue (meal_id SET NULL): keep the snapshot unless cleared on purpose.
    ({ mealName, carbsMeal, carbsComplete, mealItems } = prev);
  }
  const insulinTypeId = b.insulinTypeId === null || b.insulinTypeId === undefined || b.insulinTypeId === "" ? null : Number(b.insulinTypeId);
  if (insulinTypeId!==null && prev?.insulinTypeId!==insulinTypeId) requireAvailable(db,insulinTypeId);
  let insulinName: string | null = null;
  let insulinUse: string | null = null;
  if (insulinTypeId !== null && prev && prev.insulinTypeId === insulinTypeId) {
    ({ insulinName, insulinUse } = prev);
  } else if (insulinTypeId !== null) {
    const t = db.prepare("SELECT name, use_kind AS u FROM insulin_type WHERE id = ?").get(insulinTypeId) as { name: string; u: string } | undefined;
    if (!t) throw new RefDataError("unknown insulin type");
    insulinName = t.name;
    insulinUse = t.u;
  }
  const insulinUnits = optNum(b, "insulinUnits", 0, 100);
  if(insulinUnits!==null && (!prev || insulinUnits!==prev.insulinUnits))
    units(Number(String(b.insulinUnits).replace(",",".")));
  if(prev && prev.insulinTypeId!==null && insulinTypeId===prev.insulinTypeId && insulinUnits!==prev.insulinUnits)
    requireAvailable(db,insulinTypeId!);
  if (insulinUnits !== null && insulinTypeId === null) {
    // Insulin type deleted from the catalogue: the entry keeps its snapshot (GP-004).
    if (prev && prev.insulinTypeId === null && prev.insulinName !== null) ({ insulinName, insulinUse } = prev);
    else throw new RefDataError("choose the insulin type for the units");
  }

  const nutritionPurpose = str(b,"nutritionPurpose",12);
  if(nutritionPurpose!==null && !["regular","sport","prevention","correction"].includes(nutritionPurpose)) throw new RefDataError("nutritionPurpose");
  const sportPhase = str(b, "sportPhase", 10);
  if (sportPhase !== null && !(SPORT_PHASES as readonly string[]).includes(sportPhase)) throw new RefDataError("sportPhase must be before, during or after");

  const factorId = b.factorId === null || b.factorId === undefined || b.factorId === "" ? null : Number(b.factorId);
  if (factorId !== null && !db.prepare("SELECT 1 FROM factor WHERE id = ?").get(factorId)) throw new RefDataError("unknown factor");

  const libreRecordId = b.libreRecordId === null || b.libreRecordId === undefined || b.libreRecordId === "" ? null : Number(b.libreRecordId);
  // A stale editor must not silently undo a merge or turn an unmerged meal into a complement.
  if (prev && prev.libreRecordId !== libreRecordId) throw new RefDataError("Libre link changed", 409);
  if (libreRecordId !== null) {
    const sr = db.prepare("SELECT source_type FROM source_record WHERE id = ?").get(libreRecordId) as { source_type: string } | undefined;
    if (!sr || sr.source_type !== "libreview_csv") throw new RefDataError("unknown Libre record");
  }
  // Complements follow Libre time. For a merged pair the user's original time remains authoritative.
  const libreT = prev?.mergedLibreUtc != null ? prev.occurredUtc : libreRecordId !== null ? libreRecordTime(db, libreRecordId, tz) : null;

  const vals = {
    exact:instant.resolution==="exact",
    occurredUtc: libreT ?? occurredUtc,
    moment,
    glucose: optNum(b, "glucose", 1, 35),
    mealId,
    mealName,
    portion: mealName === null ? null : (optNum(b, "portion", 0.1, 10, 1_000_000) ?? 1),
    carbsMeal,
    carbsComplete,
    mealItems,
    sportPhase, nutritionPurpose,
    carbsExtra: optNum(b, "carbsExtra", 0, 500),
    insulinTypeId,
    insulinName,
    insulinUse,
    insulinUnits,
    exerciseMin: optNum(b, "exerciseMin", 0, 1440),
    exerciseType: str(b, "exerciseType", 60),
    factorId,
    glucose2h: optNum(b, "glucose2h", 1, 35),
    note: str(b, "note", 1000),
    libreRecordId,
  };
  const empty = [vals.glucose, vals.mealName, vals.carbsExtra, vals.insulinUnits, vals.exerciseMin, vals.factorId, vals.glucose2h, vals.note].every((v) => v === null);
  if (prev?.mergedLibreUtc != null && vals.mealName === null && vals.carbsExtra === null) {
    throw new RefDataError("Unlink the Libre meal before removing the meal", 409);
  }
  if (empty && libreRecordId === null && !isWalkNote("", vals.exerciseType)) throw new RefDataError("the entry is empty");
  return vals;
}

/** Who changed the food of a logged meal, and why. */
export interface RevisionMeta { source: "app" | "proposal" | "undo"; author: string; reason: string | null }
const FOOD = ["meal_id", "meal_name", "portion", "carbs_meal_g", "carbs_extra_g", "carbs_complete", "meal_items_json"] as const;
type FoodColumns = Record<(typeof FOOD)[number], string | number | null>;
const foodOf = (db: Db, id: number) => db.prepare(`SELECT ${FOOD.join(", ")} FROM log_entry WHERE id = ?`).get(id) as FoodColumns | undefined;

/** Keeps the food as it was when it changed. Only food columns, so insulin or glucose never end up here. */
function keepRevision(db: Db, id: number, before: FoodColumns | undefined, meta: RevisionMeta, now: number): void {
  if (!before || (before.meal_name === null && before.carbs_extra_g === null)) return;
  const after = foodOf(db, id)!;
  // The link to a recipe can lapse by itself; that alone is not a correction.
  if (FOOD.every((k) => k === "meal_id" || before[k] === after[k])) return;
  db.prepare(`INSERT INTO meal_revision (log_entry_id, revision, before_json, changed_at, source, author, reason)
    VALUES (?1, (SELECT COALESCE(MAX(revision), 0) + 1 FROM meal_revision WHERE log_entry_id = ?1), ?2, ?3, ?4, ?5, ?6)`)
    .run(id, JSON.stringify(before), now, meta.source, meta.author, meta.reason);
}

export function mealRevisions(db: Db, id: number) {
  const rows = db.prepare("SELECT revision, before_json AS before, changed_at AS changedAt, source, author, reason FROM meal_revision WHERE log_entry_id = ? ORDER BY revision").all(id) as
    { revision: number; before: string; changedAt: number; source: string; author: string; reason: string | null }[];
  return rows.map(({ before, ...r }) => {
    const b = JSON.parse(before) as FoodColumns;
    const items = b.meal_items_json === null ? null : (JSON.parse(String(b.meal_items_json)) as MealItemSnapshot[]);
    const carbs = b.carbs_meal_g === null && b.carbs_extra_g === null ? null : Math.round((Number(b.carbs_meal_g ?? 0) * Number(b.portion ?? 1) + Number(b.carbs_extra_g ?? 0)) * 10) / 10;
    return { ...r, before: { name: b.meal_name, portion: b.portion, carbs, complete: b.carbs_complete === null ? null : b.carbs_complete === 1,
      items: items?.map((i) => ({ ingredient: i.ingredient, grams: Math.round(i.amount * Number(b.portion ?? 1) * 100) / 100 })) ?? null } };
  });
}

/** Puts back the food, time and note of a meal from before an accepted proposal. Insulin and exercise columns are not named here at all. */
export function restoreMeal(db: Db, id: number, e: LogEntry, meta: RevisionMeta, now: number): void {
  const before = foodOf(db, id);
  const recipe = e.mealId !== null && db.prepare("SELECT 1 FROM meal WHERE id = ?").get(e.mealId) ? e.mealId : null;
  db.prepare(`UPDATE log_entry SET occurred_utc = ?, moment = ?, sport_phase = ?, note = ?, meal_id = ?, meal_name = ?, portion = ?, carbs_meal_g = ?,
      carbs_extra_g = ?, carbs_complete = ?, meal_items_json = ?, updated_at = ? WHERE id = ?`)
    .run(e.occurredUtc, e.moment, e.sportPhase, e.note, recipe, e.mealName, e.portion, e.carbsMeal, e.carbsExtra,
      e.carbsComplete === null ? null : Number(e.carbsComplete), e.mealItems && JSON.stringify(e.mealItems), now, id);
  keepRevision(db, id, before, meta, now);
}

export function saveEntry(db: Db, id: number | null, b: Record<string, unknown>, tz: string, now = Date.now(), eaten?: EatenMeal,
  meta: RevisionMeta = { source: "app", author: "owner", reason: null }): number {
  const food = id === null ? undefined : foodOf(db, id);
  let prev: Snapshot | null = null;
  if (id !== null) {
    prev = (db
      .prepare(
        `SELECT occurred_utc AS occurredUtc, libre_record_id AS libreRecordId, merged_libre_utc AS mergedLibreUtc,
                meal_id AS mealId, meal_name AS mealName, carbs_meal_g AS carbsMeal, carbs_complete AS carbsComplete, meal_items_json AS mealItems,
                insulin_type_id AS insulinTypeId, insulin_name AS insulinName, insulin_use AS insulinUse, insulin_units AS insulinUnits
           FROM log_entry WHERE id = ?`,
      )
      .get(id) as Snapshot | undefined) ?? null;
    if (!prev) throw new RefDataError("entry not found", 404);
  }
  if (prev?.insulinTypeId && !available(db).has(prev.insulinTypeId) && !b.insulinTypeId)
    throw new RefDataError("insulin_unavailable",409);
  const f = fields(db, b, tz, prev, eaten);
  if(f.insulinUnits && (!prev || prev.occurredUtc!==f.occurredUtc || prev.insulinUnits!==f.insulinUnits || prev.insulinTypeId!==f.insulinTypeId)){
    if(!f.exact || f.occurredUtc>now)throw new RefDataError("actual_time");
    if(db.prepare("SELECT 1 FROM log_entry WHERE occurred_utc=? AND insulin_type_id=? AND insulin_units=? AND id<>?").get(f.occurredUtc,f.insulinTypeId,f.insulinUnits,id??-1))
      throw new RefDataError("duplicate_injection",409);
  }
  if (id!==null) {
    const link=db.prepare("SELECT i.agreement_id,a.type_id FROM meal_injection i LEFT JOIN meal_agreement a ON a.id=i.agreement_id AND a.version=i.agreement_version WHERE i.injection_id=?").get(id);
    const context=db.prepare("SELECT main_utc FROM meal_context WHERE meal_id=?").get(id);
    if ((link||context) && (f.occurredUtc>now || !f.exact || f.exerciseMin || (link && f.libreRecordId)))
      throw new RefDataError("linked_conflict",409);
    if (link && (f.insulinUse!=="bolus" || !f.insulinUnits || f.mealName!==null || f.carbsExtra!==null ||
        (link.type_id!=null && link.type_id!==f.insulinTypeId))) throw new RefDataError("linked_conflict",409);
    if (context && (f.insulinUnits!==null || (f.mealName===null && f.carbsExtra===null) ||
        (context.main_utc!=null && Number(context.main_utc)<f.occurredUtc))) throw new RefDataError("linked_conflict",409);
  }
  if (id !== null && db.prepare("SELECT 1 FROM basal_day WHERE log_entry_id = ?").get(id)) {
    if (f.insulinUse !== "basal" || !f.insulinUnits || f.insulinUnits <= 0 ||
        !prev || toLocal(prev.occurredUtc, tz).date !== toLocal(f.occurredUtc, tz).date) {
      throw new RefDataError("scheduled_basal_invalid", 409);
    }
  }
  if (id === null && f.libreRecordId && db.prepare(`SELECT 1 FROM workout_link WHERE libre_record_id = ?
    UNION ALL SELECT 1 FROM workout_link_note WHERE libre_record_id = ?`).get(f.libreRecordId, f.libreRecordId)) {
    throw new RefDataError("Libre event already grouped with a workout", 409);
  }
  if (id !== null && db.prepare(`SELECT 1 FROM workout_link w JOIN log_entry l ON l.id = w.log_entry_id
      WHERE l.id = ? AND (l.occurred_utc <> ? OR l.exercise_min IS NOT ? OR l.exercise_type IS NOT ?)`)
    .get(id, f.occurredUtc, f.exerciseMin, f.exerciseType)) {
    throw new RefDataError("Unlink the workout before changing time, duration or sport", 409);
  }
  const cols = [
    f.occurredUtc, tz, f.moment, f.glucose, f.mealId, f.mealName, f.portion, f.carbsMeal, f.carbsExtra, f.insulinTypeId, f.insulinName,
    f.insulinUse, f.insulinUnits, f.exerciseMin, f.exerciseType, f.factorId, f.glucose2h, f.note, f.libreRecordId, f.carbsComplete,
    f.mealItems, f.sportPhase, f.nutritionPurpose,
  ];
  try {
    if (id === null) {
      return Number(
        db
          .prepare(
            `INSERT INTO log_entry (id,occurred_utc, time_zone, moment, glucose_mmol_l, meal_id, meal_name, portion, carbs_meal_g, carbs_extra_g,
               insulin_type_id, insulin_name, insulin_use, insulin_units, exercise_min, exercise_type, factor_id, glucose_2h_mmol_l, note,
               libre_record_id, carbs_complete, meal_items_json, sport_phase, nutrition_purpose, created_at, updated_at)
             VALUES ((SELECT last_id+1 FROM log_identity WHERE singleton=1),?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(...cols, now, now).lastInsertRowid,
      );
    }
    const r = db
      .prepare(
        `UPDATE log_entry SET occurred_utc = ?, time_zone = ?, moment = ?, glucose_mmol_l = ?, meal_id = ?, meal_name = ?, portion = ?,
           carbs_meal_g = ?, carbs_extra_g = ?, insulin_type_id = ?, insulin_name = ?, insulin_use = ?, insulin_units = ?, exercise_min = ?,
           exercise_type = ?, factor_id = ?, glucose_2h_mmol_l = ?, note = ?, libre_record_id = ?, carbs_complete = ?,
           meal_items_json = ?, sport_phase = ?, nutrition_purpose = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(...cols, now, id);
    if (Number(r.changes) !== 1) throw new RefDataError("entry not found", 404);
    keepRevision(db, id, food, meta, now);
    return id;
  } catch (e) {
    if (e instanceof Error && /UNIQUE/.test(e.message)) throw new RefDataError("this Libre moment already has a logbook entry", 409);
    throw e;
  }
}

export function deleteEntry(db: Db, id: number): void {
  const r = db.prepare("DELETE FROM log_entry WHERE id = ?").run(id);
  if (Number(r.changes) !== 1) throw new RefDataError("entry not found", 404);
}

/**
 * Meal suggestion for a Libre food row (Excel column AF): a known meal name
 * inside the note wins, else the default meal for that part of the day.
 */
export function suggestMeal(
  meals: { id: number; name: string; carbs: number }[],
  s: Settings,
  note: string,
  minuteOfDay: number,
): { id: number; name: string; carbs: number } | null {
  const l = note.toLowerCase();
  const inNote = meals.filter((m) => l.includes(m.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0];
  if (inNote) return { id: inNote.id, name: inNote.name, carbs: inNote.carbs };
  const part = dayPart(minuteOfDay);
  const name = part === "snack" ? null : s.defaultMeals[part];
  const m = name ? meals.find((x) => x.name.toLowerCase() === name.toLowerCase()) : undefined;
  return m ? { id: m.id, name: m.name, carbs: m.carbs } : null;
}

/**
 * Rapid-acting doses within the action time up to and including `t` (logbook, Libre and confirmed journal).
 * A dose in the same minute counts too (GP-002); the caller leaves out the entry being edited.
 */
export function recentBolus(t: number, s: Settings, bolusEvents: { t: number; bolus: number | null }[]): { minutesAgo: number; units: number }[] {
  const from = t - s.rapidActionHours * 3_600_000;
  return bolusEvents
    .filter((e) => e.bolus !== null && e.bolus > 0 && e.t >= from && e.t <= t)
    .map((e) => ({ minutesAgo: Math.round((t - e.t) / 60_000), units: e.bolus! }));
}
