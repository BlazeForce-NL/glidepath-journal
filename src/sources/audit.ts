import { createHash } from "node:crypto";
import { inTransaction, type Db } from "../db.ts";
import type { Config } from "../config.ts";
import { addDays, toLocal } from "../analytics/time.ts";
import { AUDIT_VERSION, RULES, runChecks, type Detail, type Found, type Rule } from "./checks.ts";

/** Runs the source checks and remembers what is open, set aside or solved (docs/source-audit.md). */
const DAY = 86_400_000, RECENT_DAYS = 14;
const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 24);

export class SourceAuditError extends Error {}

export interface AuditRun {
  id: number; at: number; kind: "manual" | "schedule"; scope: "full" | "recent"; from: string; to: string; version: string;
  state: "complete" | "failed"; durationMs: number; found: number; opened: number; reopened: number; resolved: number;
}
const RUN = `SELECT id, at, kind, scope, from_date "from", to_date "to", version, state, duration_ms durationMs, found, opened, reopened, resolved FROM source_audit`;
export const lastRuns = (db: Db, n = 5) => db.prepare(RUN + " ORDER BY id DESC LIMIT ?").all(n) as unknown as AuditRun[];

type Row = { id: number; key: string; state: "open" | "known" | "resolved"; evidence: string; date: string | null };

/**
 * One run. All checks are done before anything is written, so a failed run changes no issue and is
 * recorded as failed. Issues outside the checked days are left alone.
 */
export function runSourceAudit(db: Db, cfg: Config, kind: AuditRun["kind"], scope: AuditRun["scope"], now = Date.now(), check: typeof runChecks = runChecks): AuditRun {
  const started = performance.now(), tz = cfg.timeZone, to = toLocal(now, tz).date;
  const from = scope === "full" ? (firstDate(db, tz) ?? to) : addDays(to, -RECENT_DAYS);
  const record = (state: AuditRun["state"]) => Number(db.prepare(
    "INSERT INTO source_audit (at, kind, scope, from_date, to_date, version, state, duration_ms) VALUES (?,?,?,?,?,?,?,?)",
  ).run(now, kind, scope, from, to, AUDIT_VERSION, state, Math.round(performance.now() - started)).lastInsertRowid);
  const read = (id: number) => db.prepare(RUN + " WHERE id=?").get(id) as unknown as AuditRun;
  let found: Found[];
  try {
    found = check({ db, tz, now, from, to, live: { libre: !!cfg.llu, suunto: hourlyOn(db), garmin: !!cfg.garmin && garminOn(db) } });
  } catch (err) {
    console.error(`source audit failed: ${(err as Error).name}`);
    return read(record("failed"));
  }
  return inTransaction(db, () => {
    const id = record("complete");
    const known = new Map((db.prepare("SELECT id, key, state, evidence, date FROM source_issue").all() as Row[]).map((r) => [r.key, r]));
    const event = db.prepare("INSERT INTO source_issue_event (issue_id, at, state, source) VALUES (?,?,?,'audit')");
    const add = db.prepare(`INSERT INTO source_issue (key, rule, source, severity, state, date, refs_json, detail_json, evidence, first_seen, changed_at, last_audit)
      VALUES (?,?,?,?,'open',?,?,?,?,?,?,?)`);
    const update = db.prepare("UPDATE source_issue SET severity=?, state=?, date=?, refs_json=?, detail_json=?, evidence=?, changed_at=?, last_audit=? WHERE id=?");
    const keep = db.prepare("UPDATE source_issue SET last_audit=? WHERE id=?");
    let opened = 0, reopened = 0, resolved = 0;
    const current = new Set<string>();
    for (const f of found) {
      if (current.has(f.key)) continue;
      current.add(f.key);
      const evidence = hash([f.severity, f.refs, f.detail]), old = known.get(f.key), json = [JSON.stringify(f.refs), JSON.stringify(f.detail)] as const;
      if (!old) {
        event.run(Number(add.run(f.key, f.rule, f.source, f.severity, f.date, ...json, evidence, now, now, id).lastInsertRowid), now, "open");
        opened++;
      } else if (old.state === "resolved" || old.evidence !== evidence) {
        // Set aside means: this evidence was looked at. Different evidence asks for another look.
        const again = old.state !== "open";
        update.run(f.severity, "open", f.date, ...json, evidence, now, id, old.id);
        if (again) { event.run(old.id, now, "open"); reopened++; }
      } else keep.run(id, old.id);
    }
    for (const r of known.values()) {
      if (r.state === "resolved" || current.has(r.key) || (r.date !== null && (r.date < from || r.date >= to))) continue;
      db.prepare("UPDATE source_issue SET state='resolved', changed_at=?, last_audit=? WHERE id=?").run(now, id, r.id);
      event.run(r.id, now, "resolved");
      resolved++;
    }
    db.prepare("UPDATE source_audit SET found=?, opened=?, reopened=?, resolved=? WHERE id=?").run(current.size, opened, reopened, resolved, id);
    return read(id);
  });
}

const hourlyOn = (db: Db) => db.prepare("SELECT 1 FROM connector_state WHERE name='suunto_hourly'").get() !== undefined;
/** Connected and still fetching: a disconnected or paused watch is a choice, not a fault. */
const garminOn = (db: Db) => db.prepare("SELECT 1 FROM connector_state WHERE name='garmin' AND json_extract(state_json,'$.next') IS NOT NULL").get() !== undefined;
function firstDate(db: Db, tz: string): string | null {
  const t = db.prepare(`SELECT MIN(t) t FROM (SELECT MIN(measured_at_utc) t FROM glucose_reading UNION ALL SELECT MIN(start_utc) FROM activity
    UNION ALL SELECT MIN(start_utc) FROM sleep_session UNION ALL SELECT MIN(imported_at) FROM import_job)`).get()!.t as number | null;
  return t === null ? null : toLocal(t, tz).date;
}

/** Called every hour: the past two weeks once a day, everything once a week. A failed run is tried again after an hour. */
export function sourceAuditTick(db: Db, cfg: Config, on: boolean, now = Date.now()): AuditRun | null {
  if (!on) return null;
  const last = db.prepare(`SELECT COALESCE(MAX(at),0) "any", COALESCE(MAX(CASE WHEN scope='full' THEN at END),0) "full" FROM source_audit WHERE state='complete'`).get() as { any: number; full: number };
  if (now - last.full >= 7 * DAY) return runSourceAudit(db, cfg, "schedule", "full", now);
  return now - last.any >= DAY ? runSourceAudit(db, cfg, "schedule", "recent", now) : null;
}

export interface IssueFilter { state?: string; source?: string; rule?: string; from?: string; to?: string }
export function sourceIssues(db: Db, f: IssueFilter = {}) {
  const where = ["1"], args: string[] = [];
  const add = (sql: string, v?: string) => { if (v) { where.push(sql); args.push(v); } };
  add("state=?", f.state); add("source=?", f.source); add("rule=?", f.rule);
  add("(date IS NULL OR date>=?)", f.from); add("(date IS NULL OR date<?)", f.to);
  const rows = db.prepare(`SELECT * FROM source_issue WHERE ${where.join(" AND ")}
    ORDER BY CASE severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, date IS NOT NULL, date DESC, id`).all(...args) as {
    id: number; rule: string; source: string; severity: string; state: string; date: string | null; refs_json: string; detail_json: string; first_seen: number; changed_at: number }[];
  return rows.map((r) => ({
    id: r.id, ref: "issue:" + r.id, rule: r.rule, source: r.source, severity: r.severity, state: r.state, date: r.date,
    refs: JSON.parse(r.refs_json) as string[], detail: JSON.parse(r.detail_json) as Detail,
    affects: [...(RULES[r.rule as Rule] ?? [])] as string[], firstSeen: r.first_seen, changedAt: r.changed_at,
  }));
}

/** Set aside or open again. The measurement itself is never touched. */
export function decideIssue(db: Db, id: number, input: Record<string, unknown>, now = Date.now()) {
  const { state, reason } = input;
  if (Object.keys(input).some((k) => k !== "state" && k !== "reason") || (state !== "known" && state !== "open") ||
      (reason !== undefined && (typeof reason !== "string" || reason.length > 300))) throw new SourceAuditError("invalid choice");
  return inTransaction(db, () => {
    const row = db.prepare("SELECT state FROM source_issue WHERE id=?").get(id) as { state: string } | undefined;
    if (!row || row.state === "resolved") throw new SourceAuditError("this issue is no longer open");
    if (row.state !== state) {
      db.prepare("UPDATE source_issue SET state=?, changed_at=? WHERE id=?").run(state, now, id);
      db.prepare("INSERT INTO source_issue_event (issue_id, at, state, source, reason) VALUES (?,?,?,'owner',?)").run(id, now, state, reason?.toString().trim() || null);
    }
    return { id, state };
  });
}
export const issueHistory = (db: Db, id: number) =>
  db.prepare("SELECT at, state, source, reason FROM source_issue_event WHERE issue_id=? ORDER BY id").all(id) as { at: number; state: string; source: string; reason: string | null }[];

/** Open counts for the screen and for the start of a new assistant session. */
export function auditSummary(db: Db) {
  const open = { error: 0, warning: 0, info: 0 };
  for (const r of db.prepare("SELECT severity, COUNT(*) n FROM source_issue WHERE state='open' GROUP BY severity").all() as { severity: keyof typeof open; n: number }[]) open[r.severity] = r.n;
  const known = Number(db.prepare("SELECT COUNT(*) n FROM source_issue WHERE state='known'").get()!.n);
  const last = db.prepare(RUN + " WHERE state='complete' ORDER BY id DESC LIMIT 1").get() as unknown as AuditRun | undefined;
  return { open, known, last: last ?? null, lastAttemptFailed: lastRuns(db, 1)[0]?.state === "failed" };
}
