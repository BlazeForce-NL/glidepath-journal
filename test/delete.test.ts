import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { importFile } from "../src/importers/index.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { importLluGraph } from "../src/importers/librelinkup.ts";
import { confirmPhrase, deletePreview, deleteRange } from "../src/privacy.ts";
import { createEntry } from "../src/journal.ts";
import { saveEntry } from "../src/logbook.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { verifyBackup } from "../src/backup.ts";
import { libreCsv, suuntoJson } from "./helpers.ts";

const TZ = "Europe/Amsterdam";
// Synthetic data only.
const libreRows = [
  { ts: "10-12-2026 08:00", type: 0, historic: "6,0" },
  { ts: "11-12-2026 08:00", type: 0, historic: "7,0" },
  { ts: "11-12-2026 08:05", type: 1, scan: "7,2" },
  { ts: "11-12-2026 12:00", type: 5, carbs: "40" },
  { ts: "11-12-2026 13:00", type: 2 }, // strip row without table of its own
  { ts: "12-12-2026 08:00", type: 0, historic: "8,0" },
];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-delete-"));
  const db = openDb(join(dir, "t.db"));
  const rawDir = join(dir, "raw");
  const opts = { rawDir, timeZone: TZ };
  const csv = join(dir, "lv.csv");
  writeFileSync(csv, libreCsv(libreRows));
  importFile(db, csv, opts);
  // A workout file that holds only 11 December.
  const wf = join(dir, "w.json");
  writeFileSync(wf, suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 600, hrHz: () => 2 }));
  importFile(db, wf, opts);
  importSuuntoData(db, {
    daily_activity: [{ date: "2026-12-11", steps: 9000 }, { date: "2026-12-12", steps: 8000 }],
    sleeps: [{ date: "2026-12-11", bedtime_start: "2026-12-10T23:30:00+01:00", bedtime_end: "2026-12-11T07:00:00+01:00", duration_s: 27000 }],
  }, { rawDir, timeZone: TZ, fileName: "bundle" });
  saveEntry(db, null, { date: "2026-12-11", time: "08:10", glucose: 7.1, note: "ontbijt" }, TZ);
  createEntry(db, { kind: "weight", occurredUtc: localStartUtc("2026-12-11", TZ, 420), text: "", data: { weightKg: 80 } }, TZ);
  createEntry(db, { kind: "weight", occurredUtc: localStartUtc("2026-12-12", TZ, 420), text: "", data: { weightKg: 79.8 } }, TZ);
  return { dir, db, rawDir, csv, wf, cleanup: () => { if (db.isOpen) db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const count = (db: ReturnType<typeof openDb>, sql: string) => (db.prepare(sql).get() as { n: number }).n;
const DEC11 = { from: "2026-12-11", to: "2026-12-12" };

test("delete: exact effect per table, source rows, raw files and the tombstone", () => {
  const t = setup();
  try {
    const p = deletePreview(t.db, TZ, DEC11);
    const res = deleteRange(t.db, TZ, t.rawDir, DEC11);
    assert.equal(res.rows.glucose_reading, 2);
    assert.equal(res.rows.activity, 1);
    assert.equal(res.rows.sleep_session, 0, "a sleep that started on 10 Dec belongs to the 10th");
    assert.equal(res.rows.daily_wellness, 1);
    assert.equal(res.rows.log_entry, 1);
    assert.equal(res.rows.journal_entry, 1);
    // Glucose 2, food 1, strip 1, workout 1 from 11 Dec.
    assert.equal(res.sourceRecords, 5);
    assert.ok(p.sourceRecords <= res.sourceRecords);

    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM glucose_reading"), 2);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM daily_wellness"), 1);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM journal_entry"), 1);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM source_record WHERE payload_json LIKE '%11-12-2026%'"), 0, "no Libre row of the day is left");

    // The workout file held only this day: removed. The CSV and the bundle also hold other days: kept.
    assert.deepEqual(res.rawFilesRemoved, ["w.json"]);
    assert.deepEqual(res.rawFilesKept.map((k) => k.fileName).sort(), ["bundle", "lv.csv"]);
    assert.equal(readdirSync(t.rawDir).length, 2);
    // A backup check does not report the file removed on purpose as missing.
    t.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const check = verifyBackup(join(t.dir, "t.db"), t.rawDir);
    assert.deepEqual(check.problems, []);

    const period = t.db.prepare("SELECT from_date AS f, to_date AS e FROM deleted_period").get() as { f: string; e: string };
    assert.deepEqual({ ...period }, { f: "2026-12-11", e: "2026-12-12" });
    assert.equal(t.db.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    t.cleanup();
  }
});

test("delete: re-imports and syncs skip the deleted period", () => {
  const t = setup();
  try {
    deleteRange(t.db, TZ, t.rawDir, DEC11);
    const again = importFile(t.db, t.csv, { rawDir: t.rawDir, timeZone: TZ });
    assert.equal(again.rowsNew, 0);
    assert.equal((again.report as { skippedDeleted: number }).skippedDeleted, 4);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM glucose_reading"), 2);

    const w = importFile(t.db, t.wf, { rawDir: t.rawDir, timeZone: TZ });
    assert.equal(w.rowsNew, 0);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM activity"), 0);

    const s = importSuuntoData(t.db, { daily_activity: [{ date: "2026-12-11", steps: 1 }, { date: "2026-12-13", steps: 2 }] }, { rawDir: t.rawDir, timeZone: TZ, fileName: "b2" });
    assert.equal(s.report.skippedDeleted, 1);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM daily_wellness WHERE date = '2026-12-11'"), 0);
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM daily_wellness WHERE date = '2026-12-13'"), 1);

    const m = (ft: string) => ({ FactoryTimestamp: ft, Timestamp: ft, ValueInMgPerDl: 120, Value: 120, type: 0, isHigh: false, isLow: false, SerialNumber: "S" });
    const llu = importLluGraph(t.db, {
      status: 0,
      data: { connection: { id: "c", patientId: "p", uom: 1 }, graphData: [m("12/11/2026 10:00:00 AM"), m("12/13/2026 10:00:00 AM")] },
    }, t.rawDir, TZ);
    assert.equal(llu.rowsNew, 1, "only the reading outside the deleted day is stored");
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM glucose_reading WHERE series = 'llu'"), 1);
  } finally {
    t.cleanup();
  }
});

test("delete API: needs the typed period and refuses anything else", async () => {
  const t = setup();
  const cfg: Config = {
    dataDir: t.dir, dbPath: join(t.dir, "t.db"), rawDir: t.rawDir, host: "127.0.0.1", port: 0,
    timeZone: TZ, authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, llu: null, access: null, mcp: null,
  };
  const app = createApp(t.db, cfg);
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const post = (body: unknown, headers: Record<string, string> = { "X-Glidepath-Action": "1", Origin: url("") }) =>
    fetch(url("/api/v1/data/delete"), { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    const prev = (await (await fetch(url("/api/v1/data/delete-preview?from=2026-12-11&to=2026-12-12"))).json()) as { confirmPhrase: string; changesNothing: boolean };
    assert.equal(prev.confirmPhrase, "2026-12-11 t/m 2026-12-11");
    assert.equal(prev.confirmPhrase, confirmPhrase(DEC11));
    assert.equal((await fetch(url("/api/v1/data/delete"), { method: "GET" })).status, 404);
    assert.equal((await post({ ...DEC11, confirm: prev.confirmPhrase }, {})).status, 403, "action header required");
    assert.equal((await post({ ...DEC11 })).status, 400);
    assert.equal((await post({ ...DEC11, confirm: "ja" })).status, 400);
    assert.equal((await post({ from: "2026-12-11", to: "2026-12-13", confirm: prev.confirmPhrase })).status, 400, "phrase of another period");
    assert.equal(count(t.db, "SELECT COUNT(*) AS n FROM deleted_period"), 0);
    const ok = await post({ ...DEC11, confirm: ` ${prev.confirmPhrase} ` });
    assert.equal(ok.status, 200);
    const inv = (await (await fetch(url("/api/v1/data/inventory"))).json()) as { deletedPeriods: { from: string }[] };
    assert.equal(inv.deletedPeriods[0]!.from, "2026-12-11");
    assert.ok(existsSync(join(t.rawDir)));
  } finally {
    server.close();
    t.cleanup();
  }
});
