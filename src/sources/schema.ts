/**
 * Source audit (docs/source-audit.md). Additive only: nothing here writes to a measurement.
 * An issue is keyed by what it is about, so the same problem found again is the same row.
 */
export const sourceAuditSchema = `
  CREATE TABLE source_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('manual','schedule')),
    scope TEXT NOT NULL CHECK(scope IN ('full','recent')), from_date TEXT NOT NULL, to_date TEXT NOT NULL, -- local days, end exclusive
    version TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('complete','failed')), duration_ms INTEGER NOT NULL,
    found INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0, reopened INTEGER NOT NULL DEFAULT 0, resolved INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE source_issue (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, rule TEXT NOT NULL, source TEXT NOT NULL,
    severity TEXT NOT NULL CHECK(severity IN ('info','warning','error')),
    state TEXT NOT NULL CHECK(state IN ('open','known','resolved')), -- known: looked at and set aside by the owner
    date TEXT, refs_json TEXT NOT NULL, detail_json TEXT NOT NULL, evidence TEXT NOT NULL,
    first_seen INTEGER NOT NULL, changed_at INTEGER NOT NULL, last_audit INTEGER NOT NULL REFERENCES source_audit(id)
  );
  CREATE INDEX source_issue_state ON source_issue(state, date);
  CREATE TABLE source_issue_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT, issue_id INTEGER NOT NULL REFERENCES source_issue(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, state TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('audit','owner')), reason TEXT
  );
  CREATE INDEX source_issue_history ON source_issue_event(issue_id, id);
`;
