import { inTransaction, type Db } from "./db.ts";
import { addDays, isDate, localStartUtc, toLocal } from "./analytics/time.ts";
import { LIBRE_MATCH_MS, loadLibreEvents } from "./analytics/events.ts";
import { RefDataError } from "./reference.ts";
import { deletedPeriods } from "./tombstone.ts";
import { hhmmToMinutes, type Settings } from "./settings.ts";

/**
 * Fixed long-acting insulin schedule (docs/basal-schedule.md).
 *
 * For someone who takes the same long-acting dose at a fixed time. When the schedule is on, Glidepath
 * logs that dose once the scheduled time has passed, marked "automatic" until the user confirms it, changes
 * it or says it was not taken (choice of 2026-12-19). A missed dose must stay visible, so an automatic
 * entry is never shown as confirmed.
 *
 * A Libre record can suppress an automatic placeholder. A separate confirmed
 * observation retains its original time and identity for review.
 *
 * Glidepath never suggests or changes the dose: it only records what the user set.
 */

export type BasalStatus = "auto" | "confirmed" | "skipped" | "libre";

/** How far before or after the scheduled time a Libre long-acting dose counts as "this evening's dose". */
export { LIBRE_MATCH_MS };
/** Days back that are filled in or offered for confirmation. Older days are left alone. */
export const LOOKBACK_DAYS = 6;

export interface BasalDay {
  date: string;
  scheduledUtc: number;
  /** "planned" = the scheduled time has not passed yet (today only). */
  status: BasalStatus | "planned" | "manual";
  entry: { id: number; occurredUtc: number; /** Local HH:MM. */ time: string; units: number | null; insulinName: string | null; updatedAt: number } | null;
  /** Libre dose found for that evening, if any. */
  libre: { t: number; units: number } | null;
}

const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const scheduledUtc = (date: string, time: string, tz: string): number => localStartUtc(date, tz, hhmmToMinutes(time));

function libreDose(db: Db, tz: string, at: number, now: number) {
  const hits = loadLibreEvents(db, tz, at - LIBRE_MATCH_MS, Math.min(now, at + LIBRE_MATCH_MS) + 1)
    .filter((r) => r.long !== null && r.long > 0)
    .sort((a, b) => Math.abs(a.t - at) - Math.abs(b.t - at));
  const r = hits[0];
  return r ? { id: r.id, t: r.t, units: r.long! } : null;
}

/** Never turn a manual entry into a scheduled entry or move its time. Only suppress a second automatic one. */
function hasManualDose(db: Db, s: Settings["basalSchedule"], at: number, now: number): boolean {
  return !!db.prepare(`SELECT 1 FROM log_entry l
    WHERE l.occurred_utc BETWEEN ? AND ? AND l.insulin_use='basal'
      AND l.insulin_type_id=? AND l.insulin_units>0
      AND NOT EXISTS (SELECT 1 FROM basal_day b WHERE b.log_entry_id=l.id) LIMIT 1`)
    .get(at - LIBRE_MATCH_MS, Math.min(now, at + LIBRE_MATCH_MS), s.insulinTypeId);
}

function insertEntry(db: Db, s: Settings["basalSchedule"], tz: string, at: number, now: number): number {
  const t = db.prepare("SELECT name, use_kind AS u FROM insulin_type WHERE id = ?").get(s.insulinTypeId) as { name: string; u: string } | undefined;
  if (t?.u !== "basal" || s.units === null) throw new RefDataError("basal schedule has no insulin type or units");
  return Number(db.prepare(
    `INSERT INTO log_entry (id,occurred_utc, time_zone, moment, insulin_type_id, insulin_name, insulin_use, insulin_units, created_at, updated_at)
     VALUES ((SELECT last_id+1 FROM log_identity WHERE singleton=1),?, ?, 'Voor slapen', ?, ?, ?, ?, ?, ?)`,
  ).run(at, tz, s.insulinTypeId, t.name, t.u, s.units, now, now).lastInsertRowid);
}

const setDay = (db: Db, date: string, status: BasalStatus, entryId: number | null, now: number): void => {
  db.prepare(
    `INSERT INTO basal_day (date, status, log_entry_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET status = excluded.status, log_entry_id = excluded.log_entry_id, updated_at = excluded.updated_at`,
  ).run(date, status, entryId, now);
};

/**
 * Brings the last days in line with the schedule and the Libre data. Safe to call often (on a timer, after
 * imports, when the Today screen loads): every step is idempotent.
 */
export function reconcileBasal(db: Db, settings: Settings, tz: string, now = Date.now()): void {
  const s = settings.basalSchedule;
  if (!s.enabled || s.sinceUtc === null || s.insulinTypeId === null || s.units === null) return;
  const deleted = deletedPeriods(db);
  const today = toLocal(now, tz).date;
  for (let i = LOOKBACK_DAYS; i >= 0; i--) {
    const date = addDays(today, -i);
    const at = scheduledUtc(date, s.time, tz);
    if (at > now || at < s.sinceUtc || deleted.hasDate(date) || deleted.has(at)) continue;
    inTransaction(db, () => {
      const row = db.prepare("SELECT status, log_entry_id AS entryId FROM basal_day WHERE date = ?").get(date) as
        { status: BasalStatus; entryId: number | null } | undefined;
      const libre = libreDose(db, tz, at, now);
      if ((!row || row.status === "auto") && hasManualDose(db, s, at, now)) {
        if (row?.entryId != null) {
          db.prepare("DELETE FROM basal_day WHERE date = ?").run(date);
          db.prepare("DELETE FROM log_entry WHERE id = ?").run(row.entryId);
        }
        return;
      }
      if (!row) {
        // Libre already has the dose and counts it: adding ours would count it twice.
        if (libre && settings.includeLibreCarbsInsulin) setDay(db, date, "libre", null, now);
        else setDay(db, date, "auto", insertEntry(db, s, tz, at, now), now);
        return;
      }
      if (!libre || !settings.includeLibreCarbsInsulin || row.entryId === null) return;
      const linked = db.prepare("SELECT libre_record_id AS l FROM log_entry WHERE id = ?").get(row.entryId) as { l: number | null } | undefined;
      if (!linked || linked.l !== null) return;
      if (row.status === "auto") {
        // The real record arrived: drop our unconfirmed guess.
        db.prepare("DELETE FROM log_entry WHERE id = ?").run(row.entryId);
        setDay(db, date, "libre", null, now);
      }
    });
  }
}

/** The last days plus today (planned when the time has not passed yet), newest first. */
export function basalDays(db: Db, settings: Settings, tz: string, now = Date.now()): BasalDay[] {
  const s = settings.basalSchedule;
  if (!s.enabled || s.sinceUtc === null) return [];
  const today = toLocal(now, tz).date;
  const getRow = db.prepare(
    `SELECT b.status, l.id, l.occurred_utc AS occurredUtc, l.insulin_units AS units, l.insulin_name AS insulinName, l.updated_at AS updatedAt
       FROM basal_day b LEFT JOIN log_entry l ON l.id = b.log_entry_id WHERE b.date = ?`,
  );
  const out: BasalDay[] = [];
  const deleted = deletedPeriods(db);
  for (let i = 0; i <= LOOKBACK_DAYS; i++) {
    const date = addDays(today, -i);
    const at = scheduledUtc(date, s.time, tz);
    if (deleted.hasDate(date) || deleted.has(at)) continue;
    const row = getRow.get(date) as { status: BasalStatus; id: number | null; occurredUtc: number; units: number | null; insulinName: string | null; updatedAt: number } | undefined;
    const libre = libreDose(db, tz, at, now);
    if (row && (row.status === "auto" || row.status === "confirmed") && row.id === null) continue;
    if (!row || row.status === "skipped") {
      if (!row && (date !== today || at < s.sinceUtc)) continue;
      if (settings.includeLibreCarbsInsulin && libre) {
        out.push({ date, scheduledUtc: at, status: "libre", entry: null, libre: { t: libre.t, units: libre.units } });
        continue;
      }
      if (hasManualDose(db, s, at, now)) {
        out.push({ date, scheduledUtc: at, status: "manual", entry: null, libre: null });
        continue;
      }
      if (!row) {
        if (at > now) out.push({ date, scheduledUtc: at, status: "planned", entry: null, libre: null });
        continue;
      }
    }
    out.push({
      date, scheduledUtc: at, status: row.status,
      entry: row.id === null ? null : { id: row.id, occurredUtc: row.occurredUtc, time: hhmm(toLocal(row.occurredUtc, tz).minute), units: row.units, insulinName: row.insulinName, updatedAt: row.updatedAt },
      libre: libre ? { t: libre.t, units: libre.units } : null,
    });
  }
  return out;
}

/**
 * The user's answer for one day:
 * - confirm: the automatic dose was taken as logged.
 * - skip: not taken; the automatic entry is removed.
 * - taken: taken now or at `time` (also before the scheduled time, or after a skip); logs the set dose as confirmed.
 */
export function answerBasal(db: Db, settings: Settings, tz: string, date: string, body: Record<string, unknown>, now = Date.now()): void {
  const s = settings.basalSchedule;
  if (!s.enabled || s.sinceUtc === null) throw new RefDataError("the insulin schedule is off", 409);
  if (!isDate(date)) throw new RefDataError("date must be YYYY-MM-DD");
  const today = toLocal(now, tz).date;
  if (date > today || date < addDays(today, -LOOKBACK_DAYS)) throw new RefDataError("date is outside the last week");
  const scheduled = scheduledUtc(date, s.time, tz);
  const since = s.sinceUtc;
  const deleted = deletedPeriods(db);
  if (deleted.hasDate(date) || deleted.has(scheduled)) throw new RefDataError("deleted day", 409);
  const action = body.action;
  inTransaction(db, () => {
    const row = db.prepare("SELECT status, log_entry_id AS entryId FROM basal_day WHERE date = ?").get(date) as
      { status: BasalStatus; entryId: number | null } | undefined;
    if (action === "confirm" || action === "skip") {
      // Re-read the current state inside the transaction. An old tab may never remove a confirmed row.
      if (row?.status !== "auto" || row.entryId === null ||
          (body.entryId !== undefined && body.entryId !== row.entryId)) {
        throw new RefDataError("nothing to confirm", 409);
      }
      if (action === "confirm") setDay(db, date, "confirmed", row.entryId, now);
      else {
        db.prepare("DELETE FROM log_entry WHERE id = ?").run(row.entryId);
        setDay(db, date, "skipped", null, now);
      }
    } else if (action === "taken") {
      if ((row && row.status !== "skipped") || hasManualDose(db, s, scheduled, now) ||
          (settings.includeLibreCarbsInsulin && libreDose(db, tz, scheduled, now))) {
        throw new RefDataError("this day already has a dose", 409);
      }
      if (scheduled < since || (row && body.expectedTime !== undefined) || (date !== today && (body.time === undefined || row?.status !== "skipped")) ||
          (body.expectedTime !== undefined && (body.expectedTime !== s.time || body.expectedUnits !== s.units ||
            body.expectedType !== s.insulinTypeId || body.expectedSince !== since))) {
        throw new RefDataError("schedule or day changed", 409);
      }
      let at = now;
      if (body.time !== undefined) {
        if (typeof body.time !== "string") throw new RefDataError("time must be HH:MM");
        at = localStartUtc(date, tz, hhmmToMinutes(body.time));
      }
      if (at < since || at > now || deleted.has(at) || toLocal(at, tz).date !== date) {
        throw new RefDataError("time outside the active schedule", 409);
      }
      setDay(db, date, "confirmed", insertEntry(db, s, tz, at, now), now);
    } else {
      throw new RefDataError("action must be confirm, skip or taken");
    }
  });
}

/** Called only after explicit confirmation in the editor. A note edit alone leaves the day pending. */
export function markBasalEdited(db: Db, entryId: number, now = Date.now()): void {
  db.prepare("UPDATE basal_day SET status = 'confirmed', updated_at = ? WHERE log_entry_id = ? AND status = 'auto'").run(now, entryId);
}

/** Deleting the entry in the logbook means it was not taken; the day is not logged again. */
export function markBasalDeleted(db: Db, entryId: number, now = Date.now()): void {
  db.prepare("UPDATE basal_day SET status = 'skipped', log_entry_id = NULL, updated_at = ? WHERE log_entry_id = ?").run(now, entryId);
}
