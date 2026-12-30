import type { Db } from "./db.ts";
import { isDate, addDays, daysBetween, toLocal, localStartUtc } from "./analytics/time.ts";
import { RefDataError } from "./reference.ts";
import { cleanText } from "./journal.ts";
import { readRows } from "./athlete.ts";

/**
 * Lab results, targets, check-ups and questions for the care team. Glidepath never supplies a target or an
 * interval of its own: both only appear when the owner enters what was agreed.
 */
export const LAB_TESTS = {
  hba1c: { unit: "mmol/mol", min: 15, max: 200, step: 1, better: "lower" },
  ldl: { unit: "mmol/L", min: 0.1, max: 20, step: 0.1, better: "lower" },
  nonHdl: { unit: "mmol/L", min: 0.1, max: 25, step: 0.1, better: "lower" },
  egfr: { unit: "ml/min", min: 1, max: 200, step: 1, better: "higher" },
  acr: { unit: "mg/mmol", min: 0, max: 1000, step: 0.1, better: "lower" },
  b12: { unit: "pmol/L", min: 20, max: 3000, step: 1, better: "higher" },
} as const;
export type LabTest = keyof typeof LAB_TESTS;
export const CHECKS = ["bloodUrine", "eyes", "feet", "review"] as const;
const SOON_DAYS = 30;

interface CareRow {
  id: number;
  kind: "lab" | "target" | "check" | "question";
  item: string;
  date: string;
  value: number | null;
  nextDate: string | null;
  note: string | null;
  replaces: number | null;
  createdAt: number;
  closedAt: number | null;
}

const fail = (message: string): never => {
  throw new RefDataError(message);
};

/** Current rows only: not closed and not replaced by a later correction. */
function current(db: Db, kind: CareRow["kind"]): CareRow[] {
  return db
    .prepare(
      `SELECT id,kind,item,date,value,next_date nextDate,note,replaces,created_at createdAt,closed_at closedAt
         FROM care_record WHERE kind=? AND closed_at IS NULL ORDER BY date,id`,
    )
    .all(kind) as unknown as CareRow[];
}

/** Lab results from this screen plus HbA1c values that were entered in the sports profile earlier. */
export function labResults(db: Db) {
  const own = current(db, "lab").map((r) => ({
    ref: "care:" + r.id, id: r.id as number | null, test: r.item as LabTest, date: r.date, value: r.value!, note: r.note, corrected: r.replaces !== null,
  }));
  const seen = new Set(own.filter((r) => r.test === "hba1c").map((r) => r.date));
  const earlier = readRows(db, "body")
    .filter((r) => r.values.hba1cMmolMol != null && !seen.has(r.date))
    .map((r) => ({ ref: "body:" + r.id, id: null, test: "hba1c" as LabTest, date: r.date, value: r.values.hba1cMmolMol!, note: r.values.origin ?? null, corrected: false }));
  return [...own, ...earlier].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export function careOverview(db: Db, tz: string, now = Date.now()) {
  const today = toLocal(now, tz).date;
  const results = labResults(db), targets = current(db, "target"), checks = current(db, "check");
  return {
    today,
    labs: (Object.keys(LAB_TESTS) as LabTest[]).map((test) => {
      const rows = results.filter((r) => r.test === test), last = rows.at(-1) ?? null, target = targets.findLast((t) => t.item === test) ?? null;
      const { unit, better, min, max, step } = LAB_TESTS[test];
      return {
        test, unit, better, min, max, step, results: rows, last, previous: rows.at(-2) ?? null,
        ageDays: last ? daysBetween(last.date, today) : null,
        target: target && { id: target.id, value: target.value!, date: target.date, note: target.note },
        withinTarget: last && target ? (better === "lower" ? last.value <= target.value! : last.value >= target.value!) : null,
      };
    }),
    checks: CHECKS.map((item) => {
      const rows = checks.filter((r) => r.item === item), last = rows.at(-1) ?? null, next = last?.nextDate ?? null;
      return {
        item, id: last?.id ?? null, last: last?.date ?? null, next, note: last?.note ?? null, history: rows.map((r) => r.date),
        state: !last ? "unknown" : !next ? "ask" : next < today ? "overdue" : next <= addDays(today, SOON_DAYS) ? "soon" : "planned",
      };
    }),
    questions: current(db, "question").map((r) => ({ id: r.id, date: r.date, text: r.note! })),
    medication: recentMedication(db, tz, now),
  };
}

const day = (v: unknown, latest: string, label: string): string => {
  if (typeof v !== "string" || !isDate(v) || v < "1950-01-01" || v > latest) return fail(label + ": kies een geldige datum");
  return v;
};

export function changeCare(db: Db, tz: string, b: Record<string, unknown>, now = Date.now()): { id: number } {
  const today = toLocal(now, tz).date;
  const { action, id, kind, item, date, value, nextDate, note, ...extra } = b;
  if (Object.keys(extra).length) return fail("Onbekend veld");
  const old = id == null ? null
    : typeof id === "number" && Number.isSafeInteger(id)
      ? ((db.prepare("SELECT id,kind,item,date FROM care_record WHERE id=? AND closed_at IS NULL").get(id) as { id: number; kind: string; item: string; date: string } | undefined) ?? null)
      : null;
  if (id != null && !old) throw new RefDataError("Dit gegeven is intussen gewijzigd", 409);
  if (action === "close") {
    if (!old) return fail("Kies een gegeven");
    db.prepare("UPDATE care_record SET closed_at=? WHERE id=?").run(now, old.id);
    return { id: old.id };
  }
  if (action !== "save" || (old && (old.kind !== kind || (kind !== "question" && old.item !== item)))) return fail("Ongeldige keuze");
  const text = cleanText(note) || null;
  if (text && text.length > 400) return fail("Tekst is langer dan 400 tekens");
  let row: { item: string; date: string; value: number | null; next: string | null };
  if (kind === "question") {
    if (!text) return fail("Schrijf je vraag op");
    row = { item: "question", date: old?.date ?? today, value: null, next: null };
  } else if (kind === "check") {
    if (!CHECKS.includes(item as (typeof CHECKS)[number])) return fail("Kies een controle");
    const done = day(date, today, "Laatste controle");
    const next = nextDate == null || nextDate === "" ? null : day(nextDate, addDays(today, 3700), "Volgende controle");
    if (next && next <= done) return fail("De volgende controle ligt na de laatste");
    row = { item: item as string, date: done, value: null, next };
  } else if (kind === "lab" || kind === "target") {
    if (typeof item !== "string" || !Object.hasOwn(LAB_TESTS, item)) return fail("Kies een bepaling");
    const rule = LAB_TESTS[item as LabTest];
    if (typeof value !== "number" || !Number.isFinite(value) || value < rule.min || value > rule.max)
      return fail(`Waarde moet tussen ${rule.min} en ${rule.max} ${rule.unit} liggen`);
    row = { item, date: day(date, today, "Datum"), value, next: null };
  } else return fail("Ongeldige keuze");
  // One current target per test: a new agreement replaces the previous one and keeps it readable.
  const replaced = old?.id ?? (kind === "target" ? current(db, "target").findLast((t) => t.item === row.item)?.id : undefined) ?? null;
  if (replaced !== null) db.prepare("UPDATE care_record SET closed_at=? WHERE id=?").run(now, replaced);
  return {
    id: Number(
      db.prepare("INSERT INTO care_record(kind,item,date,value,next_date,note,replaces,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(kind as string, row.item, row.date, row.value, row.next, text, replaced, now).lastInsertRowid,
    ),
  };
}

/**
 * Medicines the owner recorded in the past 90 days, for a one-tap "taken" or "skipped". Names only come from
 * earlier notes, a medicine recorded as stopped drops out, and insulin keeps its own form with an amount.
 */
export function recentMedication(db: Db, tz: string, now = Date.now()) {
  const today = toLocal(now, tz).date;
  const rows = db
    .prepare(
      `SELECT occurred_utc t, text, data_json json FROM journal_entry WHERE kind='note' AND deleted_at IS NULL
        AND json_extract(data_json,'$.topic')='medication' AND occurred_utc>=? AND occurred_utc<=? ORDER BY occurred_utc,id`,
    )
    .all(localStartUtc(addDays(today, -90), tz), now) as { t: number; text: string; json: string }[];
  const insulin = (db.prepare("SELECT name FROM insulin_type").all() as { name: string }[]).map((r) => r.name.toLowerCase());
  const out = new Map<string, { name: string; state: string; at: number; quantity: number | null; unit: string | null; today: string | null }>();
  for (const r of rows) {
    const name = r.text.trim(), key = name.toLowerCase();
    if (!name || name.length > 60 || /insulin|insuline/.test(key) || insulin.some((x) => key.includes(x))) continue;
    const d = JSON.parse(r.json) as { state: string; quantity?: number; unit?: string };
    out.delete(key);
    if (d.state === "stopped") continue;
    const logged = d.state === "confirmed" || d.state === "skipped";
    out.set(key, { name, state: d.state, at: r.t, quantity: d.quantity ?? null, unit: d.unit ?? null, today: logged && toLocal(r.t, tz).date === today ? d.state : null });
  }
  return [...out.values()].reverse().slice(0, 6);
}

/** The last set of each strength exercise, to repeat with one tap or adjust first. */
export function recentStrength(db: Db, tz: string, now = Date.now()) {
  const today = toLocal(now, tz).date;
  const out = new Map<string, { exercise: string; muscle: string; sets: number; reps: number; kg: number; date: string; today: boolean }>();
  for (const r of readRows(db, "strength", addDays(today, -120), addDays(today, 1))) {
    const { exercise, muscle, sets, reps, kg } = r.values;
    const key = exercise!.toLowerCase();
    out.delete(key);
    out.set(key, { exercise: exercise!, muscle: muscle!, sets: sets!, reps: reps!, kg: kg!, date: r.date, today: r.date === today });
  }
  return [...out.values()].reverse().slice(0, 8);
}
