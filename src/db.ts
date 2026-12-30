import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { researchSchema } from "./research/schema.ts";
import { sourceAuditSchema } from "./sources/schema.ts";
import { wearableSchema } from "./wearables/schema.ts";
import { manualSleepSchema, registerSleepFunctions } from "./manual-sleep.ts";

/**
 * Schema notes
 * - Every normalized record points to the import job that first created it and
 *   to a source_record holding the original row/sample group.
 * - LibreLinkUp polls have no raw file (raw_deleted_at is set): source_record holds the measurement as received.
 * - Raw files are kept on disk under DATA_DIR/raw/<sha256>.<ext>; import_job
 *   stores the checksum and path.
 * - Times are stored as UTC epoch milliseconds plus the original local string,
 *   the time zone used and how it was obtained (explicit or assumed).
 * - Personal identifiers (account holder name, device serial numbers, GPS) are
 *   not stored in normalized tables.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE import_job (
    id               INTEGER PRIMARY KEY,
    source_type      TEXT NOT NULL CHECK (source_type IN ('libreview_csv', 'suunto_json')),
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
    report_json      TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE source_record (
    id            INTEGER PRIMARY KEY,
    source_type   TEXT NOT NULL,
    source_key    TEXT NOT NULL,
    import_job_id INTEGER NOT NULL REFERENCES import_job(id),
    record_kind   TEXT NOT NULL,
    source_line   INTEGER,
    payload_json  TEXT NOT NULL,
    UNIQUE (source_type, source_key)
  );

  CREATE TABLE glucose_reading (
    id               INTEGER PRIMARY KEY,
    source_record_id INTEGER NOT NULL UNIQUE REFERENCES source_record(id),
    series           TEXT NOT NULL CHECK (series IN ('historic', 'scan')),
    measured_at_utc  INTEGER NOT NULL,
    local_timestamp  TEXT NOT NULL,
    time_zone        TEXT NOT NULL,
    offset_source    TEXT NOT NULL CHECK (offset_source IN ('explicit', 'assumed')),
    tz_resolution    TEXT NOT NULL CHECK (tz_resolution IN ('exact', 'ambiguous', 'nonexistent')),
    value_mmol_l     REAL NOT NULL,
    source_value     TEXT NOT NULL,
    source_unit      TEXT NOT NULL,
    device_app       TEXT NOT NULL
  );
  CREATE INDEX glucose_time ON glucose_reading (measured_at_utc);

  CREATE TABLE activity (
    id                  INTEGER PRIMARY KEY,
    source_record_id    INTEGER NOT NULL UNIQUE REFERENCES source_record(id),
    activity_type_code  INTEGER,
    start_utc           INTEGER NOT NULL,
    start_local         TEXT NOT NULL,
    utc_offset_minutes  INTEGER NOT NULL,
    duration_s          REAL NOT NULL,
    distance_m          REAL,
    ascent_m            REAL,
    device_model        TEXT,
    device_sw           TEXT,
    hr_samples          INTEGER NOT NULL DEFAULT 0,
    hr_duplicate_times  INTEGER NOT NULL DEFAULT 0,
    hr_max_gap_s        REAL
  );
  CREATE INDEX activity_time ON activity (start_utc);

  CREATE TABLE hr_sample (
    activity_id   INTEGER NOT NULL REFERENCES activity(id) ON DELETE CASCADE,
    seq           INTEGER NOT NULL,
    t_utc         INTEGER NOT NULL,
    bpm           REAL NOT NULL,
    source_value  REAL NOT NULL,
    source_unit   TEXT NOT NULL,
    PRIMARY KEY (activity_id, seq)
  );
  CREATE INDEX hr_time ON hr_sample (activity_id, t_utc);
  `,
  `
  -- MCP / OAuth (ADR 0002). Secrets (codes, tokens) are stored only as SHA-256 hashes.
  CREATE TABLE oauth_client (
    client_id      TEXT PRIMARY KEY,
    client_name    TEXT NOT NULL,
    redirect_uris  TEXT NOT NULL,          -- JSON array, each checked against the allowlist at registration
    created_at     INTEGER NOT NULL
  );

  CREATE TABLE oauth_pending (
    id                    TEXT PRIMARY KEY, -- random, carried in the consent form
    client_id             TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    redirect_uri          TEXT NOT NULL,
    state                 TEXT,
    code_challenge        TEXT NOT NULL,
    scope                 TEXT NOT NULL,
    resource              TEXT NOT NULL,
    created_at            INTEGER NOT NULL
  );

  CREATE TABLE oauth_code (
    code_hash      TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    redirect_uri   TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scope          TEXT NOT NULL,
    subject        TEXT NOT NULL,          -- e-mail from the Access identity that approved
    expires_at     INTEGER NOT NULL,
    used_at        INTEGER
  );

  CREATE TABLE oauth_token (
    id                 INTEGER PRIMARY KEY,
    client_id          TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    subject            TEXT NOT NULL,
    scope              TEXT NOT NULL,
    access_hash        TEXT NOT NULL UNIQUE,
    access_expires_at  INTEGER NOT NULL,
    refresh_hash       TEXT UNIQUE,
    refresh_expires_at INTEGER,
    created_at         INTEGER NOT NULL,
    revoked_at         INTEGER
  );

  -- One row per MCP tool call: what was asked and how much came back, never the values themselves.
  CREATE TABLE mcp_audit (
    id           INTEGER PRIMARY KEY,
    at           INTEGER NOT NULL,
    client_id    TEXT NOT NULL,
    subject      TEXT NOT NULL,
    tool         TEXT NOT NULL,
    args_json    TEXT NOT NULL,
    outcome      TEXT NOT NULL CHECK (outcome IN ('ok', 'error', 'denied')),
    result_items INTEGER NOT NULL DEFAULT 0,
    result_bytes INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX mcp_audit_time ON mcp_audit (at);

  -- Journal items proposed by an AI client. Nothing reaches journal_entry until the user accepts it in the app.
  CREATE TABLE journal_proposal (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('note', 'meal', 'insulin', 'symptom', 'stress')),
    occurred_utc  INTEGER NOT NULL,
    time_zone     TEXT NOT NULL,
    text          TEXT NOT NULL,
    data_json     TEXT NOT NULL DEFAULT '{}',
    proposed_by   TEXT NOT NULL,            -- 'mcp:<client_id>'
    proposed_at   INTEGER NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    decided_at    INTEGER,
    decided_by    TEXT
  );

  CREATE TABLE journal_entry (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL,
    occurred_utc  INTEGER NOT NULL,
    time_zone     TEXT NOT NULL,
    text          TEXT NOT NULL,
    data_json     TEXT NOT NULL DEFAULT '{}',
    source        TEXT NOT NULL,            -- provenance, e.g. 'mcp_proposal'
    proposal_id   INTEGER UNIQUE REFERENCES journal_proposal(id),
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX journal_time ON journal_entry (occurred_utc);
  `,
  `
  -- LibreLinkUp polling (ADR 0003): new source type and glucose series 'llu'.
  -- SQLite cannot change a CHECK constraint, so both tables are rebuilt (foreign keys are off during migrations).
  CREATE TABLE import_job_new (
    id               INTEGER PRIMARY KEY,
    source_type      TEXT NOT NULL CHECK (source_type IN ('libreview_csv', 'suunto_json', 'librelinkup')),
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
    report_json      TEXT NOT NULL DEFAULT '{}'
  );
  INSERT INTO import_job_new SELECT * FROM import_job;
  DROP TABLE import_job;
  ALTER TABLE import_job_new RENAME TO import_job;

  CREATE TABLE glucose_reading_new (
    id               INTEGER PRIMARY KEY,
    source_record_id INTEGER NOT NULL UNIQUE REFERENCES source_record(id),
    series           TEXT NOT NULL CHECK (series IN ('historic', 'scan', 'llu')),
    measured_at_utc  INTEGER NOT NULL,
    local_timestamp  TEXT NOT NULL,
    time_zone        TEXT NOT NULL,
    offset_source    TEXT NOT NULL CHECK (offset_source IN ('explicit', 'assumed')),
    tz_resolution    TEXT NOT NULL CHECK (tz_resolution IN ('exact', 'ambiguous', 'nonexistent')),
    value_mmol_l     REAL NOT NULL,
    source_value     TEXT NOT NULL,
    source_unit      TEXT NOT NULL,
    device_app       TEXT NOT NULL
  );
  INSERT INTO glucose_reading_new SELECT * FROM glucose_reading;
  DROP TABLE glucose_reading;
  ALTER TABLE glucose_reading_new RENAME TO glucose_reading;
  CREATE INDEX glucose_time ON glucose_reading (measured_at_utc);

  -- Poller state (last success/error), no secrets.
  CREATE TABLE connector_state (
    name        TEXT PRIMARY KEY,
    state_json  TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  `,
  `
  -- Logbook, reference data and settings, rebuilt from an Excel logbook.
  -- Reference rows carry their origin: 'excel' (seeded from the workbook) or 'user' (added in the app).
  CREATE TABLE app_setting (
    key         TEXT PRIMARY KEY,
    value_json  TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE ingredient (
    id              INTEGER PRIMARY KEY,
    name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
    category        TEXT,
    carbs_per_100g  REAL CHECK (carbs_per_100g IS NULL OR (carbs_per_100g >= 0 AND carbs_per_100g <= 100)),
    portion_g       REAL CHECK (portion_g IS NULL OR portion_g > 0),
    portion_label   TEXT,
    note            TEXT,
    origin          TEXT NOT NULL CHECK (origin IN ('excel', 'user')),
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );

  CREATE TABLE meal (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    origin      TEXT NOT NULL CHECK (origin IN ('excel', 'user')),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE meal_item (
    id             INTEGER PRIMARY KEY,
    meal_id        INTEGER NOT NULL REFERENCES meal(id) ON DELETE CASCADE,
    ingredient_id  INTEGER NOT NULL REFERENCES ingredient(id),
    grams          REAL NOT NULL CHECK (grams > 0 AND grams <= 5000),
    position       INTEGER NOT NULL
  );
  CREATE INDEX meal_item_meal ON meal_item (meal_id, position);

  CREATE TABLE insulin_type (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    substance   TEXT,
    kind        TEXT,
    use_kind    TEXT NOT NULL CHECK (use_kind IN ('bolus', 'basal', 'mix', 'other')),
    onset       TEXT,
    peak        TEXT,
    duration    TEXT,
    note        TEXT,
    origin      TEXT NOT NULL CHECK (origin IN ('excel', 'user')),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE factor (
    id           INTEGER PRIMARY KEY,
    category     TEXT NOT NULL,
    name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    effect       TEXT,
    timing       TEXT,
    explanation  TEXT,
    tip          TEXT,
    experience   TEXT,                     -- The user's own notes ("Mijn ervaring")
    origin       TEXT NOT NULL CHECK (origin IN ('excel', 'user')),
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  -- One row per moment the user logs themselves (Excel tab Logboek). A row can annotate one
  -- LibreView event (food, insulin, note); the original source record is never changed.
  CREATE TABLE log_entry (
    id                 INTEGER PRIMARY KEY,
    occurred_utc       INTEGER NOT NULL,
    time_zone          TEXT NOT NULL,
    moment             TEXT,
    glucose_mmol_l     REAL CHECK (glucose_mmol_l IS NULL OR (glucose_mmol_l >= 1 AND glucose_mmol_l <= 35)),
    meal_id            INTEGER REFERENCES meal(id) ON DELETE SET NULL,
    meal_name          TEXT,                -- snapshot, so history survives renames and deletes
    portion            REAL CHECK (portion IS NULL OR (portion > 0 AND portion <= 10)),
    carbs_meal_g       REAL CHECK (carbs_meal_g IS NULL OR carbs_meal_g >= 0),  -- snapshot at save time
    carbs_extra_g      REAL CHECK (carbs_extra_g IS NULL OR (carbs_extra_g >= 0 AND carbs_extra_g <= 500)),
    insulin_type_id    INTEGER REFERENCES insulin_type(id) ON DELETE SET NULL,
    insulin_name       TEXT,
    insulin_use        TEXT CHECK (insulin_use IS NULL OR insulin_use IN ('bolus', 'basal', 'mix', 'other')),
    insulin_units      REAL CHECK (insulin_units IS NULL OR (insulin_units >= 0 AND insulin_units <= 100)),
    exercise_min       REAL CHECK (exercise_min IS NULL OR (exercise_min >= 0 AND exercise_min <= 1440)),
    exercise_type      TEXT,
    factor_id          INTEGER REFERENCES factor(id) ON DELETE SET NULL,
    glucose_2h_mmol_l  REAL CHECK (glucose_2h_mmol_l IS NULL OR (glucose_2h_mmol_l >= 1 AND glucose_2h_mmol_l <= 35)),
    note               TEXT,
    libre_record_id    INTEGER UNIQUE REFERENCES source_record(id),
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
  );
  CREATE INDEX log_entry_time ON log_entry (occurred_utc);
  `,
  `
  -- Suunto via MCP (docs/suunto.md). Claude fetches data with the Suunto connector and passes it to
  -- import_suunto_data (or the user uploads a bundle file). Each call is an import_job with the received
  -- payload kept as a raw file. Workouts and sleeps also get a source_record; day and hour rows are
  -- refreshed in place (today's values grow during the day) and point to the job that last wrote them.
  CREATE TABLE import_job_new (
    id               INTEGER PRIMARY KEY,
    source_type      TEXT NOT NULL CHECK (source_type IN ('libreview_csv', 'suunto_json', 'librelinkup', 'suunto_api')),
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
    report_json      TEXT NOT NULL DEFAULT '{}'
  );
  INSERT INTO import_job_new SELECT * FROM import_job;
  DROP TABLE import_job;
  ALTER TABLE import_job_new RENAME TO import_job;

  -- Workout summary from the Suunto API. A workout that was already imported from a Suunto app JSON
  -- (same start within 2 minutes) is enriched instead of duplicated; its 1-second HR stays.
  ALTER TABLE activity ADD COLUMN suunto_workout_key TEXT;
  ALTER TABLE activity ADD COLUMN sport TEXT;
  ALTER TABLE activity ADD COLUMN title TEXT;
  ALTER TABLE activity ADD COLUMN descent_m REAL;
  ALTER TABLE activity ADD COLUMN energy_kcal REAL;
  ALTER TABLE activity ADD COLUMN steps INTEGER;
  ALTER TABLE activity ADD COLUMN avg_hr REAL;
  ALTER TABLE activity ADD COLUMN max_hr REAL;
  ALTER TABLE activity ADD COLUMN avg_speed_kmh REAL;
  ALTER TABLE activity ADD COLUMN max_speed_kmh REAL;
  ALTER TABLE activity ADD COLUMN avg_power_w REAL;
  ALTER TABLE activity ADD COLUMN avg_cadence REAL;
  ALTER TABLE activity ADD COLUMN avg_temp_c REAL;
  ALTER TABLE activity ADD COLUMN pte REAL;
  ALTER TABLE activity ADD COLUMN peak_epoc REAL;
  ALTER TABLE activity ADD COLUMN feeling INTEGER;
  ALTER TABLE activity ADD COLUMN recovery_time_h REAL;
  ALTER TABLE activity ADD COLUMN vo2max REAL;
  ALTER TABLE activity ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE activity ADD COLUMN hr_source TEXT;                -- 'suunto_json' (1 s) or 'suunto_api' (downsampled)
  ALTER TABLE activity ADD COLUMN api_source_record_id INTEGER REFERENCES source_record(id);
  ALTER TABLE activity ADD COLUMN updated_at INTEGER;
  UPDATE activity SET hr_source = 'suunto_json' WHERE hr_samples > 0;
  CREATE UNIQUE INDEX activity_workout_key ON activity (suunto_workout_key) WHERE suunto_workout_key IS NOT NULL;

  -- Other workout streams (altitude, speed, cadence, power, temperature). No GPS.
  CREATE TABLE activity_stream (
    activity_id  INTEGER NOT NULL REFERENCES activity(id) ON DELETE CASCADE,
    stream       TEXT NOT NULL CHECK (stream IN ('altitude', 'speed', 'cadence', 'power', 'temperature')),
    seq          INTEGER NOT NULL,
    t_offset_s   REAL NOT NULL,
    value        REAL NOT NULL,
    PRIMARY KEY (activity_id, stream, seq)
  );

  -- One row per local calendar day (24/7 tracking).
  CREATE TABLE daily_wellness (
    date              TEXT PRIMARY KEY,                -- YYYY-MM-DD in the configured zone
    steps             INTEGER,
    energy_kcal       REAL,
    hr_avg            REAL,
    hr_min            REAL,
    hr_max            REAL,
    spo2_pct          REAL,
    hrv_ms            REAL,
    balance_min       REAL,                            -- Suunto resources, 0-100 %
    balance_avg       REAL,
    balance_max       REAL,
    stress_relaxing   INTEGER,                         -- sample counts (about every 30 min)
    stress_active     INTEGER,
    stress_passive    INTEGER,
    stress_stressful  INTEGER,
    import_job_id     INTEGER NOT NULL REFERENCES import_job(id),
    updated_at        INTEGER NOT NULL
  );

  CREATE TABLE wellness_hour (
    start_utc         INTEGER PRIMARY KEY,
    local_date        TEXT NOT NULL,
    local_hour        INTEGER NOT NULL,
    hr_avg            REAL,
    hr_min            REAL,
    hr_max            REAL,
    steps             INTEGER,
    energy_kcal       REAL,
    spo2_pct          REAL,
    hrv_ms            REAL,
    balance_min       REAL,
    balance_avg       REAL,
    balance_max       REAL,
    stress_relaxing   INTEGER,
    stress_active     INTEGER,
    stress_passive    INTEGER,
    stress_stressful  INTEGER,
    import_job_id     INTEGER NOT NULL REFERENCES import_job(id),
    updated_at        INTEGER NOT NULL
  );
  CREATE INDEX wellness_hour_date ON wellness_hour (local_date);

  -- One row per sleep period as Suunto reports it (a night can be split in several; naps flagged).
  CREATE TABLE sleep_session (
    id                 INTEGER PRIMARY KEY,
    source_record_id   INTEGER NOT NULL REFERENCES source_record(id),
    start_utc          INTEGER NOT NULL UNIQUE,
    end_utc            INTEGER NOT NULL,
    utc_offset_minutes INTEGER NOT NULL,
    wake_date          TEXT NOT NULL,                  -- local date of waking up
    is_nap             INTEGER NOT NULL DEFAULT 0,
    duration_s         REAL NOT NULL,
    deep_s             REAL,
    light_s            REAL,
    rem_s              REAL,
    hr_avg             REAL,
    hr_min             REAL,
    hrv_avg_ms         REAL,
    spo2_max_pct       REAL,
    quality_score      REAL,
    feeling            INTEGER,
    onset_latency_s    REAL,
    awake_s            REAL,
    updated_at         INTEGER NOT NULL
  );
  CREATE INDEX sleep_wake ON sleep_session (wake_date);
  `,
  `
  -- Review 2026-12-17 (GP-005): was the meal snapshot complete? 0 = some ingredients had no carbs value
  -- (carbs_meal_g is then a lower bound), 1 = complete, NULL = saved before this was recorded.
  ALTER TABLE log_entry ADD COLUMN carbs_complete INTEGER CHECK (carbs_complete IS NULL OR carbs_complete IN (0, 1));
  -- GP-020: elapsed time (start to end, pauses included) when longer than the active duration.
  ALTER TABLE activity ADD COLUMN elapsed_s REAL;
  `,
  `
  -- GP-030 (first step): what the meal was made of at save time, so a later recipe or ingredient change
  -- cannot rewrite history. JSON array of {ingredient, amount, unit, carbsPer100, carbs}; NULL = saved before.
  ALTER TABLE log_entry ADD COLUMN meal_items_json TEXT;
  -- Eating or drinking around a workout: before / during / after. NULL = not said (never guessed).
  ALTER TABLE log_entry ADD COLUMN sport_phase TEXT CHECK (sport_phase IS NULL OR sport_phase IN ('before', 'during', 'after'));
  `,
  `
  -- Journal (US-015, US-016, US-017, US-034): weight and wellbeing as new kinds, entries made in the app,
  -- and corrections that keep the previous version. journal_proposal is rebuilt for its CHECK constraint.
  CREATE TABLE journal_proposal_new (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('note', 'meal', 'insulin', 'symptom', 'stress', 'weight', 'wellbeing')),
    occurred_utc  INTEGER NOT NULL,
    time_zone     TEXT NOT NULL,
    text          TEXT NOT NULL,
    data_json     TEXT NOT NULL DEFAULT '{}',
    proposed_by   TEXT NOT NULL,
    proposed_at   INTEGER NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    decided_at    INTEGER,
    decided_by    TEXT
  );
  INSERT INTO journal_proposal_new SELECT * FROM journal_proposal;
  DROP TABLE journal_proposal;
  ALTER TABLE journal_proposal_new RENAME TO journal_proposal;

  -- source: 'mcp_proposal' (confirmed in the app) or 'app' (typed in the app). A deleted entry is hidden
  -- everywhere but kept, so it can be restored; every edit, delete and restore keeps the version before it.
  ALTER TABLE journal_entry ADD COLUMN updated_at INTEGER;
  ALTER TABLE journal_entry ADD COLUMN deleted_at INTEGER;
  CREATE INDEX journal_kind_time ON journal_entry (kind, occurred_utc);
  CREATE TABLE journal_revision (
    id          INTEGER PRIMARY KEY,
    entry_id    INTEGER NOT NULL REFERENCES journal_entry(id),
    action      TEXT NOT NULL CHECK (action IN ('edit', 'delete', 'restore')),
    changed_at  INTEGER NOT NULL,
    before_json TEXT NOT NULL              -- kind, occurred_utc, text, data_json, deleted_at before the change
  );
  CREATE INDEX journal_revision_entry ON journal_revision (entry_id);
  `,
  `
  -- Deleting for good (US-003, GP-031). A deleted period is a tombstone: importers skip data inside it, so a
  -- re-import or sync does not bring it back. Only dates and counts, no values. to_date/to_utc are exclusive.
  CREATE TABLE deleted_period (
    id            INTEGER PRIMARY KEY,
    from_date     TEXT NOT NULL,
    to_date       TEXT NOT NULL,
    from_utc      INTEGER NOT NULL,
    to_utc        INTEGER NOT NULL,
    deleted_at    INTEGER NOT NULL,
    summary_json  TEXT NOT NULL DEFAULT '{}'   -- rows deleted per table, raw files removed
  );
  -- Set when the original import file was removed on purpose (backup checks then skip it).
  ALTER TABLE import_job ADD COLUMN raw_deleted_at INTEGER;
  `,
  `
  -- A confirmed copy belongs to the ingredient. The public catalogue stays out of the personal database.
  CREATE TABLE ingredient_source (
    ingredient_id INTEGER PRIMARY KEY REFERENCES ingredient(id) ON DELETE CASCADE,
    version       TEXT NOT NULL,
    code          INTEGER NOT NULL,
    confirmed_at  INTEGER NOT NULL,
    food_json     TEXT NOT NULL CHECK (json_valid(food_json) AND json_extract(food_json, '$.unit') IS 'g')
  );
  `,
  `
  CREATE TABLE recipe_details (
    meal_id INTEGER PRIMARY KEY REFERENCES meal(id) ON DELETE CASCADE,
    servings INTEGER NOT NULL CHECK(servings BETWEEN 1 AND 100),
    yield_g REAL CHECK(yield_g BETWEEN 1 AND 200000),
    source TEXT, preparation TEXT, photo TEXT
  );
  `,
  `
  ALTER TABLE recipe_details ADD COLUMN estimated INTEGER NOT NULL DEFAULT 0 CHECK(estimated IN (0,1));
  ALTER TABLE recipe_details ADD COLUMN estimated_portion_g REAL CHECK(estimated_portion_g BETWEEN 1 AND 5000);
  `,
  `
  CREATE TABLE photo_recipe_cache (
    fingerprint BLOB PRIMARY KEY NOT NULL,
    created_at INTEGER NOT NULL,
    packet BLOB NOT NULL
  );
  `,
  `
  ALTER TABLE meal ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1));
  `,
  `
  -- Unlike a Libre complement, a merged meal stays at the original logbook time.
  ALTER TABLE log_entry ADD COLUMN merged_libre_utc INTEGER
    CHECK (merged_libre_utc IS NULL OR libre_record_id IS NOT NULL);
  CREATE INDEX log_entry_merged_meals ON log_entry(merged_libre_utc) WHERE merged_libre_utc IS NOT NULL;
  `,
  `
  -- One reversible association per training. Deleting a source releases the others.
  CREATE TABLE workout_link (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    activity_id INTEGER UNIQUE REFERENCES activity(id) ON DELETE CASCADE,
    log_entry_id INTEGER UNIQUE REFERENCES log_entry(id) ON DELETE CASCADE,
    libre_record_id INTEGER UNIQUE REFERENCES source_record(id) ON DELETE CASCADE,
    start_utc INTEGER NOT NULL,
    CHECK ((activity_id IS NOT NULL) + (log_entry_id IS NOT NULL) + (libre_record_id IS NOT NULL) >= 2)
  );
  `,
  `
  -- Extra sensor notes on the same watch session, e.g. start and finish.
  -- Existing links and their original source IDs stay in place.
  CREATE TABLE workout_link_note (
    libre_record_id INTEGER PRIMARY KEY REFERENCES source_record(id) ON DELETE CASCADE,
    link_id INTEGER NOT NULL REFERENCES workout_link(id) ON DELETE CASCADE
  );
  CREATE INDEX workout_link_note_parent ON workout_link_note(link_id);
  `,
  `
  -- Owner's product feedback stays separate from the health timeline and assistant tools.
  CREATE TABLE feedback (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at  INTEGER NOT NULL,
    screen      TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('friction','idea','positive')),
    message     TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 1000),
    resolved_at INTEGER
  );
  `,
  `
  -- Fixed long-acting insulin schedule (docs/basal-schedule.md). One row per local day once the scheduled
  -- time has passed: 'auto' = Glidepath logged the planned dose and the user has not confirmed it yet,
  -- 'confirmed' = the user confirmed or edited it, 'skipped' = the user said it was not taken, 'libre' = the Libre app
  -- already has a long-acting dose for that evening, so nothing was added. The row also stops Glidepath from
  -- logging the same day again after the user deletes the entry.
  CREATE TABLE basal_day (
    date          TEXT PRIMARY KEY,
    status        TEXT NOT NULL CHECK (status IN ('auto', 'confirmed', 'skipped', 'libre')),
    log_entry_id  INTEGER UNIQUE REFERENCES log_entry(id) ON DELETE SET NULL,
    updated_at    INTEGER NOT NULL
  );
  `,
  `
  -- Body measurements (docs/body.md): blood pressure as a journal kind. Weighings keep kind 'weight'; their
  -- body composition values live in data_json. journal_proposal is rebuilt for its CHECK constraint.
  CREATE TABLE journal_proposal_new (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('note', 'meal', 'insulin', 'symptom', 'stress', 'weight', 'wellbeing', 'blood_pressure')),
    occurred_utc  INTEGER NOT NULL,
    time_zone     TEXT NOT NULL,
    text          TEXT NOT NULL,
    data_json     TEXT NOT NULL DEFAULT '{}',
    proposed_by   TEXT NOT NULL,
    proposed_at   INTEGER NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    decided_at    INTEGER,
    decided_by    TEXT
  );
  INSERT INTO journal_proposal_new SELECT * FROM journal_proposal;
  DROP TABLE journal_proposal;
  ALTER TABLE journal_proposal_new RENAME TO journal_proposal;
  `,
  `
  -- Experimental predictions. Issued fields are append-only. Only a later
  -- observation can fill the three outcome columns.
  CREATE TABLE glucose_forecast (
    origin INTEGER NOT NULL,
    horizon INTEGER NOT NULL CHECK(horizon IN (15,30,60)),
    version TEXT NOT NULL,
    issued INTEGER NOT NULL,
    target INTEGER NOT NULL CHECK(target = origin+horizon*60000 AND issued>=origin AND issued<target),
    value REAL NOT NULL,
    raw REAL NOT NULL,
    estimate REAL NOT NULL,
    radius REAL NOT NULL CHECK(radius>=0),
    context INTEGER NOT NULL,
    sampled INTEGER NOT NULL CHECK(sampled IN (0,1)),
    training_end TEXT NOT NULL,
    actual REAL,
    measured INTEGER,
    scored INTEGER,
    PRIMARY KEY (origin,horizon),
    CHECK ((actual IS NULL AND measured IS NULL AND scored IS NULL) OR
      (actual IS NOT NULL AND measured IS NOT NULL AND scored IS NOT NULL
       AND measured>issued AND ABS(measured-target)<=60000 AND scored>=measured AND scored>=target))
  );
  CREATE INDEX forecast_pending ON glucose_forecast(target) WHERE actual IS NULL;
  CREATE INDEX forecast_sample ON glucose_forecast(horizon,origin) WHERE sampled=1;
  CREATE INDEX forecast_score ON glucose_forecast(scored);
  `,
  `
  -- Point samples outside workouts keep their original watch timestamps.
  -- Hourly aggregates and training streams have separate semantics.
  CREATE TABLE wellness_hr_sample (
    start_utc INTEGER PRIMARY KEY,
    hr_avg REAL NOT NULL CHECK(hr_avg BETWEEN 20 AND 250),
    hr_min REAL CHECK(hr_min BETWEEN 20 AND 250),
    hr_max REAL CHECK(hr_max BETWEEN 20 AND 260),
    import_job_id INTEGER NOT NULL REFERENCES import_job(id),
    updated_at INTEGER NOT NULL
  );
  `,
  `
  -- Paired estimates frozen at issue. NULL for previous forecasts and untested contexts.
  ALTER TABLE glucose_forecast ADD COLUMN factor_mask INTEGER;
  ALTER TABLE glucose_forecast ADD COLUMN factor_base REAL;
  ALTER TABLE glucose_forecast ADD COLUMN factor_trial REAL;
  `,
  `
  -- No coordinates or account identifiers. Pace is min/km, distance km.
  ALTER TABLE activity_stream RENAME TO old_activity_stream;
  CREATE TABLE activity_stream (
    activity_id INTEGER NOT NULL REFERENCES activity(id) ON DELETE CASCADE,
    stream TEXT NOT NULL CHECK(stream IN ('altitude','speed','cadence','power','temperature','pace','distance')),
    seq INTEGER NOT NULL, t_offset_s REAL NOT NULL, value REAL NOT NULL,
    PRIMARY KEY(activity_id,stream,seq)
  );
  INSERT INTO activity_stream SELECT * FROM old_activity_stream;
  DROP TABLE old_activity_stream;
  ALTER TABLE activity ADD COLUMN detail_version INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE watch_sample (
    start_utc INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('movement','recovery')),
    steps INTEGER, kcal REAL, balance REAL, state_code INTEGER,
    import_job_id INTEGER NOT NULL REFERENCES import_job(id), updated_at INTEGER NOT NULL,
    PRIMARY KEY(start_utc,kind)
  );
  CREATE TABLE coach_goal (
    id INTEGER PRIMARY KEY AUTOINCREMENT, start TEXT NOT NULL, until TEXT NOT NULL, review TEXT NOT NULL,
    title TEXT NOT NULL, metric TEXT NOT NULL, target REAL NOT NULL, sport TEXT, priority INTEGER NOT NULL,
    why TEXT, agreement TEXT NOT NULL, fallback TEXT, constraints_text TEXT,
    archived INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
  );
  CREATE TABLE coach_note (
    id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('day','workout','agreement','review')),
    goal_id INTEGER REFERENCES coach_goal(id) ON DELETE SET NULL,
    activity_id INTEGER REFERENCES activity(id) ON DELETE SET NULL,
    status TEXT, energy INTEGER, motivation INTEGER, fatigue INTEGER, stress INTEGER, soreness INTEGER, rpe INTEGER,
    intention TEXT, reflection TEXT, question TEXT, next_step TEXT, updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX coach_day ON coach_note(date,kind) WHERE kind IN ('day','review');
  CREATE UNIQUE INDEX coach_agreement ON coach_note(date,goal_id) WHERE kind='agreement';
  CREATE UNIQUE INDEX coach_workout ON coach_note(activity_id) WHERE kind='workout';
  CREATE INDEX coach_period ON coach_note(date);
  `,
  `
  CREATE TABLE coach_record (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, date TEXT NOT NULL,
    activity_id INTEGER REFERENCES activity(id) ON DELETE SET NULL,
    plan_id INTEGER REFERENCES coach_record(id) ON DELETE SET NULL,
    data_json TEXT NOT NULL, trial_json TEXT, updated_at INTEGER NOT NULL);
  CREATE INDEX athlete_dates ON coach_record(kind,date);
  CREATE UNIQUE INDEX athlete_check ON coach_record(date) WHERE kind='readiness';
  CREATE UNIQUE INDEX athlete_eval ON coach_record(activity_id) WHERE kind='feedback';
  CREATE UNIQUE INDEX athlete_followup ON coach_record(plan_id) WHERE kind='feedback';
  ALTER TABLE log_entry ADD COLUMN nutrition_purpose TEXT CHECK(nutrition_purpose IN ('regular','sport','prevention','correction'));
  `,
  `
  -- Explicit in-app opt-in for one ChatGPT token family, never inherited by a new login.
  ALTER TABLE oauth_token ADD COLUMN coach_access TEXT;
  `,
  `
  -- A monthly check stores only the owner's decision. It is not a new
  -- profile, workout or weekly check-in. One decision per local day.
  CREATE TABLE coach_profile_review (
    profile_id INTEGER NOT NULL REFERENCES coach_record(id) ON DELETE CASCADE,
    date TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('confirm','later')),
    updated_at INTEGER NOT NULL, PRIMARY KEY(profile_id,date)
  );
  `,
  `
  -- The authenticated owner has a dedicated database. Absence of the
  -- preferences row means never configured, even if the library is populated.
  -- Keep log:N stable after the most recent row is removed, including
  -- delayed requests and undo. No rebuild of the existing clinical table.
  CREATE TABLE log_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), last_id INTEGER NOT NULL);
  INSERT INTO log_identity SELECT 1,COALESCE(MAX(id),0) FROM log_entry;
  CREATE TRIGGER remember_log_identity AFTER INSERT ON log_entry BEGIN
    UPDATE log_identity SET last_id=MAX(last_id,NEW.id) WHERE singleton=1;
  END;
  CREATE TABLE insulin_preferences (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL
  );
  CREATE TABLE insulin_choice (
    type_id INTEGER PRIMARY KEY REFERENCES insulin_type(id) ON DELETE CASCADE
  );
  CREATE TABLE meal_agreement (
    id INTEGER NOT NULL, version INTEGER NOT NULL CHECK(version>0), label TEXT NOT NULL, context TEXT NOT NULL,
    type_id INTEGER NOT NULL REFERENCES insulin_type(id), product TEXT NOT NULL,
    minimum REAL NOT NULL CHECK(minimum>0), maximum REAL NOT NULL CHECK(maximum>=minimum AND maximum<=100),
    anchor TEXT NOT NULL CHECK(anchor IN ('food','main')), minutes_before INTEGER CHECK(minutes_before BETWEEN 0 AND 1440),
    effective_from TEXT NOT NULL, effective_until TEXT, source TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('active','paused','archived')), updated_at INTEGER NOT NULL,
    PRIMARY KEY(id, version)
  );
  CREATE VIEW current_meal_agreement AS SELECT a.* FROM meal_agreement a
    WHERE version=(SELECT MAX(version) FROM meal_agreement b WHERE b.id=a.id);
  CREATE TABLE meal_context (
    meal_id INTEGER PRIMARY KEY REFERENCES log_entry(id) ON DELETE CASCADE,
    context TEXT, main_utc INTEGER, no_bolus INTEGER NOT NULL DEFAULT 0 CHECK(no_bolus IN (0,1))
  );
  CREATE TABLE meal_injection (
    injection_id INTEGER PRIMARY KEY REFERENCES log_entry(id) ON DELETE CASCADE,
    meal_id INTEGER REFERENCES log_entry(id) ON DELETE SET NULL, context TEXT,
    anchor TEXT NOT NULL DEFAULT 'food' CHECK(anchor IN ('food','main')),
    agreement_id INTEGER, agreement_version INTEGER,
    FOREIGN KEY(agreement_id,agreement_version) REFERENCES meal_agreement(id,version),
    CHECK((agreement_id IS NULL)=(agreement_version IS NULL)), CHECK(injection_id<>meal_id)
  );
  CREATE INDEX injections_by_meal ON meal_injection(meal_id);
  CREATE TABLE meal_request (
    request_key TEXT PRIMARY KEY, digest TEXT NOT NULL, receipt TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  `,
  `
  -- The owner can share the health catalogue with one existing Claude login.
  -- Neither older grants nor new authorizations have this permission by default.
  ALTER TABLE oauth_token ADD COLUMN claude_health_read INTEGER NOT NULL DEFAULT 0
    CHECK(claude_health_read IN (0,1));
  `,
  `
  -- Append-only evidence. A later revision supersedes a previous one.
  CREATE TABLE insulin_use_history (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL, type_id INTEGER NOT NULL REFERENCES insulin_type(id) ON DELETE RESTRICT,
    declaration_id INTEGER NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
    state TEXT NOT NULL CHECK(state IN ('possession','confirmed','revoked')),
    source TEXT NOT NULL CHECK(source='user_reported'), possession_date TEXT,
    start_day TEXT, end_day TEXT, time_zone TEXT NOT NULL, start_utc INTEGER, end_utc INTEGER,
    confirmed_at INTEGER, created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL,
    private_note TEXT, request_key TEXT NOT NULL, request_digest TEXT NOT NULL,
    UNIQUE(owner,request_key), UNIQUE(owner,declaration_id,revision),
    CHECK((start_day IS NULL)=(start_utc IS NULL) AND (end_day IS NULL)=(end_utc IS NULL)),
    CHECK(state<>'confirmed' OR (confirmed_at IS NOT NULL AND end_utc IS NOT NULL AND end_utc<=confirmed_at)),
    CHECK(start_utc IS NULL OR (end_utc IS NOT NULL AND start_utc<end_utc))
  );
  CREATE INDEX insulin_use_product ON insulin_use_history(owner,type_id,declaration_id,revision);
  CREATE VIEW current_insulin_use AS SELECT h.* FROM insulin_use_history h WHERE NOT EXISTS (
    SELECT 1 FROM insulin_use_history newer WHERE newer.owner=h.owner
      AND newer.declaration_id=h.declaration_id AND newer.revision>h.revision
  );
  `,
  `
  -- Lab results, targets agreed with the care team, check-ups and questions for the next visit.
  -- A correction adds a row that replaces the previous one, so the original stays readable.
  CREATE TABLE care_record (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('lab','target','check','question')),
    item TEXT NOT NULL, date TEXT NOT NULL, value REAL, next_date TEXT, note TEXT,
    replaces INTEGER REFERENCES care_record(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL, closed_at INTEGER
  );
  CREATE INDEX care_period ON care_record(kind,date);

  -- A personal comparison of two ways to do the same thing. The order is drawn once at the start.
  CREATE TABLE trial (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('food','order','walk')),
    title TEXT NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL,
    per_variant INTEGER NOT NULL CHECK(per_variant BETWEEN 5 AND 10),
    sequence TEXT NOT NULL, start TEXT NOT NULL, created_at INTEGER NOT NULL,
    closed_at INTEGER, decision TEXT CHECK(decision IN ('a','b','none')), decision_note TEXT,
    result_json TEXT
  );
  CREATE TABLE trial_run (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trial_id INTEGER NOT NULL REFERENCES trial(id) ON DELETE CASCADE,
    log_entry_id INTEGER NOT NULL UNIQUE REFERENCES log_entry(id) ON DELETE CASCADE,
    planned TEXT NOT NULL CHECK(planned IN ('a','b')), variant TEXT NOT NULL CHECK(variant IN ('a','b')),
    excluded TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX trial_runs ON trial_run(trial_id);
  `,
  `
  -- How often each screen was opened per local day. Fixed screen names only, kept for 180 days (src/usage.ts).
  CREATE TABLE screen_use (
    day TEXT NOT NULL, screen TEXT NOT NULL, opens INTEGER NOT NULL CHECK(opens>0), PRIMARY KEY(day,screen)
  );
  `,
  `
  -- Things to look forward to: what to bring beforehand, how it was and what to remember afterwards (src/life.ts).
  CREATE TABLE life_plan (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('dinner','party','active','trip','busy','other')),
    title TEXT NOT NULL, start_utc INTEGER NOT NULL, end_utc INTEGER NOT NULL CHECK(end_utc>start_utc),
    all_day INTEGER NOT NULL CHECK(all_day IN (0,1)), items_json TEXT NOT NULL,
    joy INTEGER CHECK(joy BETWEEN 1 AND 5), worked TEXT, next_time TEXT, reviewed_at INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX life_plan_time ON life_plan(start_utc);

  -- Stock at home. The amount left is estimated from the last count and how long one piece lasts.
  CREATE TABLE supply (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, count REAL NOT NULL CHECK(count>=0), counted_on TEXT NOT NULL,
    lasts_days REAL NOT NULL CHECK(lasts_days>0), order_days INTEGER NOT NULL CHECK(order_days>=0),
    updated_at INTEGER NOT NULL
  );
  `,
  `
  -- Strength training: programme with its earlier versions, proposals of the coach, and what was lifted (src/strength.ts).
  CREATE TABLE strength_program (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)), version INTEGER NOT NULL CHECK(version>0),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX strength_program_active ON strength_program(active) WHERE active=1;
  CREATE TABLE strength_program_version (
    program_id INTEGER NOT NULL REFERENCES strength_program(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, days_json TEXT NOT NULL, author TEXT NOT NULL CHECK(author IN ('own','coach')),
    reason TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(program_id,version)
  );
  CREATE TABLE strength_proposal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    program_id INTEGER REFERENCES strength_program(id) ON DELETE CASCADE,
    name TEXT NOT NULL, days_json TEXT NOT NULL, reason TEXT NOT NULL, proposed_by TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','rejected')), created_at INTEGER NOT NULL, decided_at INTEGER
  );
  -- Own exercises (custom_json), and an own note, video link and weight step with any exercise.
  CREATE TABLE strength_exercise (
    key TEXT PRIMARY KEY, custom_json TEXT, note TEXT, video TEXT, step REAL, updated_at INTEGER NOT NULL
  );
  -- client_key is made on the phone, so sending the same session again after a lost connection changes nothing.
  CREATE TABLE strength_session (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_key TEXT NOT NULL UNIQUE,
    program_id INTEGER REFERENCES strength_program(id) ON DELETE SET NULL, day_index INTEGER, name TEXT NOT NULL,
    start_utc INTEGER NOT NULL, end_utc INTEGER CHECK(end_utc IS NULL OR end_utc>=start_utc),
    activity_id INTEGER REFERENCES activity(id) ON DELETE SET NULL,
    link TEXT NOT NULL DEFAULT 'auto' CHECK(link IN ('auto','manual','none')),
    effort INTEGER CHECK(effort BETWEEN 1 AND 10), note TEXT, plan_json TEXT NOT NULL,
    pain_json TEXT NOT NULL DEFAULT '[]', -- exercises the owner marked as painful
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX strength_session_time ON strength_session(start_utc);
  CREATE TABLE strength_set (
    session_id INTEGER NOT NULL REFERENCES strength_session(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
    exercise TEXT NOT NULL, warmup INTEGER NOT NULL CHECK(warmup IN (0,1)),
    kg REAL, reps INTEGER, seconds INTEGER, rir INTEGER, done_utc INTEGER,
    PRIMARY KEY(session_id,seq)
  );
  CREATE INDEX strength_set_exercise ON strength_set(exercise);
  `,
  // Separate sessions next to the programme, such as core at home, which never become the active programme. And thumbs.
  `ALTER TABLE strength_program ADD COLUMN kind TEXT NOT NULL DEFAULT 'program' CHECK (kind IN ('program','short'));
  ALTER TABLE strength_proposal ADD COLUMN kind TEXT NOT NULL DEFAULT 'program' CHECK (kind IN ('program','short'));
  -- Thumbs up (1) or down (-1): {"all":1,"by":{"exercise key":-1}}.
  ALTER TABLE strength_session ADD COLUMN thumbs_json TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE strength_session ADD COLUMN place TEXT CHECK (place IN ('gym','home')); -- NULL: not known
`,
  `
  -- Meals, recipes and products an assistant proposes (src/food-proposal.ts). Nothing changes until the owner accepts.
  -- target_version is the updated_at of the row to change: a later edit in the app makes the proposal stale.
  CREATE TABLE food_proposal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK(kind IN ('meal','recipe','product')),
    target_id INTEGER, target_version INTEGER,
    occurred_utc INTEGER,                  -- meal only: when it was eaten
    payload_json TEXT NOT NULL, reason TEXT, proposed_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),
    created_at INTEGER NOT NULL, decided_at INTEGER,
    before_json TEXT, result_id INTEGER,   -- the row before an accepted change, and the row that was written
    CHECK((target_id IS NULL)=(target_version IS NULL))
  );
  CREATE INDEX food_proposal_status ON food_proposal(status);
  `,
  `
  -- How a logged meal went down, and recipes that count as one meal in the ranking (src/meal-rating.ts).
  CREATE TABLE meal_rating (
    log_entry_id INTEGER PRIMARY KEY REFERENCES log_entry(id) ON DELETE CASCADE,
    score TEXT NOT NULL CHECK(score IN ('good','ok','bad')), complaints_json TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE meal_group (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE meal_group_member (
    meal_id INTEGER PRIMARY KEY REFERENCES meal(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL REFERENCES meal_group(id) ON DELETE CASCADE
  );
  -- Pairs the owner does not want to count together; not suggested again.
  CREATE TABLE meal_group_skip (
    meal_a INTEGER NOT NULL REFERENCES meal(id) ON DELETE CASCADE, meal_b INTEGER NOT NULL REFERENCES meal(id) ON DELETE CASCADE,
    PRIMARY KEY(meal_a, meal_b), CHECK(meal_a < meal_b)
  );
  `,
  researchSchema,
  `
  -- Nutrition data quality (docs/nutrition-quality.md). Additive only: existing rows keep their values.
  ALTER TABLE ingredient ADD COLUMN brand TEXT;
  ALTER TABLE ingredient ADD COLUMN barcode TEXT;
  -- A duplicate that counts as another product. Its name stays as an alias; it no longer shows in lists.
  ALTER TABLE ingredient ADD COLUMN merged_into INTEGER REFERENCES ingredient(id);
  CREATE INDEX ingredient_merged ON ingredient(merged_into) WHERE merged_into IS NOT NULL;
  -- One row per known own value, per 100 g, with its source. No row means unknown, never zero.
  CREATE TABLE ingredient_nutrient (
    ingredient_id INTEGER NOT NULL REFERENCES ingredient(id) ON DELETE CASCADE,
    nutrient TEXT NOT NULL CHECK(nutrient IN ('kcal','carbs','sugars','protein','fat','saturatedFat','fibre','salt')),
    value REAL NOT NULL CHECK(value >= 0),
    source TEXT NOT NULL CHECK(source IN ('manufacturer','package','user','estimate','unknown')),
    reference TEXT, version TEXT, verified_at INTEGER,
    printed REAL NOT NULL, basis TEXT NOT NULL CHECK(basis IN ('100g','100ml','serving')), basis_g REAL NOT NULL CHECK(basis_g > 0),
    PRIMARY KEY(ingredient_id, nutrient)
  );
  ALTER TABLE recipe_details ADD COLUMN yield_ml REAL CHECK(yield_ml BETWEEN 1 AND 200000);
  -- The food part of a logged meal before each change. Revision 1 is what was first logged. Holds no insulin.
  CREATE TABLE meal_revision (
    log_entry_id INTEGER NOT NULL REFERENCES log_entry(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(revision > 0),
    before_json TEXT NOT NULL, changed_at INTEGER NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('app','proposal','undo')), author TEXT NOT NULL, reason TEXT,
    PRIMARY KEY(log_entry_id, revision)
  );
  CREATE TABLE nutrition_batch (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, author TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  ALTER TABLE food_proposal ADD COLUMN batch_id INTEGER REFERENCES nutrition_batch(id);
  ALTER TABLE food_proposal ADD COLUMN confidence TEXT CHECK(confidence IN ('high','medium','low'));
  ALTER TABLE food_proposal ADD COLUMN finding_key TEXT;
  ALTER TABLE food_proposal ADD COLUMN error TEXT;               -- why accepting did not work the last time
  ALTER TABLE food_proposal ADD COLUMN result_version INTEGER;   -- updated_at after accepting; undo only while it is still that
  ALTER TABLE food_proposal ADD COLUMN preview_json TEXT;        -- what the owner saw and accepted, old and new values
  ALTER TABLE food_proposal ADD COLUMN undone_at INTEGER;
  CREATE INDEX food_proposal_batch ON food_proposal(batch_id) WHERE batch_id IS NOT NULL;
  -- Findings themselves are always worked out again. This only remembers when one was first seen, or set aside.
  CREATE TABLE nutrition_finding (key TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, dismissed_at INTEGER);
  CREATE TABLE nutrition_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('manual','schedule')),
    scope TEXT NOT NULL CHECK(scope IN ('full','changed')), checked INTEGER NOT NULL, findings INTEGER NOT NULL, new_findings INTEGER NOT NULL,
    batch_id INTEGER REFERENCES nutrition_batch(id), seen_at INTEGER
  );
  `,
  sourceAuditSchema,
  wearableSchema,
  manualSleepSchema,
];

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  registerSleepFunctions(db);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const row = db.prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migration").get() as { v: number };
  if (row.v >= MIGRATIONS.length) return;
  // Table rebuilds need foreign keys off; the pragma only works outside a transaction.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    runMigrations(db, row.v);
    const broken = db.prepare("PRAGMA foreign_key_check").all();
    if (broken.length > 0) throw new Error(`foreign key check failed after migration (${broken.length} rows)`);
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

function runMigrations(db: Db, from: number): void {
  for (let v = from; v < MIGRATIONS.length; v++) {
    const sql = MIGRATIONS[v];
    if (!sql) continue;
    db.exec("BEGIN");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migration (version, applied_at) VALUES (?, ?)").run(v + 1, Date.now());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
