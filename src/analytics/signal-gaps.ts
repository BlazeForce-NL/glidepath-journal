import type { Db } from "../db.ts";
import { MIN } from "./compute.ts";
import { loadResolvedReadings } from "./events.ts";

// The live measurement and the later graph history use the same LLU series.
// Older imports sometimes only carry the trend field as a discriminator.
export const LIVE_POINT_SQL = `(json_extract(r.payload_json, '$.type') = 1 OR
  (json_extract(r.payload_json, '$.type') IS NULL AND json_extract(r.payload_json, '$.TrendArrow') IS NOT NULL))`;

const GRACE = 5 * MIN;
const minute = (t: number) => Math.floor(t / MIN);
type Receipt = { t:number; received:number };
export type SignalGap = {
  start:number; end:number; open:boolean;
  expected:number; restored:number; history:number;
  status:"open"|"empty"|"partial"|"full";
};

/**
 * Reconstruct breaks in the one-minute feed from measurement and receipt times.
 * The most recent live observation of each import advances the timeline. Earlier
 * readings in that batch (or a later retry) can fill a hole but must not erase it.
 * Only real sensor times are used. The cause of a missing update is unknown.
 */
export function signalGaps(db:Db, from:number, to:number, now:number, intervalMin?:number):SignalGap[] {
  const until = Math.min(now + 1,to);
  if (from >= until || (intervalMin != null && intervalMin !== 1)) return [];
  const query = `SELECT g.measured_at_utc AS t, j.imported_at AS received
    FROM glucose_reading g JOIN source_record r ON r.id=g.source_record_id
    JOIN import_job j ON j.id=r.import_job_id
    WHERE g.series='llu' AND ${LIVE_POINT_SQL}
      AND j.imported_at BETWEEN g.measured_at_utc AND g.measured_at_utc + ${GRACE}
      AND j.imported_at <= ?`;
  // Keep the actual endpoints when zooming or browsing across local midnight.
  // The overlap accounts for readings delivered out of order near an edge.
  const before = db.prepare(query + " AND g.measured_at_utc < ? ORDER BY t DESC LIMIT 1")
    .get(now,from-GRACE) as Receipt | undefined;
  const after = until > now ? undefined : db.prepare(query + " AND g.measured_at_utc >= ? ORDER BY t LIMIT 1")
    .get(now,until) as Receipt | undefined;
  const rows = db.prepare(query + " AND g.measured_at_utc BETWEEN ? AND ? ORDER BY t DESC")
    .all(now,before?.t ?? from-GRACE, Math.min(now,(after?.t ?? until)+GRACE)) as Receipt[];
  const result:SignalGap[] = [];
  const erased = db.prepare("SELECT 1 FROM deleted_period WHERE from_utc < ? AND to_utc > ? LIMIT 1");
  let next:Receipt | undefined;
  for (const row of rows) {
    if (next && row.received >= next.received) continue;
    const start = row.t, end = next?.t ?? now, open = !next;
    next = row;
    if (start >= until || end <= from || (open && intervalMin !== 1)) continue;
    const expected = open ? Math.floor((end-start)/MIN) : minute(end)-minute(start)-1;
    if (expected < 5 || end-start <= GRACE || erased.get(end,start)) continue;
    // Keep distinct clock minutes and the same conflict exclusions as the
    // chart. A historical value is useful context, never a recovered live minute.
    const first = (minute(start)+1)*MIN, stop = Math.min((minute(start)+1+expected)*MIN,now+1);
    const valid = new Set(loadResolvedReadings(db,first,stop,true).readings.map(p=>minute(p.t)));
    const live = db.prepare(`SELECT g.measured_at_utc AS t FROM glucose_reading g
      JOIN source_record r ON r.id=g.source_record_id
      WHERE g.series='llu' AND g.measured_at_utc >= ? AND g.measured_at_utc < ? AND ${LIVE_POINT_SQL}`)
      .all(first,stop) as {t:number}[];
    const restored = new Set(live.map(p=>minute(p.t)).filter(m=>valid.has(m))).size;
    const history = valid.size-restored;
    const status = open ? "open" : restored === expected ? "full" : valid.size ? "partial" : "empty";
    result.push({start,end,open,expected,restored,history,status});
  }
  return result.reverse();
}
