import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { addDays, isDate, localStartUtc, toLocal } from "../../analytics/time.ts";
import type { Config } from "../../config.ts";
import type { Db } from "../../db.ts";
import { deletedPeriods } from "../../tombstone.ts";
import { createPrivate, open, seal, storeWatchFile, writePrivate } from "../files.ts";
import { purgeProvider } from "../purge.ts";
import { cleanKey, createReader, exchangeKey, GarminError, type GarminReader, type Reason, type RemoteFetch, type Token } from "./cloud.ts";
import { DATASETS, daysOf, FILES, type Dataset } from "./datasets.ts";
import { FIT_READER, fitFromZip, MAX_ZIP, readFit } from "./fit.ts";
import { onFoot } from "./map.ts";
import { storeBatch, storeFile, type FileResult } from "./store.ts";

/**
 * Connection and schedule for Garmin (docs/garmin.md). The key lives encrypted next to the database, and the key
 * that opens it on another volume. Every run fetches the last days first and then a piece of history, each kind of
 * data on its own, and remembers after every stored piece how far it is.
 */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** One run stays well below any sensible limit; history simply takes more runs. */
const BUDGET = 90, RUN_MS = 4 * MIN, LEASE_MS = 6 * MIN;
const RECENT_DAYS = 2, CHECK_DAYS = 7;
export const FIRST_DATE = "2008-01-01", DEFAULT_HISTORY_DAYS = 90;
const KEY_CONTEXT = "glidepath/garmin-key/1";
const MARK = "garmin", LEASE = "garmin_lease";

interface Secret { key: string; token?: Token }
interface State {
  connectedAt: number | null; validatedAt: number | null; lastAttempt: number | null; lastSuccess: number | null; next: number | null;
  /** A problem with the connection as a whole. Problems of one kind of data are with that kind. */
  error: Reason | "account" | null; failures: number; checkedOn: string | null;
  /** Switched off by the owner while the deployment still holds a key. */
  off: boolean;
  historyFrom: string | null; keepFiles: boolean; keyExpires: string | null; account: string | null;
}
const blank = (): State => ({ connectedAt: null, validatedAt: null, lastAttempt: null, lastSuccess: null, next: null, error: null, failures: 0, checkedOn: null, off: false, historyFrom: null, keepFiles: false, keyExpires: null, account: null });
interface DatasetRow { dataset: string; state: string; done_from: string | null; last_attempt: number | null; last_success: number | null; newest_utc: number | null; retry_at: number | null; failures: number; error: string | null; requests: number; added: number; updated: number; unchanged: number; rejected: number }

export class ConnectError extends Error {
  readonly reason: Reason | "account" | "input" | "busy";
  constructor(reason: ConnectError["reason"]) { super(reason); this.reason = reason; }
}

function vaultOf(cfg: Config) {
  // The key store must be another place than the data, and there must be one owner.
  const dir = cfg.lluKeyDir;
  if (!cfg.garmin || !dir || (cfg.access ? cfg.access.allowedEmails.length !== 1 : !cfg.authUser)) return null;
  const rel = relative(resolve(cfg.dataDir), resolve(dir));
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) return null;
  const file = join(cfg.dataDir, "garmin.enc"), keyFile = join(dir, "garmin.key");
  const master = (create = false): Buffer => {
    if (create && !existsSync(keyFile)) createPrivate(keyFile, randomBytes(32));
    const k = readFileSync(keyFile);
    if (k.length !== 32) throw new Error("key store");
    return k;
  };
  let token: Token | undefined;
  return {
    connected: () => existsSync(file) || !!cfg.garmin!.key,
    fromDeployment: () => !existsSync(file) && !!cfg.garmin!.key,
    master,
    read(): Secret {
      if (!existsSync(file)) return { key: cleanKey(cfg.garmin!.key), ...(token ? { token } : {}) };
      return JSON.parse(open(master(), KEY_CONTEXT, readFileSync(file)).toString("utf8")) as Secret;
    },
    save(s: Secret) {
      // A key from the deployment is not copied; its token stays in memory.
      if (!existsSync(file) && s.key === cfg.garmin!.key) { token = s.token; return; }
      writePrivate(file, seal(master(true), KEY_CONTEXT, Buffer.from(JSON.stringify(s))));
    },
    remove() { token = undefined; rmSync(file, { force: true }); },
  };
}

export interface ConnectInput { key: unknown; historyFrom?: unknown; keepFiles?: unknown; validDays?: unknown; shareOk?: unknown; otherAccount?: unknown }
export type GarminSync = ReturnType<typeof createGarminSync>;

export function createGarminSync(db: Db, cfg: Config, http: RemoteFetch = fetch, now: () => number = Date.now, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
  const vault = vaultOf(cfg), tz = cfg.timeZone, shutdown = new AbortController();
  let busy = false, running: AbortController | null = null, timer: NodeJS.Timeout | undefined;

  const load = (): State => {
    const row = db.prepare("SELECT state_json s FROM connector_state WHERE name=?").get(MARK);
    return row ? { ...blank(), ...(JSON.parse(String(row.s)) as Partial<State>) } : blank();
  };
  const save = (s: State) => {
    db.prepare("INSERT INTO connector_state(name,state_json,updated_at) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at").run(MARK, JSON.stringify(s), now());
  };
  const change = (patch: Partial<State>) => save({ ...load(), ...patch });
  const event = (action: string, detail: string | null = null) => { db.prepare("INSERT INTO wearable_event(at,provider,action,detail) VALUES (?,'garmin',?,?)").run(now(), action, detail); };
  const connected = () => !!vault?.connected() && !load().off;
  const rows = () => new Map((db.prepare("SELECT * FROM wearable_dataset WHERE provider='garmin'").all() as unknown as DatasetRow[]).map((r) => [r.dataset, r]));
  const today = () => toLocal(now(), tz).date;

  // ---------- one kind of data ----------

  type Outcome = { requests: number; added: number; updated: number; unchanged: number; rejected: number; newestUtc: number | null };
  /** `upTo`: everything until that moment was asked for. History says nothing about the last days and leaves it out. */
  function note(name: string, o: Outcome, more: { state?: string; doneFrom?: string; upTo?: number; error?: string | null; retryAt?: number | null }): void {
    const at = now(), ok = !more.error;
    db.prepare("INSERT OR IGNORE INTO wearable_dataset(provider,dataset,state) VALUES ('garmin',?,'waiting')").run(name);
    const old = rows().get(name)!;
    const added = old.added + o.added, newest = Math.max(old.newest_utc ?? 0, o.newestUtc ?? 0) || null;
    const state = more.state ?? (o.rejected ? "partial" : added || newest || old.updated + old.unchanged + o.unchanged ? "ok" : "empty");
    db.prepare(`UPDATE wearable_dataset SET state=?, done_from=CASE WHEN ? IS NOT NULL AND (done_from IS NULL OR ?<done_from) THEN ? ELSE done_from END, last_attempt=?, last_success=COALESCE(?, last_success),
      newest_utc=?, retry_at=?, failures=?, error=?, requests=requests+?, added=?, updated=updated+?, unchanged=unchanged+?, rejected=rejected+? WHERE provider='garmin' AND dataset=?`)
      .run(state, more.doneFrom ?? null, more.doneFrom ?? null, more.doneFrom ?? null, at, ok ? more.upTo ?? null : null, newest, more.retryAt ?? null, ok ? 0 : old.failures + 1, more.error ?? null,
        o.requests, added, o.updated, o.unchanged, o.rejected, name);
  }
  const none = (requests = 0): Outcome => ({ requests, added: 0, updated: 0, unchanged: 0, rejected: 0, newestUtc: null });

  /** Fetches and stores one piece, days included. Only a piece that was stored completely moves the mark. */
  async function piece(r: GarminReader, d: Dataset, from: string, to: string, history: boolean): Promise<void> {
    const before = r.requests, total = none();
    const add = (x: Omit<Outcome, "requests">) => { total.added += x.added; total.updated += x.updated; total.unchanged += x.unchanged; total.rejected += x.rejected; total.newestUtc = Math.max(total.newestUtc ?? 0, x.newestUtc ?? 0) || null; };
    if (!d.perDay) {
      const batches = await d.fetch(r, from, to);
      for (const b of batches) add(storeBatch({ db, tz, now: now() }, d.name, d.endpoint, b));
    } else {
      const worn = history && !d.current ? wornDays(from, to) : null;
      let asked = 0, refused = 0;
      for (const date of d.current ? [to] : daysOf(from, to).reverse()) {
        if (worn && !worn.has(date)) continue;
        if (d.every && (Date.parse(date) / DAY) % d.every !== 0 && (history || date !== to)) continue;
        asked++;
        try {
          for (const b of await d.fetch(r, date, date)) add(storeBatch({ db, tz, now: now() }, d.name, d.endpoint, b));
        } catch (e) {
          // Garmin answers "not found" for a single day without data. For every day it means not available.
          if (!(e instanceof GarminError) || e.reason !== "unsupported") throw e;
          refused++;
        }
      }
      if (asked && asked === refused && !history) throw new GarminError("unsupported");
    }
    total.requests = r.requests - before;
    note(d.name, total, { doneFrom: from, ...(history ? {} : { upTo: Math.min(now(), localStartUtc(addDays(to, 1), tz) - 1) }) });
  }
  /** Null when it is not known which days were worn, so every day is asked. */
  function wornDays(from: string, to: string): Set<string> | null {
    const daily = rows().get("daily");
    if (!daily?.done_from || daily.done_from > from) return null;
    return new Set((db.prepare("SELECT date d FROM daily_wellness_all WHERE provider='garmin' AND date>=? AND date<=?").all(from, to) as { d: string }[]).map((x) => x.d));
  }

  /** What goes wrong with one kind of data stops only that kind. The rest is thrown on. */
  async function attempt(r: GarminReader, name: string, work: () => Promise<void>): Promise<boolean> {
    const before = r.requests;
    try {
      await work();
      return true;
    } catch (e) {
      if (e instanceof GarminError && (e.reason === "key" || e.reason === "limited" || e.reason === "stopped")) throw e;
      const reason = e instanceof GarminError ? e.reason : "storage", failures = rows().get(name)?.failures ?? 0;
      if (!(e instanceof GarminError)) console.error(`Garmin ${name}: ${(e as Error).name}`);
      const lasting = reason === "unsupported" || reason === "forbidden";
      note(name, none(r.requests - before), { state: lasting ? reason : "failed", error: reason, retryAt: now() + (lasting ? DAY : backoff(failures, 15 * MIN, 12 * HOUR)) });
      return false;
    }
  }
  const backoff = (failures: number, first: number, max: number) => Math.round(Math.min(max, first * 2 ** Math.min(failures, 10)) * (0.8 + Math.random() * 0.4));

  // ---------- original files ----------

  const waitingFiles = () => db.prepare(`SELECT a.id, a.external_id ext, a.sport, a.start_utc s, a.start_utc+ROUND(COALESCE(a.elapsed_s,a.duration_s)*1000) e, f.state, f.reader, f.file_name name
    FROM activity_all a LEFT JOIN activity_file f ON f.activity_id=a.id
    WHERE a.provider='garmin' AND (f.activity_id IS NULL OR (f.state<>'none' AND f.reader<?) OR (f.state='none' AND a.start_utc>? AND f.fetched_at<?)) ORDER BY a.start_utc DESC LIMIT 200`)
    .all(FIT_READER, now() - 3 * DAY, now() - 6 * HOUR) as { id: number; ext: string; sport: string; s: number; e: number; state: string | null }[];

  async function oneFile(r: GarminReader, a: ReturnType<typeof waitingFiles>[number], keep: boolean): Promise<void> {
    const before = r.requests;
    let result: FileResult = { state: "none", reader: FIT_READER };
    let zip: Buffer | null = null;
    try { zip = await r.file("/download-service/files/activity/" + a.ext, MAX_ZIP); } catch (e) {
      // Typed in by hand, or another kind of file.
      if (!(e instanceof GarminError) || e.reason !== "unsupported") throw e;
    }
    if (zip?.length) {
      let fit: Buffer | null = null;
      try { fit = fitFromZip(zip); } catch (e) {
        console.error(`Garmin file unreadable: ${(e as Error).name}`);
        result = { state: "unreadable", reader: FIT_READER };
      }
      if (fit) {
        // A full disk or lost key store is another problem than a damaged file: thrown on, tried again later.
        const kept = keep ? storeWatchFile(cfg.rawDir, vault!.master(true), fit) : null;
        try {
          result = { state: kept ? "stored" : "read", reader: FIT_READER, bytes: fit.length, ...(kept ?? {}), fit: readFit(fit, onFoot(a.sport), a.s, a.e) };
        } catch (e) {
          // The summary stays. What was wrong exactly goes to nobody.
          console.error(`Garmin file unreadable: ${(e as Error).name}`);
          result = { state: "unreadable", reader: FIT_READER, bytes: fit.length, ...(kept ?? {}) };
        }
      }
    }
    const s = storeFile({ db, tz, now: now() }, a.id, result);
    note(FILES.name, { requests: r.requests - before, added: s.added, updated: 0, unchanged: 0, rejected: s.rejected, newestUtc: result.fit ? a.s : null }, { upTo: now() });
  }

  // ---------- a run ----------

  const historyLeft = (from: string | null, r = rows()) => from === null ? [] : DATASETS.filter((d) => {
    const x = r.get(d.name);
    return !d.current && x?.done_from != null && x.done_from > from && !((x.retry_at ?? 0) > now());
  });

  async function work(r: GarminReader, state: State): Promise<void> {
    const end = today(), check = state.checkedOn !== end, ready = (d: { name: string }) => !((rows().get(d.name)?.retry_at ?? 0) > now());
    // The last days, and once a day the whole week again for what a watch sent late or Garmin corrected.
    for (const d of DATASETS) {
      if (!ready(d)) continue;
      const row = rows().get(d.name), since = row?.last_success ? addDays(toLocal(row.last_success, tz).date, -1) : null;
      // What hardly changes is asked once a day.
      if (d.slow && !check && row?.last_success) continue;
      const usual = addDays(end, 1 - (check ? CHECK_DAYS : RECENT_DAYS)), start = since !== null && since < usual ? since : usual;
      await attempt(r, d.name, async () => {
        // After a longer silence the missing days go in pieces, oldest first, so a stop leaves no hole.
        for (let a = start; a <= end; a = addDays(a, d.step)) {
          const b = addDays(a, d.step - 1), last = b < end ? b : end;
          await piece(r, d, d.current ? end : a, last, false);
        }
      });
    }
    if (check) change({ checkedOn: end });

    const files = async () => {
      if (!ready(FILES)) return;
      await attempt(r, FILES.name, async () => { for (const a of waitingFiles()) { if (r.requests >= BUDGET) return; await oneFile(r, a, state.keepFiles); } });
    };
    await files();
    // History, newest first and for all kinds alike, so the latest months are complete soonest.
    while (r.requests < BUDGET) {
      const at = rows(), left = historyLeft(state.historyFrom, at).sort((x, y) => at.get(y.name)!.done_from!.localeCompare(at.get(x.name)!.done_from!));
      let d = left[0];
      if (!d) break;
      // The day totals go ahead of what is asked per day: a day without a watch then needs no questions.
      const days = left.find((x) => x.name === "daily");
      if (d.perDay && days && at.get("daily")!.done_from! > addDays(at.get(d.name)!.done_from!, -d.step)) d = days;
      const to = addDays(at.get(d.name)!.done_from!, -1), a = addDays(to, 1 - d.step), from = a > state.historyFrom! ? a : state.historyFrom!;
      await attempt(r, d.name, () => piece(r, d, from, to, true));
    }
    await files();
  }

  async function tick(manual = false): Promise<void> {
    if (!vault || !connected() || busy || shutdown.signal.aborted) return;
    let state = load();
    const at = now();
    if (state.error === "key" || state.error === "storage") return;
    if ((state.next ?? 0) > at && (!manual || state.error === "limited" || at - (state.lastAttempt ?? 0) < MIN)) return;
    // One run at a time, also while an old and a new version overlap during a release.
    const lease = db.prepare("INSERT INTO connector_state(name,state_json,updated_at) VALUES (?,'{}',?) ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at WHERE updated_at<?").run(LEASE, at, at - LEASE_MS);
    if (!lease.changes) return;
    busy = true;
    running = new AbortController();
    const signal = AbortSignal.any([running.signal, shutdown.signal, AbortSignal.timeout(RUN_MS)]);
    if (!state.connectedAt) { state = { ...state, connectedAt: at, historyFrom: state.historyFrom ?? addDays(today(), -DEFAULT_HISTORY_DAYS) }; event("connect", "deployment"); }
    save({ ...state, lastAttempt: at });
    let patch: Partial<State>;
    try {
      let secret: Secret;
      try { secret = vault.read(); } catch { throw new GarminError("storage"); }
      const reader = createReader({ http, signal, now, wait, token: (renew) => freshToken(secret, renew, signal) });
      await work(reader, state);
      patch = { error: null, failures: 0, lastSuccess: now(), next: now() + interval() };
    } catch (e) {
      const reason = e instanceof GarminError ? e.reason : "storage", retry = e instanceof GarminError ? e.retrySeconds * 1000 : 0;
      if (!(e instanceof GarminError)) console.error(`Garmin sync: ${(e as Error).name}`);
      // Out of time is no fault: go on where it stopped.
      if (reason === "stopped") patch = { next: now() + 5 * MIN };
      else patch = { error: reason, failures: state.failures + 1, next: reason === "key" || reason === "storage" ? null : now() + Math.max(retry, backoff(state.failures, reason === "limited" ? 30 * MIN : 15 * MIN, DAY)) };
    } finally {
      busy = false;
      running = null;
    }
    if (shutdown.signal.aborted) return;
    db.prepare("DELETE FROM connector_state WHERE name=? AND updated_at=?").run(LEASE, at);
    if (connected()) change(patch);
  }
  const interval = () => (historyLeft(load().historyFrom).length || waitingFiles().length ? 5 : cfg.garmin!.intervalMin) * MIN;

  let renewing: Promise<string> | null = null;
  /** Renews a token that would end during this run, once at a time. */
  function freshToken(secret: Secret, renew: boolean, signal: AbortSignal): Promise<string> {
    if (!renew && secret.token && secret.token.expires - now() > 10 * MIN) return Promise.resolve(secret.token.value);
    renewing ??= (async () => {
      secret.token = await exchangeKey(http, secret.key, signal, now());
      try { if (!signal.aborted) vault!.save(secret); } catch { throw new GarminError("storage"); }
      return secret.token.value;
    })().finally(() => { renewing = null; });
    return renewing;
  }

  // ---------- owner's actions ----------

  /** Checks the key with Garmin before anything is stored. A new key replaces the old one; history stays. */
  async function connect(input: ConnectInput): Promise<void> {
    if (!vault || busy || shutdown.signal.aborted) throw new ConnectError("busy");
    let key: string;
    try { key = cleanKey(input.key); } catch { throw new ConnectError("key"); }
    const old = load(), end = today(), days = input.validDays ?? null;
    const history = input.historyFrom ?? old.historyFrom ?? addDays(end, -DEFAULT_HISTORY_DAYS);
    if (typeof history !== "string" || !isDate(history) || history < FIRST_DATE || history > end || input.shareOk !== true || (days !== null && ![30, 90, 180, 365].includes(days as number)) ||
      (input.keepFiles !== undefined && typeof input.keepFiles !== "boolean")) throw new ConnectError("input");
    busy = true;
    try {
      const secret: Secret = { key }, signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(45_000)]);
      const reader = createReader({ http, signal, now, wait, token: async (renew) => {
        if (renew || !secret.token) secret.token = await exchangeKey(http, key, signal, now());
        return secret.token.value;
      } });
      let name: unknown = null;
      try { name = (await reader.json("/userprofile-service/userprofile/settings") as { displayName?: unknown } | null)?.displayName; } catch (e) {
        if (!(e instanceof GarminError) || (e.reason !== "forbidden" && e.reason !== "unsupported")) throw e;
      }
      // Recognises the same account later without keeping its name.
      let account: string | null = null;
      try { account = typeof name === "string" && name ? createHmac("sha256", vault.master(true)).update(name).digest("hex") : null; } catch { throw new GarminError("storage"); }
      const known = old.account && db.prepare("SELECT 1 FROM import_job WHERE source_type='garmin_api' LIMIT 1").get();
      if (known && account && account !== old.account && input.otherAccount !== true) throw new ConnectError("account");
      // The file must exist first, so a key equal to that of the deployment is stored as well.
      try { writePrivate(join(cfg.dataDir, "garmin.enc"), seal(vault.master(true), KEY_CONTEXT, Buffer.from(JSON.stringify(secret)))); } catch { throw new GarminError("storage"); }
      const again = !!old.connectedAt;
      save({ ...old, off: false, connectedAt: old.connectedAt ?? now(), validatedAt: now(), error: null, failures: 0, next: now(), checkedOn: null, historyFrom: history, keepFiles: input.keepFiles === true,
        keyExpires: days === null ? null : addDays(end, days as number), account: account ?? old.account });
      db.prepare("UPDATE wearable_dataset SET retry_at=NULL WHERE provider='garmin'").run();
      event(again ? "new_key" : "connect");
    } catch (e) {
      if (e instanceof ConnectError) throw e;
      throw new ConnectError(e instanceof GarminError ? (e.reason === "stopped" ? "offline" : e.reason) : "storage");
    } finally {
      busy = false;
    }
    void tick().catch(() => console.error("Garmin sync unavailable"));
  }

  function settings(input: Record<string, unknown>): void {
    if (!connected()) throw new ConnectError("input");
    const patch: Partial<State> = {};
    if (input.historyFrom !== undefined) {
      if (typeof input.historyFrom !== "string" || !isDate(input.historyFrom) || input.historyFrom < FIRST_DATE || input.historyFrom > today()) throw new ConnectError("input");
      patch.historyFrom = input.historyFrom;
      patch.next = now();
    }
    if (input.keepFiles !== undefined) {
      if (typeof input.keepFiles !== "boolean") throw new ConnectError("input");
      patch.keepFiles = input.keepFiles;
    }
    change(patch);
  }

  /** Stops and forgets the key. Imported data stays; the key itself is deleted at Garmin by the owner. */
  function disconnect(): void {
    if (!vault) return;
    running?.abort();
    vault.remove();
    const { historyFrom, keepFiles, account } = load();
    save({ ...blank(), historyFrom, keepFiles, account, off: true });
    event("disconnect");
  }
  function purge(confirm: unknown): Record<string, number> {
    if (confirm !== "Garmin") throw new ConnectError("input");
    if (busy || connected()) throw new ConnectError("busy");
    const removed = purgeProvider(db, tz, cfg.rawDir, "garmin");
    save({ ...blank(), off: true });
    event("remove_data");
    return removed;
  }

  /** For the owner's screen. Never a key, a token or an account. */
  function status() {
    const { account: _never, ...s } = load(), all = rows(), on = connected();
    const share = (from: string | null) => {
      if (!s.historyFrom || !from) return 0;
      const whole = Date.parse(today()) - Date.parse(s.historyFrom);
      return whole <= 0 ? 1 : Math.min(1, Math.max(0, (Date.parse(today()) - Date.parse(from)) / whole));
    };
    return {
      enabled: !!cfg.garmin, available: !!vault, connected: on, fromDeployment: !!vault?.fromDeployment(), busy, ...s,
      hasData: db.prepare("SELECT 1 FROM import_job WHERE source_type='garmin_api' LIMIT 1").get() !== undefined,
      filesWaiting: on ? waitingFiles().length : 0, removedPeriods: deletedPeriods(db).count,
      datasets: [...DATASETS, { ...FILES, current: false as boolean | undefined }].map((d) => {
        const r = all.get(d.name);
        return { name: d.name, state: r?.state ?? "waiting", from: r?.done_from ?? null, newest: r?.newest_utc ?? null, lastAttempt: r?.last_attempt ?? null, lastSuccess: r?.last_success ?? null, retryAt: r?.retry_at ?? null, error: r?.error ?? null,
          requests: r?.requests ?? 0, added: r?.added ?? 0, updated: r?.updated ?? 0, unchanged: r?.unchanged ?? 0, rejected: r?.rejected ?? 0, progress: d.name === FILES.name || d.current ? null : share(r?.done_from ?? null) };
      }),
    };
  }

  const scheduled = () => { void tick().catch(() => console.error("Garmin scheduler unavailable")); };
  return {
    status, connect, settings, disconnect, purge, tick,
    start() { if (!vault || timer) return; timer = setInterval(scheduled, 30_000); timer.unref(); scheduled(); },
    stop() { shutdown.abort(); clearInterval(timer); },
  };
}
