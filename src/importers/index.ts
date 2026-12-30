import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { deletedPeriods } from "../tombstone.ts";
import { inTransaction, type Db } from "../db.ts";
import { LIBREVIEW_IMPORTER_VERSION, looksLikeLibreView, parseLibreView } from "./libreview.ts";
import { SUUNTO_IMPORTER_VERSION, looksLikeSuunto, parseSuunto } from "./suunto.ts";
import { resolveWatches } from "../wearables/resolve.ts";
import { importSuuntoData, looksLikeSuuntoBundle, SuuntoInputError } from "./suunto-api.ts";

export const MAX_IMPORT_BYTES = 100 * 1024 * 1024;

export interface ImportOptions {
  rawDir: string;
  timeZone: string;
}

export interface ImportSummary {
  jobId: number;
  sourceType: "libreview_csv" | "suunto_json" | "suunto_api";
  fileName: string;
  status: "ok" | "partial" | "failed";
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  rowsRejected: number;
  report: Record<string, unknown>;
}

/**
 * Imports one export file. The original file is copied unchanged to
 * rawDir/<sha256><ext> (mode 600) before parsing, so every normalized record
 * can be traced back to the exact bytes it came from. Re-importing the same or
 * an overlapping export adds no duplicate records.
 */
export function importFile(db: Db, filePath: string, opts: ImportOptions): ImportSummary {
  const bytes = readFileSync(filePath);
  if (bytes.length > MAX_IMPORT_BYTES) throw new Error(`File larger than ${MAX_IMPORT_BYTES} bytes`);
  const text = bytes.toString("utf8");
  if (text.includes("\u0000")) throw new Error("File contains NUL bytes; not a text export");

  // Suunto connector data saved as a bundle file (docs/suunto.md); kept as its sanitised JSON.
  if (looksLikeSuuntoBundle(text)) {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new Error("Suunto bundle is not valid JSON");
    }
    try {
      return importSuuntoData(db, doc, { rawDir: opts.rawDir, timeZone: opts.timeZone, fileName: basename(filePath) });
    } catch (e) {
      if (e instanceof SuuntoInputError) throw new Error(`Suunto bundle: ${e.message}`);
      throw e;
    }
  }

  const sourceType = looksLikeSuunto(text) ? "suunto_json" : looksLikeLibreView(text) ? "libreview_csv" : null;
  if (!sourceType) throw new Error("Unrecognised file: expected a LibreView CSV, a Suunto workout JSON or a Glidepath Suunto bundle");

  const sha = createHash("sha256").update(bytes).digest("hex");
  mkdirSync(opts.rawDir, { recursive: true, mode: 0o700 });
  const rawPath = join(opts.rawDir, `${sha}${extname(filePath).toLowerCase() || ".dat"}`);
  if (!existsSync(rawPath)) {
    copyFileSync(filePath, rawPath);
    chmodSync(rawPath, 0o600);
  }

  // Parse before touching the database, so format errors leave no job behind.
  const parsed = sourceType === "libreview_csv" ? { libre: parseLibreView(text, opts.timeZone) } : { suunto: parseSuunto(text) };

  return inTransaction(db, () => {
    const job = db
      .prepare(
        `INSERT INTO import_job (source_type, file_name, file_sha256, raw_path, importer_version, imported_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'ok')`,
      )
      .run(
        sourceType,
        basename(filePath),
        sha,
        rawPath,
        sourceType === "libreview_csv" ? LIBREVIEW_IMPORTER_VERSION : SUUNTO_IMPORTER_VERSION,
        Date.now(),
      );
    const jobId = Number(job.lastInsertRowid);

    const insertRecord = db.prepare(
      `INSERT OR IGNORE INTO source_record (source_type, source_key, import_job_id, record_kind, source_line, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const recordId = db.prepare("SELECT id FROM source_record WHERE source_type = ? AND source_key = ?");

    let total = 0;
    let fresh = 0;
    let duplicate = 0;
    let rejected = 0;
    let report: Record<string, unknown> = {};
    // Data in a period the user deleted for good stays out (counted as duplicate, reported separately).
    const gone = deletedPeriods(db);
    let skippedDeleted = 0;

    if (parsed.libre) {
      const p = parsed.libre;
      const insertGlucose = db.prepare(
        `INSERT INTO glucose_reading (source_record_id, series, measured_at_utc, local_timestamp, time_zone,
           offset_source, tz_resolution, value_mmol_l, source_value, source_unit, device_app)
         VALUES (?, ?, ?, ?, ?, 'assumed', ?, ?, ?, ?, ?)`,
      );
      const readingByKey = new Map(p.readings.map((r) => [r.sourceKey, r]));
      const newKeys = new Set<string>();
      for (const rec of p.records) {
        total++;
        if (gone.has(rec.utc)) {
          skippedDeleted++;
          duplicate++;
          continue;
        }
        const res = insertRecord.run(sourceType, rec.sourceKey, jobId, rec.recordKind, rec.line, JSON.stringify({ fields: rec.fields }));
        if (res.changes === 0) {
          duplicate++;
          continue;
        }
        fresh++;
        newKeys.add(rec.sourceKey);
        const r = readingByKey.get(rec.sourceKey);
        if (r) {
          insertGlucose.run(
            Number(res.lastInsertRowid), r.series, r.measuredAtUtc, r.localTimestamp, r.timeZone,
            r.tzResolution, r.valueMmolL, r.sourceValue, r.sourceUnit, r.deviceApp,
          );
        }
      }
      rejected = p.rejected.length;
      total += rejected;
      const newReadings = p.readings.filter((r) => newKeys.has(r.sourceKey));
      report = {
        skippedDeleted,
        locale: p.locale,
        units: p.units,
        timeZoneAssumed: opts.timeZone,
        newReadings: { historic: newReadings.filter((r) => r.series === "historic").length, scan: newReadings.filter((r) => r.series === "scan").length },
        dstAdjusted: newReadings.filter((r) => r.tzResolution !== "exact").length,
        rejected: p.rejected.slice(0, 50),
        warnings: p.warnings.slice(0, 50),
        rejectedTruncated: p.rejected.length > 50,
        warningsTruncated: p.warnings.length > 50,
      };
    } else if (parsed.suunto) {
      const a = parsed.suunto;
      total = 1;
      const res = gone.has(a.startUtc)
        ? { changes: 0, lastInsertRowid: 0 }
        : insertRecord.run(sourceType, a.sourceKey, jobId, "workout", null, JSON.stringify({ header: a.sanitizedHeader }));
      if (res.changes === 0) {
        duplicate = 1;
        const existing = recordId.get(sourceType, a.sourceKey) as { id: number } | undefined;
        report = existing
          ? { activity: "already imported", sourceRecordId: existing.id }
          : { activity: "in a deleted period, not imported", skippedDeleted: 1 };
      } else {
        fresh = 1;
        // Same workout already synced from the Suunto connector: keep that row and give it the 1-second HR.
        const synced = db
          .prepare("SELECT id FROM activity_all WHERE suunto_workout_key IS NOT NULL AND ABS(start_utc - ?) <= 120000 ORDER BY ABS(start_utc - ?) LIMIT 1")
          .get(a.startUtc, a.startUtc) as { id: number } | undefined;
        const act = synced ? { lastInsertRowid: synced.id } : db
          .prepare(
            `INSERT INTO activity_all (source_record_id, activity_type_code, start_utc, start_local, utc_offset_minutes,
               duration_s, distance_m, ascent_m, device_model, device_sw, hr_samples, hr_duplicate_times, hr_max_gap_s)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            Number(res.lastInsertRowid), a.activityTypeCode, a.startUtc, a.startLocal, a.utcOffsetMinutes,
            a.durationS, a.distanceM, a.ascentM, a.deviceModel, a.deviceSw, a.hr.length, a.hrDuplicateTimes, a.hrMaxGapS,
          );
        const activityId = Number(act.lastInsertRowid);
        if (synced && a.hr.length > 0) {
          db.prepare("DELETE FROM hr_sample WHERE activity_id = ?").run(activityId);
          db.prepare("UPDATE activity_all SET hr_samples = ?, hr_duplicate_times = ?, hr_max_gap_s = ? WHERE id = ?").run(a.hr.length, a.hrDuplicateTimes, a.hrMaxGapS, activityId);
        }
        if (a.hr.length > 0) db.prepare("UPDATE activity_all SET hr_source = 'suunto_json' WHERE id = ?").run(activityId);
        const insertHr = db.prepare(
          "INSERT INTO hr_sample (activity_id, seq, t_utc, bpm, source_value, source_unit) VALUES (?, ?, ?, ?, ?, 'Hz')",
        );
        a.hr.forEach((s, i) => insertHr.run(activityId, i, s.tUtc, s.bpm, s.sourceValue));
        resolveWatches(db, opts.timeZone, { fromUtc: a.startUtc, toUtc: a.startUtc + 1 });
        report = {
          activityId,
          mergedWithSuuntoWorkout: Boolean(synced),
          hrSamples: a.hr.length,
          hrDuplicateTimes: a.hrDuplicateTimes,
          hrMaxGapS: a.hrMaxGapS,
          hrRejected: a.hrRejected,
        };
      }
      // Implausible HR samples are reported in the job report, not as rejected rows.
    }

    const status = rejected > 0 ? "partial" : "ok";
    db.prepare(
      `UPDATE import_job SET status = ?, rows_total = ?, rows_new = ?, rows_duplicate = ?, rows_rejected = ?, report_json = ?
       WHERE id = ?`,
    ).run(status, total, fresh, duplicate, rejected, JSON.stringify(report), jobId);

    return { jobId, sourceType, fileName: basename(filePath), status, rowsTotal: total, rowsNew: fresh, rowsDuplicate: duplicate, rowsRejected: rejected, report };
  });
}
