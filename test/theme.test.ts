import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync(new URL("../public/js/theme.js", import.meta.url), "utf8");

test("appearance follows the system until overridden, including across tabs and with storage blocked", () => {
  const dataset: Record<string, string> = {};
  const listeners = new Map<string, (event: unknown) => void>();
  const on = (name: string, handler: (event: unknown) => void) => listeners.set(name, handler);
  const system = { matches: true, addEventListener: on };
  let saved = "invalid";
  const storage = {
    getItem: () => saved,
    setItem: (key: string, value: string) => { assert.equal(key, "glidepath.theme"); saved = value; }
  };
  const chrome = { content:"" };
  const page = {
    document: { documentElement: { dataset }, querySelector: () => chrome, querySelectorAll: () => [], addEventListener: on },
    window: { addEventListener: on }, matchMedia: () => system, localStorage: storage
  };
  const choose = (appearance: string) => listeners.get("click")!({ target: { closest: () => ({ dataset: { appearance } }) } });
  runInNewContext(script, page);
  assert.equal(dataset.appearance, "auto");
  assert.equal(dataset.theme, "dark");
  assert.equal(chrome.content, "#101d2b");
  system.matches = false;
  listeners.get("change")!({});
  assert.equal(dataset.theme, "light");
  assert.equal(chrome.content, "#f5f8fa");
  choose("dark");
  assert.equal(chrome.content, "#101d2b");
  assert.equal(saved, "dark");
  runInNewContext(script, page);
  listeners.get("change")!({});
  assert.equal(dataset.theme, "dark");
  listeners.get("storage")!({ key: "glidepath.theme", newValue: "auto" });
  assert.equal(dataset.theme, "light");
  runInNewContext(script, { ...page, localStorage: null });
  choose("dark");
  assert.equal(dataset.theme, "dark");
});
