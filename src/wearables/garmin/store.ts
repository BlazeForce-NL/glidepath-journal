import { createHash } from "node:crypto";
import { addDays, localStartUtc, toLocal } from "../../analytics/time.ts";
import { inTransaction, type Db } from "../../db.ts";
import { deletedPeriods } from "../../tombstone.ts";
import { resolveWatches } from "../resolve.ts";
import type { FitActivity } from "./fit.ts";
import { GARMIN_MAPPING, type Batch, type GarminTraining } from "./map.ts";

/**
 * Writes mapped Garmin data next to that of other brands. The same data twice changes nothing; a correction in
 * Garmin replaces the old value, and something that is missing from an answer is never removed. Imports have no
 * file of their own: the records below hold what was received, without places, names or device numbers.
 */
const P = "garmin", HOUR = 3_600_000;
export interface Stored { added: number; updated: number; unchanged: number; skipped: number; rejected: number; newestUtc: number | null }
export interface StoreContext { db: Db; tz: string; now: number }

/** Counts what a write did, by looking at the row before it. */
function upsert(db: Db, table: string, keys: string[], cols: string[]) {
  const all = [...keys, ...cols];
  const read = db.prepare(`SELECT ${cols.join(", ")} FROM ${table} WHERE provider='${P}' AND ${keys.map((k) => k + "=?").join(" AND ")}`);
  const write = db.prepare(`INSERT INTO ${table} (${all.join(", ")}, provider, import_job_id, updated_at) VALUES (${all.map(() => "?").join(", ")}, '${P}', ?, ?)
    ON CONFLICT (${[...keys, "provider"].join(", ")}) DO UPDATE SET ${cols.map((c) => `${c}=COALESCE(excluded.${c}, ${c})`).join(", ")}, import_job_id=excluded.import_job_id, updated_at=excluded.updated_at`);
  return (id: (string | number)[], values: (string | number | null)[], job: number, now: number): "added" | "updated" | "unchanged" => {
    const old = read.get(...id);
    if (old && cols.every((c, i) => values[i] === null || old[c] === values[i])) return "unchanged";
    write.run(...id, ...values, job, now);
    return old ? "updated" : "added";
  };
}

/** An import without any change leaves no trace, so hourly runs do not fill the import list. */
function withJob(ctx: StoreContext, dataset: string, endpoint: string, body: (job: number, count: Stored, report: Record<string, unknown>) => void): Stored {
  const { db, now } = ctx, count: Stored = { added: 0, updated: 0, unchanged: 0, skipped: 0, rejected: 0, newestUtc: null };
  return inTransaction(db, () => {
    const report: Record<string, unknown> = { dataset, endpoint, mapping: GARMIN_MAPPING };
    const job = Number(db.prepare(`INSERT INTO import_job (source_type, file_name, file_sha256, raw_path, importer_version, imported_at, status, raw_deleted_at)
      VALUES ('garmin_api', ?, '', '', ?, ?, 'ok', ?)`).run("Garmin-" + dataset, GARMIN_MAPPING, now, now).lastInsertRowid);
    body(job, count, report);
    // A corrected weighing that the owner had already changed still leaves a record of what was received.
    if (!count.added && !count.updated && !db.prepare("SELECT 1 FROM source_record WHERE import_job_id=?").get(job)) {
      db.prepare("DELETE FROM import_job WHERE id=?").run(job);
      return count;
    }
    const total = count.added + count.updated + count.unchanged + count.skipped + count.rejected;
    if (count.skipped) report.skippedDeleted = count.skipped;
    db.prepare("UPDATE import_job SET status=?, rows_total=?, rows_new=?, rows_duplicate=?, rows_rejected=?, report_json=? WHERE id=?")
      .run(count.rejected ? "partial" : "ok", total, count.added, total - count.added - count.rejected, count.rejected, JSON.stringify({ ...report, updated: count.updated }), job);
    return count;
  });
}

export function storeBatch(ctx: StoreContext, dataset: string, endpoint: string, b: Batch): Stored {
  const { db, tz, now } = ctx;
  return withJob(ctx, dataset, endpoint, (job, n) => {
    const gone = deletedPeriods(db), touched = { from: Infinity, to: -Infinity };
    n.rejected = b.rejected;
    const touch = (t: number) => { touched.from = Math.min(touched.from, t); touched.to = Math.max(touched.to, t); };
    // A measurement from the future is a wrong clock.
    const usable = (t: number) => {
      if (t > now + 10 * 60_000) { n.rejected++; return false; }
      if (gone.has(t)) { n.skipped++; return false; }
      n.newestUtc = Math.max(n.newestUtc ?? 0, t);
      return true;
    };
    const usableDate = (d: string) => {
      if (d > toLocal(now, tz).date) { n.rejected++; return false; }
      if (gone.hasDate(d)) { n.skipped++; return false; }
      return true;
    };
    const record = records(db, job);

    for (const t of b.trainings) if (usable(t.startUtc)) { n[storeTraining(db, t, record, now, tz, touch)]++; }

    const sleep = db.prepare("SELECT id, end_utc e, wake_date w, is_nap nap, duration_s d, deep_s deep, light_s light, rem_s rem, hr_avg hr, spo2_max_pct ox, quality_score q, awake_s awake FROM sleep_session_all WHERE provider='garmin' AND start_utc=?");
    const putSleep = db.prepare(`INSERT INTO sleep_session_all (source_record_id, start_utc, end_utc, utc_offset_minutes, wake_date, is_nap, duration_s, deep_s, light_s, rem_s, awake_s, hr_avg, spo2_max_pct, quality_score, provider, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'garmin',?) ON CONFLICT(start_utc, provider) DO UPDATE SET source_record_id=excluded.source_record_id, end_utc=excluded.end_utc, utc_offset_minutes=excluded.utc_offset_minutes, wake_date=excluded.wake_date,
        is_nap=excluded.is_nap, duration_s=excluded.duration_s, deep_s=excluded.deep_s, light_s=excluded.light_s, rem_s=excluded.rem_s, awake_s=excluded.awake_s, hr_avg=excluded.hr_avg, spo2_max_pct=excluded.spo2_max_pct,
        quality_score=excluded.quality_score, updated_at=excluded.updated_at`);
    const nights = new Set<string>();
    for (const s of b.sleeps) {
      // A night that ends in a removed period belongs to it as well.
      if (gone.has(s.startUtc) || gone.hasDate(s.wakeDate)) { n.skipped++; continue; }
      if (!usable(s.endUtc)) continue;
      const old = sleep.get(s.startUtc), now2 = [s.endUtc, s.wakeDate, s.nap ? 1 : 0, s.durationS, s.deepS, s.lightS, s.remS, s.hrAvg, s.spo2Max, s.score, s.awakeS];
      if (old && ["e", "w", "nap", "d", "deep", "light", "rem", "hr", "ox", "q", "awake"].every((k, i) => old[k] === now2[i])) { n.unchanged++; continue; }
      if (!old && !s.nap) {
        // Garmin moved the start of this night: one night per date and overlap, the newest version counts.
        db.prepare("DELETE FROM sleep_session_all WHERE provider='garmin' AND is_nap=0 AND wake_date=? AND start_utc<? AND end_utc>?").run(s.wakeDate, s.endUtc, s.startUtc);
      }
      putSleep.run(record(`sleep:${s.startUtc}`, "sleep", s), s.startUtc, s.endUtc, s.offsetMin, s.wakeDate, s.nap ? 1 : 0, s.durationS, s.deepS, s.lightS, s.remS, s.awakeS, s.hrAvg, s.spo2Max, s.score, now);
      n[old ? "updated" : "added"]++;
      nights.add(s.wakeDate);
      touch(s.startUtc); touch(s.endUtc);
    }

    const putDay = upsert(db, "daily_wellness_all", ["date"], ["steps", "energy_kcal", "hr_min", "hr_max", "spo2_pct", "hrv_ms"]);
    for (const d of b.days) if (usableDate(d.date)) {
      const r = putDay([d.date], [d.steps ?? null, d.energyKcal ?? null, d.hrMin ?? null, d.hrMax ?? null, d.spo2 ?? null, d.hrv ?? null], job, now);
      n[r]++;
      if (d.hrv !== undefined) nights.add(d.date);
      if (r !== "unchanged") touch(localStartUtc(d.date, tz));
    }

    const putHeart = upsert(db, "wellness_hr_sample_all", ["start_utc"], ["hr_avg"]), hours = new Set<number>();
    for (const h of b.heart) if (usable(h.t)) {
      const r = putHeart([h.t], [h.bpm], job, now);
      n[r]++;
      if (r !== "unchanged") { hours.add(Math.floor(h.t / HOUR) * HOUR); touch(h.t); }
    }
    for (const h of hours) putHour(db, tz, h, job, now);
    for (const date of new Set([...hours].map((h) => toLocal(h, tz).date))) {
      const [a, z] = [localStartUtc(date, tz), localStartUtc(addDays(date, 1), tz)];
      const avg = db.prepare("SELECT AVG(hr_avg) v FROM wellness_hr_sample_all WHERE provider='garmin' AND start_utc>=? AND start_utc<?").get(a, z)!.v as number;
      db.prepare(`INSERT INTO daily_wellness_all(date, hr_avg, provider, import_job_id, updated_at) VALUES (?,?,'garmin',?,?)
        ON CONFLICT(date, provider) DO UPDATE SET hr_avg=excluded.hr_avg, updated_at=excluded.updated_at`).run(date, Math.round(avg * 10) / 10, job, now);
      nights.add(date); nights.add(addDays(date, 1));
    }

    const oldMetric = db.prepare("SELECT value v, text t FROM wearable_metric WHERE provider='garmin' AND metric=? AND date=?");
    const putMetric = db.prepare(`INSERT INTO wearable_metric(provider, date, metric, value, text, import_job_id, updated_at) VALUES ('garmin',?,?,?,?,?,?)
      ON CONFLICT(metric, date, provider) DO UPDATE SET value=excluded.value, text=excluded.text, import_job_id=excluded.import_job_id, updated_at=excluded.updated_at`);
    const lastText = db.prepare("SELECT text t FROM wearable_metric WHERE provider='garmin' AND metric=? AND date<=? ORDER BY date DESC LIMIT 1");
    for (const x of b.metrics) if (usableDate(x.date)) {
      // Zones are only kept again when they changed: the date is when that version started.
      if (x.metric === "hr_zones" && lastText.get(x.metric, x.date)?.t === x.text) { n.unchanged++; continue; }
      const old = oldMetric.get(x.metric, x.date);
      if (old && old.v === x.value && old.t === x.text) { n.unchanged++; continue; }
      putMetric.run(x.date, x.metric, x.value, x.text, job, now);
      n[old ? "updated" : "added"]++;
    }

    const putSample = upsert(db, "wearable_sample", ["metric", "t_utc"], ["value"]);
    for (const s of b.samples) if (usable(s.t)) n[putSample([s.metric, s.t], [s.value], job, now)]++;

    for (const w of b.weights) if (usable(w.utc)) n[storeWeight(db, w, record, tz, now)]++;

    for (const d of nights) completeNight(db, d, now);
    if (touched.from <= touched.to) resolveWatches(db, tz, { fromUtc: touched.from, toUtc: touched.to + 1 });
  });
}

type Record_ = (key: string, kind: string, payload: unknown) => number;
function records(db: Db, job: number): Record_ {
  const add = db.prepare("INSERT OR IGNORE INTO source_record (source_type, source_key, import_job_id, record_kind, source_line, payload_json) VALUES ('garmin_api', ?, ?, ?, NULL, ?)");
  const id = db.prepare("SELECT id FROM source_record WHERE source_type='garmin_api' AND source_key=?");
  return (key, kind, payload) => {
    const text = JSON.stringify(payload), full = `${key}:${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
    add.run(full, job, kind, text);
    return Number(id.get(full)!.id);
  };
}

/** Hour values follow from the two minute samples, so every screen that reads hours works the same for Garmin. */
function putHour(db: Db, tz: string, hour: number, job: number, now: number): void {
  const r = db.prepare("SELECT AVG(hr_avg) a, MIN(hr_avg) lo, MAX(hr_avg) hi FROM wellness_hr_sample_all WHERE provider='garmin' AND start_utc>=? AND start_utc<?").get(hour, hour + HOUR) as { a: number; lo: number; hi: number };
  const local = toLocal(hour, tz);
  db.prepare(`INSERT INTO wellness_hour_all(start_utc, local_date, local_hour, hr_avg, hr_min, hr_max, provider, import_job_id, updated_at) VALUES (?,?,?,?,?,?,'garmin',?,?)
    ON CONFLICT(start_utc, provider) DO UPDATE SET hr_avg=excluded.hr_avg, hr_min=excluded.hr_min, hr_max=excluded.hr_max, import_job_id=excluded.import_job_id, updated_at=excluded.updated_at`)
    .run(hour, local.date, Math.floor(local.minute / 60), Math.round(r.a * 10) / 10, r.lo, r.hi, job, now);
}

/** HRV and the lowest heart rate of a night come from other answers than the sleep itself, in any order. */
function completeNight(db: Db, date: string, now: number): void {
  for (const s of db.prepare("SELECT id, start_utc a, end_utc b, hrv_avg_ms hrv, hr_min lo, hr_avg avg FROM sleep_session_all WHERE provider='garmin' AND is_nap=0 AND wake_date=?").all(date) as { id: number; a: number; b: number; hrv: number | null; lo: number | null; avg: number | null }[]) {
    const hrv = (db.prepare("SELECT hrv_ms v FROM daily_wellness_all WHERE provider='garmin' AND date=?").get(date)?.v ?? s.hrv) as number | null;
    const hr = db.prepare("SELECT MIN(hr_avg) lo, AVG(hr_avg) a FROM wellness_hr_sample_all WHERE provider='garmin' AND start_utc>=? AND start_utc<?").get(s.a, s.b) as { lo: number | null; a: number | null };
    const lo = hr.lo ?? s.lo, avg = s.avg ?? (hr.a === null ? null : Math.round(hr.a * 10) / 10);
    if (hrv !== s.hrv || lo !== s.lo || avg !== s.avg) db.prepare("UPDATE sleep_session_all SET hrv_avg_ms=?, hr_min=?, hr_avg=?, updated_at=? WHERE id=?").run(hrv, lo, avg, now, s.id);
  }
}

const TRAINING_COLS = ["start_utc", "start_local", "utc_offset_minutes", "duration_s", "elapsed_s", "distance_m", "ascent_m", "descent_m", "energy_kcal", "steps", "avg_hr", "max_hr", "avg_speed_kmh", "max_speed_kmh",
  "avg_power_w", "avg_cadence", "pte", "vo2max", "sport", "title"] as const;

function storeTraining(db: Db, t: GarminTraining, record: Record_, now: number, tz: string, touch: (t: number) => void): "added" | "updated" | "unchanged" {
  const rid = record("activity:" + t.externalId, "workout", t);
  const old = db.prepare("SELECT id, start_utc s, api_source_record_id r, details_json d FROM activity_all WHERE provider='garmin' AND external_id=?").get(t.externalId) as { id: number; s: number; r: number | null; d: string } | undefined;
  if (old?.r === rid) return "unchanged";
  touch(t.startUtc);
  const values = [t.startUtc, t.startLocal, t.offsetMin, t.durationS, t.elapsedS, t.distanceM, t.ascentM, t.descentM, t.energyKcal, t.steps, t.avgHr, t.maxHr, t.avgSpeedKmh, t.maxSpeedKmh, t.avgPowerW, t.avgCadence, t.trainingEffect, t.vo2max, t.sport, t.title];
  if (!old) {
    db.prepare(`INSERT INTO activity_all (source_record_id, api_source_record_id, provider, external_id, ${TRAINING_COLS.join(", ")}, details_json, updated_at) VALUES (?,?,'garmin',?,${TRAINING_COLS.map(() => "?").join(",")},?,?)`)
      .run(rid, rid, t.externalId, ...values, JSON.stringify(t.details), now);
    return "added";
  }
  touch(old.s);
  // Laps came from the file and are not in a later summary. A training moved to another day cannot keep a link of that day.
  const laps = (JSON.parse(old.d) as { laps?: unknown }).laps;
  if (toLocal(old.s, tz).date !== toLocal(t.startUtc, tz).date) db.prepare("DELETE FROM workout_link WHERE activity_id=?").run(old.id);
  else db.prepare("UPDATE workout_link SET start_utc=? WHERE activity_id=?").run(t.startUtc, old.id);
  db.prepare(`UPDATE activity_all SET api_source_record_id=?, ${TRAINING_COLS.map((c) => c + "=?").join(", ")}, details_json=?, updated_at=? WHERE id=?`)
    .run(rid, ...values, JSON.stringify(laps ? { ...t.details, laps } : t.details), now, old.id);
  // Moved in time: read the file again, its measurements are placed around the start.
  if (old.s !== t.startUtc) db.prepare("UPDATE activity_file SET reader=0 WHERE activity_id=?").run(old.id);
  return "updated";
}

/** A weighing becomes a body measurement like any other. What the owner changed, removed or already logged stays as it is. */
function storeWeight(db: Db, w: Batch["weights"][number], record: Record_, tz: string, now: number): "added" | "updated" | "unchanged" {
  const key = "weight:" + w.utc, before = db.prepare("SELECT COUNT(*) n FROM source_record WHERE source_type='garmin_api' AND source_key LIKE ?");
  const had = Number(before.get(key + ":%")!.n);
  record(key, "weight", w);
  if (Number(before.get(key + ":%")!.n) === had) return "unchanged";
  const data = JSON.stringify({ weightKg: w.weightKg, device: "Garmin", ...w.body });
  if (had) {
    const e = db.prepare(`SELECT id FROM journal_entry e WHERE kind='weight' AND source='garmin' AND occurred_utc=? AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM journal_revision r WHERE r.entry_id=e.id)`).get(w.utc);
    if (!e) return "unchanged";
    db.prepare("UPDATE journal_entry SET data_json=?, updated_at=? WHERE id=?").run(data, now, Number(e.id));
    return "updated";
  }
  // The same weighing typed in or logged by an assistant: within 0.3 kg on the same day.
  const day = toLocal(w.utc, tz).date, same = db.prepare("SELECT 1 FROM journal_entry WHERE kind='weight' AND source<>'garmin' AND deleted_at IS NULL AND occurred_utc>=? AND occurred_utc<? AND ABS(json_extract(data_json,'$.weightKg')-?)<=0.3")
    .get(localStartUtc(day, tz), localStartUtc(addDays(day, 1), tz), w.weightKg);
  if (same) return "unchanged";
  db.prepare("INSERT INTO journal_entry (kind, occurred_utc, time_zone, text, data_json, source, created_at) VALUES ('weight', ?, ?, '', ?, 'garmin', ?)").run(w.utc, tz, data, now);
  return "added";
}

export interface FileResult { state: "stored" | "read" | "none" | "unreadable"; reader: number; fileName?: string; sha256?: string; bytes?: number; fit?: FitActivity }
/** Time series and laps of one training. The summary stays valid when the file cannot be read. */
export function storeFile(ctx: StoreContext, activityId: number, f: FileResult): Stored {
  const { db, tz, now } = ctx;
  return withJob(ctx, "files", "/download-service/files/activity/{id}", (_job, n, report) => {
    const a = db.prepare("SELECT start_utc s, details_json d FROM activity_all WHERE id=?").get(activityId) as { s: number; d: string } | undefined;
    if (!a) return;
    db.prepare(`INSERT INTO activity_file(activity_id, format, state, file_name, sha256, bytes, reader, fetched_at) VALUES (?,'fit',?,?,?,?,?,?)
      ON CONFLICT(activity_id) DO UPDATE SET state=excluded.state, file_name=COALESCE(excluded.file_name, file_name), sha256=excluded.sha256, bytes=excluded.bytes, reader=excluded.reader, fetched_at=excluded.fetched_at`)
      .run(activityId, f.state, f.fileName ?? null, f.sha256 ?? null, f.bytes ?? null, f.reader, now);
    if (!f.fit) { if (f.state === "unreadable") n.rejected++; return; }
    const { hr, streams, laps, hrMaxGapS } = f.fit;
    Object.assign(report, { activityId, sha256: f.sha256, reader: f.reader, hrSamples: hr.length, laps: laps.length });
    if (hr.length) {
      db.prepare("DELETE FROM hr_sample WHERE activity_id=?").run(activityId);
      const add = db.prepare("INSERT INTO hr_sample (activity_id, seq, t_utc, bpm, source_value, source_unit) VALUES (?, ?, ?, ?, ?, 'bpm')");
      hr.forEach((p, i) => add.run(activityId, i, p.t, p.v, p.v));
      db.prepare("UPDATE activity_all SET hr_source='garmin_fit', hr_samples=?, hr_duplicate_times=0, hr_max_gap_s=? WHERE id=?").run(hr.length, hrMaxGapS, activityId);
    }
    db.prepare("DELETE FROM activity_stream WHERE activity_id=?").run(activityId);
    const add = db.prepare("INSERT INTO activity_stream (activity_id, stream, seq, t_offset_s, value) VALUES (?, ?, ?, ?, ?)");
    for (const [name, pts] of Object.entries(streams)) pts.forEach((p, i) => add.run(activityId, name, i, (p.t - a.s) / 1000, p.v));
    if (laps.length) db.prepare("UPDATE activity_all SET details_json=json_set(details_json, '$.laps', json(?)) WHERE id=?").run(JSON.stringify(laps.map((l, i) => ({ lap: i + 1, start_offset_s: (l.startUtc - a.s) / 1000,
      duration_s: l.durationS, elapsed_s: l.elapsedS, distance_km: l.distanceM === null ? null : Math.round(l.distanceM) / 1000, avg_hr: l.avgHr, max_hr: l.maxHr, avg_speed: l.avgSpeedKmh, avg_power_w: l.avgPowerW, ascent: l.ascentM }))), activityId);
    n.added++;
    // Heart rate can make this the better recording of the two.
    resolveWatches(db, tz, { fromUtc: a.s, toUtc: a.s + 1 });
  });
}
