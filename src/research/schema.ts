// Append-only revisions, separate from clinical records. No client receives
// the grant identifiers or owner columns. A refresh moves the same grant.
export const researchSchema =
  `
  ALTER TABLE oauth_token ADD COLUMN research_access TEXT;
  CREATE TRIGGER research_disable AFTER UPDATE OF claude_health_read,revoked_at ON oauth_token
  WHEN NEW.revoked_at IS NOT NULL OR (OLD.claude_health_read=1 AND NEW.claude_health_read=0)
  BEGIN UPDATE oauth_token SET research_access=NULL WHERE id=NEW.id; END;

  CREATE TABLE research_revision (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
    project TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('project','finding')),
    state TEXT NOT NULL, source TEXT NOT NULL, created INTEGER NOT NULL, changed INTEGER NOT NULL,
    data TEXT NOT NULL, UNIQUE(owner,id,revision)
  );
  CREATE INDEX research_by_project ON research_revision(owner,project,seq);
  CREATE INDEX research_by_owner ON research_revision(owner,seq);
  CREATE VIEW research_current AS SELECT r.* FROM research_revision r
    WHERE NOT EXISTS (SELECT 1 FROM research_revision b WHERE b.owner=r.owner AND b.id=r.id AND b.revision>r.revision);
  CREATE TABLE research_proposal (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, session TEXT NOT NULL, source TEXT NOT NULL,
    request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, preview TEXT NOT NULL, digest TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', decided INTEGER, receipt TEXT,
    UNIQUE(owner,session,request_key)
  );
  CREATE INDEX research_waiting ON research_proposal(owner,state,expires);
  CREATE TABLE research_run (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, id TEXT UNIQUE NOT NULL, project TEXT NOT NULL,
    subject TEXT NOT NULL, started INTEGER NOT NULL, fingerprint TEXT NOT NULL, inputs TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('complete','failed')), result TEXT NOT NULL
  );
  CREATE INDEX research_runs ON research_run(owner,project,seq);
  CREATE UNIQUE INDEX research_identical ON research_run(owner,project,fingerprint) WHERE state='complete';
  CREATE TABLE research_audit (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, at INTEGER NOT NULL, source TEXT NOT NULL,
    operation TEXT NOT NULL, item TEXT NOT NULL, revision INTEGER, outcome TEXT NOT NULL
  );
  CREATE TABLE research_clock (source TEXT NOT NULL, bucket INTEGER NOT NULL, version INTEGER NOT NULL,
    PRIMARY KEY(source,bucket)) WITHOUT ROWID;
` +
  [
    ["glucose_reading", "measured_at_utc"],
    ["journal_entry", "occurred_utc"],
    ["log_entry", "occurred_utc"],
    ["sleep_session", "end_utc"],
    ["activity", "start_utc"],
    ["strength_session", "start_utc"],
    ["hr_sample", "t_utc"],
    ["wellness_hr_sample", "start_utc"],
    ["wellness_hour", "start_utc"],
    ["activity_stream", "activity"],
    ["source_record", "libre"],
    ["glucose_forecast", "origin"],
    ["watch_sample", "start_utc"],
    ["daily_wellness", "date"],
    ["coach_record", "date"],
    ["coach_note", "date"],
    ["workout_link_note", ""],
    ["meal", ""],
    ["meal_item", ""],
    ["recipe_details", ""],
    ["meal_injection", ""],
    ["insulin_use_history", ""],
    ["trial", ""],
    ["workout_link", ""],
    ["trial_run", ""],
    ["strength_set", ""],
    ["care_record", ""],
    ["factor", ""],
  ]
    .map(([table, stamp]) => clockTriggers(table!, stamp!))
    .join("\n");

/**
 * Counts changes per source and UTC hour, so a stored analysis knows when its input changed. `source` is the
 * name analyses use; `table` is where the rows are stored, when that differs.
 */
export function clockTriggers(source: string, stamp: string, table = source): string {
  return ["INSERT", "UPDATE", "DELETE"]
    .map((op) => {
      // A coarse UTC hour bucket also catches backfills and removals. For timeless
      // context, invalidate conservatively. Never store the contents of a source.
      const touch = (row: string) => {
        const clock =
          stamp === "activity"
            ? "(SELECT start_utc FROM activity WHERE id=" + row + ".activity_id)/3600000"
            : stamp === "libre"
              ? "-1"
              : stamp === "date"
                ? "unixepoch(" + row + ".date)/3600"
                : stamp
                  ? row + "." + stamp + "/3600000"
                  : "-1";
        return `INSERT INTO research_clock VALUES('${source}',COALESCE(CAST(${clock} AS INTEGER),-1),1)
  ON CONFLICT(source,bucket) DO UPDATE SET version=version+1;`;
      };
      const libre = (row: string) =>
        row +
        ".source_type='libreview_csv' AND " +
        row +
        ".record_kind IN ('insulin_or_carbs','long_acting_insulin','food','note')";
      const condition =
        stamp !== "libre"
          ? ""
          : " WHEN " +
            (op === "UPDATE"
              ? "(" + libre("OLD") + ") OR (" + libre("NEW") + ")"
              : libre(op === "DELETE" ? "OLD" : "NEW"));
      return `CREATE TRIGGER research_${source}_${op} AFTER ${op} ON ${table}${condition} BEGIN
${op === "INSERT" ? "" : touch("OLD")} ${op === "DELETE" ? "" : touch("NEW")} END;`;
    })
    .join("\n");
}
