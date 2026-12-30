import { clockTriggers } from "../research/schema.ts";

/**
 * More than one watch brand (docs/adr/0004-wearable-providers.md).
 *
 * Every measurement keeps its own row per brand in a base table (`*_all`). The original table names are now
 * views that show the one choice per training, per day and per night made in src/wearables/resolve.ts. All
 * analyses, screens and MCP tools read the views, so a second watch can never count anything twice.
 *
 * A view fixes its columns when it is made: after an ALTER TABLE on a base table, create the view again.
 */
const DAY_VALUES = `steps INTEGER, energy_kcal REAL, hr_avg REAL, hr_min REAL, hr_max REAL, spo2_pct REAL, hrv_ms REAL,
    balance_min REAL, balance_avg REAL, balance_max REAL,
    stress_relaxing INTEGER, stress_active INTEGER, stress_passive INTEGER, stress_stressful INTEGER,
    import_job_id INTEGER NOT NULL REFERENCES import_job(id), updated_at INTEGER NOT NULL`;
const names = (cols: string) => cols.replace(/\([^)]*\)/g, "").split(",").map((c) => c.trim().split(/\s+/)[0]!).join(", ");
const SLEEP = `source_record_id INTEGER NOT NULL REFERENCES source_record(id), start_utc INTEGER NOT NULL, end_utc INTEGER NOT NULL,
    utc_offset_minutes INTEGER NOT NULL, wake_date TEXT NOT NULL, is_nap INTEGER NOT NULL DEFAULT 0, duration_s REAL NOT NULL,
    deep_s REAL, light_s REAL, rem_s REAL, hr_avg REAL, hr_min REAL, hrv_avg_ms REAL, spo2_max_pct REAL, quality_score REAL,
    feeling INTEGER, onset_latency_s REAL, awake_s REAL, updated_at INTEGER NOT NULL`;
const HR = `hr_avg REAL NOT NULL CHECK(hr_avg BETWEEN 20 AND 250), hr_min REAL CHECK(hr_min BETWEEN 20 AND 250),
    hr_max REAL CHECK(hr_max BETWEEN 20 AND 260), import_job_id INTEGER NOT NULL REFERENCES import_job(id), updated_at INTEGER NOT NULL`;
const WATCH = `steps INTEGER, kcal REAL, balance REAL, state_code INTEGER,
    import_job_id INTEGER NOT NULL REFERENCES import_job(id), updated_at INTEGER NOT NULL`;
const HR_NAMES = "hr_avg, hr_min, hr_max, import_job_id, updated_at";

/** Provider and choice go last, so existing column positions stay the same. */
const OWN = "provider TEXT NOT NULL DEFAULT 'suunto', active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))";
function rebuild(table: string, key: string, keyNames: string, values: string, valueNames: string, constraint: string): string {
  return `
  CREATE TABLE ${table}_all (${key}, ${values}, ${OWN}, ${constraint});
  INSERT INTO ${table}_all (${keyNames}, ${valueNames}) SELECT ${keyNames}, ${valueNames} FROM ${table};
  DROP TABLE ${table};
  CREATE VIEW ${table} AS SELECT * FROM ${table}_all WHERE active=1;`;
}
const JOB = "id, source_type, file_name, file_sha256, raw_path, importer_version, imported_at, status, rows_total, rows_new, rows_duplicate, rows_rejected, report_json, raw_deleted_at";

export const wearableSchema = `
  CREATE TABLE import_job_new (
    id               INTEGER PRIMARY KEY,
    source_type      TEXT NOT NULL CHECK (source_type IN ('libreview_csv', 'suunto_json', 'librelinkup', 'suunto_api', 'garmin_api')),
    file_name        TEXT NOT NULL,
    file_sha256      TEXT NOT NULL,
    raw_path         TEXT NOT NULL,
    importer_version TEXT NOT NULL,
    imported_at      INTEGER NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'failed')),
    rows_total       INTEGER NOT NULL DEFAULT 0,
    rows_new         INTEGER NOT NULL DEFAULT 0,
    rows_duplicate   INTEGER NOT NULL DEFAULT 0,
    rows_rejected    INTEGER NOT NULL DEFAULT 0,
    report_json      TEXT NOT NULL DEFAULT '{}',
    raw_deleted_at   INTEGER
  );
  INSERT INTO import_job_new (${JOB}) SELECT ${JOB} FROM import_job;
  DROP TABLE import_job;
  ALTER TABLE import_job_new RENAME TO import_job;

  -- Trainings: foreign keys, indexes and triggers follow the new name.
  ALTER TABLE activity RENAME TO activity_all;
  ALTER TABLE activity_all ADD COLUMN provider TEXT NOT NULL DEFAULT 'suunto';
  ALTER TABLE activity_all ADD COLUMN external_id TEXT;        -- id at the brand; Suunto keeps suunto_workout_key
  ALTER TABLE activity_all ADD COLUMN duplicate_of INTEGER REFERENCES activity_all(id) ON DELETE SET NULL;
  CREATE UNIQUE INDEX activity_external ON activity_all(provider, external_id) WHERE external_id IS NOT NULL;
  CREATE INDEX activity_duplicate ON activity_all(duplicate_of) WHERE duplicate_of IS NOT NULL;
  CREATE VIEW activity AS SELECT * FROM activity_all WHERE duplicate_of IS NULL;
${rebuild("daily_wellness", "date TEXT NOT NULL", "date", DAY_VALUES, names(DAY_VALUES), "PRIMARY KEY(date, provider)")}
${rebuild("wellness_hour", "start_utc INTEGER NOT NULL, local_date TEXT NOT NULL, local_hour INTEGER NOT NULL", "start_utc, local_date, local_hour", DAY_VALUES, names(DAY_VALUES), "PRIMARY KEY(start_utc, provider)")}
  CREATE INDEX wellness_hour_date ON wellness_hour_all(local_date);
${rebuild("wellness_hr_sample", "start_utc INTEGER NOT NULL", "start_utc", HR, HR_NAMES, "PRIMARY KEY(start_utc, provider)")}
${rebuild("watch_sample", "start_utc INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('movement','recovery'))", "start_utc, kind", WATCH, names(WATCH), "PRIMARY KEY(start_utc, kind, provider)")}
${rebuild("sleep_session", "id INTEGER PRIMARY KEY", "id", SLEEP, names(SLEEP), "UNIQUE(start_utc, provider)")}
  CREATE INDEX sleep_wake ON sleep_session_all(wake_date);

  -- What only one brand measures, or measures in its own way. Never compared across brands (src/wearables/metrics.ts).
  CREATE TABLE wearable_metric (
    provider TEXT NOT NULL, date TEXT NOT NULL, metric TEXT NOT NULL, value REAL, text TEXT,
    import_job_id INTEGER NOT NULL REFERENCES import_job(id), updated_at INTEGER NOT NULL,
    PRIMARY KEY(metric, date, provider), CHECK(value IS NOT NULL OR text IS NOT NULL)
  );
  CREATE INDEX wearable_metric_date ON wearable_metric(date);
  CREATE TABLE wearable_sample (
    provider TEXT NOT NULL, metric TEXT NOT NULL, t_utc INTEGER NOT NULL, value REAL NOT NULL,
    import_job_id INTEGER NOT NULL REFERENCES import_job(id), updated_at INTEGER NOT NULL,
    PRIMARY KEY(metric, t_utc, provider)
  ) WITHOUT ROWID;
  -- How far each kind of data of a brand is, so an interrupted import goes on where it stopped.
  CREATE TABLE wearable_dataset (
    provider TEXT NOT NULL, dataset TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('waiting','ok','empty','partial','failed','unsupported','forbidden')),
    done_from TEXT,                       -- earliest local day of the unbroken history that was fetched
    last_attempt INTEGER, last_success INTEGER, newest_utc INTEGER, retry_at INTEGER, failures INTEGER NOT NULL DEFAULT 0, error TEXT,
    requests INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0,
    unchanged INTEGER NOT NULL DEFAULT 0, rejected INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(provider, dataset)
  );
  -- Connecting, disconnecting and removing. Never a key or a measurement.
  CREATE TABLE wearable_event (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, provider TEXT NOT NULL, action TEXT NOT NULL, detail TEXT);
  -- The owner's main watch from a local day on. Without a row: Suunto.
  CREATE TABLE watch_choice (from_date TEXT PRIMARY KEY, provider TEXT NOT NULL, updated_at INTEGER NOT NULL);
  -- Which watch a day or night was taken from, kept only when more than one had data.
  CREATE TABLE watch_day (
    date TEXT NOT NULL, domain TEXT NOT NULL CHECK(domain IN ('day','sleep')), provider TEXT NOT NULL,
    reason TEXT NOT NULL CHECK(reason IN ('main','coverage')), PRIMARY KEY(date, domain)
  );
  -- The owner's answer about two trainings of different brands: the same one, or two.
  CREATE TABLE activity_pair (
    a INTEGER NOT NULL REFERENCES activity_all(id) ON DELETE CASCADE, b INTEGER NOT NULL REFERENCES activity_all(id) ON DELETE CASCADE,
    verdict TEXT NOT NULL CHECK(verdict IN ('same','separate')), decided_at INTEGER NOT NULL, PRIMARY KEY(a, b), CHECK(a < b)
  );
  -- The file the watch made. It holds places and device numbers: kept only when the owner asks, then encrypted, never for an assistant.
  CREATE TABLE activity_file (
    activity_id INTEGER PRIMARY KEY REFERENCES activity_all(id) ON DELETE CASCADE,
    format TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('stored','read','none','unreadable')),
    file_name TEXT, sha256 TEXT, bytes INTEGER, reader INTEGER NOT NULL, fetched_at INTEGER NOT NULL
  );
` + (["daily_wellness", "wellness_hour", "wellness_hr_sample", "watch_sample", "sleep_session"] as const)
  .map((t) => clockTriggers(t, { daily_wellness: "date", sleep_session: "end_utc" }[t as string] ?? "start_utc", t + "_all")).join("\n")
  + "\n" + clockTriggers("wearable_metric", "date") + "\n" + clockTriggers("wearable_sample", "t_utc");
