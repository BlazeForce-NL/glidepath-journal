import type { Db } from "./db.ts";
import { sportLabel, workoutEndSql } from "./wellness.ts";
import type { Lang } from "./i18n.ts";
import { addDays, localStartUtc, toLocal } from "./analytics/time.ts";

export interface ActivityListItem {
  id: number;
  /** Watch brand of the recording that counts. */
  provider: string;
  activityTypeCode: number | null;
  startUtc: number;
  startLocal: string;
  utcOffsetMinutes: number;
  durationS: number;
  distanceM: number | null;
  hrSamples: number;
  glucoseReadingsInWindow: number;
  sport: string | null;
  sportLabel: string;
  energyKcal: number | null;
  avgHr: number | null;
}

export function listActivities(db: Db, lang: Lang = "nl"): ActivityListItem[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.provider, a.activity_type_code AS activityTypeCode, a.start_utc AS startUtc, a.start_local AS startLocal,
              a.utc_offset_minutes AS utcOffsetMinutes, a.duration_s AS durationS, a.distance_m AS distanceM,
              a.hr_samples AS hrSamples, a.sport, a.energy_kcal AS energyKcal, a.avg_hr AS avgHr,
              (SELECT COUNT(*) FROM glucose_reading g
                WHERE g.measured_at_utc BETWEEN a.start_utc - 3600000 AND ${workoutEndSql("a.")} + 3600000)
                AS glucoseReadingsInWindow
         FROM activity a ORDER BY a.start_utc DESC`,
    )
    .all() as unknown as Omit<ActivityListItem, "sportLabel">[];
  return rows.map((r) => ({ ...r, sportLabel: sportLabel(r.sport, r.activityTypeCode, lang) }));
}

export interface TimelineData {
  activity: ActivityListItem & { endUtc: number; elapsedS: number | null; hrDuplicateTimes: number; hrMaxGapS: number | null };
  window: { fromUtc: number; toUtc: number };
  glucose: {
    /** LibreView historic values, gaps filled with LibreLinkUp values (see mergeHistoric). */
    historic: [number, number][];
    lluPoints: number;
    scan: [number, number][];
    assumedTimeZones: string[];
    dstAdjusted: number;
  };
  /** HR as mean bpm per bucket: [bucketStartUtc, bpm]. */
  hr: [number, number][];
  hrBucketS: number;
}

const MAX_MARGIN_MIN = 24 * 60;
/** Readings closer than this to each other in the historic series describe the same 15-minute slot. */
const SAME_SLOT_MS = 5 * 60_000;
/** A LibreLinkUp value only fills a gap: dropped when a historic value lies within one slot (15 min). */
const LLU_FILL_MS = 15 * 60_000;
/** Values that differ more than this within one slot are a conflict. */
const CONFLICT_MMOL = 0.15;

export interface SlotConflict {
  t: number;
  values: number[];
}

/**
 * LibreView historic values and LibreLinkUp values come from the same sensor (review GP-009):
 * - historic rows within 5 minutes of each other (a re-import with another serial number, a sensor
 *   change) are one slot: equal values count once; different values are a conflict, kept in the
 *   database and reported, but not counted;
 * - summaries use LibreLinkUp only if no historic row exists within 15 minutes.
 *   Detail charts retain intervening minutes, preferring CSV in its exact minute.
 */
export function resolveReadings<T extends { series: string; t: number; v: number }>(rows: T[], live = false): { rows: T[]; conflicts: SlotConflict[] } {
  const hist = rows.filter((r) => r.series === "historic").sort((a, b) => a.t - b.t || a.v - b.v);
  const kept: T[] = [];
  const conflicts: SlotConflict[] = [];
  const histTimes: number[] = [];
  for (let i = 0; i < hist.length; ) {
    let j = i + 1;
    while (j < hist.length && hist[j]!.t - hist[j - 1]!.t < SAME_SLOT_MS) j++;
    const group = hist.slice(i, j);
    for (const g of group) histTimes.push(g.t);
    const vs = group.map((g) => g.v);
    if (Math.max(...vs) - Math.min(...vs) <= CONFLICT_MMOL) kept.push(group[0]!);
    else conflicts.push({ t: group[0]!.t, values: vs });
    i = j;
  }
  const near = (t: number): boolean => {
    let lo = 0;
    let hi = histTimes.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = histTimes[mid]!;
      if (Math.abs(v - t) < LLU_FILL_MS) return true;
      if (v < t) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  };
  // The graph can show minute data immediately after the final CSV point. For statistics,
  // keep one actual observation per quarter-hour so high-frequency days do not dominate.
  // A later CSV must not erase the intervening minutes in the detail view.
  // CSV timestamps have minute precision. Prefer that slot for a coincident poll.
  const covered = live ? new Set(histTimes.map(t => Math.floor(t / 60_000))) : null;
  const points = rows.filter(r => r.series === "llu" &&
    !(covered ? covered.has(Math.floor(r.t / 60_000)) : near(r.t)));
  const slots = new Map<number, T>();
  if (!live) for (const point of points) {
    const slot = Math.floor(point.t / LLU_FILL_MS);
    if ((slots.get(slot)?.t ?? -Infinity) < point.t) slots.set(slot, point);
  }
  const llu = live ? points : [...slots.values()];
  return { rows: [...kept, ...llu].sort((a, b) => a.t - b.t), conflicts };
}

/** Resolved readings only (see resolveReadings). */
export function mergeHistoric<T extends { series: string; t: number; v: number }>(rows: T[]): T[] {
  return resolveReadings(rows).rows;
}

export function getTimeline(db: Db, activityId: number, beforeMin: number, afterMin: number, lang: Lang = "nl"): TimelineData | null {
  const before = clamp(beforeMin, 0, MAX_MARGIN_MIN);
  const after = clamp(afterMin, 0, MAX_MARGIN_MIN);
  const row = db
    .prepare(
      `SELECT id, activity_type_code AS activityTypeCode, start_utc AS startUtc, start_local AS startLocal,
              utc_offset_minutes AS utcOffsetMinutes, duration_s AS durationS, elapsed_s AS elapsedS, ${workoutEndSql()} AS endUtc, distance_m AS distanceM,
              hr_samples AS hrSamples, hr_duplicate_times AS hrDuplicateTimes, hr_max_gap_s AS hrMaxGapS,
              sport, energy_kcal AS energyKcal, avg_hr AS avgHr
         FROM activity WHERE id = ?`,
    )
    .get(activityId) as (Omit<TimelineData["activity"], "glucoseReadingsInWindow" | "sportLabel">) | undefined;
  if (!row) return null;
  const sportName = sportLabel(row.sport, row.activityTypeCode, lang);

  const endUtc = row.endUtc;
  const fromUtc = row.startUtc - before * 60000;
  const toUtc = endUtc + after * 60000;

  const glucose = db
    .prepare(
      `SELECT series, measured_at_utc AS t, value_mmol_l AS v, time_zone AS tz, tz_resolution AS res
         FROM glucose_reading WHERE measured_at_utc BETWEEN ? AND ? ORDER BY measured_at_utc`,
    )
    .all(fromUtc, toUtc) as { series: string; t: number; v: number; tz: string; res: string }[];

  const merged = mergeHistoric(glucose);

  // Bucket HR to keep the payload small on a phone; mean of all samples in the
  // bucket, including samples that share a timestamp (documented display rule).
  const hrBucketS = 5;
  const hr = db
    .prepare(
      `SELECT (t_utc / ?) * ? AS b, AVG(bpm) AS bpm FROM hr_sample
        WHERE activity_id = ? GROUP BY b ORDER BY b`,
    )
    .all(hrBucketS * 1000, hrBucketS * 1000, activityId) as { b: number; bpm: number }[];

  return {
    activity: { ...row, sportLabel: sportName, endUtc, glucoseReadingsInWindow: glucose.length },
    window: { fromUtc, toUtc },
    glucose: {
      historic: merged.map((g) => [g.t, g.v]),
      lluPoints: merged.filter((g) => g.series === "llu").length,
      scan: glucose.filter((g) => g.series === "scan").map((g) => [g.t, g.v]),
      assumedTimeZones: [...new Set(glucose.filter((g) => g.series !== "llu").map((g) => g.tz))],
      dstAdjusted: glucose.filter((g) => g.res !== "exact").length,
    },
    hr: hr.map((h) => [h.b, Math.round(h.bpm * 10) / 10]),
    hrBucketS,
  };
}

export interface ImportRow {
  id: number;
  sourceType: string;
  fileName: string | null; // null for a day of automatic imports
  importedAt: number;
  status: string;
  /** How many automatic imports this row adds up; null for a single import. */
  runs: number | null;
  rowsTotal: number | null;
  rowsNew: number;
  rowsDuplicate: number | null;
  rowsRejected: number;
}

const AUTOMATIC = "(source_type IN ('librelinkup','garmin_api') OR (source_type = 'suunto_api' AND file_name = 'Suunto-hourly'))";

/**
 * Import history, newest first. The automatic connections import up to once a minute, so those are
 * one row per source and local day, for the last 7 days; of the other imports the last 20. Nothing is deleted.
 */
export function listImports(db: Db, tz: string, now = Date.now()): ImportRow[] {
  const single = db
    .prepare(
      `SELECT id, source_type AS sourceType, file_name AS fileName, imported_at AS importedAt, status, NULL AS runs,
              rows_total AS rowsTotal, rows_new AS rowsNew, rows_duplicate AS rowsDuplicate, rows_rejected AS rowsRejected
         FROM import_job WHERE NOT ${AUTOMATIC} ORDER BY id DESC LIMIT 20`,
    )
    .all() as unknown as ImportRow[];
  const since = localStartUtc(addDays(toLocal(now, tz).date, -6), tz);
  const days = new Map<string, ImportRow>();
  // Walks back from the newest row, so the size of the whole history does not matter.
  const automatic = db.prepare(
    `SELECT id, source_type AS sourceType, imported_at AS importedAt, status, rows_new AS rowsNew, rows_rejected AS rowsRejected
       FROM import_job WHERE id > COALESCE((SELECT id FROM import_job WHERE imported_at < ? ORDER BY id DESC LIMIT 1), 0)
        AND ${AUTOMATIC} ORDER BY id DESC`,
  ).iterate(since) as Iterable<Pick<ImportRow, "id" | "sourceType" | "importedAt" | "status" | "rowsNew" | "rowsRejected">>;
  for (const r of automatic) {
    const key = `${r.sourceType} ${toLocal(r.importedAt, tz).date}`;
    const day = days.get(key);
    if (!day) {
      days.set(key, { ...r, fileName: null, runs: 1, rowsTotal: null, rowsDuplicate: null });
      continue;
    }
    day.runs!++;
    day.rowsNew += r.rowsNew;
    // Overlapping polls reject the same row again, so the sum would count it many times.
    day.rowsRejected = Math.max(day.rowsRejected, r.rowsRejected);
    if (r.status !== "ok") day.status = "partial";
  }
  return [...single, ...days.values()].sort((a, b) => b.importedAt - a.importedAt || b.id - a.id);
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}
