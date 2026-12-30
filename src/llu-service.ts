import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, isAbsolute, sep } from "node:path";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { createLluClient, LluError, parseGraph, startLluPoller, type FetchFn, type LluConfig } from "./importers/librelinkup.ts";

// The key lives outside the data/backup volume. No secret is part of SQL, imports or API responses.
const context = Buffer.from("glidepath/llu/1");
function key(file: string, create: boolean) {
  if (create && !existsSync(file)) writeFileSync(file, randomBytes(32), { flag: "wx", mode: 0o600 });
  const bytes = readFileSync(file);
  if (bytes.length !== 32) throw new Error("invalid key");
  return bytes;
}

function seal(file: string, keyFile: string, account: LluConfig) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(keyFile, true), nonce);
  cipher.setAAD(context);
  const data = Buffer.concat([cipher.update(JSON.stringify(account), "utf8"), cipher.final()]);
  const tmp = file + "." + randomBytes(8).toString("hex");
  try {
    writeFileSync(tmp, Buffer.concat([nonce, cipher.getAuthTag(), data]), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}

function unseal(file: string, keyFile: string): LluConfig {
  const data = readFileSync(file);
  const cipher = createDecipheriv("aes-256-gcm", key(keyFile, false), data.subarray(0, 12));
  cipher.setAAD(context);
  cipher.setAuthTag(data.subarray(12, 28));
  const account = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8"));
  if (!account.email || !account.password || !/^[a-f0-9]{64}$/.test(account.patientHash) || account.intervalMin !== 1)
    throw new Error("invalid account");
  return account;
}

function failure(err: unknown) {
  if (!(err instanceof LluError)) return "unavailable";
  if (err.message.includes("rate limited")) return "limited";
  if (err.message.includes("needs action")) return "action";
  if (err.message.includes("no shared")) return "missing";
  if (err.message.includes("more than one")) return "multiple";
  if (err.message.includes("connection changed")) return "changed";
  if (/login failed|unauthorized|API status 2$/.test(err.message)) return "invalid";
  return "unavailable";
}

export type LluService = ReturnType<typeof createLluService>;

/** One authenticated owner and one worker per single-user instance. An operator-provided account takes precedence. */
export function createLluService(db: Db, cfg: Config, fetchFn: FetchFn = fetch) {
  const managed = !!cfg.llu;
  const owner = cfg.access ? cfg.access.allowedEmails.length === 1 : !!(cfg.authUser && cfg.authPassword);
  const rel = cfg.lluKeyDir && relative(resolve(cfg.dataDir), resolve(cfg.lluKeyDir));
  const separate = rel && (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel));
  const keyFile = !managed && owner && separate && cfg.lluKeyDir ? join(cfg.lluKeyDir, "follower.key") : null;
  const file = join(cfg.dataDir, "follower.enc");
  let worker: ReturnType<typeof startLluPoller> | null = null;
  let busy = false, stopped = false, locked = false;
  let retryAt = 0;
  let pending: ReturnType<typeof createLluClient> | null = null;
  if (cfg.llu) worker = startLluPoller(db, cfg.llu, cfg.rawDir, cfg.timeZone, fetchFn);
  else if (keyFile && existsSync(file)) {
    try {
      const account = unseal(file, keyFile);
      worker = startLluPoller(db, account, cfg.rawDir, cfg.timeZone, fetchFn);
      cfg.llu = account;
    } catch { locked = true; }
  }

  function status() {
    return { enabled: !!worker, managed, canSetup: !!keyFile, locked, intervalMin: cfg.llu?.intervalMin ?? 1,
      state: worker?.state() ?? null };
  }

  async function connect(body: Record<string, unknown>) {
    if (!keyFile || stopped) return { error: "disabled" };
    if (busy || worker) return { error: "busy" };
    if (retryAt > Date.now()) return { error: "limited", retryAt };
    const { email, password } = body;
    if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email.trim()) ||
        typeof password !== "string" || !password || password.length > 1024) return { error: "invalid" };
    busy = true;
    const account: LluConfig = { email: email.trim(), password, region: "eu", intervalMin: 1 };
    try {
      const client = createLluClient(account, fetchFn);
      pending = client;
      const graph = await client.fetchGraph();
      if (stopped) return { error: "disabled" };
      if (!client.patientHash || !parseGraph(graph).readings.some(r => r.measuredAtUtc <= Date.now())) return { error: "empty" };
      account.region = client.region;
      account.patientHash = client.patientHash;
      try {
        seal(file, keyFile, account);
        worker = startLluPoller(db, account, cfg.rawDir, cfg.timeZone, fetchFn, { client, body: graph });
        await worker.tick(); // Import the verified response without a second login.
        if (worker.state().lastError) {
          worker.stop();
          worker = null;
          rmSync(file, { force: true });
          return { error: "storage" };
        }
        cfg.llu = account;
        locked = false;
        return { ok: true, ...status() };
      } catch { return { error: "storage" }; }
    } catch (e) {
      const error = failure(e);
      retryAt = Date.now() + 1000 * Math.max(error === "limited" ? 60 : 10, e instanceof LluError ? e.retryAfterS ?? 0 : 0);
      return { error, retryAt };
    } finally { busy = false; pending = null; }
  }

  function disconnect() {
    if (!keyFile || stopped) return { error: "disabled" };
    if (busy) return { error: "busy" };
    try {
      rmSync(file, { force: true });
      worker?.stop();
      worker = null;
      cfg.llu = null;
      locked = false;
      db.prepare("DELETE FROM connector_state WHERE name IN ('librelinkup','sensor_review')").run();
      return { ok: true, ...status() };
    } catch { return { error: "storage" }; }
  }
  return { status, connect, disconnect, stop() { stopped = true; pending?.stop(); worker?.stop(); } };
}
