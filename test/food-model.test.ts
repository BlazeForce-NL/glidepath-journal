import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const client = "../public/js/food-model.js";
const { loadModel } = await import(client);
const digest = (body: string) => createHash("sha256").update(body).digest("hex");

function browser() {
  const entries = new Map<string, Response>();
  const model = { content: "model v1", status: 200, downloads: 0, notices: 0 };
  const cache = {
    async match(url: string) { return entries.get(url)?.clone(); },
    async put(url: string, value: Response) { entries.set(url, value); },
    async keys() { return Array.from(entries.keys(), (url) => new Request("https://example.test" + url)); },
    async delete(key: string | Request) { return entries.delete(typeof key === "string" ? key : new URL(key.url).pathname); },
  };
  let queue = Promise.resolve();
  const scope = {
    caches: { async open(name: string) { assert.equal(name, "glidepath-food-model"); return cache; } },
    navigator: { locks: { request(_name: string, run: () => Promise<unknown>) {
      const task = queue.then(run);
      queue = task.then(() => {}, () => {});
      return task;
    } } },
    async fetch(url: string, options: { cache: string }) {
      assert.match(url, /^\/vision\/clip-[0-9a-f]{8}\.onnx$/);
      assert.equal(options.cache, "no-store");
      model.downloads++;
      return new Response(model.content, { status: model.status, headers: { "X-Test": "do not persist" } });
    },
  };
  const load = (expected = digest("model v1")) => loadModel(() => model.notices++, scope, expected);
  return { load, cache, model, entries, scope };
}

test("Workers share one verified download, including concurrent first use", async () => {
  const { load, model, entries } = browser();
  const results = await Promise.all([load(), load(), load()]);
  assert.deepEqual(results.map((r) => r.source), ["saved", "cached", "cached"]);
  for (const result of results) assert.equal(Buffer.from(result.bytes).toString(), "model v1");
  assert.equal(model.downloads, 1);
  assert.equal(model.notices, 1);
  assert.equal(entries.size, 1);
  assert.equal([...entries.values()][0]!.headers.has("X-Test"), false);
});

test("Corruption, a new model version and site data eviction allow one fresh download each", async () => {
  const { load, model, entries } = browser();
  await load();
  const old = [...entries.keys()][0]!;
  entries.set(old, new Response("wrong model"));
  assert.equal((await load()).source, "saved");
  assert.equal((await load()).source, "cached");
  model.content = "model v2";
  const version = digest(model.content);
  assert.equal((await load(version)).source, "saved");
  assert.equal(entries.has(old), false);
  assert.equal(entries.size, 1);
  assert.equal((await load(version)).source, "cached");
  entries.clear();
  assert.equal((await load(version)).source, "saved");
  assert.equal(model.downloads, 4);
});

test("Never use or cache a failed response, login page or wrong model", async () => {
  const { load, model, entries } = browser();
  model.status = 403;
  await assert.rejects(load(), /Invalid image model/);
  model.status = 200;
  model.content = "<html>Sign in</html>";
  await assert.rejects(load(), /Invalid image model/);
  assert.equal(model.downloads, 2);
  assert.equal(entries.size, 0);
  model.content = "model v1";
  assert.equal((await load()).source, "saved");
});

test("Storage, quota and Web Lock restrictions do not block valid inference", async () => {
  const { scope, load, model, cache } = browser();
  const unavailable = async () => { throw new Error("unavailable"); };
  scope.navigator.locks.request = unavailable;
  cache.put = unavailable;
  assert.equal((await load()).source, "temporary");
  scope.caches.open = unavailable;
  const fallback = await load();
  assert.equal(fallback.source, "temporary");
  assert.equal(Buffer.from(fallback.bytes).toString(), model.content);
  assert.equal(model.downloads, 2);
});
