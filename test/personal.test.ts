import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { monitor } from "../src/monitor.ts";
import { exportData } from "../src/privacy.ts";
import { importFile } from "../src/importers/index.ts";
import { libreCsv } from "./helpers.ts";

const now = Date.parse("2026-12-19T09:00:00Z");
const hour = 3600_000;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-personal-"));
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "test.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: "Europe/Amsterdam", authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10,
    llu: null, access: null, mcp: null,
  };
  const db = openDb(cfg.dbPath);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const state = (key: string, time = now) => monitor(db, cfg, time).sources.find(s => s.source === key)?.state;
  return { db, cfg, state };
}

test("monitor checks file measurement time and handles LibreLinkUp failures without leaking details", (t) => {
  const { db, cfg, state } = fixture(t);
  assert.equal(state("libre"), "empty");
  const path = join(cfg.dataDir, "data.csv");
  writeFileSync(path, libreCsv([{ ts: "19-12-2026 10:00", type: 0, historic: "6,0" }]));
  importFile(db, path, { timeZone: cfg.timeZone, rawDir: cfg.rawDir });
  assert.equal(state("libre"), "ok");
  assert.equal(state("libre", now + 36 * hour + 1), "late");
  cfg.llu = { email: "private", password: "private", region: "eu", intervalMin: 15 };
  assert.equal(state("llu"), "unknown");
  const write = db.prepare("INSERT OR REPLACE INTO connector_state VALUES ('librelinkup',?,?)");
  write.run(JSON.stringify({ lastError: "private", consecutiveFailures: 1 }), now);
  assert.equal(state("llu"), "failed");
  assert.ok(!JSON.stringify(monitor(db, cfg, now)).includes("private"));
  write.run(JSON.stringify({ lastSuccessAt: now, consecutiveFailures: 0 }), now);
  assert.equal(state("llu"), "stalled");
  db.prepare("UPDATE glucose_reading SET series='llu'").run();
  assert.equal(state("llu"), "ok");
  assert.equal(state("llu", now + 46 * 60000), "late");
  write.run("{", now);
  assert.equal(state("llu"), "unknown");
});

test("Suunto monitor uses successful imports, catches stale daily data and accepts rest days", (t) => {
  const { db, state } = fixture(t);
  assert.equal(state("suunto"), "empty");
  const job = db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status)
    VALUES ('suunto_api','a','test','a','1',?,?)`);
  const first = job.run(now, "ok");
  assert.equal(state("suunto"), "ok");
  assert.equal(state("suunto", now + 37 * hour), "late");
  db.prepare("INSERT INTO daily_wellness_all(date,import_job_id,updated_at) VALUES ('2026-12-16',?,?)").run(first.lastInsertRowid,now);
  assert.equal(state("suunto"), "stalled");
  db.exec("UPDATE daily_wellness_all SET date='2026-12-18'");
  assert.equal(state("suunto"), "ok");
  job.run(now, "partial");
  assert.equal(state("suunto"), "partial");
  job.run(now, "failed");
  assert.equal(state("suunto"), "failed");
  job.run(now, "ok");
  assert.equal(state("suunto"), "ok");
});

test("external archive and weekly restore have separate timestamps and fail closed", (t) => {
  const { cfg, state } = fixture(t);
  const path = join(cfg.dataDir, "offsite.json");
  assert.equal(state("backup"), "empty");
  writeFileSync(path, "{");
  assert.equal(state("backup"), "unknown");
  const sample = { archiveAt: now, copiedAt: now, restoredAt: now, restoreOk: true };
  writeFileSync(path, JSON.stringify(sample));
  assert.equal(state("backup"), "ok");
  assert.equal(state("backup", now + 49 * hour), "late");
  assert.equal(state("restore", now + 49 * hour), "ok");
  assert.equal(state("restore", now + 193 * hour), "late");
  writeFileSync(path, JSON.stringify({ ...sample, archiveAt: now + hour, restoreOk: false }));
  assert.equal(state("restore"), "failed");
  assert.equal(state("backup"), "unknown");
});

test("private feedback enforces CSRF, validates fields, reopens and deletes, excluded from period exports", async (t) => {
  const { db, cfg } = fixture(t);
  const app = createApp(db, cfg);
  const server = createServer((req, res) => void app(req, res));
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/`;
  const path = base + "feedback";
  const request = (method: string, data?: unknown, suffix = "", origin = new URL(base).origin) =>
    fetch(path + suffix, { method, headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: origin },
      body: data === undefined ? undefined : JSON.stringify(data) });
  const valid = { screen: "logboek", message: "  <b>test</b>  ", kind: "idea" };
  assert.equal((await fetch(base + "monitor")).status, 200);
  assert.equal((await fetch(path, { method: "POST" })).status, 403);
  assert.equal((await request("POST", valid, "", "https://invalid.test")).status, 403);
  for (const extra of [{ message: "" }, { message: "   " }, { message: "x".repeat(1001) }, { screen: "logboek?date=private" },
    { kind: "other" }, { extra: "metadata" }]) assert.equal((await request("POST", { ...valid, ...extra })).status, 400);
  const created = await request("POST", valid);
  assert.equal(created.status, 201);
  const suffix = "/" + (await created.json() as { id: number }).id;
  const read = async () => (await (await fetch(path)).json() as { items: { message: string; resolvedAt: number | null }[] }).items;
  assert.equal((await read())[0]?.message, "<b>test</b>");
  assert.equal(exportData(db, cfg.timeZone, null).tables.feedback?.length, 1);
  assert.equal(exportData(db, cfg.timeZone, { from: "2026-12-18", to: "2026-12-20" }).tables.feedback, undefined);
  assert.equal((await request("PUT", { resolved: "yes" }, suffix)).status, 400);
  for (const resolved of [true, false]) {
    assert.equal((await request("PUT", { resolved }, suffix)).status, 200);
    assert.equal(Boolean((await read())[0]?.resolvedAt), resolved);
  }
  assert.equal((await request("DELETE", undefined, suffix)).status, 200);
  assert.deepEqual(await read(), []);
  assert.equal((await request("DELETE", undefined, suffix)).status, 404);
});
