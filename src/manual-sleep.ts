import type { DatabaseSync } from "node:sqlite";
import { toLocal } from "./analytics/time.ts";

/**
 * Sleep the watch missed (docs/journal.md). A named period in the journal called "Slaap" or "Slapen" counts as sleep.
 *
 * Nothing is copied: the view `sleep_session` reads the journal next to the watch, so an edit, delete or restore
 * counts at once and `sleep_session_all` keeps only what a watch delivered. Where both have the same time the
 * watch wins. The rest carries the provider `manual` and never a heart rate, HRV, stage or score.
 */
export const MANUAL = "manual";
/** Whole names only, in lower case. "Slecht geslapen" or "Wakker" says something else. */
export const SLEEP_NAMES = ["slaap", "slapen", "geslapen", "sleep", "sleeping", "slept"] as const;
export const NAP_NAMES = ["dutje", "middagdutje", "powernap", "nap"] as const;
const NAMES: readonly string[] = [...SLEEP_NAMES, ...NAP_NAMES];
export const isSleepName = (name: string): boolean => NAMES.includes(name.trim().toLowerCase());

/** Used by the view below: every connection that reads `sleep_session` needs it. */
export function registerSleepFunctions(db: DatabaseSync): void {
  db.function("gp_local_date", { deterministic: true }, (t, tz) => toLocal(Number(t), String(tz)).date);
}

const list = (names: readonly string[]) => names.map((n) => `'${n}'`).join(",");
/** Same limit as for the blocks of one night (NIGHT_GAP_MS in src/wellness.ts). */
const NIGHT = 3 * 3_600_000;
const COLUMNS = `source_record_id, start_utc, end_utc, utc_offset_minutes, wake_date, is_nap, duration_s, deep_s, light_s, rem_s,
    hr_avg, hr_min, hrv_avg_ms, spo2_max_pct, quality_score, feeling, onset_latency_s, awake_s, updated_at, provider, active`;

/**
 * `id` of a manual row is minus the journal id; a period the watch interrupts gives several rows with that id.
 * A piece starts at the start of the period or where a block that was already counted ends, and stops where the
 * next one starts. Overlapping periods count once: the first one entered goes first. Pieces under a minute are
 * rounding. A period belongs to the date of waking up, also when it ends before midnight and the night goes on.
 */
export const manualSleepSchema = `
  DROP VIEW sleep_session;
  CREATE VIEW sleep_session AS
  WITH manual AS MATERIALIZED (
    SELECT id, occurred_utc a, json_extract(data_json,'$.intervalEndUtc') b, time_zone tz,
        lower(trim(text)) IN (${list(NAP_NAMES)}) nap, COALESCE(updated_at, created_at) changed
      FROM journal_entry WHERE kind='note' AND deleted_at IS NULL AND lower(trim(text)) IN (${list(NAMES)})
        AND json_extract(data_json,'$.intervalEndUtc') > occurred_utc
  ), taken AS MATERIALIZED (
    SELECT m.id, w.start_utc a, w.end_utc b FROM manual m JOIN sleep_session_all w ON w.active=1 AND w.start_utc<m.b AND w.end_utc>m.a
    UNION ALL SELECT m.id, o.a, o.b FROM manual m JOIN manual o ON o.id<m.id AND o.a<m.b AND o.b>m.a
  ), starts AS (
    SELECT id, a FROM manual UNION SELECT t.id, t.b FROM taken t JOIN manual m ON m.id=t.id WHERE t.b<m.b
  ), piece AS (
    SELECT s.id, s.a, MIN(m.b, COALESCE((SELECT MIN(t.a) FROM taken t WHERE t.id=s.id AND t.a>=s.a), m.b)) b
      FROM starts s JOIN manual m ON m.id=s.id
      WHERE NOT EXISTS (SELECT 1 FROM taken t WHERE t.id=s.id AND t.a<=s.a AND t.b>s.a)
  )
  SELECT id, ${COLUMNS} FROM sleep_session_all WHERE active=1
  UNION ALL
  SELECT -p.id, NULL, p.a, p.b, NULL,
      COALESCE(
        CASE WHEN m.nap=0 THEN (SELECT w.wake_date FROM sleep_session_all w WHERE w.active=1 AND w.is_nap=0 AND w.end_utc>m.b AND w.start_utc<m.b+${NIGHT} ORDER BY w.start_utc LIMIT 1) END,
        CASE WHEN m.nap=0 THEN (SELECT gp_local_date(n.b, n.tz) FROM manual n WHERE n.nap=0 AND n.b>m.b AND n.a<m.b+${NIGHT} ORDER BY n.a LIMIT 1) END,
        gp_local_date(m.b, m.tz)),
      m.nap, (p.b-p.a)/1000.0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, m.changed, '${MANUAL}', 1
    FROM piece p JOIN manual m ON m.id=p.id WHERE p.b-p.a>=60000;`;
