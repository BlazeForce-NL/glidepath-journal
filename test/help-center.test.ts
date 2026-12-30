// Help centre (public/js/views/help-center.js): every screen and guide it lists has its texts in both
// languages, and user-facing texts no longer refer to the old Excel logbook (2026-12-18).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "public");
const view = readFileSync(join(ROOT, "js", "views", "help-center.js"), "utf8");
const catalog = (lang: string, ns: string) => JSON.parse(readFileSync(join(ROOT, "i18n", lang, `${ns}.json`), "utf8"));

function strings(obj: unknown, out: string[] = []): string[] {
  if (typeof obj === "string") out.push(obj);
  else if (obj && typeof obj === "object") for (const v of Object.values(obj)) strings(v, out);
  return out;
}

test("every guide and screen in the help centre has a title and summary in nl and en", () => {
  const guides = [.../GUIDE_GROUPS = \[([\s\S]*?)\n\];/.exec(view)![1]!.matchAll(/\[\s*"\w+",\s*\[([^\]]*)\]/g)]
    .flatMap((m) => [...m[1]!.matchAll(/"(\w+)"/g)].map((x) => x[1]!));
  const screens = [.../const SCREENS = \{([\s\S]*?)\n\};/.exec(view)![1]!.matchAll(/^\s+(\w+): \{/gm)].map((m) => m[1]!);
  assert.ok(guides.length >= 10 && screens.length >= 13);
  for (const lang of ["nl", "en"]) {
    const help = catalog(lang, "help");
    for (const g of guides) assert.ok(help.guides[g]?.title && help.guides[g]?.summary, `${lang}: guide ${g}`);
    for (const s of screens) assert.ok(help.screens[s]?.title && help.screens[s]?.body, `${lang}: screen ${s}`);
  }
});

test("no user-facing text refers to the Excel logbook any more", () => {
  for (const lang of ["nl", "en"]) {
    for (const file of readdirSync(join(ROOT, "i18n", lang))) {
      const hits = strings(JSON.parse(readFileSync(join(ROOT, "i18n", lang, file), "utf8"))).filter((s) => /\bexcel\b/i.test(s));
      assert.deepEqual(hits, [], `${lang}/${file}`);
    }
  }
});
