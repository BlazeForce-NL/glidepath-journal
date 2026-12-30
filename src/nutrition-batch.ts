import { inTransaction, type Db } from "./db.ts";
import { decideFoodProposal, foodProposals, proposeFood, undoFoodProposal, type Confidence, type FoodPreview, type NewProposal } from "./food-proposal.ts";
import { tr, type Lang } from "./i18n.ts";
import { audit, dismissed, setDismissed, type AuditScope, type Finding } from "./nutrition-quality.ts";
import { RefDataError } from "./lib/ref-error.ts";
import { listIngredients } from "./reference.ts";
import { toLocal } from "./analytics/time.ts";

/**
 * Many corrections in one review (docs/nutrition-quality.md). A batch is a named group of ordinary food proposals, so
 * preview, approval, stale checks and undo work the same as for one. Every item is applied by itself: one that fails
 * leaves the others alone, and applying twice changes nothing the second time.
 */
export const MAX_ITEMS = 250, MAX_OPEN = 8;
/** Author of batches made by the scheduled check. */
export const AUDIT = "audit";

export type ItemStatus = "pending" | "outdated" | "failed" | "accepted" | "rejected" | "undone";
export interface BatchItem {
  id: number; kind: NewProposal["kind"]; targetId: number | null; title: string; status: ItemStatus; confidence: Confidence | null; findingKey: string | null;
  reason: string | null; error: string | null; preview: FoodPreview | null; undoable: boolean;
}
export interface BatchHead { id: number; title: string; author: string; createdAt: number; items: number; pending: number; accepted: number; rejected: number; undone: number; failed: number }

const HEAD = `SELECT b.id, b.title, b.author, b.created_at AS createdAt, COUNT(p.id) AS items, COALESCE(SUM(p.status = 'pending'), 0) AS pending,
  COALESCE(SUM(p.status = 'accepted' AND p.undone_at IS NULL), 0) AS accepted, COALESCE(SUM(p.status = 'rejected'), 0) AS rejected,
  COALESCE(SUM(p.undone_at IS NOT NULL), 0) AS undone, COALESCE(SUM(p.status = 'pending' AND p.error IS NOT NULL), 0) AS failed
  FROM nutrition_batch b LEFT JOIN food_proposal p ON p.batch_id = b.id`;
export const listBatches = (db: Db, limit = 30): BatchHead[] =>
  db.prepare(`${HEAD} GROUP BY b.id ORDER BY (SUM(p.status = 'pending') > 0) DESC, b.id DESC LIMIT ?`).all(limit) as unknown as BatchHead[];
const head = (db: Db, id: number): BatchHead =>
  (db.prepare(`${HEAD} WHERE b.id = ? GROUP BY b.id`).get(id) as BatchHead | undefined) ?? (() => { throw new RefDataError("batch not found", 404); })();
export const pendingBatches = (db: Db): number => Number(db.prepare("SELECT COUNT(DISTINCT batch_id) AS n FROM food_proposal WHERE status = 'pending' AND batch_id IS NOT NULL").get()!.n);

/** Batches that still wait for something: open corrections, or an empty one an assistant is filling. */
const waiting = (db: Db): number => Number(db.prepare("SELECT COUNT(*) AS n FROM nutrition_batch b WHERE EXISTS (SELECT 1 FROM food_proposal p WHERE p.batch_id = b.id AND p.status = 'pending') OR NOT EXISTS (SELECT 1 FROM food_proposal p WHERE p.batch_id = b.id)").get()!.n);

export function openBatch(db: Db, title: string, author: string, now = Date.now()): number {
  if (waiting(db) >= MAX_OPEN) throw new RefDataError(`there are already ${MAX_OPEN} open batches; review or discard one first`, 409);
  return Number(db.prepare("INSERT INTO nutrition_batch (title, author, created_at) VALUES (?, ?, ?)").run(title.trim().slice(0, 120) || "?", author, now).lastInsertRowid);
}

export interface NewItem { proposal: NewProposal; confidence: Confidence | null; findingKey: string | null }
export interface Prepared { batchId: number; added: number[]; skipped: { target: string; reason: string }[] }

/** Adds proposals to a batch. One per target, because a second one would be outdated as soon as the first is accepted. */
export function addToBatch(db: Db, tz: string, batchId: number, items: NewItem[], author: string, now = Date.now()): Prepared {
  const h = head(db, batchId), out: Prepared = { batchId, added: [], skipped: [] };
  const taken = new Set((db.prepare("SELECT kind || ':' || target_id AS t FROM food_proposal WHERE status = 'pending' AND batch_id IS NOT NULL AND target_id IS NOT NULL").all() as { t: string }[]).map((r) => r.t));
  for (const { proposal, confidence, findingKey } of items) {
    const target = `${proposal.kind}:${proposal.targetId ?? "new"}`;
    if (proposal.targetId !== null && taken.has(target)) { out.skipped.push({ target, reason: "already in an open batch" }); continue; }
    if (h.items + out.added.length >= MAX_ITEMS) { out.skipped.push({ target, reason: `a batch holds at most ${MAX_ITEMS} corrections` }); continue; }
    try {
      out.added.push(proposeFood(db, tz, proposal, author, now, { batchId, confidence, findingKey }).id);
      taken.add(target);
    } catch (e) {
      if (!(e instanceof RefDataError)) throw e;
      out.skipped.push({ target, reason: e.message });
    }
  }
  return out;
}

/** A batch from findings of the quality engine. Nothing is stored when no finding can be turned into a proposal. */
export function batchFromFindings(db: Db, tz: string, title: string, findings: Finding[], author: string, now = Date.now()): Prepared {
  const items = findings.flatMap((f): NewItem[] => (f.proposal ? [{ proposal: f.proposal, confidence: f.confidence, findingKey: f.key }] : []));
  if (!items.length) throw new RefDataError("none of these findings has a correction to propose; they need a choice by the user");
  return inTransaction(db, () => {
    const made = addToBatch(db, tz, openBatch(db, title, author, now), items, author, now);
    if (!made.added.length) throw new RefDataError(`nothing to propose: ${made.skipped[0]!.reason}`, 409);
    return made;
  });
}

const nameOf = (r: { before: string | null; payload: string }): string => {
  const before = r.before ? (JSON.parse(r.before) as { name?: string; mealName?: string; ingredient?: { name?: string } }) : null;
  return before?.ingredient?.name ?? before?.mealName ?? before?.name ?? (JSON.parse(r.payload) as { name?: string }).name ?? "?";
};

/** A batch with every item as it stands now. An item whose target changed since is outdated and can only be discarded. */
export function getBatch(db: Db, tz: string, id: number, now = Date.now()): BatchHead & { list: BatchItem[] } {
  const h = head(db, id), open = new Map(foodProposals(db, tz, now, id).map((p) => [p.id, p]));
  const names = new Map(listIngredients(db).map((i) => [i.id, i.name]));
  const rows = db.prepare(`SELECT id, kind, target_id AS targetId, status, confidence, finding_key AS findingKey, reason, error, before_json AS before, payload_json AS payload, undone_at AS undoneAt, result_version AS version, preview_json AS seen
    FROM food_proposal WHERE batch_id = ? ORDER BY id`).all(id) as unknown as
    { id: number; kind: BatchItem["kind"]; targetId: number | null; status: "pending" | "accepted" | "rejected"; confidence: Confidence | null; findingKey: string | null; reason: string | null; error: string | null; before: string | null; payload: string; undoneAt: number | null; version: number | null; seen: string | null }[];
  return { ...h, list: rows.map((r): BatchItem => {
    const p = open.get(r.id), preview = p?.preview ?? (r.seen ? (JSON.parse(r.seen) as FoodPreview) : null);
    return {
      id: r.id, kind: r.kind, targetId: r.targetId, title: preview?.title ?? p?.name ?? (r.before ? nameOf(r) : (r.kind === "product" && r.targetId !== null && names.get(r.targetId)) || nameOf(r)),
      status: r.undoneAt !== null ? "undone" : r.status !== "pending" ? r.status : !preview ? "outdated" : r.error ? "failed" : "pending",
      confidence: r.confidence, findingKey: r.findingKey, reason: r.reason, error: r.error, preview, undoable: r.status === "accepted" && r.undoneAt === null && r.version !== null,
    };
  }) };
}

export interface ItemResult { id: number; result: "applied" | "discarded" | "undone" | "skipped" | "failed"; error?: string }
const count = (list: ItemResult[]) => ({ list, done: list.filter((r) => ["applied", "discarded", "undone"].includes(r.result)).length, skipped: list.filter((r) => r.result === "skipped").length, failed: list.filter((r) => r.result === "failed").length });

type Row = { id: number; status: string; undone: number | null; key: string | null };
function chosen(db: Db, batchId: number, ids: number[] | null): (Row | { id: number; status: null })[] {
  head(db, batchId);
  const rows = db.prepare("SELECT id, status, undone_at AS undone, finding_key AS key FROM food_proposal WHERE batch_id = ? ORDER BY id").all(batchId) as unknown as Row[];
  if (ids === null) return rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  return [...new Set(ids)].map((id) => byId.get(id) ?? { id, status: null });
}
/** Runs one item. A refusal is a result, not an exception, so the rest of the batch goes on. */
function attempt(id: number, done: ItemResult["result"], run: () => void, failed?: (message: string) => void): ItemResult {
  try { run(); return { id, result: done }; }
  catch (e) {
    if (!(e instanceof RefDataError)) throw e;
    failed?.(e.message);
    return { id, result: "failed", error: e.message };
  }
}

/** Only called for the signed-in owner: accepts the chosen items, or discards them. Items that were already decided are skipped. */
export function decideItems(db: Db, tz: string, batchId: number, ids: number[], accept: boolean, now = Date.now()) {
  return count(chosen(db, batchId, ids).map((r) => {
    if (r.status === null) return { id: r.id, result: "failed", error: "not in this batch" };
    if (r.status !== "pending") return { id: r.id, result: "skipped" };
    return attempt(r.id, accept ? "applied" : "discarded", () => {
      decideFoodProposal(db, tz, r.id, accept, now);
      // Saying no is an answer: the check does not bring the same finding back.
      if (!accept && r.key) setDismissed(db, r.key, true, now);
    }, (message) => db.prepare("UPDATE food_proposal SET error = ? WHERE id = ?").run(message, r.id));
  }));
}

/** Takes accepted items back, last one first. An item that was edited since stays, and says so. */
export function undoItems(db: Db, batchId: number, ids: number[] | null, now = Date.now()) {
  return count(chosen(db, batchId, ids).reverse().map((r) => {
    if (r.status === null) return { id: r.id, result: "failed", error: "not in this batch" };
    if (r.status !== "accepted" || r.undone !== null) return { id: r.id, result: "skipped" };
    return attempt(r.id, "undone", () => {
      undoFoodProposal(db, r.id, now);
      if (r.key) setDismissed(db, r.key, true, now);
    });
  }));
}

/** Drops what is still open, without calling the findings wrong: they can be proposed again. */
export function discardBatch(db: Db, tz: string, batchId: number, now = Date.now()) {
  if (!head(db, batchId).items) {
    db.prepare("DELETE FROM nutrition_batch WHERE id = ?").run(batchId);
    return count([]);
  }
  return count(chosen(db, batchId, null).map((r) => (r.status !== "pending" ? { id: r.id, result: "skipped" as const } : attempt(r.id, "discarded", () => { decideFoodProposal(db, tz, r.id, false, now); }))));
}

// ---------- audit runs ----------

const DAY = 86_400_000;
export interface AuditRun { id: number; at: number; kind: "manual" | "schedule"; scope: "full" | "changed"; checked: number; findings: number; newFindings: number; batchId: number | null }

/** What changed since the last run: products, the recipes and meals that hold them, and recipes and meals that were edited. */
function changedSince(db: Db, since: number): Required<AuditScope> {
  const ids = (sql: string) => new Set((db.prepare(sql).all(since) as { id: number }[]).map((r) => r.id));
  return {
    products: ids("SELECT id FROM ingredient WHERE updated_at > ? AND merged_into IS NULL"),
    recipes: ids("SELECT id FROM meal WHERE updated_at > ?1 OR id IN (SELECT mi.meal_id FROM meal_item mi JOIN ingredient i ON i.id = mi.ingredient_id WHERE i.updated_at > ?1)"),
    meals: ids(`SELECT id FROM log_entry WHERE meal_name IS NOT NULL AND (updated_at > ?1 OR (meal_items_json IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(meal_items_json) j
      JOIN ingredient i ON i.name = json_extract(j.value, '$.ingredient') COLLATE NOCASE LEFT JOIN ingredient k ON k.id = i.merged_into WHERE MAX(i.updated_at, COALESCE(k.updated_at, 0)) > ?1)))`),
  };
}

/** Runs the check and remembers what is new. The scheduled one also puts new corrections in one batch to review; it never accepts anything. */
export function runAudit(db: Db, tz: string, lang: Lang, kind: AuditRun["kind"], scope: AuditRun["scope"], now = Date.now()): AuditRun | null {
  const last = Number(db.prepare("SELECT COALESCE(MAX(at), 0) AS at FROM nutrition_audit").get()!.at);
  const part = scope === "changed" ? changedSince(db, last) : null;
  const size = (table: string, where = "1") => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get()!.n);
  const checked = part ? part.products.size + part.recipes.size + part.meals.size : size("ingredient", "merged_into IS NULL") + size("meal") + size("log_entry", "meal_name IS NOT NULL");
  if (part && !checked) return null;
  const findings = audit(db, tz, lang, now, part ?? {});
  return inTransaction(db, () => {
    const known = new Set((db.prepare("SELECT key FROM nutrition_finding").all() as { key: string }[]).map((r) => r.key));
    const fresh = findings.filter((f) => !known.has(f.key));
    const put = db.prepare("INSERT OR IGNORE INTO nutrition_finding (key, first_seen) VALUES (?, ?)");
    for (const f of fresh) put.run(f.key, now);
    if (!part) {
      // Solved findings are forgotten, set-aside ones are not.
      const current = new Set(findings.map((f) => f.key)), drop = db.prepare("DELETE FROM nutrition_finding WHERE key = ? AND dismissed_at IS NULL");
      for (const k of known) if (!current.has(k)) drop.run(k);
    }
    const proposals = kind === "schedule" ? fresh.filter((f) => f.proposal && f.confidence !== "low") : [];
    const batchId = proposals.length ? auditBatch(db, tz, lang, proposals, now) : null;
    const notable = fresh.filter((f) => f.severity !== "info").length;
    const id = Number(db.prepare("INSERT INTO nutrition_audit (at, kind, scope, checked, findings, new_findings, batch_id, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(now, kind, scope, checked, findings.length, notable, batchId, kind === "manual" ? now : null).lastInsertRowid);
    return { id, at: now, kind, scope, checked, findings: findings.length, newFindings: notable, batchId };
  });
}

/** One open batch for the scheduled check, so a week of findings is one review and not seven. */
function auditBatch(db: Db, tz: string, lang: Lang, findings: Finding[], now: number): number | null {
  const items = findings.map((f): NewItem => ({ proposal: f.proposal!, confidence: f.confidence, findingKey: f.key }));
  const open = listBatches(db, 100).find((b) => b.author === AUDIT && b.pending > 0 && b.items < MAX_ITEMS);
  if (!open && waiting(db) >= MAX_OPEN) return null;
  const batchId = open?.id ?? openBatch(db, tr(lang, "quality.batch.auto", { date: toLocal(now, tz).date }), AUDIT, now);
  const made = addToBatch(db, tz, batchId, items, AUDIT, now);
  if (!open && !made.added.length) { db.prepare("DELETE FROM nutrition_batch WHERE id = ?").run(batchId); return null; }
  return made.added.length ? batchId : null;
}

/** Called every hour. Changes are checked once a day, everything once a week. */
export function auditTick(db: Db, tz: string, lang: Lang, on: boolean, now = Date.now()): AuditRun | null {
  if (!on) return null;
  const last = db.prepare("SELECT COALESCE(MAX(at), 0) AS any, COALESCE(MAX(CASE WHEN scope = 'full' THEN at END), 0) AS full FROM nutrition_audit").get() as { any: number; full: number };
  if (now - last.full >= 7 * DAY) return runAudit(db, tz, lang, "schedule", "full", now);
  return now - last.any >= DAY ? runAudit(db, tz, lang, "schedule", "changed", now) : null;
}

/** Findings the owner has not set aside. */
export const openFindings = (db: Db, findings: Finding[]): Finding[] => { const gone = dismissed(db); return findings.filter((f) => !gone.has(f.key)); };

/** New results of scheduled runs that were not looked at yet. */
export function auditNotice(db: Db): { newFindings: number; batchId: number | null } | null {
  const r = db.prepare("SELECT SUM(new_findings) AS n, MAX(batch_id) AS b FROM nutrition_audit WHERE seen_at IS NULL AND kind = 'schedule'").get() as { n: number | null; b: number | null };
  return r.n ? { newFindings: r.n, batchId: r.b } : null;
}
export const seeAudits = (db: Db, now = Date.now()): void => { db.prepare("UPDATE nutrition_audit SET seen_at = ? WHERE seen_at IS NULL").run(now); };
