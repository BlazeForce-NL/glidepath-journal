import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { recoveryWindow } from "../src/analytics/recovery.ts";
import type { Ctx } from "../src/analytics/dashboard.ts";

const H = 3_600_000, now = Date.parse("2026-12-20T12:00:00Z");

function setup() {
  const db = openDb(":memory:");
  db.exec("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES (1,'suunto_api','a','a','a','1',1,'ok'),(2,'garmin_api','b','b','b','1',1,'ok')");
  const suunto = (t: number, v: number | null, state: number | null) =>
    db.prepare("INSERT INTO watch_sample_all(start_utc,kind,balance,state_code,provider,import_job_id,updated_at) VALUES (?,'recovery',?,?,'suunto',1,1)").run(t, v, state);
  const garmin = (t: number, v: number) =>
    db.prepare("INSERT INTO wearable_sample(provider,metric,t_utc,value,import_job_id,updated_at) VALUES ('garmin','body_battery',?,?,2,1)").run(t, v);
  return { db, suunto, garmin, ctx: { db, tz: "Europe/Amsterdam" } as Ctx };
}

test("recovery next to the curve: a short window shows 24 hours, the state 'invalid' is unknown and nothing lies in the future", () => {
  const { suunto, ctx } = setup();
  suunto(now - 30 * H, 90, 1);
  suunto(now - 23 * H, 40, 0);
  suunto(now - 2 * H, 61, 4);
  suunto(now + H, 5, 1);
  const short = recoveryWindow(ctx, now - 3 * H, now, now);
  assert.equal(short.from, now - 24 * H);
  assert.deepEqual(short.points.map((p) => [p.v, p.state]), [[40, null], [61, 4]]);
  assert.equal(short.latest?.v, 61);
  const today = recoveryWindow(ctx, now - 13 * H, now + 11 * H, now);
  assert.deepEqual([today.from, today.points.length], [now - 13 * H, 1]);
  assert.equal(recoveryWindow(ctx, now - 48 * H, now, now).points.length, 3);
});

test("Body Battery only shows on days Garmin was chosen, and never in one line with Suunto resources", () => {
  const { db, suunto, garmin, ctx } = setup();
  suunto(now - 20 * H, 50, 1);
  garmin(now - H, 30);
  assert.equal(recoveryWindow(ctx, now - 24 * H, now, now).measure, "resources");
  db.prepare("INSERT INTO daily_wellness_all(date,provider,steps,import_job_id,updated_at) VALUES ('2026-12-20','garmin',1,2,1)").run();
  const r = recoveryWindow(ctx, now - 24 * H, now, now);
  assert.equal(r.measure, "bodyBattery");
  assert.deepEqual(r.points.map((p) => p.v), [30]);
});

test("the sidebar leaves out what is too old, breaks at a gap and counts half hours per state", async () => {
  const c = await import(new URL("../public/js/recovery.js", import.meta.url).href);
  const p = (h: number, v: number | null, state: number | null) => ({ t: now + h * H, v, state });
  const points = [p(-10, 40, 1), p(-9.5, 44, 1), p(-9, null, 3), p(-7, 60, 3)];
  assert.equal(c.currentRecovery({ to: now, points, latest: points[3] }), null);
  assert.equal(c.currentRecovery({ to: now - 2 * H, points, latest: points[3] }).v, 60);
  assert.equal(c.recoveryAt({ points }, now - 6.75 * H).v, 60);
  assert.equal(c.recoveryAt({ points }, now - 8 * H), null);
  assert.deepEqual(c.stretches(points).map((s: unknown[]) => s.length), [2, 1]);
  assert.deepEqual(c.stateMinutes(points), [{ state: 1, minutes: 60 }, { state: 3, minutes: 60 }]);
  assert.deepEqual(c.stateBlocks(points).map((b: { state: number; start: number; end: number }) => [b.state, (b.end - b.start) / H]), [[1, 1], [3, 0.5], [3, 0.5]]);
});
