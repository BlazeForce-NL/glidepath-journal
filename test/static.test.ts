/** Static file routes: a strict pattern per folder, so no request path can leave public/. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { staticAsset } from "../src/server.ts";

test("static: /i18n/ serves only <nl|en>/<name>.json and refuses anything else", () => {
  assert.deepEqual(staticAsset("/i18n/nl/common.json"), { file: join("i18n", "nl/common.json"), type: "application/json; charset=utf-8" });
  assert.deepEqual(staticAsset("/i18n/en/dashboard-2.json"), { file: join("i18n", "en/dashboard-2.json"), type: "application/json; charset=utf-8" });
  for (const bad of [
    "/i18n/de/common.json", "/i18n/nl/../../src/config.json", "/i18n/../package.json", "/i18n/nl/%2e%2e/x.json", "/i18n/nl/sub/x.json",
    "/i18n/nl/x.js", "/i18n/nl/Common.json", "/i18n/nl/.json", "/i18n/nl//x.json", "/i18n/nl\\x.json", "/i18n/common.json", "/i18n/",
  ]) {
    assert.equal(staticAsset(bad), undefined, bad);
  }
  // Existing folders keep working.
  assert.ok(staticAsset("/js/app-main.js"));
});

test("the iPhone home screen icon is a served 180x180 PNG", () => {
  const asset = staticAsset("/apple-touch-icon.png");
  assert.deepEqual(asset, { file: "apple-touch-icon.png", type: "image/png" });
  const png = readFileSync(join(import.meta.dirname, "..", "public", asset!.file));
  assert.equal(png.subarray(1, 4).toString("latin1"), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [180, 180]);
  const html = readFileSync(join(import.meta.dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
});
