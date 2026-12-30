import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inTransaction, type Db } from "./db.ts";
import { PORTIE, measuresFor, type SavedMeasure } from "./portions.ts";
import { parseCsv } from "./lib/csv.ts";

export const NEVO = {
  version: "2025/9.0",
  sha256: "28a114cfffd7f74db78d0f008cdc90c78558becc1687d14a19162d98d5b8851e",
  attribution: "Nederlands Voedingsstoffenbestand, NEVO-online versie 2025/9.0, Rijksinstituut voor Volksgezondheid en Milieu (RIVM). Licentie: CC BY 4.0",
  url: "https://www.rivm.nl/nederlands-voedingsstoffenbestand/gebruik-nevo-online/download-bestand",
  license: "https://creativecommons.org/licenses/by/4.0/deed.nl",
  changes: "Selectie van voedingsstoffen, zoekindex, portieberekening en afronding door Glidepath.",
} as const;

export interface NevoFood {
  savedMeasure?: SavedMeasure;
  code: number;
  name: string;
  group: string;
  unit: "g" | "ml";
  synonyms: string;
  note: string;
  traces: string[];
  fortified: string[];
  per100: {
    carbs: number;
    kcal: number;
    protein: number;
    fat: number;
    fibre: number | null;
    sugars: number | null;
    polyols: number | null;
    /** Absent in copies that were confirmed before these were read. */
    saturatedFat?: number | null;
    salt?: number | null;
  };
}

export interface NevoChoice {
  version: string;
  confirmedAt: number;
  food: NevoFood;
  carbsEdited: boolean;
}

const normalize = (s: string) => (s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z0-9]+|[+<>%]/g) ?? []).join(" ");
const flags = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** The unchanged RIVM file is pinned to this release. A new release requires explicit review. */
export function readNevo(csv?: Buffer): NevoFood[] {
  return readRelease(csv).map((r) => r.food);
}

/** Every food with all nutrient columns of the file that have a value; an absent key means RIVM gives no value. */
function readRelease(csv: Buffer = readFileSync(join(import.meta.dirname, "../seed/NEVO2025_v9.0.csv"))): { food: NevoFood; values: Record<string, number> }[] {
  if (createHash("sha256").update(csv).digest("hex") !== NEVO.sha256) throw new Error("NEVO: onjuist bestand of gewijzigde versie");
  const [header, ...rows] = parseCsv(csv.toString("utf8"), "|");
  if (header?.fields.length !== 148 || rows.length !== 2328) throw new Error("NEVO: onverwacht schema");
  const columns = new Map(header.fields.map((name, i) => [name, i]));
  const seen = new Set<number>();
  const nutrients = header.fields.slice(header.fields.indexOf("ENERCJ (kJ)"));
  const foods = rows.map(({ fields, line }) => {
    const invalid = (): never => { throw new Error(`NEVO: ongeldige regel ${line}`); };
    const get = (name: string) => fields[columns.get(name) ?? -1]?.trim() ?? invalid();
    const optional = (name: string, max = 100) => {
      const raw = get(name);
      if (!raw) return null;
      const n = Number(raw.replace(",", "."));
      if (!/^\d+(,\d+)?$/.test(raw) || n > max) invalid();
      return n;
    };
    const code = Number(get("NEVO-code"));
    const name = get("Voedingsmiddelnaam/Dutch food name");
    if (fields.length !== columns.size || get("NEVO-versie/NEVO-version") !== "NEVO-Online 2025 9.0"
      || !Number.isSafeInteger(code) || code <= 0 || seen.has(code) || !name) invalid();
    seen.add(code);
    const basis = get("Hoeveelheid/Quantity");
    const values = Object.fromEntries(nutrients.flatMap((k) => { const v = optional(k, 1e6); return v === null ? [] : [[k, v]]; }));
    const food: NevoFood = {
      code, name, group: get("Voedingsmiddelgroep"), synonyms: get("Synoniem"), note: get("Opmerking"),
      unit: basis === "per 100g" ? "g" : basis === "per 100ml" ? "ml" : invalid(),
      traces: flags(get("Bevat sporen van/Contains traces of")), fortified: flags(get("Is verrijkt met/Is fortified with")),
      per100: {
        carbs: optional("CHO (g)") ?? invalid(), kcal: optional("ENERCC (kcal)", 1000) ?? invalid(),
        protein: optional("PROT (g)") ?? invalid(), fat: optional("FAT (g)") ?? invalid(),
        fibre: optional("FIBT (g)"), sugars: optional("SUGAR (g)"), polyols: optional("POLYL (g)"),
        // Salt as on a label: sodium times 2.5.
        saturatedFat: optional("FASAT (g)"), salt: values["NA (mg)"] === undefined ? null : Math.round(values["NA (mg)"] * 2.5) / 1000,
      },
    };
    return { food, values };
  });
  if (foods.filter((f) => f.food.unit === "g").length !== 2275) throw new Error("NEVO: onverwachte eenheden");
  return foods;
}

/** One connection-local, disposable index. Never part of a backup, health export or log entry. */
export function loadNevo(db: Db): void {
  if (db.prepare("SELECT 1 FROM sqlite_temp_master WHERE name='nevo_food'").get()) return;
  const foods = readRelease();
  inTransaction(db, () => {
    db.exec("CREATE TEMP TABLE nevo_food(code INTEGER PRIMARY KEY, title TEXT, aliases TEXT, food TEXT, nutrients TEXT)");
    const add = db.prepare("INSERT INTO temp.nevo_food VALUES (?,?,?,?,?)");
    for (const { food: f, values } of foods) {
      // RIVM "Vlokken haver-" is dry. Keep this search alias out of the original source fields.
      const aliases = f.code === 213 ? "Havermout droog " + f.synonyms : f.synonyms;
      add.run(f.code, normalize(f.name), normalize(aliases), JSON.stringify(f), JSON.stringify(values));
    }
  });
}

export function nevoFood(db: Db, code: number): NevoFood | null {
  loadNevo(db);
  const r = db.prepare("SELECT food FROM temp.nevo_food WHERE code=?").get(code) as { food: string } | undefined;
  return r ? JSON.parse(r.food) as NevoFood : null;
}

/** All nutrient values of the RIVM file per 100 g or 100 ml, by column name. */
export function nevoNutrients(db: Db, code: number): Record<string, number> {
  loadNevo(db);
  const r = db.prepare("SELECT nutrients AS v FROM temp.nevo_food WHERE code=?").get(code) as { v: string } | undefined;
  return r ? JSON.parse(r.v) as Record<string, number> : {};
}

/** Foods whose full name or synonym is this name. Anything less certain is for a person to choose. */
export function nevoByName(db: Db, name: string): NevoFood[] {
  loadNevo(db);
  const q = normalize(name);
  if (!q) return [];
  return (db.prepare("SELECT food FROM temp.nevo_food WHERE title=? OR aliases=? ORDER BY code").all(q, q) as { food: string }[]).map((r) => JSON.parse(r.food) as NevoFood);
}

export interface NevoDifference { ingredient: string; carbsPer100g: number | null; nevoCode: number; nevoName: string; nevoCarbsPer100g: number }
/** NEVO leads (docs/nevo.md). Null when this product follows NEVO, or when no NEVO food certainly belongs to it. */
export function nevoDifference(db: Db, i: { name: string; carbsPer100g: number | null; nevo?: NevoChoice | undefined }): NevoDifference | null {
  const named = i.nevo ? [] : nevoByName(db, i.name).filter((f) => f.unit === "g");
  const food = i.nevo?.food ?? (named.length === 1 ? named[0]! : null);
  if (!food || food.per100.carbs === i.carbsPer100g) return null;
  return { ingredient: i.name, carbsPer100g: i.carbsPer100g, nevoCode: food.code, nevoName: food.name, nevoCarbsPer100g: food.per100.carbs };
}

/** Foods from the whole table by group, range and order of one column. A food without a value for that column is left out. */
export function browseNevo(db: Db, o: { query?: string; group?: string; column?: string; min?: number; max?: number; descending?: boolean; maxCarbs?: number; limit: number }) {
  loadNevo(db);
  const terms = o.query ? normalize(o.query).split(" ").filter(Boolean) : [];
  const rows = (db.prepare("SELECT title, aliases, food, nutrients FROM temp.nevo_food").all() as { title: string; aliases: string; food: string; nutrients: string }[]).flatMap((r) => {
    if (!terms.every((t) => ` ${r.title} ${r.aliases}`.includes(" " + t))) return [];
    const food = JSON.parse(r.food) as NevoFood;
    const value = o.column ? (JSON.parse(r.nutrients) as Record<string, number>)[o.column] : 0;
    if ((o.group && food.group !== o.group) || (o.maxCarbs !== undefined && food.per100.carbs > o.maxCarbs) || value === undefined || value < (o.min ?? -Infinity) || value > (o.max ?? Infinity)) return [];
    return [{ food, value }];
  });
  rows.sort((a, b) => (o.column ? (o.descending === false ? a.value - b.value : b.value - a.value) : 0) || a.food.name.localeCompare(b.food.name, "nl"));
  return { total: rows.length, foods: rows.slice(0, o.limit).map((r) => r.food) };
}

export function nevoGroups(db: Db): { group: string; foods: number }[] {
  loadNevo(db);
  return db.prepare("SELECT json_extract(food,'$.group') AS \"group\", COUNT(*) AS foods FROM temp.nevo_food GROUP BY 1 ORDER BY 1").all() as { group: string; foods: number }[];
}

// Catalogue matching stays on-device, independent of optional external analysis.
export function mealCatalogue(db: Db) {
  loadNevo(db);
  const rows = db.prepare("SELECT food FROM temp.nevo_food ORDER BY title").all();
  const foods = rows.flatMap((row) => {
    const { code, name, synonyms, unit, per100 } = JSON.parse(String(row.food)) as NevoFood;
    return unit === "g" ? [{ code, name, synonyms, per100, measures: measuresFor(code, NEVO.version) }] : [];
  });
  return { ...NEVO, portie: PORTIE, foods };
}

export function searchNevo(db: Db, query: string) {
  const results = (foods: NevoFood[], total = foods.length) => ({
    ...NEVO, portie: PORTIE, total,
    foods: foods.map((food) => ({ ...food, measures: measuresFor(food.code, NEVO.version) })),
  });
  const q = query.length <= 120 ? normalize(query).replace(/\b(gekookt|rauw|bereid|gedroogd)e\b/g, "$1") : "";
  const terms = q.split(" ");
  if (!q || terms.length > 20) return results([]);
  if (/^\d+$/.test(q)) {
    const f = q.length <= 6 ? nevoFood(db, Number(q)) : null;
    return results(f ? [f] : []);
  }
  loadNevo(db);
  // Match word prefixes in any order. Keep preparation, inequalities and fat percentages meaningful.
  const where = terms.map(() => "instr(' ' || title || ' ' || aliases, ?) > 0").join(" AND ");
  const rows = db.prepare(`SELECT * FROM temp.nevo_food WHERE ${where}`).all(...terms.map((t) => " " + t)) as unknown as
    { code: number; title: string; aliases: string; food: string }[];
  const score = (r: typeof rows[number]) => {
    if (r.title === q || r.aliases === q) return 1000;
    const words = r.title.split(" ");
    const aliases = r.aliases.split(" ");
    let points = 0;
    for (const t of terms) {
      if (words.includes(t) || words.includes(t + "e")) points += 30;
      else if (aliases.includes(t)) points += 24;
      else if (words.some((w) => w.startsWith(t))) points += 16;
    }
    if (words[0] === terms[0]) points += 15;
    else if (aliases[0] === terms[0]) points += 12;
    // A plain product should precede an unrequested flavour or special variant.
    if (words.includes("gem")) points += 7;
    if (words.some((w) => ["lactosevrij", "verrijkt", "vruchten", "light"].includes(w) && !terms.some((t) => w.startsWith(t)))) points -= 9;
    return points - words.length;
  };
  const top = rows.map((r) => ({ r, points: score(r) })).sort((a, b) => b.points - a.points || a.r.code - b.r.code).slice(0, 20);
  return results(top.map(({ r }) => JSON.parse(r.food) as NevoFood), rows.length);
}
