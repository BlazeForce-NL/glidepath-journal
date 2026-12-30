import { createHash } from "node:crypto";
import { inTransaction, type Db } from "./db.ts";
import { localToUtc } from "./lib/time.ts";
import { isDate, localStartUtc, addDays, toLocal } from "./analytics/time.ts";
import { saveEntry, getEntry, listEntries, type LogEntry } from "./logbook.ts";
import { agreements, effective, invalid, only, positiveId, requireAvailable, shortText, units } from "./insulin.ts";

type Body = Record<string, unknown>;
const conflict = (): never => invalid("linked_conflict", 409);
function wall(x: Body, tz: string, now: number) {
  const { date, time } = x;
  if (typeof date !== "string" || !isDate(date) || typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    invalid("actual_time");
  const [year, month, day] = date.split("-").map(Number);
  const instant = localToUtc(
    { year: year!, month: month!, day: day!, hour: Number(time.slice(0, 2)), minute: Number(time.slice(3)) },
    tz,
  );
  if (instant.resolution !== "exact" || instant.utcMs > now) invalid("actual_time");
  return instant.utcMs;
}
const isMeal = (l: LogEntry) =>
  l.insulinUnits === null && (l.mealName !== null || l.carbsExtra !== null) && !l.exerciseMin;
const isDose = (l: LogEntry) =>
  l.insulinUse === "bolus" &&
  !!l.insulinUnits &&
  l.mealName === null &&
  l.carbsExtra === null &&
  !l.exerciseMin &&
  !l.basalStatus &&
  !l.libreRecordId;
const ref = (id: number | null) => (id == null ? null : "log:" + id);

// Show today's standalone records, including a late entry across midnight.
// The two-hour carryover is a UI convenience, never an insulin action window.
export function pendingMealLinks(db: Db, tz: string, now: number) {
  const today = toLocal(now, tz).date;
  const from = Math.min(localStartUtc(today, tz), now - 2 * 60 * 60_000);
  // This is polled on Today. Skip meals and their full ingredient snapshots.
  const rows = db.prepare(`SELECT l.id FROM log_entry l
    LEFT JOIN meal_injection i ON i.injection_id=l.id
    WHERE l.occurred_utc BETWEEN ? AND ? AND l.insulin_use='bolus' AND i.meal_id IS NULL
    ORDER BY l.occurred_utc DESC, l.id DESC`).all(from, now);
  return rows.map(({id}) => getEntry(db, Number(id), tz)!)
    .filter((e) => isDose(e) && e.insulinName?.replace(/\s/g, "").toLowerCase() === "novorapid")
    .map((e) => ({
      ref: ref(e.id), updatedAt: e.updatedAt, date: e.date, time: e.time, product: e.insulinName, units: e.insulinUnits,
    }));
}

function existing(db: Db, key: unknown, tz: string, now: number) {
  if (typeof key !== "string" || !/^log:[1-9]\d{0,14}$/.test(key)) invalid();
  const l = getEntry(db, Number(key.slice(4)), tz);
  if (!l || l.occurredUtc > now || (l.libreRecordId && !l.mergedLibreUtc)) return conflict();
  return l;
}
function write(db: Db, b: Body, tz: string, now: number) {
  if (b.action === "unlink") {
    only(b, ["key", "action", "injectionRef", "mealRef"]);
    const dose = existing(db, b.injectionRef, tz, now),
      meal = existing(db, b.mealRef, tz, now);
    if (
      !db.prepare("UPDATE meal_injection SET meal_id=NULL WHERE injection_id=? AND meal_id=?").run(dose.id, meal.id)
        .changes
    )
      conflict();
    return { mealRef: ref(meal.id), injectionRef: ref(dose.id), linked: false };
  }
  only(b, ["key", "meal", "mealRef", "injection", "injectionRef", "injectionUpdatedAt", "context", "main", "anchor", "noBolus", "agreement"]);
  if ((b.meal !== undefined && b.mealRef !== undefined) || (b.injection !== undefined && b.injectionRef !== undefined))
    invalid();
  if (b.noBolus !== undefined && typeof b.noBolus !== "boolean") invalid();
  if (b.anchor !== undefined && b.anchor !== "food" && b.anchor !== "main") invalid();
  let meal = b.mealRef === undefined ? null : existing(db, b.mealRef, tz, now);
  let dose = b.injectionRef === undefined ? null : existing(db, b.injectionRef, tz, now);
  // A proposal can stay open while the same injection is edited on another device.
  if (b.injectionUpdatedAt !== undefined && (!dose || dose.updatedAt !== b.injectionUpdatedAt)) conflict();
  if (b.meal !== undefined) {
    const food = b.meal as Body;
    only(food, [
      "date",
      "time",
      "mealId",
      "portion",
      "carbsExtra",
      "note",
      "moment",
      "sportPhase",
      "nutritionPurpose",
      "label",
    ]);
    wall(food, tz, now);
    const label = food.label == null ? null : shortText(food.label);
    if (label && food.mealId != null) invalid();
    const id = saveEntry(db, null, { ...food, note: food.note || label }, tz, now);
    if (label)
      db.prepare("UPDATE log_entry SET meal_name=?,note=? WHERE id=?").run(
        label,
        food.note ? shortText(food.note, 1000) : null,
        id,
      );
    meal = getEntry(db, id, tz)!;
  }
  if (b.injection !== undefined) {
    const injection = b.injection as Body;
    only(injection, ["date", "time", "insulinTypeId", "insulinUnits", "note", "confirmed"]);
    const at = wall(injection, tz, now),
      type = positiveId(injection.insulinTypeId);
    if (injection.confirmed !== true) invalid("confirm_injection");
    requireAvailable(db, type, "bolus");
    const amount = units(injection.insulinUnits);
    if (
      db
        .prepare("SELECT 1 FROM log_entry WHERE occurred_utc=? AND insulin_type_id=? AND insulin_units=?")
        .get(at, type, amount)
    )
      invalid("duplicate_injection", 409);
    dose = getEntry(db, saveEntry(db, null, injection, tz, now), tz)!;
  }
  if ((!meal && !dose) || (b.injectionRef !== undefined && !meal)) invalid();
  if ((meal && !isMeal(meal)) || (dose && !isDose(dose))) conflict();
  const prior = dose ? db.prepare("SELECT * FROM meal_injection WHERE injection_id=?").get(dose.id) : null;
  if (prior?.meal_id != null) conflict();
  if (!meal && (b.noBolus !== undefined || b.main !== undefined)) invalid();
  if (!dose && (b.agreement !== undefined || b.anchor !== undefined)) invalid();
  let agreementId = prior?.agreement_id ?? null,
    version = prior?.agreement_version ?? null;
  let anchor = b.anchor ?? prior?.anchor ?? "food";
  let context = b.context == null ? null : shortText(b.context);
  if (dose && b.agreement !== undefined) {
    const spec = b.agreement as Body;
    only(spec, ["id", "version"]);
    const a = agreements(db).find((a) => a.id === spec.id && a.version === spec.version);
    if (!a || !effective(a, dose.date) || a.typeId !== dose.insulinTypeId) return invalid("agreement_changed", 409);
    if (agreementId !== null && (a.id !== agreementId || a.version !== version)) conflict();
    requireAvailable(db, a.typeId, "bolus");
    agreementId = a.id;
    version = a.version;
    anchor = a.anchor;
    context ??= a.context;
  } else if (agreementId !== null && b.anchor !== undefined && b.anchor !== prior?.anchor) conflict();
  if (meal) {
    const meta = db.prepare("SELECT * FROM meal_context WHERE meal_id=?").get(meal.id);
    let main = meta?.main_utc ?? null;
    if (b.main === null) main = null;
    else if (b.main !== undefined) {
      only(b.main as Body, ["date", "time"]);
      main = wall(b.main as Body, tz, now);
    }
    if (main !== null && Number(main) < meal.occurredUtc) invalid("main_before_food");
    const noBolus = b.noBolus ?? !!meta?.no_bolus;
    if (noBolus && (dose || db.prepare("SELECT 1 FROM meal_injection WHERE meal_id=?").get(meal.id))) conflict();
    db.prepare(
      `INSERT INTO meal_context VALUES(?,?,?,?) ON CONFLICT(meal_id) DO UPDATE SET
      context=excluded.context,main_utc=excluded.main_utc,no_bolus=excluded.no_bolus`,
    ).run(
      meal.id,
      b.context === null ? null : (context ?? meta?.context ?? prior?.context ?? null),
      main,
      Number(noBolus),
    );
  }
  if (dose)
    db.prepare(
      `INSERT INTO meal_injection(injection_id,meal_id,context,anchor,agreement_id,agreement_version)
    VALUES(?,?,?,?,?,?) ON CONFLICT(injection_id) DO UPDATE SET meal_id=excluded.meal_id,
    context=excluded.context,anchor=excluded.anchor,agreement_id=excluded.agreement_id,agreement_version=excluded.agreement_version`,
    ).run(dose.id, meal?.id ?? null, context ?? prior?.context ?? null, String(anchor), agreementId, version);
  return { mealRef: ref(meal?.id ?? null), injectionRef: ref(dose?.id ?? null), linked: !!meal && !!dose };
}
export function saveMealInsulin(db: Db, b: Body, tz: string, now = Date.now()) {
  const key = b.key;
  if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{16,96}$/.test(key)) invalid("request_key");
  // A retry can pass through another client that serializes object keys in a
  // different order. Preserve array ordering and every individual value.
  const canonical = JSON.stringify(b, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, (value as Body)[k]]),
        )
      : value,
  );
  const digest = createHash("sha256").update(canonical).digest("hex");
  return inTransaction(db, () => {
    const old = db.prepare("SELECT digest,receipt FROM meal_request WHERE request_key=?").get(key);
    if (old) {
      if (old.digest !== digest) conflict();
      return JSON.parse(String(old.receipt)) as {
        mealRef: string | null;
        injectionRef: string | null;
        linked: boolean;
      };
    }
    const result = write(db, b, tz, now);
    db.prepare("INSERT INTO meal_request VALUES(?,?,?,?)").run(key, digest, JSON.stringify(result), now);
    return result;
  });
}

// Read the counterpart by stable primary key even when outside the requested
// interval. Count only the original administration in period aggregations.
const iso = (v: number | null) => (v == null ? null : new Date(v).toISOString());
type Join = {
  injection: number;
  meal: number | null;
  anchor: string;
  productId: number;
  product: string;
  amount: number;
  at: number;
  first: number | null;
  main: number | null;
  agreementId: number | null;
  agreementVersion: number | null;
  context: string | null;
};
export function linkIndex(db: Db, a: number, b: number) {
  const rows = db
    .prepare(
      `SELECT i.injection_id injection,i.meal_id meal,i.anchor,d.insulin_type_id productId,d.insulin_name product,
    d.insulin_units amount,d.occurred_utc at,m.occurred_utc first,c.main_utc main,i.agreement_id agreementId,
    i.agreement_version agreementVersion,COALESCE(c.context,i.context) context
    FROM meal_injection i JOIN log_entry d ON i.injection_id=d.id
    LEFT JOIN log_entry m ON m.id=i.meal_id LEFT JOIN meal_context c ON c.meal_id=m.id
    WHERE (d.occurred_utc>=? AND d.occurred_utc<?) OR (m.occurred_utc>=? AND m.occurred_utc<?)
    ORDER BY d.occurred_utc,d.id`,
    )
    .all(a, b, a, b) as Join[];
  const result = rows.map((r) => {
    const anchorAt = r.anchor === "main" ? r.main : r.first;
    return {
      ref: "log:" + r.injection,
      mealRef: ref(r.meal),
      productId: r.productId,
      product: r.product,
      units: r.amount,
      injectedAt: iso(r.at)!,
      foodAt: iso(r.first),
      mainAt: iso(r.main),
      anchor: r.anchor,
      leadMinutes: anchorAt === null ? null : (anchorAt - r.at) / 60000,
      context: r.context,
      agreementId: r.agreementId,
      agreementVersion: r.agreementVersion,
    };
  });
  const meta = db
    .prepare(
      `SELECT c.meal_id id,c.context,c.main_utc main,c.no_bolus none FROM meal_context c
    JOIN log_entry m ON m.id=c.meal_id WHERE m.occurred_utc>=? AND m.occurred_utc<?`,
    )
    .all(a, b) as { id: number; context: string | null; main: number | null; none: number }[];
  const byDose = new Map(result.map((r) => [r.ref, r]));
  const injectionsByMeal = new Map<string, typeof result>();
  for (const dose of result) {
    if (!dose.mealRef) continue;
    const list = injectionsByMeal.get(dose.mealRef) ?? [];
    list.push(dose);
    injectionsByMeal.set(dose.mealRef, list);
  }
  const byMeal = new Map(meta.map((r) => ["log:" + r.id, r]));
  return {
    dose: (id: number | null) => byDose.get("log:" + id) ?? null,
    meal: (id: number | null) => {
      const m = byMeal.get("log:" + id),
        injections = injectionsByMeal.get("log:" + id) ?? [];
      return {
        context: m?.context ?? null,
        mainAt: iso(m?.main ?? null),
        injections,
        bolusStatus: injections.length ? "linked" : m?.none ? "none" : "unknown",
      };
    },
  };
}

export function linkChoices(db: Db, tz: string, date: string, now = Date.now()) {
  if (!isDate(date)) invalid();
  const a = localStartUtc(addDays(date, -1), tz),
    b = Math.min(now + 1, localStartUtc(addDays(date, 2), tz));
  const links = linkIndex(db, a, b);
  return listEntries(db, a, b, tz)
    .filter((l) => (!l.libreRecordId || l.mergedLibreUtc) && (isMeal(l) || isDose(l)))
    .map((l) => ({
      ref: ref(l.id),
      updatedAt: l.updatedAt,
      date: l.date,
      time: l.time,
      meal: isMeal(l),
      label: l.mealName ?? l.insulinName,
      units: l.insulinUnits,
      carbs: l.carbsTotal,
      typeId: l.insulinTypeId,
      link: links.dose(l.id),
      details: links.meal(l.id),
    }));
}
