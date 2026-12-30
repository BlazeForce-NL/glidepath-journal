import { inTransaction, type Db } from "./db.ts";
import { RefDataError } from "./reference.ts";
import { factorCode } from "./factor-context.ts";
import { addDays, localStartUtc, isDate, toLocal } from "./analytics/time.ts";
import { BLOOD_PRESSURE_KEYS, validateBloodPressure, validateBodyValues, WEIGHT_KEYS } from "./body.ts";

/**
 * The journal: weight, wellbeing, symptoms, stress, notes, and meals or insulin told to the assistant.
 *
 * Two ways in:
 * - an AI client (MCP) proposes an item and the user confirms it in the app (architecture rule: the AI
 *   proposes, the backend validates, the user confirms; a proposal never becomes advice);
 * - The user types it in the app themselves.
 *
 * Corrections (US-017) never lose the original: every edit, delete and restore stores the version before
 * it in journal_revision, and a deleted entry is hidden but kept, so it can be restored. Removing data for
 * good is a separate route (privacy.ts).
 */

export const JOURNAL_KINDS = ["note", "meal", "insulin", "symptom", "stress", "weight", "wellbeing", "blood_pressure"] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];

/** Kinds that are not moments with a glucose reaction (they stay out of Momenten and the logbook). */
export const STATE_KINDS: readonly JournalKind[] = ["weight", "wellbeing", "blood_pressure"];

export type JournalData = Record<string, number | string>;

export interface ProposalInput {
  kind: JournalKind;
  occurredUtc: number;
  timeZone: string;
  text: string;
  data: JournalData;
  proposedBy: string;
}

const MAX_PENDING = 50;
const MAX_TEXT = 500;

const r1 = (x: number): number => Math.round(x * 10) / 10;

export function isKind(k: unknown): k is JournalKind {
  return typeof k === "string" && (JOURNAL_KINDS as readonly string[]).includes(k);
}

/** Text without control characters, trimmed. */
export function cleanText(v: unknown): string {
  return typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
}

/**
 * Validates the values that belong to a kind and returns the data object to store. One rule set for the
 * app and for MCP proposals. Values must be numbers (the app sends text that is not a number as is, so
 * it is refused with a field error instead of disappearing, GP-024).
 */
export function validateData(kind: JournalKind, raw: Record<string, unknown>): JournalData {
  const num = (key: string, min: number, max: number, label: string, int = false): number | undefined => {
    const v = raw[key];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max || (int && !Number.isInteger(v))) {
      throw new RefDataError(`${label} moet ${int ? "een heel getal " : ""}tussen ${min} en ${max} liggen`);
    }
    return v;
  };
  const allowed: Record<JournalKind, string[]> = {
    note: ["topic","place","state","quantity","unit"],
    meal: ["carbsG"],
    insulin: ["insulinUnits", "insulinType"],
    symptom: ["severity","condition","until","ongoing"],
    stress: ["severity"],
    weight: [...WEIGHT_KEYS],
    wellbeing: ["score", "energy"],
    blood_pressure: [...BLOOD_PRESSURE_KEYS],
  };
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null || v === "") continue;
    if (!allowed[kind].includes(k)) throw new RefDataError(`${k} hoort niet bij ${kind}`);
  }
  const d: JournalData = {};
  function choice(key: string, values: string[], required = false) {
    const value = raw[key];
    if (!required && (value == null || value === "")) return;
    if (typeof value !== "string" || !values.includes(value)) throw new RefDataError("Ongeldige keuze voor " + key);
    d[key] = value;
  }
  if (kind === "note") {
    choice("topic", ["medication","workplace","alcohol","waking"]);
    choice("place", d.topic === "workplace" ? ["office","home","mixed"] : [], d.topic === "workplace");
    const medicine = d.topic === "medication";
    choice("state", medicine ? ["planned","confirmed","skipped","unknown","change","stopped"] : [], medicine);
    const amount = num("quantity", 0.0001, 100000, "Hoeveelheid");
    if (amount !== undefined) {
      if (!medicine) throw new RefDataError("Hoeveelheid hoort bij medicatie");
      d.quantity = amount;
    }
    choice("unit", amount !== undefined ? ["mg","mcg","ml","g","tablet","capsule"] : [], amount !== undefined);
  }
  if (kind === "symptom") {
    choice("condition", ["illness","sideEffect","other"]);
    const ongoing = num("ongoing", 1, 1, "Lopend", true);
    if (ongoing) d.ongoing = 1;
    if (raw.until != null && raw.until !== "") {
      if (ongoing || typeof raw.until !== "string" || !isDate(raw.until)) throw new RefDataError("Controleer de einddatum");
      d.until = raw.until;
    }
  }
  const carbs = num("carbsG", 0, 500, "KH (g)");
  if (carbs !== undefined) d.carbsG = r1(carbs);
  const units = num("insulinUnits", 0, 100, "Insuline (EH)");
  if (units !== undefined) d.insulinUnits = r1(units);
  if (raw.insulinType !== undefined && raw.insulinType !== null && raw.insulinType !== "") {
    if (raw.insulinType !== "rapid" && raw.insulinType !== "long") throw new RefDataError("insulinType moet rapid of long zijn");
    d.insulinType = raw.insulinType;
  }
  const sev = num("severity", 1, 5, "Ernst", true);
  if (sev !== undefined) d.severity = sev;
  const kg = num("weightKg", 25, 300, "Gewicht (kg)");
  if (kg !== undefined) d.weightKg = r1(kg);
  const score = num("score", 1, 5, "Hoe je je voelt", true);
  if (score !== undefined) d.score = score;
  const energy = num("energy", 1, 5, "Energie", true);
  if (energy !== undefined) d.energy = energy;
  if (kind === "weight" && d.weightKg === undefined) throw new RefDataError("Vul je gewicht in (kg)");
  if (kind === "weight") validateBodyValues(raw, d);
  if (kind === "blood_pressure") validateBloodPressure(raw, d);
  if (kind === "wellbeing" && d.score === undefined) throw new RefDataError("Kies hoe je je voelt (1 tot 5)");
  return d;
}

/** Weight, wellbeing and blood pressure may go without text; the other kinds need a few words. */
function checkText(kind: JournalKind, text: string): void {
  if (text.length > MAX_TEXT) throw new RefDataError(`Tekst is langer dan ${MAX_TEXT} tekens`);
  if (!text && !STATE_KINDS.includes(kind)) throw new RefDataError("Schrijf kort wat er was");
}

export function createProposal(db: Db, p: ProposalInput, now = Date.now()): number {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM journal_proposal WHERE status = 'pending'").get() as { n: number };
  if (n >= MAX_PENDING) throw new Error(`There are already ${MAX_PENDING} unconfirmed proposals; ask the user to review them in Glidepath first`);
  const r = db
    .prepare(
      `INSERT INTO journal_proposal (kind, occurred_utc, time_zone, text, data_json, proposed_by, proposed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(p.kind, p.occurredUtc, p.timeZone, p.text, JSON.stringify(p.data), p.proposedBy, now);
  return Number(r.lastInsertRowid);
}

export interface JournalRow {
  id: number;
  kind: string;
  occurredUtc: number;
  timeZone: string;
  text: string;
  data: Record<string, unknown>;
  status: "pending" | "accepted" | "rejected";
  proposedBy?: string;
  source?: string;
}

export interface JournalEntry extends JournalRow {
  date: string;
  time: string;
  source: string;
  createdAt: number;
  updatedAt: number | null;
  deletedAt: number | null;
  revisions: number;
}

const parse = <T extends { data_json: string }>(r: T): Omit<T, "data_json"> & { data: Record<string, unknown> } => {
  const { data_json, ...rest } = r;
  return { ...rest, data: JSON.parse(data_json) as Record<string, unknown> };
};

export function listProposals(db: Db, status: "pending" | "all" = "pending"): JournalRow[] {
  const rows = db
    .prepare(
      `SELECT id, kind, occurred_utc AS occurredUtc, time_zone AS timeZone, text, data_json, status, proposed_by AS proposedBy
         FROM journal_proposal ${status === "pending" ? "WHERE status = 'pending'" : ""}
        ORDER BY occurred_utc DESC LIMIT 200`,
    )
    .all() as unknown as (Omit<JournalRow, "data"> & { data_json: string })[];
  return rows.map(parse) as JournalRow[];
}

/** Confirmed entries in [fromUtc, toUtc), oldest first. Deleted entries are left out. */
export function listEntries(db: Db, fromUtc: number, toUtc: number, limit = 200, tz?: string, now = Date.now()): JournalRow[] {
  const win = tz ? journalWindow(fromUtc,toUtc,tz,now) : {sql:"occurred_utc >= ? AND occurred_utc < ?",params:[fromUtc,toUtc]};
  const rows = db
    .prepare(
      `SELECT id, kind, occurred_utc AS occurredUtc, time_zone AS timeZone, text, data_json, 'accepted' AS status, source
         FROM journal_entry WHERE ${win.sql} AND deleted_at IS NULL ORDER BY occurred_utc LIMIT ?`,
    )
    .all(...win.params, limit) as unknown as (Omit<JournalRow, "data"> & { data_json: string })[];
  return rows.map(parse) as JournalRow[];
}

const ENTRY_COLS = `e.id, e.kind, e.occurred_utc AS occurredUtc, e.time_zone AS timeZone, e.text, e.data_json, 'accepted' AS status,
  e.source, e.created_at AS createdAt, e.updated_at AS updatedAt, e.deleted_at AS deletedAt,
  (SELECT COUNT(*) FROM journal_revision r WHERE r.entry_id = e.id) AS revisions`;

function decorate(r: Omit<JournalEntry, "data" | "date" | "time"> & { data_json: string }, tz: string): JournalEntry {
  const loc = toLocal(r.occurredUtc, tz);
  const entry = parse(r) as Omit<JournalEntry, "date" | "time">;
  return {
    ...entry,
    date: loc.date,
    time: entry.data.allDay ? "" : `${String(Math.floor(loc.minute / 60)).padStart(2, "0")}:${String(loc.minute % 60).padStart(2, "0")}`,
  };
}

export function getJournalEntry(db: Db, id: number, tz: string): JournalEntry | null {
  const r = db.prepare(`SELECT ${ENTRY_COLS} FROM journal_entry e WHERE e.id = ?`).get(id) as (Omit<JournalEntry, "data" | "date" | "time"> & { data_json: string }) | undefined;
  return r ? decorate(r, tz) : null;
}

/** All-day records overlap local calendar dates. Their midnight anchor is only for indexing.
 * The last day is inclusive. An ongoing record extends through the current local day. */
export function journalWindow(from: number, to: number, tz: string, now = Date.now()) {
  const first = toLocal(from, tz).date;
  return {
    sql: `occurred_utc < ? AND (occurred_utc >= ? OR (json_extract(data_json,'$.allDay')=1 AND
      (occurred_utc >= ? OR json_extract(data_json,'$.until') >= ? OR
        (json_extract(data_json,'$.ongoing')=1 AND ? <= ?))))`,
    params: [to, from, localStartUtc(first,tz), first, first, toLocal(now,tz).date],
  };
}

export function allDayEntries(db: Db, tz: string, from: number, to: number, now = Date.now()) {
  if (to <= from) return [];
  const win = journalWindow(from,to,tz,now);
  const rows = db.prepare(`SELECT id, kind, occurred_utc AS start, text, data_json, COALESCE(updated_at,created_at) AS version
    FROM journal_entry WHERE deleted_at IS NULL AND json_extract(data_json,'$.allDay')=1 AND ${win.sql}
    ORDER BY occurred_utc,id`).all(...win.params) as {id:number; kind:string; start:number; text:string; data_json:string; version:number}[];
  return rows.map(r => {
    const data = JSON.parse(r.data_json) as {condition?:string; until?:string; ongoing?:number};
    const date = toLocal(r.start,tz).date;
    const last = data.ongoing ? toLocal(now,tz).date : data.until ?? date;
    return { key:"journal:"+r.id, kind:r.kind, date, start:r.start, end:localStartUtc(addDays(last,1),tz),
      description:r.text, condition:data.condition, until:data.until, ongoing:!!data.ongoing,
      editable:{store:"journal" as const, id:r.id, version:r.version} };
  });
}

/** Entries for the journal screen, newest first, optionally per kind and including deleted ones. */
export function listJournal(
  db: Db, tz: string, fromUtc: number, toUtc: number, opts: { kinds?: JournalKind[]; withDeleted?: boolean } = {},
): JournalEntry[] {
  const kinds = opts.kinds?.length ? opts.kinds : [...JOURNAL_KINDS];
  const win = journalWindow(fromUtc,toUtc,tz);
  const rows = db
    .prepare(
      `SELECT ${ENTRY_COLS} FROM journal_entry e
        WHERE ${win.sql} AND e.kind IN (${kinds.map(() => "?").join(",")})
          ${opts.withDeleted ? "" : "AND e.deleted_at IS NULL"}
        ORDER BY e.occurred_utc DESC LIMIT 1000`,
    )
    .all(...win.params, ...kinds) as unknown as (Omit<JournalEntry, "data" | "date" | "time"> & { data_json: string })[];
  return rows.map((r) => decorate(r, tz));
}

export interface EntryInput {
  kind: JournalKind;
  occurredUtc: number;
  text: string;
  data: JournalData;
}

export const MAX_INTERVAL = 48 * 3_600_000;
export const MAX_INTERVAL_NAME = 80;

// An interval is a single, versioned personal note. Chart selection uses exact
// instants, including the two occurrences of 02:xx when the clocks go back.
// The app accepts this shape separately from local-time entries and proposals.
function parseInterval(b: Record<string, unknown>, now: number): EntryInput {
  const { kind, startUtc, endUtc, text, intervalNote, ...other } = b;
  if (kind !== "note" || Object.keys(other).length ||
      typeof startUtc !== "number" || !Number.isSafeInteger(startUtc) ||
      typeof endUtc !== "number" || !Number.isSafeInteger(endUtc) ||
      startUtc < Date.UTC(2000,0,1) || endUtc <= startUtc || endUtc > now || endUtc - startUtc > MAX_INTERVAL)
    throw new RefDataError("Kies een verstreken tijdvak van maximaal 48 uur");
  const name = cleanText(text).replace(/\s+/g," ");
  if (!name || name.length > MAX_INTERVAL_NAME) throw new RefDataError(`Geef het tijdvak een naam van maximaal ${MAX_INTERVAL_NAME} tekens`);
  const note = cleanText(intervalNote);
  if ((intervalNote != null && typeof intervalNote !== "string") || note.length > MAX_TEXT)
    throw new RefDataError("De notitie mag maximaal 500 tekens bevatten");
  return { kind, occurredUtc:startUtc, text:name, data:{ intervalEndUtc:endUtc, ...(note ? { intervalNote:note } : {}) } };
}

/** Overlap the window, while the journal itself still lists the start once.
 * Preserve both endpoints for editing even if the visible band is clipped. */
export function namedIntervals(db: Db, from: number, until: number) {
  if (until <= from) return [];
  const rows = db.prepare(
    "SELECT id, occurred_utc AS start, text, data_json, COALESCE(updated_at,created_at) AS version " +
    "FROM journal_entry WHERE kind='note' AND deleted_at IS NULL AND occurred_utc > ? AND occurred_utc < ? " +
    "AND json_extract(data_json,'$.intervalEndUtc') > ? ORDER BY occurred_utc, id"
  ).all(from - MAX_INTERVAL, until, from) as { id:number; start:number; text:string; data_json:string; version:number }[];
  return rows.map(r => {
    const data = JSON.parse(r.data_json) as {intervalEndUtc:number; intervalNote?:string};
    return { key:"journal:" + r.id, start:r.start, end:data.intervalEndUtc, label:r.text, note:data.intervalNote ?? "",
      editable:{store:"journal" as const, id:r.id, version:r.version} };
  });
}

/** Validates an app request body ({kind, date, time, text, ...values}) into an entry. */
export function parseEntryBody(b: Record<string, unknown>, tz: string, now = Date.now()): EntryInput {
  if ("startUtc" in b || "endUtc" in b) return parseInterval(b, now);
  if (!isKind(b.kind)) throw new RefDataError(`kind moet een van ${JOURNAL_KINDS.join(", ")} zijn`);
  const kind = b.kind;
  const date = typeof b.date === "string" ? b.date : "";
  const time = typeof b.time === "string" ? b.time : "";
  const tm = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!isDate(date)) throw new RefDataError("date moet een bestaande datum zijn (YYYY-MM-DD)");
  const { kind: _k, date: _d, time: _t, text: _x, allDay, factorId, durationMin, ...values } = b;
  if (allDay !== undefined && typeof allDay !== "boolean") throw new RefDataError("Ongeldige keuze voor Hele dag");
  if (allDay) {
    if ("time" in b || !(kind === "symptom" || kind === "stress" || (kind === "note" && (!values.topic || values.topic==="alcohol"))))
      throw new RefDataError("Hele dag past niet bij deze registratie");
    if (date > toLocal(now,tz).date) throw new RefDataError("Datum ligt in de toekomst");
  } else if (!tm) throw new RefDataError("time moet HH:MM zijn");
  const occurredUtc = localStartUtc(date, tz, tm ? Number(tm[1]) * 60 + Number(tm[2]) : 0);
  if (occurredUtc > now + 36 * 3_600_000) throw new RefDataError("Datum ligt in de toekomst");
  const text = cleanText(b.text);
  checkText(kind, text);
  const {until, ongoing, ...rest} = values;
  const data = allDay ? { ...validateData(kind,rest), ...validateData("symptom",{until,ongoing}), allDay:1 } : validateData(kind,values);
  if (factorId != null) {
    if (kind!=="note" || values.topic || typeof factorId!=="number" || !Number.isSafeInteger(factorId) || factorId<1)
      throw new RefDataError("Ongeldige factor");
    data.factorId = factorId;
  }
  if (durationMin != null) {
    if (allDay || data.ongoing || data.until ||
        !(kind==="symptom" || kind==="stress" || data.factorId || data.topic==="alcohol") ||
        typeof durationMin!=="number" || !Number.isInteger(durationMin) || durationMin<1 || durationMin>2880 ||
        occurredUtc + durationMin*60000 > now)
      throw new RefDataError("Kies een verstreken duur van 1 tot 2880 minuten");
    data.durationMin = durationMin;
  }
  if (typeof data.until === "string" && (data.until < date || data.until > toLocal(now,tz).date))
    throw new RefDataError("Einddatum moet tussen begindatum en vandaag liggen");
  return { kind, occurredUtc, text, data };
}

function checkFactor(db:Db, e:EntryInput) {
  if (!e.data.factorId) return;
  const f = db.prepare("SELECT id,name,origin FROM factor WHERE id=?").get(e.data.factorId) as {id:number;name:string;origin:string}|undefined;
  if (!f || !factorCode(f).startsWith("factor:")) throw new RefDataError("Kies een geldige factor");
}

export function createEntry(db: Db, e: EntryInput, tz: string, now = Date.now()): number {
  checkFactor(db,e);
  checkText(e.kind, e.text);
  // Retry after a lost response must not create another copy of the same selection.
  if (e.data.intervalEndUtc) {
    const existing = db.prepare("SELECT id FROM journal_entry WHERE kind='note' AND deleted_at IS NULL AND occurred_utc=? AND text=? AND data_json=?")
      .get(e.occurredUtc, e.text, JSON.stringify(e.data)) as {id:number} | undefined;
    if (existing) return existing.id;
  }
  const r = db
    .prepare(
      `INSERT INTO journal_entry (kind, occurred_utc, time_zone, text, data_json, source, created_at)
       VALUES (?, ?, ?, ?, ?, 'app', ?)`,
    )
    .run(e.kind, e.occurredUtc, tz, e.text, JSON.stringify(e.data), now);
  return Number(r.lastInsertRowid);
}

function keepVersion(db: Db, id: number, action: "edit" | "delete" | "restore", now: number): void {
  db.prepare(
    `INSERT INTO journal_revision (entry_id, action, changed_at, before_json)
     SELECT id, ?, ?, json_object('kind', kind, 'occurred_utc', occurred_utc, 'text', text, 'data_json', data_json, 'deleted_at', deleted_at)
       FROM journal_entry WHERE id = ?`,
  ).run(action, now, id);
}

/** Corrects an entry; the version before is kept. Returns false when the entry does not exist or is deleted. */
export function updateEntry(db: Db, id: number, e: EntryInput, now = Date.now()): boolean {
  checkFactor(db,e);
  return inTransaction(db, () => {
    const cur = db.prepare("SELECT deleted_at AS d FROM journal_entry WHERE id = ?").get(id) as { d: number | null } | undefined;
    if (!cur || cur.d !== null) return false;
    keepVersion(db, id, "edit", now);
    db.prepare("UPDATE journal_entry SET kind = ?, occurred_utc = ?, text = ?, data_json = ?, updated_at = ? WHERE id = ?")
      .run(e.kind, e.occurredUtc, e.text, JSON.stringify(e.data), now, id);
    return true;
  });
}

/** Hides an entry (restorable). Returns false when it does not exist or is already deleted. */
export function removeEntry(db: Db, id: number, now = Date.now()): boolean {
  return inTransaction(db, () => {
    const cur = db.prepare("SELECT deleted_at AS d FROM journal_entry WHERE id = ?").get(id) as { d: number | null } | undefined;
    if (!cur || cur.d !== null) return false;
    keepVersion(db, id, "delete", now);
    db.prepare("UPDATE journal_entry SET deleted_at = ? WHERE id = ?").run(now, id);
    return true;
  });
}

export function restoreEntry(db: Db, id: number, now = Date.now()): boolean {
  return inTransaction(db, () => {
    const cur = db.prepare("SELECT deleted_at AS d FROM journal_entry WHERE id = ?").get(id) as { d: number | null } | undefined;
    if (!cur || cur.d === null) return false;
    keepVersion(db, id, "restore", now);
    db.prepare("UPDATE journal_entry SET deleted_at = NULL WHERE id = ?").run(id);
    return true;
  });
}

export interface Revision {
  action: "edit" | "delete" | "restore";
  changedAt: number;
  before: { kind: string; occurredUtc: number; text: string; data: Record<string, unknown>; deleted: boolean };
}

export function entryHistory(db: Db, id: number): Revision[] {
  const rows = db
    .prepare("SELECT action, changed_at AS changedAt, before_json AS b FROM journal_revision WHERE entry_id = ? ORDER BY id DESC")
    .all(id) as { action: Revision["action"]; changedAt: number; b: string }[];
  return rows.map((r) => {
    const b = JSON.parse(r.b) as { kind: string; occurred_utc: number; text: string; data_json: string; deleted_at: number | null };
    return {
      action: r.action,
      changedAt: r.changedAt,
      before: { kind: b.kind, occurredUtc: b.occurred_utc, text: b.text, data: JSON.parse(b.data_json) as Record<string, unknown>, deleted: b.deleted_at !== null },
    };
  });
}

export interface WeightSummary {
  points: { date: string; kg: number }[];
  last: { date: string; kg: number } | null;
  /** Change between the last value and the last value on or before 7 / 30 days earlier; null without such a value. */
  change7: number | null;
  change30: number | null;
}

/**
 * Weight per day for [fromUtc, toUtc): the last weighing of each local day (several a day would otherwise
 * show clothing and meals as trend). Changes look back from the last value in the period.
 */
export function weightSummary(db: Db, tz: string, fromUtc: number, toUtc: number): WeightSummary {
  const rows = db
    .prepare(
      `SELECT occurred_utc AS t, data_json FROM journal_entry
        WHERE kind = 'weight' AND deleted_at IS NULL AND occurred_utc < ? AND occurred_utc >= ? ORDER BY occurred_utc`,
    )
    // Look back 30 days before the period so the changes have a base.
    .all(toUtc, fromUtc - 31 * 86_400_000) as { t: number; data_json: string }[];
  const byDay = new Map<string, { t: number; kg: number }>();
  for (const r of rows) {
    const kg = (JSON.parse(r.data_json) as { weightKg?: number }).weightKg;
    if (typeof kg === "number") byDay.set(toLocal(r.t, tz).date, { t: r.t, kg });
  }
  const all = [...byDay.entries()].map(([date, v]) => ({ date, t: v.t, kg: v.kg }));
  const inPeriod = all.filter((p) => p.t >= fromUtc);
  const last = inPeriod.at(-1) ?? null;
  const change = (days: number): number | null => {
    if (!last) return null;
    const cutoff = last.t - days * 86_400_000;
    const base = [...all].reverse().find((p) => p.t <= cutoff + 12 * 3_600_000 && p.t >= cutoff - 7 * 86_400_000);
    return base ? r1(last.kg - base.kg) : null;
  };
  return {
    points: inPeriod.map(({ date, kg }) => ({ date, kg })),
    last: last ? { date: last.date, kg: last.kg } : null,
    change7: change(7),
    change30: change(30),
  };
}

/** Accept or reject one pending proposal. Returns false when it is not pending (already decided or unknown). */
export function decideProposal(db: Db, id: number, accept: boolean, decidedBy: string, now = Date.now()): boolean {
  return inTransaction(db, () => {
    if (accept && db.prepare("SELECT 1 FROM journal_proposal WHERE id=? AND kind='insulin'").get(id)) return false;
    const r = db
      .prepare("UPDATE journal_proposal SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
      .run(accept ? "accepted" : "rejected", now, decidedBy, id);
    if (Number(r.changes) !== 1) return false;
    if (accept) {
      db.prepare(
        `INSERT INTO journal_entry (kind, occurred_utc, time_zone, text, data_json, source, proposal_id, created_at)
         SELECT kind, occurred_utc, time_zone, text, data_json, 'mcp_proposal', id, ? FROM journal_proposal WHERE id = ?`,
      ).run(now, id);
    }
    return true;
  });
}
