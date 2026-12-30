import type { Db } from "./db.ts";
import { RefDataError, listInsulinTypes } from "./reference.ts";
import { getSettings } from "./settings.ts";
import { isDate } from "./analytics/time.ts";

type Body = Record<string, unknown>;
export function invalid(message = "insulin_invalid", status = 400): never {
  throw new RefDataError(message, status);
}
export function only(b: Body, keys: string[]) {
  if (!b || typeof b !== "object" || Array.isArray(b) || Object.keys(b).some((k) => !keys.includes(k))) invalid();
}
export function positiveId(x: unknown) {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x <= 0) invalid();
  return x;
}
export function units(x: unknown) {
  if (typeof x !== "number" || !Number.isFinite(x) || x <= 0 || x > 100 || Math.round(x * 100) / 100 !== x)
    invalid("insulin_units");
  return x;
}
export function shortText(x: unknown, max = 80) {
  if (
    typeof x !== "string" ||
    !x.trim() ||
    x.length > max ||
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(x)
  )
    invalid();
  return x.trim();
}

// Each database belongs to exactly one owner. Both the catalogue and manual
// write checks use this allowlist. There is deliberately no fallback to all.
export function available(db: Db) {
  return new Set(
    db
      .prepare("SELECT type_id FROM insulin_choice")
      .all()
      .map((row) => Number(row.type_id)),
  );
}
export function requireAvailable(db: Db, id: number, use?: string) {
  const product = db.prepare("SELECT name,use_kind AS useKind FROM insulin_type WHERE id=?").get(id);
  if (!product || !available(db).has(id) || (use && product.useKind !== use)) invalid("insulin_unavailable", 409);
  return String(product.name);
}
export function library(db: Db) {
  const revision = Number(
    db.prepare("SELECT revision FROM insulin_preferences WHERE singleton=1").get()?.revision ?? 0,
  );
  const selected = available(db);
  const schedule = getSettings(db).basalSchedule;
  const previous = new Set(
    revision
      ? []
      : db
          .prepare(
            `SELECT DISTINCT l.insulin_type_id id FROM log_entry l
    LEFT JOIN basal_day b ON b.log_entry_id=l.id
    WHERE l.insulin_units>0 AND l.insulin_type_id IS NOT NULL AND (b.status IS NULL OR b.status='confirmed')`,
          )
          .all()
          .map((r) => r.id),
  );
  const active = new Set(
    db
      .prepare("SELECT type_id FROM current_meal_agreement WHERE status='active'")
      .all()
      .map((r) => r.type_id),
  );
  const insulins = listInsulinTypes(db).map((i) => ({
    ...i,
    enabledForEntry: selected.has(i.id),
    proposed: !revision && (previous.has(i.id) || i.id === schedule.insulinTypeId),
    dependency: schedule.enabled && i.id === schedule.insulinTypeId ? "basal" : active.has(i.id) ? "agreement" : null,
  }));
  return { insulins, insulinList: { configured: revision > 0, revision, enabled: selected.size } };
}
export function selectTypes(db: Db, b: Body) {
  only(b, ["ids", "revision"]);
  if (!Array.isArray(b.ids)) invalid();
  const ids = b.ids.map(positiveId),
    chosen = new Set(ids);
  const { insulins, insulinList } = library(db);
  if (b.revision !== insulinList.revision) invalid("insulin_changed", 409);
  if (chosen.size !== ids.length || ids.some((id) => !insulins.some((i) => i.id === id))) invalid();
  for (const i of insulins) {
    if (i.dependency && !chosen.has(i.id))
      invalid(i.dependency === "basal" ? "active_basal_type" : "active_meal_agreement", 409);
  }
  db.prepare("DELETE FROM insulin_choice").run();
  const add = db.prepare("INSERT INTO insulin_choice(type_id) VALUES(?)");
  for (const id of ids) add.run(id);
  db.prepare(
    "INSERT INTO insulin_preferences VALUES(1,1) ON CONFLICT(singleton) DO UPDATE SET revision=revision+1",
  ).run();
  return library(db);
}

export type Agreement = {
  id: number;
  version: number;
  label: string;
  context: string;
  typeId: number;
  product: string;
  minimum: number;
  maximum: number;
  anchor: "food" | "main";
  minutesBefore: number | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  source: string;
  status: "active" | "paused" | "archived";
};
export function agreements(db: Db, history = false) {
  const rows = db
    .prepare(
      `SELECT id,version,label,context,type_id typeId,product,minimum,maximum,anchor,
    minutes_before minutesBefore,effective_from effectiveFrom,effective_until effectiveUntil,source,status
    FROM ${history ? "meal_agreement" : "current_meal_agreement"} ORDER BY id,version`,
    )
    .all() as Agreement[];
  return rows.map((a) => ({ ...a, unit: "EH", prescriptionVerified: false, optional: true }));
}
export const effective = (a: Agreement, date: string) =>
  a.status === "active" && a.effectiveFrom <= date && (!a.effectiveUntil || date <= a.effectiveUntil);
export function saveAgreement(db: Db, b: Body, now = Date.now()) {
  const old = b.id === undefined ? undefined : agreements(db).find((a) => a.id === positiveId(b.id));
  if (b.id !== undefined && (!old || old.version !== b.version || old.status === "archived"))
    invalid("insulin_changed", 409);
  let a: Agreement;
  if (b.status === "paused" || b.status === "archived") {
    only(b, ["id", "version", "status"]);
    if (!old) invalid();
    a = { ...old, status: b.status };
  } else {
    only(b, [
      "id",
      "version",
      "label",
      "context",
      "typeId",
      "minimum",
      "maximum",
      "anchor",
      "minutesBefore",
      "effectiveFrom",
      "effectiveUntil",
      "source",
      "status",
    ]);
    const minimum = units(b.minimum),
      maximum = units(b.maximum === undefined ? minimum : b.maximum);
    const offset = b.minutesBefore ?? null;
    const start = b.effectiveFrom,
      end = b.effectiveUntil ?? null;
    if (
      minimum > maximum ||
      (b.status !== undefined && b.status !== "active") ||
      (b.anchor !== "food" && b.anchor !== "main") ||
      (offset !== null && (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 1440)) ||
      typeof start !== "string" ||
      !isDate(start) ||
      (end !== null && (typeof end !== "string" || !isDate(end) || end < start))
    )
      invalid("agreement_invalid");
    const typeId = positiveId(b.typeId);
    a = {
      id: old?.id ?? Number(db.prepare("SELECT COALESCE(MAX(id),0)+1 n FROM meal_agreement").get()!.n),
      version: 0,
      label: shortText(b.label),
      context: shortText(b.context),
      typeId,
      product: requireAvailable(db, typeId, "bolus"),
      minimum,
      maximum,
      anchor: b.anchor,
      minutesBefore: offset,
      effectiveFrom: start,
      effectiveUntil: end,
      source: shortText(b.source ?? "self_report"),
      status: "active",
    };
  }
  a.version = (old?.version ?? 0) + 1;
  db.prepare("INSERT INTO meal_agreement VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    a.id,
    a.version,
    a.label,
    a.context,
    a.typeId,
    a.product,
    a.minimum,
    a.maximum,
    a.anchor,
    a.minutesBefore,
    a.effectiveFrom,
    a.effectiveUntil,
    a.source,
    a.status,
    now,
  );
  return agreements(db).find((x) => x.id === a.id)!;
}
