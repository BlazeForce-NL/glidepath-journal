import { test, type TestContext } from "node:test";
import { createServer } from "node:http";
import type { Config } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { createLluService } from "../src/llu-service.ts";
import { monitor } from "../src/monitor.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { createLluClient, dropRedundantLluFiles, importLluGraph, LluError, parseGraph, parseUsTimestamp, startLluPoller } from "../src/importers/librelinkup.ts";
import { importFile } from "../src/importers/index.ts";
import { createHash } from "node:crypto";
import { verifyBackup } from "../src/backup.ts";
import { getTimeline, listActivities, listImports, resolveReadings } from "../src/timeline.ts";
import { libreCsv, suuntoJson } from "./helpers.ts";

const TZ = "Europe/Amsterdam";
const PATIENT = "11111111-2222-4333-8444-555555555555";

/** Synthetic graph response in the shape the follower API returns. No real data. */
function graph(points: [string, number][], current?: [string, number]) {
  const m = ([ft, mg]: [string, number]) => ({ FactoryTimestamp: ft, Timestamp: ft, ValueInMgPerDl: mg, Value: mg, type: 0, isHigh: false, isLow: false, SerialNumber: "SENSOR123" });
  return {
    status: 0,
    data: {
      connection: { id: "c", patientId: PATIENT, firstName: "Test", lastName: "Persoon", targetLow: 70, targetHigh: 180, uom: 1, glucoseMeasurement: current ? { ...m(current), TrendArrow: 3 } : undefined },
      activeSensors: [{ sensor: { sn: "SENSOR123" } }],
      graphData: points.map(m),
    },
  };
}

function fakeFetch(routes: Record<string, (init: RequestInit) => { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
    const path = new URL(url).pathname;
    const key = Object.keys(routes).find((k) => url.startsWith(k) || path === k);
    if (!key) return new Response("not found", { status: 404 });
    const r = routes[key]!(init);
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: r.headers });
  };
  return { fn, calls };
}

const LOGIN_OK = { status: 0, data: { user: { id: "user-1" }, authTicket: { token: "tok", expires: Math.floor(Date.now() / 1000) + 3600, duration: 3600 } } };

test("parses the US timestamp format the API uses", () => {
  assert.deepEqual(parseUsTimestamp("12/11/2026 7:15:00 PM"), { month: 12, day: 11, year: 2026, hour: 19, minute: 15, second: 0 });
  assert.deepEqual(parseUsTimestamp("1/2/2027 12:05:00 AM")?.hour, 0);
  assert.deepEqual(parseUsTimestamp("1/2/2027 12:05:00 PM")?.hour, 12);
  assert.equal(parseUsTimestamp("2026-12-11 19:15"), null);
});

test("client follows the region redirect, sends account-id and reads the single connection", async () => {
  const f = fakeFetch({
    "https://api-eu.libreview.io/llu/auth/login": () => ({ body: { status: 0, data: { redirect: true, region: "eu2" } } }),
    "https://api-eu2.libreview.io/llu/auth/login": () => ({ body: LOGIN_OK }),
    "https://api-eu2.libreview.io/llu/connections/": () => ({ body: graph([["12/11/2026 6:00:00 PM", 126]]) }),
    "https://api-eu2.libreview.io/llu/connections": () => ({ body: { status: 0, data: [{ patientId: PATIENT }] } }),
  });
  const c = createLluClient({ email: "f@example.com", password: "pw", region: "eu", intervalMin: 15 }, f.fn);
  const body = await c.fetchGraph();
  assert.equal(c.region, "eu2");
  assert.equal(parseGraph(body).readings.length, 1);
  const graphCall = f.calls.at(-1)!;
  assert.match(graphCall.url, new RegExp(`/llu/connections/${PATIENT}/graph$`));
  assert.equal(graphCall.headers.authorization, "Bearer tok");
  assert.match(graphCall.headers["account-id"]!, /^[0-9a-f]{64}$/);
  assert.equal(graphCall.headers.product, "llu.android");
});

test("client reports terms-of-use steps, rate limits and missing connections clearly", async () => {
  const tou = fakeFetch({ "https://api-eu.libreview.io/llu/auth/login": () => ({ body: { status: 4, data: { step: { type: "tou" } } } }) });
  await assert.rejects(createLluClient({ email: "a", password: "b", region: "eu", intervalMin: 15 }, tou.fn).fetchGraph(), LluError);

  const limited = fakeFetch({ "https://api-eu.libreview.io/llu/auth/login": () => ({ status: 429, headers: { "retry-after": "120" } }) });
  await assert.rejects(createLluClient({ email: "a", password: "b", region: "eu", intervalMin: 15 }, limited.fn).fetchGraph(), (e: unknown) => e instanceof LluError && e.retryAfterS === 120);

  const none = fakeFetch({
    "https://api-eu.libreview.io/llu/auth/login": () => ({ body: LOGIN_OK }),
    "https://api-eu.libreview.io/llu/connections": () => ({ body: { status: 0, data: [] } }),
  });
  await assert.rejects(createLluClient({ email: "a", password: "b", region: "eu", intervalMin: 15 }, none.fn).fetchGraph(), /no shared connection/);
});

test("import is idempotent across overlapping polls and keeps provenance without names", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-llu-"));
  const db = openDb(join(dir, "t.db"));
  const rawDir = join(dir, "raw");
  try {
    const g1 = graph([["12/12/2026 8:00:00 AM", 108], ["12/12/2026 8:15:00 AM", 117], ["12/12/2026 8:30:00 AM", 9999]], ["12/12/2026 8:31:00 AM", 120]);
    const r1 = importLluGraph(db, g1, rawDir, TZ);
    assert.deepEqual({ ...r1, jobId: r1.jobId !== null }, { jobId: true, rowsNew: 3, rowsDuplicate: 0, rowsRejected: 1 });
    // Same poll again: nothing new, no new job.
    assert.equal(importLluGraph(db, g1, rawDir, TZ).jobId, null);
    // Overlapping next poll adds only the new point.
    const g2 = graph([["12/12/2026 8:15:00 AM", 117], ["12/12/2026 8:45:00 AM", 126]]);
    assert.equal(importLluGraph(db, g2, rawDir, TZ).rowsNew, 1);

    const rows = db.prepare("SELECT series, measured_at_utc AS t, value_mmol_l AS v, offset_source, source_unit FROM glucose_reading ORDER BY t").all() as Record<string, unknown>[];
    assert.equal(rows.length, 4);
    assert.deepEqual({ ...rows[0] }, { series: "llu", t: Date.UTC(2026, 11, 12, 8, 0), v: 6.0, offset_source: "explicit", source_unit: "mg/dL" });

    // The measurement itself is in source_record; a poll every minute must not leave a file every minute.
    assert.equal(existsSync(rawDir), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM import_job WHERE raw_deleted_at IS NULL").get()!.n, 0);
    const payloads = db.prepare("SELECT payload_json FROM source_record").all() as { payload_json: string }[];
    assert.ok(payloads.every(({ payload_json: p }) => !p.includes("Persoon") && !p.includes(PATIENT) && !p.includes("SENSOR123")));
    const jobs = db.prepare("SELECT source_type, importer_version FROM import_job").all() as Record<string, string>[];
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0]!.source_type, "librelinkup");
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("files of earlier polls go only when the database can rebuild them exactly", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-llu-"));
  const db = openDb(join(dir, "t.db"));
  const rawDir = join(dir, "raw");
  try {
    mkdirSync(rawDir);
    // Three polls as an older version stored them: job row plus a file, raw_deleted_at empty.
    const start = Date.UTC(2026, 11, 12, 8, 0);
    const files = ["8:00:00", "8:01:00", "8:02:00"].map((time, i) => {
      const { jobId } = importLluGraph(db, graph([[`12/12/2026 ${time} AM`, 108 + i], [`12/12/2026 ${time.replace(/00$/, "30")} AM`, 109 + i]]), rawDir, TZ, start + 3600_000);
      const payloads = db.prepare("SELECT payload_json AS p FROM source_record WHERE import_job_id = ? ORDER BY id").all(jobId!) as { p: string }[];
      const text = JSON.stringify({ data: { graphData: payloads.map((x) => JSON.parse(x.p)) } });
      const { path, sha } = db.prepare("SELECT raw_path AS path, file_sha256 AS sha FROM import_job WHERE id = ?").get(jobId!) as { path: string; sha: string };
      assert.equal(createHash("sha256").update(text).digest("hex"), sha, "same hash as the file format of older versions");
      writeFileSync(path, text);
      return path;
    });
    db.exec("UPDATE import_job SET raw_deleted_at = NULL");
    // One measurement of the last poll is no longer in the database: its file is the only full copy.
    db.exec("DELETE FROM glucose_reading WHERE id = (SELECT MAX(id) FROM glucose_reading); DELETE FROM source_record WHERE id = (SELECT MAX(id) FROM source_record)");
    writeFileSync(join(rawDir, "other.csv"), "original");

    const first = dropRedundantLluFiles(db, rawDir, 0, start, 2);
    assert.equal(first.removed, 2);
    const second = dropRedundantLluFiles(db, rawDir, first.last!, start, 2);
    assert.equal(second.removed, 0);
    assert.equal(dropRedundantLluFiles(db, rawDir, second.last!, start, 2).last, null);
    assert.deepEqual(files.map((f) => existsSync(f)), [false, false, true]);
    assert.ok(existsSync(join(rawDir, "other.csv")));
    const check = verifyBackup(join(dir, "t.db"), rawDir);
    assert.deepEqual([check.ok, check.rawFiles, check.problems], [true, 1, []]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("import history adds up automatic imports per day and keeps uploads visible", () => {
  const db = openDb(":memory:");
  const add = db.prepare(`INSERT INTO import_job (source_type, file_name, file_sha256, raw_path, importer_version, imported_at, status, rows_total, rows_new, rows_duplicate, rows_rejected)
    VALUES (?, ?, 'x', 'x', '1', ?, ?, 48, ?, 40, ?)`);
  const now = Date.UTC(2026, 11, 24, 12, 0);
  const DAY = 86_400_000;
  add.run("libreview_csv", "export.csv", now - 30 * DAY, "ok", 500, 0);
  for (let d = 9; d >= 0; d--) {
    for (let i = 0; i < 200; i++) add.run("librelinkup", "poll", now - d * DAY - (200 - i) * 60_000, d === 0 && i === 5 ? "partial" : "ok", 1, d === 0 && i < 9 ? 2 : 0);
    add.run("suunto_api", "Suunto-hourly", now - d * DAY, "ok", 3, 0);
  }
  add.run("suunto_api", "mcp:import_suunto_data", now, "ok", 4, 0);
  const rows = listImports(db, TZ, now);
  assert.equal(rows.length, 7 + 7 + 2);
  const llu = rows.filter((r) => r.sourceType === "librelinkup");
  assert.deepEqual(llu.map((r) => [r.runs, r.rowsNew, r.rowsDuplicate]), Array(7).fill([200, 200, null]));
  assert.deepEqual([llu[0]!.status, llu[0]!.rowsRejected, llu[1]!.status], ["partial", 2, "ok"]);
  assert.deepEqual(rows.filter((r) => r.runs === null).map((r) => r.fileName), ["mcp:import_suunto_data", "export.csv"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM import_job").get()!.n, 2012);
  db.close();
});

test("LibreView historic values win; LibreLinkUp only fills gaps on the timeline", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-llu-"));
  const db = openDb(join(dir, "t.db"));
  const opts = { rawDir: join(dir, "raw"), timeZone: TZ };
  try {
    const lv = join(dir, "lv.csv");
    // Local 19:00 and 19:15 = 18:00 and 18:15 UTC.
    writeFileSync(lv, libreCsv([{ ts: "11-12-2026 19:00", type: 0, historic: "7,4" }, { ts: "11-12-2026 19:15", type: 0, historic: "6,8" }]));
    importFile(db, lv, opts);
    // LLU has the same two points (slightly shifted) plus 18:30 and 18:45 UTC.
    importLluGraph(db, graph([["12/11/2026 6:01:00 PM", 133], ["12/11/2026 6:16:00 PM", 122], ["12/11/2026 6:31:00 PM", 110], ["12/11/2026 6:46:00 PM", 100]]), opts.rawDir, TZ);
    const w = join(dir, "w.json");
    writeFileSync(w, suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 600, hrHz: () => 2.5 }));
    importFile(db, w, opts);
    const tl = getTimeline(db, listActivities(db)[0]!.id, 30, 60)!;
    assert.deepEqual(tl.glucose.historic.map(([t, v]) => [new Date(t).toISOString().slice(11, 16), v]), [
      ["18:00", 7.4], ["18:15", 6.8], ["18:31", 6.1], ["18:46", 5.5],
    ]);
    assert.equal(tl.glucose.lluPoints, 2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("poller records failures with backoff and never stores the password", async () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-llu-"));
  const db = openDb(join(dir, "t.db"));
  try {
    const f = fakeFetch({ "https://api-eu.libreview.io/llu/auth/login": () => ({ body: { status: 2, error: { message: "notAuthenticated" } } }) });
    const p = startLluPoller(db, { email: "f@example.com", password: "s3cret-pass", region: "eu", intervalMin: 15 }, join(dir, "raw"), TZ, f.fn);
    await p.tick();
    p.stop();
    const st = p.state();
    assert.equal(st.consecutiveFailures, 1);
    assert.ok(st.lastError);
    const row = db.prepare("SELECT state_json FROM connector_state").get() as { state_json: string };
    assert.ok(!row.state_json.includes("s3cret") && !row.state_json.includes("f@example.com"));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const follower = { email: "private@example.test", password: "example-secret-value", region: "eu", intervalMin: 1 };
const past = new Date(Date.now() - 10 * 60_000);
const stamp = past.toLocaleDateString("en-US", { timeZone: "UTC" }) + " " + past.toLocaleTimeString("en-US", { timeZone: "UTC" });
const routes = {
  "/llu/auth/login": () => ({ body: LOGIN_OK }),
  "/llu/connections": () => ({ body: { status: 0, data: [{ patientId: PATIENT }] } }),
  [`/llu/connections/${PATIENT}/graph`]: () => ({ body: graph([[stamp, 126]]) }),
};
const graphPath = `/llu/connections/${PATIENT}/graph`;

function sandbox(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "glidepath-follower-"));
  const dir = join(root, "data");
  const keys = join(root, "keys");
  mkdirSync(dir);
  mkdirSync(keys);
  const cfg: Config = {
    host: "127.0.0.1", port: 0, timeZone: TZ, rawDir: join(dir, "raw"), dbPath: join(dir, "db"), dataDir: dir,
    authUser: "owner", authPassword: "synthetic-server", targetLow: 3.9, targetHigh: 10,
    access: null, mcp: null, llu: null, lluKeyDir: keys,
  };
  const db = openDb(cfg.dbPath);
  const count = () => db.prepare("SELECT count(*) AS n FROM glucose_reading").get()!.n;
  t.after(() => { db.close(); rmSync(root, { force: true, recursive: true }); });
  return { cfg, db, count, file: join(dir, "follower.enc"), key: join(keys, "follower.key") };
}

test("single graph request per warm poll, one renewal for a 401 and no login replay on rejection", async () => {
  let n = 0;
  const f = fakeFetch({ ...routes, [graphPath]: () => ++n === 2 ? { status: 401 } : routes[graphPath]!() });
  const client = createLluClient(follower, f.fn);
  await client.fetchGraph();
  await client.fetchGraph();
  await client.fetchGraph();
  assert.deepEqual(f.calls.map(x => new URL(x.url).pathname), [
    "/llu/auth/login", "/llu/connections", graphPath, graphPath, "/llu/auth/login", "/llu/connections", graphPath, graphPath,
  ]);
  assert.equal(f.calls[4]!.headers.authorization, undefined);
  const rejected = fakeFetch({ "/llu/auth/login": () => ({ status: 401 }) });
  await assert.rejects(createLluClient(follower, rejected.fn).fetchGraph(), /unauthorized/);
  assert.equal(rejected.calls.length, 1);
});

test("rejects untrusted regions, mismatched and ambiguous connections and redirects without sending more credentials", async () => {
  assert.throws(() => createLluClient({ ...follower, region: "bad.example" }), /region/);
  const redirect = fakeFetch({ "/llu/auth/login": init => {
    assert.equal(init.redirect, "error");
    return { body: { data: { redirect: true, region: "eu.bad.example" } } };
  } });
  await assert.rejects(createLluClient(follower, redirect.fn).fetchGraph(), /region/);
  assert.equal(redirect.calls.length, 1);
  const other = fakeFetch({ ...routes, [graphPath]: () => ({ body: { data: { connection: { patientId: "different" } } } }) });
  await assert.rejects(createLluClient(follower, other.fn).fetchGraph(), /connection changed/);
  const many = fakeFetch({ ...routes, "/llu/connections": () => ({ body: { data: [{ patientId: PATIENT }, {}] } }) });
  await assert.rejects(createLluClient(follower, many.fn).fetchGraph(), /more than one/);
  const pinned = fakeFetch(routes);
  await assert.rejects(createLluClient({ ...follower, patientHash: "0".repeat(64) }, pinned.fn).fetchGraph(), /connection changed/);
  assert.equal(pinned.calls.length, 2);
});

test("rate limit and Retry-After survive a restart and suppress repeated requests", async t => {
  const { cfg, db } = sandbox(t);
  const f = fakeFetch({ "/llu/auth/login": () => ({ status: 430, headers: { "Retry-After": new Date(Date.now() + 300_000).toUTCString() } }) });
  const start = () => startLluPoller(db, follower, cfg.rawDir, TZ, f.fn);
  const p = start();
  await p.tick();
  assert.ok(p.state().nextAttemptAt! >= Date.now() + 295_000);
  p.stop();
  const next = start();
  await next.tick();
  next.stop();
  assert.equal(f.calls.length, 1);
});

test("one in-flight poll at a time and stopping prevents a delayed response from importing", async t => {
  const { cfg, db, count } = sandbox(t);
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(r => { release = r; });
  const started = new Promise<void>(r => { entered = r; });
  const f = fakeFetch(routes);
  const p = startLluPoller(db, follower, cfg.rawDir, TZ, async (url, init) => {
    if (url.endsWith("/graph")) { entered(); await blocked; assert.equal(init.signal?.aborted, true); }
    return f.fn(url, init);
  });
  const first = p.tick();
  await started;
  assert.equal(p.tick(), first);
  p.stop();
  release();
  await first;
  assert.equal(count(), 0);
  assert.equal(db.prepare("SELECT * FROM connector_state").get(), undefined);
});

test("minute graph keeps the tail immediately beyond CSV while reports count one value per quarter hour", () => {
  const t0 = Date.UTC(2026, 11, 12, 12);
  const values = Array.from({ length: 31 }, (_, i) => ({ series: "llu", t: t0 + i * 60_000, v: 5 + i / 10 }));
  const rows = [...values, { series: "historic", t: t0, v: 4 }];
  assert.deepEqual(resolveReadings(rows).rows.map(r => r.v), [4, 7.9, 8]);
  const live = resolveReadings(rows, true).rows;
  assert.equal(live.length, 31);
  assert.equal(live[0]?.v, 4);
  assert.equal(live[1]?.v, 5.1);
  assert.equal(live.at(-1)?.t, values.at(-1)?.t);
});

test("rejects invalid dates, future values and unexpected identifiers stored in measurement fields", t => {
  const { db, cfg } = sandbox(t);
  for (const bad of ["2/29/2025 1:00:00 AM", "12/01/2026 0:05:00 PM", "10/10/2025 11:60:00 AM"]) assert.equal(parseUsTimestamp(bad), null);
  const value = graph([["12/11/2026 6:00:00 PM", 126], ["12/12/2026 6:00:00 PM", 180]]);
  Object.assign(value.data.graphData[0]!, { Value: { name: "private-person" }, Timestamp: "private-person" });
  const result = importLluGraph(db, value, cfg.rawDir, TZ, Date.UTC(2026, 11, 12));
  assert.equal(result.rowsNew, 1);
  assert.equal(result.rowsRejected, 1);
  assert.equal(existsSync(cfg.rawDir), false);
  const stored = (db.prepare("SELECT group_concat(payload_json) AS p FROM source_record").get() as { p: string }).p;
  assert.doesNotMatch(stored, /private-person|12\/12\/2026/);
  assert.equal(db.prepare("SELECT local_timestamp FROM glucose_reading").get()?.local_timestamp, "");
});

test("only owner can set up. Account is sealed, survives restart, and disconnect retains measurements", async t => {
  const { db, cfg, key, file, count } = sandbox(t);
  const f = fakeFetch(routes);
  const service = createLluService(db, cfg, f.fn);
  const app = createApp(db, cfg, undefined, service);
  const server = createServer((req, res) => void app(req, res));
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { service.stop(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const url = base + "/api/v1/librelinkup";
  const credentials = { email: follower.email, password: follower.password };
  const auth = { Authorization: "Basic " + Buffer.from(`${cfg.authUser}:${cfg.authPassword}`).toString("base64") };
  const headers = { ...auth, "X-Glidepath-Action": "1", Origin: base, "Content-Type": "application/json" };
  const post = { method: "POST", headers, body: JSON.stringify(credentials) };
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  assert.equal((await fetch(url, { ...post, headers: auth })).status, 403);
  assert.equal((await fetch(url, { ...post, headers: { ...headers, Origin: "https://example.test" } })).status, 403);
  assert.equal((await fetch(url, { ...post, body: "x".repeat(5000) })).status, 413);
  assert.equal(f.calls.length, 0);
  const result = await fetch(url, post);
  assert.equal(result.status, 200);
  assert.equal(f.calls.length, 3);
  assert.equal(count(), 1);
  assert.equal(cfg.llu?.intervalMin, 1);
  assert.equal(service.status().state?.consecutiveFailures, 0);
  const status = await (await fetch(base + "/api/connectors", { headers: auth })).text();
  const latest = await (await fetch(base + "/api/v1/glucose/latest", { headers: auth })).json() as
    { live: { staleMinutes: number }; latest: { t: number }; trend: string | null };
  assert.equal(latest.live.staleMinutes, 5);
  assert.equal(latest.latest.t, Math.floor(past.getTime() / 1000) * 1000);
  assert.equal(latest.trend, null);
  const snapshot = JSON.stringify(db.prepare("SELECT * FROM connector_state").all());
  const encrypted = readFileSync(file);
  assert.equal(readFileSync(key).length, 32);
  for (const payload of [await result.text(), status, snapshot, encrypted.toString("utf8")]) {
    for (const secret of [follower.email, follower.password, PATIENT, "Bearer tok"]) assert.ok(!payload.includes(secret));
  }
  service.stop();
  cfg.llu = null;
  const resumed = createLluService(db, cfg, f.fn);
  assert.equal(resumed.status().enabled, true);
  assert.equal(resumed.status().state?.lastSuccessAt, service.status().state?.lastSuccessAt);
  assert.equal((cfg.llu as Config["llu"])?.email, follower.email);
  resumed.stop();
  cfg.llu = null;
  encrypted[20] = encrypted[20]! ^ 1;
  writeFileSync(file, encrypted);
  const locked = createLluService(db, cfg, f.fn);
  assert.equal(locked.status().locked, true);
  assert.equal(locked.status().enabled, false);
  assert.ok("ok" in locked.disconnect());
  assert.equal(existsSync(file), false);
  assert.equal(count(), 1);
  assert.equal(f.calls.length, 3);
});

test("failed, unauthenticated, multi-owner or non-separated setup never creates stored credentials", async t => {
  const { db, cfg, key, file } = sandbox(t);
  const bad = fakeFetch({ "/llu/auth/login": () => ({ body: { status: 2, message: follower.password } }) });
  const closed = [{ ...cfg, authUser: null, authPassword: null }, { ...cfg, lluKeyDir: cfg.rawDir },
    { ...cfg, access: { teamDomain: "example.test", audience: "a", allowedEmails: ["a", "b"] } }];
  for (const configuration of closed) {
    const service = createLluService(db, configuration, bad.fn);
    assert.equal(service.status().canSetup, false);
    assert.equal((await service.connect(follower)).error, "disabled");
  }
  assert.equal(bad.calls.length, 0);
  const service = createLluService(db, cfg, bad.fn);
  assert.equal((await service.connect(follower)).error, "invalid");
  assert.equal((await service.connect(follower)).error, "limited");
  assert.equal(bad.calls.length, 1);
  assert.equal(service.status().enabled, false);
  assert.equal(existsSync(file) || existsSync(key), false);
});

test("a successful fetch of old values still triggers stalled detection after five minutes", async t => {
  const { db, cfg } = sandbox(t);
  const service = createLluService(db, cfg, fakeFetch(routes).fn);
  t.after(() => service.stop());
  await service.connect(follower);
  const source = monitor(db, cfg).sources.find(s => s.source === "llu");
  assert.equal(source?.limitMinutes, 5);
  assert.equal(source?.state, "stalled");
});

test("an empty graph or a failed first write does not leave a connected account", async t => {
  const { cfg, db, file } = sandbox(t);
  const empty = createLluService(db, cfg, fakeFetch({ ...routes, [graphPath]: () => ({ body: graph([]) }) }).fn);
  assert.equal((await empty.connect(follower)).error, "empty");
  assert.equal(existsSync(file), false);
  db.exec("CREATE TRIGGER disk_full BEFORE INSERT ON import_job BEGIN SELECT RAISE(ABORT, 'synthetic storage failure'); END");
  const failed = createLluService(db, cfg, fakeFetch(routes).fn);
  assert.equal((await failed.connect(follower)).error, "storage");
  assert.equal(failed.status().enabled, false);
  assert.equal(existsSync(file), false);
});

test("operator configuration cannot be overwritten by the UI", async t => {
  const { cfg, db, file } = sandbox(t);
  cfg.llu = { ...follower, intervalMin: 15 };
  const instance = createLluService(db, cfg, fakeFetch(routes).fn);
  t.after(() => instance.stop());
  assert.equal(instance.status().managed, true);
  assert.equal(instance.status().canSetup, false);
  assert.equal((await instance.connect(follower)).error, "disabled");
  assert.ok("error" in instance.disconnect());
  assert.equal(existsSync(file), false);
  assert.equal(instance.status().intervalMin, 15);
});
