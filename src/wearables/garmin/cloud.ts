/**
 * The only place that talks to Garmin: the official Garmin Connect Personal API, one fixed host, reading only
 * (docs/garmin.md). Errors carry a reason and never a key, token, address or response text.
 */
export const GARMIN_API = "https://personal.connectapi.garmin.com";
export const GARMIN_KEY_PAGE = "https://connect.garmin.com/app/settings/personalApiToken";
export type RemoteFetch = (url: string, options: RequestInit) => Promise<Response>;
export type Reason = "key" | "limited" | "forbidden" | "unsupported" | "invalid" | "offline" | "storage" | "stopped";
export class GarminError extends Error {
  readonly reason: Reason;
  readonly retrySeconds: number;
  constructor(reason: Reason, retrySeconds = 0) { super(reason); this.reason = reason; this.retrySeconds = retrySeconds; }
}
export interface Token { value: string; expires: number }

const HOUR = 3_600_000, MAX_JSON = 12 * 1024 * 1024;
const AGENT = "GlidePath/1.0";

/** Trims what a paste adds. A key is one visible word; its exact form is up to Garmin. */
export function cleanKey(input: unknown): string {
  const key = typeof input === "string" ? input.trim() : "";
  if (key.length < 16 || key.length > 4096 || !/^[\x21-\x7e]+$/.test(key)) throw new GarminError("key");
  return key;
}

async function read(r: Response, max: number): Promise<Buffer> {
  if (Number(r.headers.get("content-length") ?? 0) > max) { await r.body?.cancel().catch(() => {}); throw new GarminError("invalid"); }
  if (!r.body) return Buffer.alloc(0);
  const parts: Uint8Array[] = [], reader = r.body.getReader();
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts);
      n += value.length;
      if (n > max) throw new GarminError("invalid");
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
/** Retry-After as seconds or as a date. */
export function retryAfter(h: string | null, now: number): number {
  if (!h) return 0;
  const s = /^\d+$/.test(h.trim()) ? Number(h) : (Date.parse(h) - now) / 1000;
  return Number.isFinite(s) ? Math.min(86_400, Math.max(0, Math.ceil(s))) : 0;
}
async function call(http: RemoteFetch, url: string, init: RequestInit, signal: AbortSignal, ms: number): Promise<Response> {
  try {
    return await http(url, { ...init, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) });
  } catch {
    throw new GarminError(signal.aborted ? "stopped" : "offline");
  }
}
const drop = async (r: Response): Promise<void> => { await r.body?.cancel().catch(() => {}); };

/** Exchanges the key for a token of at most 24 hours. The expiry inside it only decides when to renew. */
export async function exchangeKey(http: RemoteFetch, key: string, signal: AbortSignal, now: number): Promise<Token> {
  const r = await call(http, GARMIN_API + "/personalapitoken-service/personal-api/personal-api-key/token",
    { method: "POST", headers: { Authorization: "ApiKey " + key, Accept: "*/*", "User-Agent": AGENT } }, signal, 20_000);
  if (!r.ok) {
    await drop(r);
    if (r.status === 429) throw new GarminError("limited", retryAfter(r.headers.get("retry-after"), now));
    throw new GarminError([400, 401, 403, 404].includes(r.status) ? "key" : "offline");
  }
  const value = (await read(r, 64 * 1024)).toString("utf8").trim().replace(/^"|"$/g, "");
  if (!/^[\w-]+\.[\w-]+\.[\w-]*$/.test(value)) throw new GarminError("invalid");
  let exp = NaN;
  try { exp = Number((JSON.parse(Buffer.from(value.split(".")[1]!, "base64url").toString("utf8")) as { exp?: unknown }).exp) * 1000; } catch { /* handled below */ }
  // Without a usable time the token is renewed after an hour, and after a refusal in any case.
  return { value, expires: Number.isFinite(exp) ? Math.min(exp, now + 24 * HOUR) : now + HOUR };
}

export interface GarminReader {
  /** Parsed JSON, or null when Garmin has nothing for this question. */
  json(path: string, query?: Record<string, string | number | boolean>): Promise<unknown>;
  file(path: string, max: number): Promise<Buffer | null>;
  readonly requests: number;
}

export interface ReaderOptions {
  http: RemoteFetch; signal: AbortSignal; now: () => number;
  /** A valid token; `renew` asks for a new one after a refusal. */
  token: (renew: boolean) => Promise<string>;
  /** Pause between requests, and how long to wait before the one repeat after a hiccup. */
  wait: (ms: number) => Promise<void>;
}

/** One request at a time. A server error is repeated twice, a refused token renewed once, a limit stops the run. */
export function createReader({ http, signal, now, token, wait }: ReaderOptions): GarminReader {
  let requests = 0, renewed = false;
  async function get(path: string, query: Record<string, string | number | boolean>, accept: string, max: number, ms: number): Promise<Buffer | null> {
    if (!/^\/[a-z]+-service\/[\w./-]+$/.test(path) || path.includes("..")) throw new GarminError("invalid");
    const url = new URL(GARMIN_API + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    for (let tries = 0; ;) {
      if (signal.aborted) throw new GarminError("stopped");
      const bearer = await token(false);
      if (requests) await wait(200 + Math.random() * 100);
      requests++;
      let r: Response;
      try {
        r = await call(http, url.href, { headers: { Authorization: "Bearer " + bearer, Accept: accept, "User-Agent": AGENT } }, signal, ms);
      } catch (e) {
        if (!(e instanceof GarminError) || e.reason !== "offline" || ++tries > 2) throw e;
        await wait(1000 * 2 ** tries * (0.75 + Math.random() / 2));
        continue;
      }
      if (r.status === 200) return read(r, max);
      await drop(r);
      if (r.status === 204) return null;
      if (r.status === 429) throw new GarminError("limited", retryAfter(r.headers.get("retry-after"), now()));
      if (r.status === 401) {
        if (renewed) throw new GarminError("key");
        renewed = true;
        await token(true);
        continue;
      }
      if (r.status === 403) throw new GarminError("forbidden");
      if (r.status === 404 || r.status === 400) throw new GarminError("unsupported");
      if (r.status < 500 || ++tries > 2) throw new GarminError("offline");
      await wait(1000 * 2 ** tries * (0.75 + Math.random() / 2));
    }
  }
  return {
    async json(path, query = {}) {
      const b = await get(path, query, "application/json", MAX_JSON, 35_000);
      if (!b?.length) return null;
      try { return JSON.parse(b.toString("utf8")) as unknown; } catch { throw new GarminError("invalid"); }
    },
    file: (path, max) => get(path, {}, "*/*", max, 90_000),
    get requests() { return requests; },
  };
}
