/** The Voedingsdata screen over HTTP: reading, batches, approval, authorization. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { openDb } from "../src/db.ts";
import { listIngredients, saveIngredient, saveMeal } from "../src/reference.ts";
import { saveEntry } from "../src/logbook.ts";
import { createApp } from "../src/server.ts";
import { getSettings, updateSettings } from "../src/settings.ts";

const tz = "Europe/Amsterdam";

async function serve(t: TestContext, password: string | null = null) {
  const db = openDb(":memory:");
  const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone: tz, targetLow: 3.9, targetHigh: 10,
    authUser: password && "owner", authPassword: password, llu: null, access: null, mcp: null } as Parameters<typeof createApp>[1]);
  const server = createServer((q, r) => void app(q, r));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); db.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/nutrition`;
  const call = async (path = "", body?: unknown, headers: Record<string, string> = { "X-Glidepath-Action": "1" }) => {
    const r = await fetch(base + path, body === undefined ? { headers } : { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: r.status, data: (await r.json().catch(() => null)) as any };
  };
  return { db, call };
}
const add = (db: ReturnType<typeof openDb>, name: string, carbsPer100g: number | null) => saveIngredient(db, null, { name, carbsPer100g });
const own = (db: ReturnType<typeof openDb>, id: number) => listIngredients(db).find((i) => i.id === id)!;

test("find, group, approve in part, and take back", async (t) => {
  const { db, call } = await serve(t);
  db.exec("DELETE FROM meal_item; DELETE FROM meal; DELETE FROM ingredient");
  const rice = add(db, "Witte rijst (gekookt)", 28), banana = add(db, "Banaan", null);
  const before = await call();
  assert.equal(before.data.overview.products, 2);
  const keys = before.data.findings.filter((f: any) => f.canPropose).map((f: any) => f.key);
  assert.equal(keys.length, 2);
  assert.ok(before.data.findings.every((f: any) => !("proposal" in f) && f.reason && f.dismissed === false));

  const made = await call("/batches", { title: "Test", keys });
  assert.equal(made.status, 201);
  const batch = (await call(`/batches/${made.data.batchId}`)).data;
  assert.equal(batch.list.length, 2);
  assert.equal(own(db, rice).carbsPer100g, 28, "a batch changes nothing by itself");
  const item = (id: number) => batch.list.find((i: any) => i.targetId === id).id;
  const act = (action: string, ids: number[]) => call(`/batches/${batch.id}`, { action, ids });
  assert.equal((await act("apply", [item(rice)])).data.done, 1);
  assert.equal((await act("apply", [item(rice)])).data.skipped, 1, "a repeated request is safe");
  assert.equal(own(db, rice).carbsPer100g, 32.2);
  const done = (await call(`/batches/${batch.id}`)).data.list.find((i: any) => i.targetId === rice);
  assert.deepEqual([done.status, done.preview.fields.find((f: any) => f.field === "carbsPer100g")], ["accepted", { field: "carbsPer100g", now: 32.2, was: 28 }], "old and new value stay readable");
  assert.equal((await act("reject", [item(banana)])).data.done, 1);
  assert.equal(own(db, banana).carbsPer100g, null);
  assert.equal((await act("undo", [item(rice)])).data.done, 1);
  assert.equal(own(db, rice).carbsPer100g, 28);
  assert.equal(own(db, rice).nevo, undefined);
  const after = (await call()).data;
  assert.equal(after.findings.find((f: any) => f.entity.id === banana && f.rule === "missing_carbs").dismissed, true);

  const key = after.findings.find((f: any) => f.dismissed).key;
  assert.equal((await call("/findings", { key, dismissed: false })).status, 200);
  assert.equal((await call()).data.findings.find((f: any) => f.key === key).dismissed, false);
  assert.equal((await call("/audit", {})).data.kind, "manual");
  assert.ok((await call()).data.overview.lastAudit > 0);
});

test("earlier versions of a meal are readable", async (t) => {
  const { db, call } = await serve(t);
  const meal = saveMeal(db, null, { name: "Testmaaltijd", items: [{ ingredientId: add(db, "Testproduct", 20), grams: 100 }] });
  const entry = { date: "2026-12-06", time: "18:30", mealId: meal, portion: 2 };
  const id = saveEntry(db, null, entry, tz);
  assert.deepEqual((await call(`/revisions/${id}`)).data, []);
  saveEntry(db, id, { ...entry, portion: 1 }, tz);
  assert.deepEqual((await call(`/revisions/${id}`)).data.map((r: any) => [r.before.portion, r.before.carbs]), [[2, 40]]);
});

test("wrong input is refused, and nothing works without signing in or from another site", async (t) => {
  const { db, call } = await serve(t);
  for (const [path, body] of [["/batches", { title: "", keys: ["x"] }], ["/batches", { title: "x", keys: [] }], ["/batches", { title: "x", keys: [1] }], ["/findings", { key: "x", dismissed: true }]] as const)
    assert.equal((await call(path, body)).status, 400, JSON.stringify(body));
  assert.equal((await call("/batches/999")).status, 404);
  assert.equal((await call("/batches/999", { action: "apply", ids: [1] })).status, 404);
  assert.equal((await call("/batches/1", { action: "drop", ids: [1] })).status, 400);
  assert.equal((await call("/unknown", {})).status, 404);
  assert.equal((await call("/audit", {}, {})).status, 403, "without the request header");
  assert.equal((await call("/audit", {}, { "X-Glidepath-Action": "1", Origin: "https://elsewhere.test" })).status, 403);
  updateSettings(db, { nutritionCheck: false });
  assert.equal(getSettings(db).nutritionCheck, false);

  const locked = await serve(t, "synthetic-password");
  assert.equal((await locked.call()).status, 401);
  assert.equal((await locked.call("/audit", {})).status, 401);
  assert.equal(locked.db.prepare("SELECT COUNT(*) AS n FROM nutrition_audit").get()!.n, 0);
});
