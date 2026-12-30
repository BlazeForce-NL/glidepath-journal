import { addDays, localStartUtc, toLocal } from "./analytics/time.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";

const MINUTE = 60_000;
const HISTORY = 12 * 60 * MINUTE;
const GRACE = 30 * MINUTE;
export const GRAPH_GAP = 20 * MINUTE;
const REVIEW_DAYS = 14;
type Kind = "waiting" | "incomplete" | "expired";
type Gap = { from: number; to: number; kind: Kind; open: boolean };

/**
 * Check actual observation times. LibreView can restore history, but manual
 * finger sticks and scans are not substitutes for a continuous sensor series.
 * Keep the leading observation for outages spanning the lookback boundary.
 */
export function sensorReview(db: Db, tz: string, interval: number, now = Date.now()) {
  const cutoff = localStartUtc(addDays(toLocal(now, tz).date, -REVIEW_DAYS), tz);
  const first = db.prepare("SELECT imported_at AS t FROM import_job WHERE source_type='librelinkup' ORDER BY id LIMIT 1").get();
  const firstLive = first ? Number(first.t) : now;
  const start = Math.max(cutoff, firstLive - HISTORY);
  const before = db.prepare(`SELECT measured_at_utc AS t FROM glucose_reading
    WHERE series IN ('historic','llu') AND measured_at_utc < ? AND measured_at_utc >= ?
    ORDER BY measured_at_utc DESC LIMIT 1`).get(start, firstLive - HISTORY);
  const points = db.prepare(`SELECT measured_at_utc AS t, series FROM glucose_reading
    WHERE measured_at_utc >= ? AND measured_at_utc <= ? AND series IN ('historic','llu')
    ORDER BY measured_at_utc`).all(before?.t ?? start, now) as { t: number; series: string }[];
  const deleted = db.prepare(`SELECT from_utc AS a, to_utc AS b FROM deleted_period
    WHERE to_utc > ? AND from_utc < ? ORDER BY from_utc`).all(start, now) as { a: number; b: number }[];
  const lastAudit = db.prepare("SELECT updated_at FROM connector_state WHERE name='sensor_review'").get();
  const gaps: Gap[] = [];
  let coarse = 0;
  let coarseUntil: number | null = null;
  let previous: number | null = null;
  let firstReading: number | null = null;
  const record = (from: number, to: number, open: boolean) => {
    if (to - from <= GRAPH_GAP) return;
    // The oldest part can already be outside the history window when the server returns.
    const kind = now - from >= HISTORY ? "expired" : open || now - to < GRACE ? "waiting" : "incomplete";
    gaps.push({ from, to, kind, open });
  };
  function intervalBetween(from: number, to: number, open: boolean) {
    if (to - from <= 5 * MINUTE) return;
    // Never advise the user to recover deliberately erased days.
    for (const range of deleted) {
      if (range.a >= to || range.b <= from) continue;
      record(from, range.a, false);
      from = range.b;
    }
    if (to <= from) return;
    if (!open && interval === 1 && from >= Math.max(firstLive - MINUTE, now - 24 * 60 * MINUTE)
        && to - from > 5 * MINUTE && to - from <= GRAPH_GAP) {
      // A long outage restored in 15-minute steps is one period of reduced detail.
      if (coarseUntil !== from) coarse++;
      coarseUntil = to;
    }
    record(from, to, open);
  }
  for (const { t, series } of points) {
    if (firstReading === null && series !== "llu" && t < firstLive) continue;
    firstReading ??= Math.max(t, start);
    if (previous !== null) intervalBetween(Math.max(previous, start), t, false);
    previous = t;
  }
  if (previous !== null) intervalBetween(Math.max(previous, start), now, true);

  const waiting = gaps.filter(g => g.kind === "waiting").length;
  const expired = gaps.filter(g => g.kind === "expired").length;
  return {
    since: firstReading, lastDailyAt: lastAudit ? Number(lastAudit.updated_at) : null,
    waiting, expired, incomplete: gaps.length - waiting - expired, coarse,
    // Limit the response, not the detection. Surface actionable periods first.
    periods: gaps.reverse().sort((a, b) => Number(a.kind === "waiting") - Number(b.kind === "waiting")).slice(0, 20),
  };
}

type ReviewConfig = Pick<Config, "timeZone" | "llu">;

/** Run even with all browsers closed. Catch up on restart, including local days around DST. */
export function runDailyReview(db: Db, cfg: ReviewConfig, now = Date.now()) {
  if (!cfg.llu) return false;
  const date = toLocal(now, cfg.timeZone).date;
  const row = db.prepare("SELECT updated_at FROM connector_state WHERE name='sensor_review'").get();
  if (row && toLocal(Number(row.updated_at), cfg.timeZone).date === date) return false;
  const review = sensorReview(db, cfg.timeZone, cfg.llu.intervalMin, now);
  if (review.since === null) return false;
  // Only keep the audit receipt. The UI recalculates issues so a late import clears a warning immediately.
  const receipt = { date, pending: review.waiting, incomplete: review.incomplete, expired: review.expired };
  db.prepare(`INSERT INTO connector_state(name,state_json,updated_at) VALUES ('sensor_review',?,?)
    ON CONFLICT(name) DO UPDATE SET state_json=excluded.state_json, updated_at=excluded.updated_at`)
    .run(JSON.stringify(receipt), now);
  return true;
}

export function startDailyReview(db: Db, cfg: ReviewConfig) {
  const check = () => {
    try { runDailyReview(db, cfg); }
    catch { console.error("Daily glucose coverage check failed. Retrying in one minute."); }
  };
  check();
  const timer = setInterval(check, MINUTE);
  timer.unref();
  return () => clearInterval(timer);
}
