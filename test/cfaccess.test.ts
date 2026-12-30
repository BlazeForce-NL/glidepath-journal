import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAccessVerifier } from "../src/cfaccess.ts";
import { createApp } from "../src/server.ts";
import { openDb } from "../src/db.ts";
import type { Config } from "../src/config.ts";

const TEAM = "example.cloudflareaccess.com";
const AUD = "aud-tag-123";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as { n: string; e: string; kty: string }), kid: "k1" };
const fetchKeys = async () => [jwk];

function sign(payload: Record<string, unknown>, key: KeyObject = privateKey, kid = "k1"): string {
  const h = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const s = createSign("RSA-SHA256").update(`${h}.${p}`).sign(key).toString("base64url");
  return `${h}.${p}.${s}`;
}
const now = Math.floor(Date.now() / 1000);
const good = { iss: `https://${TEAM}`, aud: [AUD], sub: "u1", email: "me@example.com", exp: now + 600, nbf: now - 10 };

test("Access verifier accepts a valid token and rejects tampering", async () => {
  const verify = createAccessVerifier({ teamDomain: TEAM, audience: AUD }, fetchKeys);
  assert.deepEqual(await verify(sign(good)), { sub: "u1", email: "me@example.com" });
  assert.equal(await verify(undefined), null);
  assert.equal(await verify("garbage"), null);
  assert.equal(await verify(sign({ ...good, aud: ["other"] })), null);
  assert.equal(await verify(sign({ ...good, iss: "https://evil.cloudflareaccess.com" })), null);
  assert.equal(await verify(sign({ ...good, exp: now - 3600 })), null);
  assert.equal(await verify(sign(good, other.privateKey)), null);
  assert.equal(await verify(sign(good, privateKey, "unknown")), null);
  const [h, , s] = sign(good).split(".");
  const forged = Buffer.from(JSON.stringify({ ...good, email: "attacker@example.com" })).toString("base64url");
  assert.equal(await verify(`${h}.${forged}.${s}`), null);
});

test("server returns 403 without a valid Access token, except /healthz", async () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-access-"));
  const db = openDb(join(dir, "t.db"));
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: "Europe/Amsterdam", authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, mcp: null, llu: null,
    access: { teamDomain: TEAM, audience: AUD, allowedEmails: ["me@example.com"] },
  };
  const app = createApp(db, cfg, createAccessVerifier({ teamDomain: TEAM, audience: AUD }, fetchKeys));
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const get = (path: string, token?: string) =>
    fetch(`http://127.0.0.1:${port}${path}`, { headers: token ? { "cf-access-jwt-assertion": token } : {} });
  try {
    assert.equal((await get("/healthz")).status, 200);
    assert.equal((await get("/api/activities")).status, 403);
    assert.equal((await get("/api/activities", "x.y.z")).status, 403);
    assert.equal((await get("/api/activities", sign({ ...good, email: "someone@else.com" }))).status, 403);
    assert.equal((await get("/api/activities", sign(good))).status, 200);
  } finally {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("upload endpoint imports a file behind Access, rejects CSRF-ish requests and is idempotent", async () => {
  const { libreCsv } = await import("./helpers.ts");
  const dir = mkdtempSync(join(tmpdir(), "glidepath-upload-"));
  const db = openDb(join(dir, "t.db"));
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: "Europe/Amsterdam", authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, mcp: null, llu: null,
    access: { teamDomain: TEAM, audience: AUD, allowedEmails: [] },
  };
  const app = createApp(db, cfg, createAccessVerifier({ teamDomain: TEAM, audience: AUD }, fetchKeys));
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const body = libreCsv([
    { ts: "11-12-2026 18:45", type: 0, historic: "7,0" },
    { ts: "11-12-2026 19:00", type: 0, historic: "7,4" },
  ]);
  const post = (headers: Record<string, string>) =>
    fetch(`http://127.0.0.1:${port}/api/import?name=../../etc/LibreView.csv`, { method: "POST", headers, body });
  const ok = { "cf-access-jwt-assertion": sign(good), "x-glidepath-import": "1" };
  try {
    assert.equal((await post({ "x-glidepath-import": "1" })).status, 403);
    assert.equal((await post({ "cf-access-jwt-assertion": sign(good) })).status, 400);
    assert.equal((await post({ ...ok, origin: "https://evil.example" })).status, 403);
    const r1 = await post(ok);
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as { rowsNew: number; fileName: string };
    assert.equal(j1.rowsNew, 2);
    assert.equal(j1.fileName, "LibreView.csv");
    const j2 = (await (await post(ok)).json()) as { rowsNew: number; rowsDuplicate: number };
    assert.equal(j2.rowsNew, 0);
    assert.equal(j2.rowsDuplicate, 2);
    const bad = await fetch(`http://127.0.0.1:${port}/api/import?name=x.txt`, { method: "POST", headers: ok, body: "hello" });
    assert.equal(bad.status, 422);
  } finally {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
