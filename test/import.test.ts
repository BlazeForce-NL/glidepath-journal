import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { importFile } from "../src/importers/index.ts";
import { getTimeline, listActivities } from "../src/timeline.ts";
import { libreCsv, suuntoJson } from "./helpers.ts";

const TZ = "Europe/Amsterdam";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-test-"));
  const db = openDb(join(dir, "test.db"));
  const opts = { rawDir: join(dir, "raw"), timeZone: TZ };
  return { dir, db, opts, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const rows = [
  { ts: "11-12-2026 18:45", type: 0, historic: "7,0" },
  { ts: "11-12-2026 19:00", type: 0, historic: "7,4" },
  { ts: "11-12-2026 19:15", type: 0, historic: "6,8" },
  { ts: "11-12-2026 19:01", type: 1, scan: "7,3" },
  { ts: "11-12-2026 19:01", type: 1, scan: "7,3" }, // exact duplicate
  { ts: "11-12-2026 19:30", type: 6, note: "Training" },
];

test("LibreView import is idempotent, also for an overlapping re-export", () => {
  const t = setup();
  try {
    const f1 = join(t.dir, "export1.csv");
    writeFileSync(f1, libreCsv(rows));
    const s1 = importFile(t.db, f1, t.opts);
    assert.equal(s1.rowsNew, 5);
    assert.equal(s1.rowsDuplicate, 1);

    const s2 = importFile(t.db, f1, t.opts);
    assert.equal(s2.rowsNew, 0);

    const f2 = join(t.dir, "export2.csv");
    writeFileSync(f2, libreCsv([...rows, { ts: "11-12-2026 19:30", type: 0, historic: "6,5" }]));
    const s3 = importFile(t.db, f2, t.opts);
    assert.equal(s3.rowsNew, 1);

    const { n } = t.db.prepare("SELECT COUNT(*) AS n FROM glucose_reading").get() as { n: number };
    assert.equal(n, 5);
    const g = t.db.prepare("SELECT offset_source, time_zone FROM glucose_reading LIMIT 1").get() as Record<string, string>;
    assert.deepEqual({ ...g }, { offset_source: "assumed", time_zone: TZ });

    // Raw file kept, owner-only permissions, and the account name never reaches the database.
    const raws = readdirSync(t.opts.rawDir);
    assert.equal(raws.length, 2);
    // POSIX permissions do not exist on Windows (review GP-027).
    if (process.platform !== "win32") assert.equal(statSync(join(t.opts.rawDir, raws[0]!)).mode & 0o777, 0o600);
    const payloads = t.db.prepare("SELECT payload_json FROM source_record").all() as { payload_json: string }[];
    assert.ok(payloads.every((p) => !p.payload_json.includes("Test Persoon")));
  } finally {
    t.cleanup();
  }
});

test("Suunto import is idempotent and aligns with glucose on one timeline", () => {
  const t = setup();
  try {
    const lv = join(t.dir, "lv.csv");
    writeFileSync(lv, libreCsv(rows));
    importFile(t.db, lv, t.opts);

    const w = join(t.dir, "workout.json");
    writeFileSync(w, suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 600, hrHz: () => 2.5 }));
    const s1 = importFile(t.db, w, t.opts);
    assert.equal(s1.rowsNew, 1);
    assert.equal(importFile(t.db, w, t.opts).rowsDuplicate, 1);

    const [act] = listActivities(t.db);
    assert.ok(act);
    const tl = getTimeline(t.db, act.id, 30, 30);
    assert.ok(tl);
    // Activity 18:00 to 18:10 UTC; window 17:30 to 18:40 UTC holds historic 17:45, 18:00, 18:15 and scan 18:01 (18:30 is a note).
    assert.deepEqual(tl.glucose.historic.map(([t]) => new Date(t).toISOString().slice(11, 16)), ["17:45", "18:00", "18:15"]);
    assert.equal(tl.glucose.scan.length, 1);
    assert.equal(tl.hr[0]?.[1], 150);
    assert.equal(tl.activity.endUtc - tl.activity.startUtc, 600_000);

    const hrRows = t.db.prepare("SELECT COUNT(*) AS n FROM hr_sample").get() as { n: number };
    assert.equal(hrRows.n, 601);
  } finally {
    t.cleanup();
  }
});

test("unrecognised files are refused without creating a job", () => {
  const t = setup();
  try {
    const f = join(t.dir, "random.txt");
    writeFileSync(f, "hello");
    assert.throws(() => importFile(t.db, f, t.opts), /Unrecognised file/);
    const { n } = t.db.prepare("SELECT COUNT(*) AS n FROM import_job").get() as { n: number };
    assert.equal(n, 0);
  } finally {
    t.cleanup();
  }
});
