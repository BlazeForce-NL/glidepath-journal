/** Offline generator. Supply the official "Maten" exports for all groups. See docs/nevo.md. */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "../src/lib/csv.ts";
import { readNevo } from "../src/nevo.ts";
import type { Measure } from "../src/portions.ts";

const directory = process.argv[2];
if (!directory) throw new Error("Usage: node scripts/import-portions.ts DIRECTORY_WITH_MATEN_CSV_FILES");
const foods = new Map(readNevo().map((food) => [food.code, food]));
const candidates = new Map<number, Measure[]>();
const header = "Productnaam;NEVO-code;NEVO-naam;Maat;Hoeveelheid;Eenheid;Maat-Toelichting";
const skip = /\b(?:(?:met|m|incl\.?|inclusief)\s+(?:afval|schil|bot|pit|klokhuis|schelp|keelstuk|kroontje|sap)|ongepeld|bruto|onbereid|afval pit)|%\s*bot/i;
let rows = 0;
for (const file of readdirSync(directory).filter((f) => f.endsWith(".csv")).sort()) {
  const [first, ...data] = parseCsv(readFileSync(join(directory, file), "utf8"), ";");
  if (first?.fields.join(";") !== header) throw new Error(`Wrong Portie-online header in ${file}`);
  for (const { fields, line } of data) {
    rows++;
    if (fields.length !== 7) throw new Error(`Unexpected columns in ${file}:${line}`);
    const [product, rawCode, name, label, size, unit, note] = fields.map((s) => s.trim()) as [string,string,string,string,string,string,string];
    const code = Number(rawCode);
    const food = foods.get(code);
    if (!food || food.name !== name || unit !== "gram" || food.unit !== "g") continue;
    if (!label || !product || skip.test(label) || skip.test(note)) continue;
    const grams = Number(size.replace(",", "."));
    if (!Number.isFinite(grams) || grams <= 0) throw new Error(`Invalid weight in ${file}:${line}`);
    if (grams > 2000) continue;
    const list = candidates.get(code) ?? [];
    list.push({ product, label, grams, ...(note ? { note } : {}) });
    candidates.set(code, list);
  }
}
const portions: Record<string, Measure[]> = {};
let count = 0;
for (const [code, group] of candidates) {
  // Multiple products can share a composition code. Prefer the actual product if present.
  const exact = group.filter((m) => m.product === foods.get(code)!.name);
  const seen = new Set<string>();
  // The wire format uses a versioned index. File names and export order must not affect it.
  const sorted = (exact.length ? exact : group).sort((a, b) => {
    const keyA = JSON.stringify([a.label, a.grams, a.note, a.product]);
    const keyB = JSON.stringify([b.label, b.grams, b.note, b.product]);
    return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
  });
  const measures = sorted.filter((m) => {
    const key = JSON.stringify([m.label, m.grams, m.note]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  portions[code] = measures;
  count += measures.length;
}
if (rows !== 11530) throw new Error(`Expected all 11530 RIVM rows, received ${rows}. Check the exports and release.`);
const records = Object.entries(portions).map(([code, list]) => `  "${code}":${JSON.stringify(list)}`);
writeFileSync(join(import.meta.dirname, "../seed/portie-2026-2.1.json"), "{\n" + records.join(",\n") + "\n}\n");
console.log({ rows, products: records.length, measures: count });
