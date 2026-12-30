import type { Db } from "./db.ts";
import type { NevoChoice, NevoFood } from "./nevo.ts";
import { RefDataError } from "./lib/ref-error.ts";

/**
 * Nutritional values with their source, per nutrient (docs/nutrition-quality.md).
 *
 * A value that is not known has no row and is never a zero. Everything is stored per 100 g; what was printed
 * (per 100 ml or per serving) is kept next to it with the weight that was used to convert.
 * Values of a NEVO food come from the copy in ingredient_source, own rows come from a label or the owner.
 */
export const NUTRIENT_KEYS = ["kcal", "carbs", "sugars", "protein", "fat", "saturatedFat", "fibre", "salt"] as const;
export type NutrientKey = (typeof NUTRIENT_KEYS)[number];
/** Sources of an own value. NEVO is not in this list: it is linked as a whole, by code. */
export const OWN_SOURCES = ["manufacturer", "package", "user", "estimate", "unknown"] as const;
export type OwnSource = (typeof OWN_SOURCES)[number];
export type Source = OwnSource | "nevo";
export const BASES = ["100g", "100ml", "serving"] as const;
export type Basis = (typeof BASES)[number];
export const KJ = 4.184;

export interface Fact {
  /** Per 100 g. */
  value: number;
  source: Source;
  /** Link to the product page or NEVO code. */
  reference: string | null;
  /** Release of the source, such as the NEVO version or the date on a product page. */
  version: string | null;
  verifiedAt: number | null;
  /** As printed, when that was not per 100 g. */
  printed?: { value: number; basis: Basis; grams: number };
}
export type Facts = Partial<Record<NutrientKey, Fact>>;
/** The part of a fact that a logged meal keeps. */
export type FactSnapshot = Partial<Record<NutrientKey, { value: number; source: Source }>>;

/** Checked label values, ready to store. null clears a value; an absent key stays as it is. */
export interface Label {
  basis: Basis;
  /** Weight in grams of the 100 ml or the serving. 100 for a label per 100 g. */
  basisGrams: number;
  source: OwnSource;
  reference: string | null;
  version: string | null;
  values: Partial<Record<NutrientKey, number | null>>;
}

const round = (x: number, d = 1000) => Math.round(x * d) / d;
const bad = (message: string): never => { throw new RefDataError(message); };

/** Reads a label from the app or an assistant. Refuses what cannot be right instead of repairing it. */
export function parseLabel(raw: unknown): Label {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("label must be an object");
  const b = raw as Record<string, unknown>;
  const known = ["basis", "basisGrams", "source", "reference", "version", "kj", ...NUTRIENT_KEYS];
  const extra = Object.keys(b).find((k) => !known.includes(k));
  if (extra) bad(`unknown label field ${extra.slice(0, 40)}`);
  const basis = BASES.find((x) => x === (b.basis ?? "100g")) ?? bad(`basis must be one of ${BASES.join(", ")}`);
  const source = OWN_SOURCES.find((x) => x === b.source) ?? bad(`source must be one of ${OWN_SOURCES.join(", ")}`);
  let basisGrams = 100;
  if (basis !== "100g") {
    const g = b.basisGrams;
    if (typeof g !== "number" || !Number.isFinite(g) || g < 1 || g > 2000) return bad(basis === "100ml" ? "give the weight in grams of 100 ml; millilitres are never taken as grams" : "give the weight in grams of the serving");
    basisGrams = g;
  } else if (b.basisGrams !== undefined && b.basisGrams !== null && b.basisGrams !== 100) bad("basisGrams only goes with 100ml or serving");
  const text = (k: string, max: number): string | null => {
    const v = b[k];
    if (v === undefined || v === null || v === "") return null;
    return typeof v === "string" && v.trim().length <= max ? v.trim() || null : bad(`${k} must be at most ${max} characters`);
  };
  const reference = text("reference", 1024);
  if (reference && !(/^https:\/\/[^\s\\]+$/.test(reference) && URL.canParse(reference) && !new URL(reference).username)) bad("reference must be an https link");
  const values: Label["values"] = {};
  const read = (k: string, max: number): number | null | undefined => {
    const v = b[k];
    if (v === undefined || v === null) return v;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : bad(`${k} must be a number from 0 to ${max}`);
  };
  for (const k of NUTRIENT_KEYS) {
    const v = read(k, 20_000);
    if (v !== undefined) values[k] = v;
  }
  const kj = read("kj", 80_000);
  if (typeof kj === "number") {
    if (typeof values.kcal === "number" && Math.abs(values.kcal * KJ - kj) > Math.max(12, kj * 0.05)) bad("kcal and kJ do not belong together; check the label");
    values.kcal ??= round(kj / KJ, 10);
  }
  if (!Object.keys(values).length) bad("give at least one nutritional value");
  const per100 = (k: NutrientKey) => (typeof values[k] === "number" ? (values[k]! * 100) / basisGrams : null);
  // Pure fat has 900 kcal per 100 g, so more is kJ or a value per package.
  if ((per100("kcal") ?? 0) > 905) bad("more than 900 kcal per 100 g is not possible; is this kJ, or a value for the whole package?");
  for (const k of NUTRIENT_KEYS) if (k !== "kcal" && (per100(k) ?? 0) > 100) bad(`${k} would be more than 100 g per 100 g; check the serving weight`);
  return { basis, basisGrams, source, reference, version: text("version", 60), values };
}

/** Stores the values of a label. Runs inside the caller's transaction. */
export function writeLabel(db: Db, ingredientId: number, l: Label, now: number): void {
  const put = db.prepare(`INSERT OR REPLACE INTO ingredient_nutrient (ingredient_id, nutrient, value, source, reference, version, verified_at, printed, basis, basis_g)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const drop = db.prepare("DELETE FROM ingredient_nutrient WHERE ingredient_id = ? AND nutrient = ?");
  const verified = l.source === "manufacturer" || l.source === "package" ? now : null;
  for (const [k, v] of Object.entries(l.values)) {
    if (v === null) drop.run(ingredientId, k);
    else put.run(ingredientId, k, round((v! * 100) / l.basisGrams), l.source, l.reference, l.version, verified, v!, l.basis, l.basisGrams);
  }
}

/** Puts back exactly what was there, for undo. */
export function restoreFacts(db: Db, ingredientId: number, facts: Facts | undefined): void {
  db.prepare("DELETE FROM ingredient_nutrient WHERE ingredient_id = ?").run(ingredientId);
  const put = db.prepare(`INSERT INTO ingredient_nutrient (ingredient_id, nutrient, value, source, reference, version, verified_at, printed, basis, basis_g)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const [k, f] of Object.entries(facts ?? {}))
    put.run(ingredientId, k, f.value, f.source, f.reference, f.version, f.verifiedAt, f.printed?.value ?? f.value, f.printed?.basis ?? "100g", f.printed?.grams ?? 100);
}

/** Own values of every product. */
export function ownFacts(db: Db): Map<number, Facts> {
  const out = new Map<number, Facts>();
  for (const r of db.prepare("SELECT * FROM ingredient_nutrient").all() as unknown as
    { ingredient_id: number; nutrient: NutrientKey; value: number; source: OwnSource; reference: string | null; version: string | null; verified_at: number | null; printed: number; basis: Basis; basis_g: number }[]) {
    const f = out.get(r.ingredient_id) ?? {};
    f[r.nutrient] = { value: r.value, source: r.source, reference: r.reference, version: r.version, verifiedAt: r.verified_at,
      ...(r.basis === "100g" ? {} : { printed: { value: r.printed, basis: r.basis, grams: r.basis_g } }) };
    out.set(r.ingredient_id, f);
  }
  return out;
}

interface Product { carbsPer100g: number | null; origin?: string; note?: string | null; nevo?: NevoChoice; label?: Facts }

const nevoValue = (food: NevoFood, k: NutrientKey): number | null => food.per100[k] ?? null;

/**
 * What is known about a product, per nutrient. A label value comes before NEVO, because NEVO holds averages.
 * The carbs value of the product itself always counts; when it was changed after its source, the owner is the source.
 */
export function facts(p: Product): Facts {
  const out: Facts = {};
  const nevo = p.nevo && !p.nevo.carbsEdited ? p.nevo : null;
  for (const k of NUTRIENT_KEYS) {
    if (k === "carbs") continue;
    const own = p.label?.[k];
    const v = nevo && nevoValue(nevo.food, k);
    if (own) out[k] = own;
    else if (nevo && v !== null) out[k] = fromNevo(nevo, v!);
  }
  if (p.carbsPer100g !== null) {
    const own = p.label?.carbs;
    if (own && Math.abs(own.value - p.carbsPer100g) < 0.051) out.carbs = { ...own, value: p.carbsPer100g };
    else if (nevo) out.carbs = fromNevo(nevo, p.carbsPer100g);
    // The starting list came with averages and estimates of unknown origin. Do not present those as checked.
    else out.carbs = { value: p.carbsPer100g, source: own || p.nevo ? "user" : /schatting|geschat|estimate/i.test(p.note ?? "") ? "estimate" : p.origin === "user" ? "user" : "unknown", reference: null, version: null, verifiedAt: null };
  }
  return out;
}
const fromNevo = (n: NevoChoice, value: number): Fact => ({ value, source: "nevo", reference: String(n.food.code), version: n.version, verifiedAt: n.confirmedAt });

/** Sources that can be checked again: a table, a label or a product page. */
export const isVerified = (s: Source | undefined): boolean => s === "nevo" || s === "manufacturer" || s === "package";

/** For a logged meal: own values only, NEVO travels as its own copy. */
export function factSnapshot(label: Facts | undefined, carbsPer100g: number | null): FactSnapshot | undefined {
  const rows = Object.entries(label ?? {}).filter(([k, f]) => k !== "carbs" || Math.abs(f.value - (carbsPer100g ?? -1)) < 0.051);
  return rows.length ? Object.fromEntries(rows.map(([k, f]) => [k, { value: f.value, source: f.source }])) as FactSnapshot : undefined;
}
