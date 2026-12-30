import { createHash } from "node:crypto";
import { mgdlToMmol } from "./libreview.ts";
import { existsSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { inTransaction, type Db } from "../db.ts";
import { deletedPeriods } from "../tombstone.ts";

/**
 * LibreLinkUp poller (ADR 0003).
 *
 * Unofficial API used by the LibreLinkUp follower app. The user shares the Libre
 * data with a separate follower account; the server logs in with that account
 * and reads the graph (about the last 12 hours). Abbott can change or block this
 * at any time, so every failure is reported in connector_state and the CSV import
 * stays the reference.
 *
 * Provenance: each poll that yields new readings creates an import_job, and each
 * measurement is a source_record keyed on its UTC factory timestamp, so overlapping
 * polls add no duplicates. The source_record holds the measurement as received,
 * without identifying fields. There is no separate raw file: at one poll a minute
 * that would be half a million files a year with the same content.
 */

export const LLU_IMPORTER_VERSION = "librelinkup-2";
const APP_VERSION = "4.16.0";
const REGIONS = new Set(["eu", "eu2", "us", "ae", "ap", "au", "ca", "de", "fr", "jp", "la"]);

export interface LluConfig {
  email: string;
  password: string;
  region: string; // e.g. "eu"
  intervalMin: number;
  patientHash?: string;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export class LluError extends Error {
  readonly retryAfterS: number | null;
  constructor(message: string, retryAfterS: number | null = null) {
    super(message);
    this.retryAfterS = retryAfterS;
  }
}

const baseUrl = (region: string): string => `https://api-${region}.libreview.io`;

export function createLluClient(cfg: LluConfig, fetchFn: FetchFn = fetch) {
  const controller = new AbortController();
  let region = cfg.region;
  if (!REGIONS.has(region)) throw new LluError("unsupported region");
  let connection: { patientId: string; checkedAt: number } | null = null;
  let patientHash = cfg.patientHash;
  let session: { token: string; accountId: string; expiresAt: number } | null = null;

  const headers = (): Record<string, string> => ({
    "content-type": "application/json",
    "cache-control": "no-cache",
    product: "llu.android",
    version: APP_VERSION,
    ...(session ? { authorization: `Bearer ${session.token}`, "account-id": session.accountId } : {}),
  });

  async function request(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
    controller.signal.throwIfAborted();
    const res = await fetchFn(`${baseUrl(region)}${path}`, { ...init, headers: headers(), redirect: "error", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
    if (!res.ok) await res.body?.cancel().catch(() => undefined);
    if (res.status === 429 || res.status === 430) {
      const raw = res.headers.get("retry-after");
      const ra = raw && !/^\d+$/.test(raw) ? Math.ceil((Date.parse(raw) - Date.now()) / 1000) : Number(raw);
      throw new LluError(`rate limited (HTTP ${res.status})`, Number.isFinite(ra) && ra > 0 ? ra : null);
    }
    if (res.status === 401) {
      session = null;
      connection = null;
      throw new LluError("unauthorized");
    }
    if (!res.ok) throw new LluError(`HTTP ${res.status}`);
    const body = (await res.json()) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        (body.status !== undefined && !Number.isInteger(body.status))) throw new LluError("unexpected response");
    if (path === "/llu/auth/login" && (body.data as { step?: { type?: unknown } } | null)?.step?.type) {
      throw new LluError("account needs action in the LibreLinkUp app");
    }
    if (typeof body.status === "number" && body.status !== 0) {
      throw new LluError(`API status ${body.status}`);
    }
    return body;
  }

  async function login(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const body = await request("/llu/auth/login", { method: "POST", body: JSON.stringify({ email: cfg.email, password: cfg.password }) });
      const data = (body.data ?? {}) as Record<string, unknown>;
      if (data.redirect === true && typeof data.region === "string") {
        const r = data.region.toLowerCase();
        if (!REGIONS.has(r)) throw new LluError("unknown region redirect");
        region = r;
        continue;
      }
      const ticket = (data.authTicket ?? {}) as Record<string, unknown>;
      const user = (data.user ?? {}) as Record<string, unknown>;
      if (typeof ticket.token !== "string" || !ticket.token || typeof user.id !== "string" || !user.id) throw new LluError("login failed (check e-mail and password)");
      session = {
        token: ticket.token,
        accountId: createHash("sha256").update(user.id).digest("hex"),
        expiresAt: typeof ticket.expires === "number" ? ticket.expires * 1000 : Date.now() + 24 * 3600_000,
      };
      return;
    }
    throw new LluError("too many region redirects");
  }

  async function fetchGraph(): Promise<Record<string, unknown>> {
    // At most one re-login on an expired session. Never replay a login rejected by the provider.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!session || session.expiresAt < Date.now() + 60_000) {
        connection = null;
        session = null;
        await login();
      }
      try {
        if (!connection || Date.now() - connection.checkedAt >= 15 * 60_000) {
          const conns = await request("/llu/connections");
          const list = Array.isArray(conns.data) ? conns.data : [];
          if (!list.length) throw new LluError("no shared connection: invite this follower account from the Libre app");
          if (list.length !== 1) throw new LluError("follower account follows more than one person; use a dedicated account");
          const id = (list[0] as {patientId?:unknown})?.patientId;
          if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new LluError("unexpected connection format");
          const hash = createHash("sha256").update(id).digest("hex");
          if (patientHash && hash !== patientHash) throw new LluError("connection changed");
          patientHash = hash;
          connection = { patientId: id, checkedAt: Date.now() };
        }
        const body = await request(`/llu/connections/${connection.patientId}/graph`);
        const returned = (body.data as { connection?: { patientId?: unknown } } | null)?.connection?.patientId;
        if (returned !== connection.patientId) throw new LluError("connection changed");
        return body;
      } catch (e) {
        if (!(e instanceof LluError) || e.message !== "unauthorized" || attempt !== 0) throw e;
      }
    }
    throw new LluError("unauthorized");
  }

  return { fetchGraph, stop: () => controller.abort(), get region() { return region; }, get patientHash() { return patientHash; } };
}

export interface LluReading {
  sourceKey: string;
  measuredAtUtc: number;
  localTimestamp: string;
  valueMmolL: number;
  sourceValue: string;
  raw: Record<string, unknown>;
}

/** "12/11/2026 7:15:00 PM" (US format the API uses). */
export function parseUsTimestamp(s: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(s.trim());
  if (!m) return null;
  if (Number(m[4]) < 1 || Number(m[4]) > 12 || Number(m[5]) > 59 || Number(m[6]) > 59) return null;
  const date = new Date(Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])));
  if (date.getUTCFullYear() !== Number(m[3]) || date.getUTCMonth() !== Number(m[1]) - 1 || date.getUTCDate() !== Number(m[2])) return null;
  let hour = Number(m[4]) % 12;
  if (m[7] === "PM") hour += 12;
  return { month: Number(m[1]), day: Number(m[2]), year: Number(m[3]), hour, minute: Number(m[5]), second: Number(m[6]) };
}

/**
 * Extracts glucose readings from a graph response: the history points plus the
 * current measurement. FactoryTimestamp is UTC (explicit), Timestamp is the
 * phone's local time and is kept as the original string.
 */
export function parseGraph(body: Record<string, unknown>): { readings: LluReading[]; rejected: number } {
  const data = (body.data ?? {}) as Record<string, unknown>;
  const conn = (data.connection ?? {}) as Record<string, unknown>;
  const points: unknown[] = [...(Array.isArray(data.graphData) ? data.graphData : []), conn.glucoseMeasurement].filter(Boolean);
  const readings = new Map<string, LluReading>();
  let rejected = 0;
  for (const p of points) {
    const r = p as Record<string, unknown>;
    const ft = typeof r.FactoryTimestamp === "string" ? parseUsTimestamp(r.FactoryTimestamp) : null;
    const mgdl = r.ValueInMgPerDl;
    if (!ft || typeof mgdl !== "number" || !Number.isFinite(mgdl) || mgdl < 18 || mgdl > 630) {
      rejected++;
      continue;
    }
    const utc = Date.UTC(ft.year, ft.month - 1, ft.day, ft.hour, ft.minute, ft.second);
    const key = createHash("sha256").update(`llu|${utc}`).digest("hex");
    const raw = pickMeasurement(r) ?? {};
    readings.set(key, {
      sourceKey: key,
      measuredAtUtc: utc,
      localTimestamp: typeof raw.Timestamp === "string" ? raw.Timestamp : "",
      valueMmolL: mgdlToMmol(mgdl),
      sourceValue: String(mgdl),
      raw,
    });
  }
  return { readings: [...readings.values()].sort((a, b) => a.measuredAtUtc - b.measuredAtUtc), rejected };
}

const MEASUREMENT_FIELDS = ["FactoryTimestamp", "Timestamp", "type", "ValueInMgPerDl", "Value", "GlucoseUnits", "TrendArrow", "MeasurementColor", "isHigh", "isLow"];

/** Keeps only measurement fields; no patient or sensor identifiers (the API includes the sensor serial). */
function pickMeasurement(r: unknown): Record<string, unknown> | undefined {
  if (typeof r !== "object" || r === null) return undefined;
  const out: Record<string, unknown> = {};
  for (const k of MEASUREMENT_FIELDS) {
    const v = (r as Record<string, unknown>)[k];
    if (typeof v === "number" || typeof v === "boolean" ||
        (typeof v === "string" && (k === "Timestamp" || k === "FactoryTimestamp") && parseUsTimestamp(v))) out[k] = v;
  }
  return out;
}

export interface LluImportResult {
  jobId: number | null;
  rowsNew: number;
  rowsDuplicate: number;
  rowsRejected: number;
}

/** Stores readings from one poll. Creates no import_job when nothing is new. */
export function importLluGraph(db: Db, body: Record<string, unknown>, rawDir: string, timeZone: string, now = Date.now()): LluImportResult {
  const parsed = parseGraph(body);
  const readings = parsed.readings.filter(r => r.measuredAtUtc <= now);
  const rejected = parsed.rejected + parsed.readings.length - readings.length;
  const known = db.prepare("SELECT 1 FROM source_record WHERE source_type = 'librelinkup' AND source_key = ?");
  // Readings in a period the user deleted for good are not stored again.
  const gone = deletedPeriods(db);
  const fresh = readings.filter((r) => !known.get(r.sourceKey) && !gone.has(r.measuredAtUtc));
  if (fresh.length === 0) return { jobId: null, rowsNew: 0, rowsDuplicate: readings.length, rowsRejected: rejected };

  // Keep only new points. Repeated 12-hour snapshots grow quadratically and can contain deleted data.
  const payloads = fresh.map(r => JSON.stringify(r.raw));
  const sha = sourceSha(payloads);
  // The name the file would have; raw_deleted_at tells backup checks not to expect it.
  const rawPath = join(rawDir, `${sha}.llu.json`);

  return inTransaction(db, () => {
    const job = db
      .prepare(
        `INSERT INTO import_job (source_type, file_name, file_sha256, raw_path, importer_version, imported_at, status,
           rows_total, rows_new, rows_duplicate, rows_rejected, report_json, raw_deleted_at)
         VALUES ('librelinkup', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `librelinkup-${new Date(now).toISOString().slice(0, 16)}`, sha, rawPath, LLU_IMPORTER_VERSION, now,
        rejected > 0 ? "partial" : "ok", readings.length + rejected, fresh.length, readings.length - fresh.length, rejected,
        JSON.stringify({ timeZoneOfLocalStrings: timeZone, rejected }), now,
      );
    const jobId = Number(job.lastInsertRowid);
    const insertRecord = db.prepare(
      `INSERT OR IGNORE INTO source_record (source_type, source_key, import_job_id, record_kind, source_line, payload_json)
       VALUES ('librelinkup', ?, ?, 'llu_glucose', NULL, ?)`,
    );
    const insertGlucose = db.prepare(
      `INSERT INTO glucose_reading (source_record_id, series, measured_at_utc, local_timestamp, time_zone,
         offset_source, tz_resolution, value_mmol_l, source_value, source_unit, device_app)
       VALUES (?, 'llu', ?, ?, ?, 'explicit', 'exact', ?, ?, 'mg/dL', 'LibreLinkUp')`,
    );
    let added = 0;
    for (const [i, r] of fresh.entries()) {
      const rec = insertRecord.run(r.sourceKey, jobId, payloads[i]!);
      if (rec.changes === 0) continue;
      insertGlucose.run(Number(rec.lastInsertRowid), r.measuredAtUtc, r.localTimestamp, timeZone, r.valueMmolL, r.sourceValue);
      added++;
    }
    return { jobId, rowsNew: added, rowsDuplicate: readings.length - added, rowsRejected: rejected };
  });
}

/** Hash of the received measurements in the form older versions wrote to a raw file. */
const sourceSha = (payloads: string[]): string =>
  createHash("sha256").update(`{"data":{"graphData":[${payloads.join(",")}]}}`).digest("hex");

/**
 * Removes raw files of earlier polls whose exact content is also in source_record: the file is
 * rebuilt from the database and must have the recorded SHA-256. Any other file stays. Handles one
 * batch after job `after` and returns the last job it looked at, or null when there are no more.
 */
export function dropRedundantLluFiles(db: Db, rawDir: string, after = 0, now = Date.now(), batch = 500): { last: number | null; removed: number } {
  const jobs = db.prepare(`SELECT id, file_sha256 AS sha, raw_path AS path FROM import_job
    WHERE source_type = 'librelinkup' AND raw_deleted_at IS NULL AND id > ? ORDER BY id LIMIT ?`)
    .all(after, batch) as { id: number; sha: string; path: string }[];
  if (!jobs.length) return { last: null, removed: 0 };
  const last = jobs.at(-1)!.id;
  const payloads = new Map<number, string[]>();
  for (const r of db.prepare(`SELECT import_job_id AS job, payload_json AS payload FROM source_record
    WHERE source_type = 'librelinkup' AND import_job_id BETWEEN ? AND ? ORDER BY id`).all(jobs[0]!.id, last) as { job: number; payload: string }[]) {
    const list = payloads.get(r.job);
    if (list) list.push(r.payload);
    else payloads.set(r.job, [r.payload]);
  }
  const redundant = jobs.filter((j) => sourceSha(payloads.get(j.id) ?? []) === j.sha);
  const mark = db.prepare("UPDATE import_job SET raw_deleted_at = ? WHERE id = ?");
  const inUse = db.prepare("SELECT 1 FROM import_job WHERE raw_path = ? AND raw_deleted_at IS NULL");
  inTransaction(db, () => { for (const j of redundant) mark.run(now, j.id); });
  // Files go after the commit, like deleting a period.
  let removed = 0;
  for (const j of redundant) {
    if (inUse.get(j.path)) continue;
    const file = join(rawDir, basename(j.path));
    if (!existsSync(file)) continue;
    unlinkSync(file);
    removed++;
  }
  return { last, removed };
}

/** Runs dropRedundantLluFiles in the background, a batch at a time. */
export function startLluFileCleanup(db: Db, rawDir: string): () => void {
  let timer: NodeJS.Timeout;
  let after = 0;
  let total = 0;
  const step = (): void => {
    try {
      const r = dropRedundantLluFiles(db, rawDir, after);
      total += r.removed;
      if (r.last !== null) {
        after = r.last;
        timer = setTimeout(step, 250).unref();
      } else if (total) console.log(`librelinkup: removed ${total} raw files whose content is in the database`);
    } catch (err) {
      console.error(`librelinkup file cleanup stopped: ${(err as Error).name}`);
    }
  };
  timer = setTimeout(step, 30_000).unref();
  return () => clearTimeout(timer);
}

export interface PollerState {
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastNewReadingsAt: number | null;
  lastError: string | null;
  consecutiveFailures: number;
  nextAttemptAt?: number;
}

/**
 * Polls every intervalMin minutes, with exponential backoff on failures (max
 * 6 hours) and respect for Retry-After. Errors never contain credentials.
 */
export function startLluPoller(db: Db, cfg: LluConfig, rawDir: string, timeZone: string, fetchFn: FetchFn = fetch,
  initial?: { client: ReturnType<typeof createLluClient>; body: Record<string, unknown> }) {
  const client = initial?.client ?? createLluClient(cfg, fetchFn);
  const save = db.prepare(
    "INSERT INTO connector_state (name, state_json, updated_at) VALUES ('librelinkup', ?, ?) ON CONFLICT(name) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at",
  );
  const prev = db.prepare("SELECT state_json FROM connector_state WHERE name = 'librelinkup'").get() as { state_json: string } | undefined;
  const state: PollerState = prev && !initial
    ? (JSON.parse(prev.state_json) as PollerState)
    : { lastAttemptAt: null, lastSuccessAt: null, lastNewReadingsAt: null, lastError: null, consecutiveFailures: 0 };
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  let running: Promise<void> | null = null;
  const schedule = (ms: number): void => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void tick(), Math.min(ms, 2_147_000_000));
    timer.unref();
  };

  function tick(): Promise<void> {
    if (stopped) return Promise.resolve();
    if (running) return running;
    if (state.nextAttemptAt && state.nextAttemptAt > Date.now()) {
      schedule(state.nextAttemptAt - Date.now());
      return Promise.resolve();
    }
    running = run().finally(() => { running = null; });
    return running;
  }

  async function run(): Promise<void> {
    const interval = cfg.intervalMin * 60_000;
    let delay = interval;
    state.lastAttemptAt = Date.now();
    try {
      const body = initial ? initial.body : await client.fetchGraph();
      initial = undefined;
      if (stopped) return;
      if (!parseGraph(body).readings.some(r => r.measuredAtUtc <= Date.now())) throw new LluError("no valid readings");
      const r = importLluGraph(db, body, rawDir, timeZone);
      state.lastSuccessAt = Date.now();
      if (r.rowsNew > 0) state.lastNewReadingsAt = Date.now();
      state.lastError = null;
      state.consecutiveFailures = 0;
      delay = Math.max(1000, interval - (Date.now() - state.lastAttemptAt));
    } catch (err) {
      if (stopped) return;
      state.consecutiveFailures++;
      state.lastError = err instanceof LluError ? err.message : "connection or storage error";
      const backoff = Math.min(6 * 3600_000, interval * 2 ** Math.min(state.consecutiveFailures, 9));
      const ra = err instanceof LluError && err.retryAfterS ? err.retryAfterS * 1000 : 0;
      delay = Math.max(backoff, ra, /unauthorized|API status 2$|needs action|login failed|connection changed/.test(state.lastError) ? 3600_000 : 0);
      console.error(`librelinkup: ${state.lastError}; next try in ${Math.round(delay / 60_000)} min`);
    }
    state.nextAttemptAt = Date.now() + delay;
    try { save.run(JSON.stringify(state), Date.now()); }
    catch { console.error("librelinkup: could not persist poll status"); }
    schedule(delay);
  }

  // The service awaits the first import when linking. Restarts respect a saved retry time.
  if (!initial) schedule(state.nextAttemptAt ? Math.max(1000, state.nextAttemptAt - Date.now()) : 5000);
  return {
    state: () => ({ ...state }),
    stop: () => {
      stopped = true;
      client.stop();
      if (timer) clearTimeout(timer);
    },
    tick,
  };
}
