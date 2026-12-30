import { createHash } from "node:crypto";
import { inTransaction, type Db } from "./db.ts";
import { invalid, only, positiveId, shortText } from "./insulin.ts";
import { addDays, isDate, localStartUtc, toLocal } from "./analytics/time.ts";
import { iso } from "./analytics/health/model.ts";

type Body = Record<string, unknown>;
export type Period = {
  id: number; revision: number; productId: number;
  state: "confirmed" | "possession" | "revoked";
  possessionDate: string | null; start: string | null; end: string | null;
  timeZone: string; a: number | null; b: number | null;
  confirmedAt: number | null; createdAt: number; changedAt: number;
  privateNote: string | null;
};

export function product(db: Db, value: unknown) {
  const id = positiveId(value);
  const p = db.prepare("SELECT name, use_kind kind FROM insulin_type WHERE id=?").get(id);
  if (!p) invalid("history_product", 404);
  return { id, name: String(p.name), kind: String(p.kind) };
}

export function periods(db: Db, owner: string, productId: number) {
  if (!owner) invalid("history_owner", 403);
  return db.prepare(`SELECT declaration_id id,revision,type_id productId,state,possession_date possessionDate,
      start_day start,end_day end,time_zone timeZone,start_utc a,end_utc b,confirmed_at confirmedAt,
      created_at createdAt,changed_at changedAt,private_note privateNote
    FROM current_insulin_use WHERE owner=? AND type_id=? ORDER BY declaration_id`).all(owner,productId) as Period[];
}
export function publicPeriod(p: Period) {
  return {
    declarationRef:"period:"+p.id, productId:p.productId, revision:p.revision, state:p.state,
    source:"user_reported", possessionDate:p.possessionDate, start:p.start, endExclusive:p.end,
    through:p.end ? addDays(p.end,-1) : null, timeZone:p.timeZone, startUtc:iso(p.a), endUtc:iso(p.b),
    confirmedAt:iso(p.confirmedAt), createdAt:iso(p.createdAt), changedAt:iso(p.changedAt),
  };
}
export const covers = (p: Period, at: number) =>
  p.state === "confirmed" && at >= (p.a ?? -Infinity) && p.b !== null && at < p.b;

function day(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "string" || !isDate(value) || value < "1900-01-01" || value > "2200-12-31") invalid("history_date");
  return value;
}
const conflict = () => invalid("history_stale",409);

export function draft(db: Db, owner: string, tz: string, now: number, body: Body): Period {
  const {id:productId} = product(db,body.productId);
  const existing = periods(db,owner,productId);
  const previous = existing.find(p => p.id === body.id);
  if (body.id != null ? !previous || previous.state === "revoked" || previous.revision !== body.revision
      : body.revision !== 0) invalid("history_stale",409);
  if (body.action === "revoke") {
    only(body,["action","id","key","productId","revision"]);
    if (!previous) invalid("history_stale",409);
    return {...previous, state:"revoked", revision:previous.revision+1, changedAt:now};
  }
  only(body,["action","id","revision","key","productId","possessionDate","start","end","timeZone","confirmed","privateNote"]);
  if (body.timeZone !== tz) invalid("history_zone",409);
  const possessionDate = day(body.possessionDate);
  if (possessionDate && possessionDate > toLocal(now,tz).date) invalid("history_future");
  if (possessionDate && existing.some(p=>p.id!==previous?.id && p.state!=="revoked" && p.possessionDate))
    invalid("history_possession",409);
  const start = day(body.start), end = day(body.end);
  const possession = body.action === "possession";
  if (possession) {
    if (!possessionDate || start || end || body.confirmed || previous?.state === "confirmed") invalid("history_date");
  } else {
    if (body.action !== "preview" && (body.action !== "confirm" || body.confirmed !== true)) invalid("history_confirm");
    if (!end || (start && start >= end)) invalid("history_date");
  }
  const a = start ? localStartUtc(start,tz) : null, b = end ? localStartUtc(end,tz) : null;
  if (b != null && b > now) invalid("history_future");
  if (b != null && ((a != null && a >= b) || toLocal(b,tz).date !== end || (a != null && toLocal(a,tz).date !== start)))
    invalid("history_date");
  if (existing.some(p => p.id !== previous?.id && p.state !== "revoked" &&
    (possession ? p.state === "possession" : p.state === "confirmed" && (p.a ?? -Infinity) < b! && p.b! > (a ?? -Infinity))))
    invalid("history_overlap",409);
  return { id:previous?.id ?? 0, revision:(previous?.revision ?? 0)+1, productId, state:possession?"possession":"confirmed",
    possessionDate, start, end, timeZone:tz, a, b, confirmedAt:possession?null:now, createdAt:previous?.createdAt??now, changedAt:now,
    privateNote:body.privateNote === undefined ? previous?.privateNote ?? null :
      body.privateNote == null || body.privateNote === "" ? null : shortText(body.privateNote,500) };
}

// Never return private text through the idempotency receipt or the MCP projection.
export function saveHistory(db: Db, owner: string, tz: string, body: Body, now = Date.now()) {
  const key = body.key;
  if (!owner) invalid("history_owner",403);
  if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{16,96}$/.test(key) || body.action === "preview") invalid("request_key");
  const digest = createHash("sha256").update(JSON.stringify(Object.entries(body).sort(([a],[b]) => a.localeCompare(b)))).digest("hex");
  return inTransaction(db, () => {
    const old = db.prepare("SELECT request_digest,declaration_id,revision FROM insulin_use_history WHERE owner=? AND request_key=?").get(owner,key);
    if (old) {
      if (old.request_digest !== digest) conflict();
      return {id:Number(old.declaration_id),revision:Number(old.revision)};
    }
    const p = draft(db,owner,tz,now,body);
    const id = p.id || Number(db.prepare("SELECT COALESCE(MAX(declaration_id),0)+1 id FROM insulin_use_history").get()!.id);
    db.prepare(`INSERT INTO insulin_use_history(owner,type_id,declaration_id,revision,state,source,possession_date,
      start_day,end_day,time_zone,start_utc,end_utc,confirmed_at,created_at,changed_at,private_note,request_key,request_digest)
      VALUES (?,?,?,?,?,'user_reported',?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(owner,p.productId,id,p.revision,p.state,p.possessionDate,p.start,p.end,p.timeZone,
        p.a,p.b,p.confirmedAt,p.createdAt,p.changedAt,p.privateNote,key,digest);
    return {id,revision:p.revision};
  });
}
