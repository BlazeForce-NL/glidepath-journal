import { auditSummary, sourceIssues } from "../../sources/audit.ts";
import { sourceDays, sourceSummary } from "../../sources/inventory.ts";
import { iso, type Query } from "./model.ts";

/** The source inventory and the findings of the source audit, read only (docs/source-audit.md). */
const args = (q: Query) => ({ db: q.db, tz: q.tz, now: q.now, liveMin: q.liveIntervalMin });
export const inventory = (q: Query) => sourceSummary(args(q));
export const inventoryDays = (q: Query) => sourceDays(args(q), q.from, q.to);

export function issues(q: Query) {
  const s = auditSummary(q.db);
  return [
    { kind: "audit" as const, lastRunAt: iso(s.last?.at), checkedFrom: s.last?.from ?? null, checkedUntil: s.last?.to ?? null, version: s.last?.version ?? null,
      lastAttemptFailed: s.lastAttemptFailed, openErrors: s.open.error, openWarnings: s.open.warning, openNotes: s.open.info, setAside: s.known },
    ...sourceIssues(q.db).filter((i) => i.state !== "resolved" || i.changedAt > q.now - 30 * 86_400_000).map((i) => ({
      kind: "issue" as const, ref: i.ref, rule: i.rule, source: i.source, severity: i.severity, state: i.state, date: i.date, evidence: i.refs,
      details: Object.entries(i.detail).map(([name, value]) => ({ name, value: value === null ? null : String(value) })),
      affectedAnalyses: i.affects, firstSeen: iso(i.firstSeen), changedAt: iso(i.changedAt),
    })),
  ];
}
