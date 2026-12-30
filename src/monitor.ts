import { sensorReview } from "./sensor-review.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { addDays, toLocal } from "./analytics/time.ts";
import { watchTable } from "./wearables/providers.ts";

const HOUR = 3600_000;
type State = "ok" | "late" | "failed" | "partial" | "empty" | "unknown" | "stalled";
type Source = { source: string; state: State; lastAt: number | null; limitMinutes: number };

function receipt(dir: string, now: number): Source[] {
  const valid = (t: unknown): t is number => typeof t === "number" && Number.isSafeInteger(t) && t > 0 && t <= now + 300_000;
  let backup: State = "unknown", restore: State = "unknown";
  let archiveAt: number | null = null, restoredAt: number | null = null;
  try {
    const data = JSON.parse(readFileSync(join(dir, "offsite.json"), "utf8"));
    if (valid(data.archiveAt) && valid(data.copiedAt) && data.archiveAt <= data.copiedAt + 300_000) {
      archiveAt = data.archiveAt;
      backup = now - data.archiveAt > 48 * HOUR ? "late" : "ok";
    }
    if (valid(data.restoredAt)) restoredAt = data.restoredAt;
    if (data.restoreOk === false) restore = "failed";
    else if (data.restoreOk === true && restoredAt) restore = now - restoredAt > 8 * 24 * HOUR ? "late" : "ok";
  } catch (e) {
    // An installation without the optional companion has no external confirmation.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") backup = restore = "empty";
  }
  return [
    { source: "backup", state: backup, lastAt: archiveAt, limitMinutes: 48 * 60 },
    { source: "restore", state: restore, lastAt: restoredAt, limitMinutes: 8 * 24 * 60 },
  ];
}

/** Activity dates are not a heartbeat. Daily imports can succeed on a rest day. */
export function monitor(db: Db, cfg: Pick<Config, "dataDir" | "timeZone" | "llu" | "garmin">, now = Date.now()) {
  const sources: Source[] = [];
  const job = db.prepare(`SELECT status, imported_at AS at FROM import_job WHERE source_type=?
    ORDER BY imported_at DESC, id DESC LIMIT 1`);
  const recent = (type: string) => job.get(type) as { status: "failed" | "ok" | "partial"; at: number } | undefined;
  const last = (type: string) => (db.prepare(`SELECT MAX(imported_at) AS at FROM import_job
    WHERE source_type=? AND status <> 'failed'`).get(type) as { at: number | null }).at;
  const recency = (time: number | null, minutes: number): State =>
    time === null ? "empty" : time > now + 300_000 ? "unknown" : now - time > minutes * 60_000 ? "late" : "ok";
  if (cfg.llu) {
    const minutes = Math.max(5, 3 * cfg.llu.intervalMin);
    const row = db.prepare("SELECT state_json FROM connector_state WHERE name='librelinkup'").get();
    const lastAt = (db.prepare("SELECT MAX(measured_at_utc) AS at FROM glucose_reading WHERE series='llu' AND measured_at_utc <= ?")
      .get(now + 300_000) as { at: number | null }).at;
    let state: State = "unknown";
    if (row) {
      try {
        const poll = JSON.parse(String(row.state_json));
        if (poll.consecutiveFailures > 0 || poll.lastError) state = "failed";
        else if (Number.isSafeInteger(poll.lastSuccessAt)) {
          state = recency(poll.lastSuccessAt, minutes);
          if (state === "ok" && recency(lastAt, minutes) !== "ok") state = "stalled";
        }
      } catch { /* Never return connector errors or raw state. */ }
    }
    sources.push({ source: "llu", state, lastAt, limitMinutes: minutes });
  } else {
    const reading = db.prepare(`SELECT MAX(measured_at_utc) AS at FROM glucose_reading
      WHERE series IN ('historic','scan') AND measured_at_utc <= ?`).get(now + 300_000) as { at: number | null };
    const upload = recent("libreview_csv");
    const fresh = recency(reading.at, 36 * 60);
    const state = upload?.status === "failed" ? "failed" : fresh === "late" ? "late"
      : upload?.status === "partial" ? "partial" : upload && !reading.at ? "stalled" : fresh;
    sources.push({ source: "libre", state, lastAt: reading.at, limitMinutes: 36 * 60 });
  }
  const transfer = recent("suunto_api");
  const success = last("suunto_api");
  const daily = db.prepare(`SELECT MAX(date) AS day FROM ${watchTable("daily_wellness", "suunto")} WHERE date<=?`).get(toLocal(now, cfg.timeZone).date);
  let watch: State = transfer?.status === "failed" ? "failed" : recency(success, 36 * 60);
  if (watch === "ok" && transfer?.status === "partial") watch = "partial";
  if (watch === "ok" && typeof daily?.day === "string" && daily.day < addDays(toLocal(now, cfg.timeZone).date, -1)) watch = "stalled";
  let hourly: {lastSuccess?:number;error?:string;next?:number}|null=null;
  const stateRow=db.prepare("SELECT state_json FROM connector_state WHERE name='suunto_hourly'").get();
  if(stateRow)try{hourly=JSON.parse(String(stateRow.state_json));}catch{watch="unknown";}
  const active=!!(hourly?.next||hourly?.lastSuccess||hourly?.error);
  if(hourly?.error)watch=hourly.error==="rejected"?"partial":"failed";
  else if(active&&hourly?.lastSuccess&&watch==="ok")watch=recency(hourly.lastSuccess,120);
  sources.push({ source: "suunto", state: watch, lastAt: active?hourly?.lastSuccess??null:success, limitMinutes: active?120:36*60 });
  const garmin = db.prepare("SELECT state_json FROM connector_state WHERE name='garmin'").get();
  if (garmin && cfg.garmin) try {
    const s = JSON.parse(String(garmin.state_json)) as { connectedAt?: number | null; lastSuccess?: number | null; next?: number | null; error?: string | null };
    // Disconnected on purpose is not an outage.
    if (s.connectedAt) sources.push({ source: "garmin", state: s.error ? "failed" : recency(s.lastSuccess ?? null, 180), lastAt: s.lastSuccess ?? null, limitMinutes: 180 });
  } catch { sources.push({ source: "garmin", state: "unknown", lastAt: null, limitMinutes: 180 }); }
  // Garmin only: no Suunto import is expected, so its silence is no warning.
  if (garmin && !success && !transfer) sources.splice(sources.findIndex((x) => x.source === "suunto"), 1);
  sources.push(...receipt(cfg.dataDir, now));
  const coverage = cfg.llu ? sensorReview(db, cfg.timeZone, cfg.llu.intervalMin, now) : null;
  return { checkedAt: now, sources, coverage };
}
