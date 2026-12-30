// Client catalogs (public/i18n/<lang>/<ns>.json): both languages have the same keys and the same
// {placeholders}, and no view hardcodes the Dutch locale any more (plan 2026-12-18).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "public");
const I18N = join(ROOT, "i18n");

function flat(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flat(v, key, out);
    else out[key] = String(v);
  }
  return out;
}
const holes = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

const namespaces = existsSync(join(I18N, "nl")) ? readdirSync(join(I18N, "nl")).filter((f) => f.endsWith(".json")) : [];

test("every Dutch catalog has an English twin with the same keys and placeholders", () => {
  assert.ok(namespaces.length > 0);
  for (const file of namespaces) {
    const nl = flat(JSON.parse(readFileSync(join(I18N, "nl", file), "utf8")));
    const enPath = join(I18N, "en", file);
    assert.ok(existsSync(enPath), `missing en/${file}`);
    const en = flat(JSON.parse(readFileSync(enPath, "utf8")));
    const onlyNl = Object.keys(nl).filter((k) => !(k in en));
    const onlyEn = Object.keys(en).filter((k) => !(k in nl));
    assert.deepEqual(onlyNl, [], `${file}: keys only in nl`);
    assert.deepEqual(onlyEn, [], `${file}: keys only in en`);
    for (const k of Object.keys(nl)) {
      // Plural forms may drop {count} in a language that words it differently; other keys must match.
      if (/\.(zero|one|two|few|many)$/.test(k)) continue;
      assert.equal(holes(en[k]!), holes(nl[k]!), `${file}: placeholders differ for ${k}`);
    }
  }
});

test("every catalog the client loads exists", () => {
  const src = readFileSync(join(ROOT, "js", "i18n.js"), "utf8");
  const list = /NAMESPACES = \[([\s\S]*?)\]/.exec(src)![1]!;
  for (const ns of [...list.matchAll(/"([a-z-]+)"/g)].map((m) => m[1])) {
    assert.ok(existsSync(join(I18N, "nl", `${ns}.json`)), `nl/${ns}.json`);
  }
});

test("views do not hardcode the Dutch locale", () => {
  const dirs = [join(ROOT, "js"), join(ROOT, "js", "views")];
  for (const dir of dirs) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) {
      const src = readFileSync(join(dir, f), "utf8");
      if (f === "i18n.js") continue; // the one place that maps a language to its locale
      assert.ok(!src.includes('"nl-NL"'), `${f} hardcodes nl-NL`);
    }
  }
});
