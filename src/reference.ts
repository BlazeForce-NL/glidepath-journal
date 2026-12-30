import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inTransaction, type Db } from "./db.ts";
import { NEVO, nevoFood, type NevoChoice, type NevoFood } from "./nevo.ts";
import { PORTIE, measuresFor, type Measure, type SavedMeasure } from "./portions.ts";
import { jpeg } from "./meal-ai.ts";
import { getSettings } from "./settings.ts";
import { factorCode, factorCounts } from "./factor-context.ts";
import { RefDataError } from "./lib/ref-error.ts";
import { factSnapshot, ownFacts, parseLabel, writeLabel, type Facts, type FactSnapshot } from "./nutrients.ts";

/**
 * Reference data from the Excel logbook: ingredients (carbs per 100 g), meals
 * built from ingredients, insulin types and the factors that move glucose.
 * Seeded once from seed/*.json; after that the user edits them in the app.
 */

const SEED_DIR = join(import.meta.dirname, "..", "seed");

export { RefDataError };

export type UseKind = "bolus" | "basal" | "mix" | "other";

const USE_FROM_EXCEL: Record<string, UseKind> = {
  "Maaltijd/correctie": "bolus",
  Basaal: "basal",
  Mengsel: "mix",
};

interface SeedReference {
  ingredients: { name: string; category: string | null; carbsPer100g: number | null; portionG: number | null; portionLabel: string | null; note: string | null }[];
  insulins: { name: string; substance: string | null; kind: string | null; use: string | null; onset: string | null; peak: string | null; duration: string | null; note: string | null }[];
  factors: { category: string | null; name: string; effect: string | null; timing: string | null; explanation: string | null; tip: string | null; experience: string | null }[];
}
interface SeedMeals {
  meals: { name: string; items: { ingredient: string; grams: number }[] }[];
}

/** Seeds reference data when the tables are empty. Idempotent; never overwrites edits. */
export function seedReference(db: Db, now = Date.now(), seedDir = SEED_DIR): { seeded: boolean } {
  const done = db.prepare("SELECT 1 FROM app_setting WHERE key = 'seed_excel'").get();
  if (done) return { seeded: false };
  const ref = JSON.parse(readFileSync(join(seedDir, "reference.json"), "utf8")) as SeedReference;
  const meals = JSON.parse(readFileSync(join(seedDir, "meals.json"), "utf8")) as SeedMeals;
  inTransaction(db, () => {
    const insI = db.prepare(
      `INSERT OR IGNORE INTO ingredient (name, category, carbs_per_100g, portion_g, portion_label, note, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'excel', ?, ?)`,
    );
    for (const i of ref.ingredients) insI.run(i.name, i.category, i.carbsPer100g, i.portionG, i.portionLabel, i.note, now, now);

    const insT = db.prepare(
      `INSERT OR IGNORE INTO insulin_type (name, substance, kind, use_kind, onset, peak, duration, note, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'excel', ?, ?)`,
    );
    for (const t of ref.insulins) insT.run(t.name, t.substance, t.kind, USE_FROM_EXCEL[t.use ?? ""] ?? "other", t.onset, t.peak, t.duration, t.note, now, now);

    const insF = db.prepare(
      `INSERT OR IGNORE INTO factor (category, name, effect, timing, explanation, tip, experience, origin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'excel', ?, ?)`,
    );
    for (const f of ref.factors) insF.run(f.category ?? "Overig", f.name, f.effect, f.timing, f.explanation, f.tip, f.experience, now, now);

    const insM = db.prepare("INSERT OR IGNORE INTO meal (name, origin, created_at, updated_at) VALUES (?, 'excel', ?, ?)");
    const insMi = db.prepare(
      "INSERT INTO meal_item (meal_id, ingredient_id, grams, position) SELECT ?, id, ?, ? FROM ingredient WHERE name = ?",
    );
    for (const m of meals.meals) {
      const r = insM.run(m.name, now, now);
      if (Number(r.changes) !== 1) continue;
      m.items.forEach((it, pos) => insMi.run(Number(r.lastInsertRowid), it.grams, pos, it.ingredient));
    }
    db.prepare("INSERT INTO app_setting (key, value_json, updated_at) VALUES ('seed_excel', ?, ?)").run(JSON.stringify({ at: now }), now);
  });
  return { seeded: true };
}

// ---------- input helpers ----------

type Body = Record<string, unknown>;

export const str = (b: Body, k: string, max = 200, required = false): string | null => {
  const v = b[k];
  if (v === undefined || v === null || v === "") {
    if (required) throw new RefDataError(`${k} is required`);
    return null;
  }
  if (typeof v !== "string") throw new RefDataError(`${k} must be text`);
  const t = v.trim();
  if (t.length === 0 && required) throw new RefDataError(`${k} is required`);
  if (t.length > max) throw new RefDataError(`${k} is longer than ${max} characters`);
  return t || null;
};

export const optNum = (b: Body, k: string, min: number, max: number, precision = 100): number | null => {
  const v = b[k];
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) throw new RefDataError(`${k} must be a number between ${min} and ${max}`);
  return Math.round(n * precision) / precision;
};

const unique = (err: unknown, what: string): never => {
  if (err instanceof Error && /UNIQUE/.test(err.message)) throw new RefDataError(`${what} with this name already exists`, 409);
  throw err;
};

// ---------- ingredients ----------

export interface Ingredient {
  id: number;
  name: string;
  category: string | null;
  carbsPer100g: number | null;
  portionG: number | null;
  portionLabel: string | null;
  carbsPerPortion: number | null;
  note: string | null;
  origin: string;
  usedInMeals: number;
  measures?: Measure[];
  nevo?: NevoChoice;
  /** Name of the maker for a packaged product; its label then comes before NEVO. */
  brand: string | null;
  barcode: string | null;
  updatedAt: number;
  /** Own values with their source (src/nutrients.ts); absent when there are none. */
  label?: Facts;
  /** Names of duplicates that were merged into this product. */
  aliases?: string[];
}

/** Only user-confirmed copies, independent of the currently installed RIVM release. */
function choices(db: Db): Map<number, NevoChoice> {
  const sources = db.prepare(`SELECT s.*, i.carbs_per_100g FROM ingredient_source s
    JOIN ingredient i ON i.id = s.ingredient_id`).all() as unknown as {
      ingredient_id: number; version: string; confirmed_at: number; food_json: string; carbs_per_100g: number | null;
    }[];
  return new Map(sources.map((r) => {
    const food = JSON.parse(r.food_json) as NevoFood;
    // Copies from before saturated fat and salt were read get them from the same release, never from another one.
    if (food.per100.saturatedFat === undefined && r.version === NEVO.version) {
      const { saturatedFat, salt } = nevoFood(db, food.code)?.per100 ?? {};
      Object.assign(food.per100, { saturatedFat, salt });
    }
    return [r.ingredient_id, { version: r.version, confirmedAt: r.confirmed_at, food, carbsEdited: food.per100.carbs !== r.carbs_per_100g }];
  }));
}

export function listIngredients(db: Db): Ingredient[] {
  const rows = db
    .prepare(
      `SELECT i.id, i.name, i.category, i.carbs_per_100g AS carbsPer100g, i.portion_g AS portionG, i.portion_label AS portionLabel,
              i.note, i.origin, i.brand, i.barcode, i.updated_at AS updatedAt,
              (SELECT COUNT(DISTINCT meal_id) FROM meal_item mi WHERE mi.ingredient_id = i.id) AS usedInMeals
         FROM ingredient i WHERE i.merged_into IS NULL ORDER BY i.category, i.name`,
    )
    .all() as unknown as Omit<Ingredient, "carbsPerPortion">[];
  const sources = choices(db), labels = ownFacts(db);
  const aliases = new Map<number, string[]>();
  for (const a of db.prepare("SELECT merged_into AS id, name FROM ingredient WHERE merged_into IS NOT NULL ORDER BY name").all() as { id: number; name: string }[])
    aliases.set(a.id, [...(aliases.get(a.id) ?? []), a.name]);
  return rows.map((r) => {
    const nevo = sources.get(r.id), label = labels.get(r.id), names = aliases.get(r.id);
    return {
      ...r,
      ...(label ? { label } : {}), ...(names ? { aliases: names } : {}),
      ...(nevo ? { nevo, measures: measuresFor(nevo.food.code, nevo.version) } : {}),
      carbsPerPortion: r.carbsPer100g !== null && r.portionG !== null ? Math.round(r.carbsPer100g * r.portionG) / 100 : null,
    };
  });
}

function ingredientFields(b: Body) {
  return {
    name: str(b, "name", 120, true)!,
    category: str(b, "category", 60),
    carbs: optNum(b, "carbsPer100g", 0, 100),
    portionG: optNum(b, "portionG", 0.1, 2000),
    portionLabel: str(b, "portionLabel", 60),
    note: str(b, "note", 300),
  };
}

/** Brand, barcode and label belong together and are optional: a form or assistant that does not send them changes nothing. */
function writeExtras(db: Db, id: number, b: Body, now: number): void {
  if (b.brand !== undefined) db.prepare("UPDATE ingredient SET brand = ? WHERE id = ?").run(str(b, "brand", 60), id);
  if (b.barcode !== undefined) {
    const code = str(b, "barcode", 20);
    if (code && !/^\d{8,14}$/.test(code)) throw new RefDataError("barcode must be 8 to 14 digits");
    db.prepare("UPDATE ingredient SET barcode = ? WHERE id = ?").run(code, id);
  }
  if (b.label == null) return;
  const label = parseLabel(b.label);
  writeLabel(db, id, label, now);
  if (label.values.carbs !== undefined) {
    const carbs = label.values.carbs === null ? null : Math.round((label.values.carbs * 10_000) / label.basisGrams) / 100;
    db.prepare("UPDATE ingredient SET carbs_per_100g = ? WHERE id = ?").run(carbs, id);
  }
}

/** For the API: a product and its label are saved together or not at all. */
export function saveIngredient(db: Db, id: number | null, b: Body, now = Date.now()): number {
  return inTransaction(db, () => {
    if (id === null) return createIngredient(db, b, now);
    updateIngredient(db, id, b, now);
    return id;
  });
}

export function createIngredient(db: Db, b: Body, now = Date.now()): number {
  const f = ingredientFields(b);
  try {
    const r = db
      .prepare(
        `INSERT INTO ingredient (name, category, carbs_per_100g, portion_g, portion_label, note, origin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'user', ?, ?)`,
      )
      .run(f.name, f.category, f.carbs, f.portionG, f.portionLabel, f.note, now, now);
    writeExtras(db, Number(r.lastInsertRowid), b, now);
    return Number(r.lastInsertRowid);
  } catch (e) {
    return unique(e, "An ingredient");
  }
}

// Only a versioned index and quantity cross the trust boundary. Stored grams are always resolved here.
function resolveMeasure(input: unknown, code: number, version: string, grams: number | null): SavedMeasure {
  if (!input || typeof input !== "object") throw new RefDataError("Ongeldige portiemaat.");
  const { index, count, release } = input as Body;
  const m = typeof index === "number" && Number.isInteger(index) ? measuresFor(code, version)[index] : undefined;
  if (!m || release !== PORTIE.version || typeof count !== "number" || !Number.isFinite(count) || count <= 0 ||
      Math.round(count * m.grams * 100) / 100 !== grams) {
    throw new RefDataError("De maat, het aantal of het gramgewicht klopt niet. Kies de maat opnieuw.");
  }
  return { ...m, version: PORTIE.version, count };
}

/** The browser submits an identity, not trusted nutrient values. Never overwrite an existing ingredient. */
export function createNevoIngredient(db: Db, b: Body, now = Date.now()): number {
  if (b.confirmed !== true || b.unit !== "g" || b.version !== NEVO.version || !Number.isSafeInteger(b.code)) {
    throw new RefDataError("Bevestig het product, de NEVO-versie en het gewicht in gram.");
  }
  const food = nevoFood(db, b.code as number);
  if (!food) throw new RefDataError("Dit NEVO-product bestaat niet.", 404);
  if (food.unit !== "g") throw new RefDataError("Een product per 100 ml kan niet als gram worden opgeslagen.");
  const name = str(b, "name", 120, true)!;
  const portionG = optNum(b, "portionG", 0.1, 2000);
  const measure = b.measure == null ? null : resolveMeasure(b.measure, food.code, NEVO.version, portionG);
  if (measure) food.savedMeasure = measure;
  const portionLabel = measure ? `${String(measure.count).replace(".", ",")} × ${measure.label}`.slice(0, 60) : null;
  return inTransaction(db, () => {
    if (db.prepare("SELECT 1 FROM ingredient WHERE name=?").get(name)) {
      throw new RefDataError("Deze naam bestaat al. Kies een andere naam voor de nieuwe variant.", 409);
    }
    return insertNevoCopy(db, food, name, portionG, portionLabel, now);
  });
}

function insertNevoCopy(db: Db, food: NevoFood, name: string, portionG: number | null, portionLabel: string | null, now: number) {
  const id = createIngredient(db, { name, category: food.group, carbsPer100g: food.per100.carbs, portionG, portionLabel }, now);
  db.prepare("INSERT INTO ingredient_source (ingredient_id, version, code, confirmed_at, food_json) VALUES (?,?,?,?,?)")
    .run(id, NEVO.version, food.code, now, JSON.stringify(food));
  return id;
}

/** Lets an own ingredient follow a NEVO food: its carbs and all other nutrients then come from there. Runs inside the caller's transaction. */
export function followNevo(db: Db, id: number, food: NevoFood, now = Date.now()): void {
  db.prepare("UPDATE ingredient SET carbs_per_100g = ?, updated_at = ? WHERE id = ?").run(food.per100.carbs, now, id);
  db.prepare("INSERT OR REPLACE INTO ingredient_source (ingredient_id, version, code, confirmed_at, food_json) VALUES (?,?,?,?,?)").run(id, NEVO.version, food.code, now, JSON.stringify(food));
}

export function updateIngredient(db: Db, id: number, b: Body, now = Date.now()): void {
  const f = ingredientFields(b);
  try {
    const r = db
      .prepare(
        `UPDATE ingredient SET name = ?, category = ?, carbs_per_100g = ?, portion_g = ?, portion_label = ?, note = ?, updated_at = ? WHERE id = ? AND merged_into IS NULL`,
      )
      .run(f.name, f.category, f.carbs, f.portionG, f.portionLabel, f.note, now, id);
    if (Number(r.changes) !== 1) throw new RefDataError("ingredient not found", 404);
    writeExtras(db, id, b, now);
  } catch (e) {
    if (e instanceof RefDataError) throw e;
    unique(e, "An ingredient");
  }
}

export function deleteIngredient(db: Db, id: number): void {
  const used = db.prepare("SELECT COUNT(*) AS n FROM meal_item WHERE ingredient_id = ?").get(id) as { n: number };
  if (used.n > 0) throw new RefDataError("ingredient is used in a meal; remove it from the meal first", 409);
  db.prepare("DELETE FROM ingredient WHERE merged_into = ?").run(id);
  const r = db.prepare("DELETE FROM ingredient WHERE id = ?").run(id);
  if (Number(r.changes) !== 1) throw new RefDataError("ingredient not found", 404);
}

export interface MergeBefore { ingredient: Ingredient; into: number; rows: { id: number; mealId: number }[]; aliases: number[] }

/**
 * Counts a duplicate as another product from now on. Recipes point at the product that stays; the duplicate keeps its row
 * and name as an alias. Logged meals hold their own copy and do not change. Runs inside the caller's transaction.
 */
export function mergeIngredient(db: Db, id: number, into: number, now = Date.now()): Omit<MergeBefore, "ingredient"> {
  const rows = db.prepare("SELECT id, meal_id AS mealId FROM meal_item WHERE ingredient_id = ?").all(id) as MergeBefore["rows"];
  const aliases = (db.prepare("SELECT id FROM ingredient WHERE merged_into = ?").all(id) as { id: number }[]).map((r) => r.id);
  db.prepare("UPDATE meal_item SET ingredient_id = ? WHERE ingredient_id = ?").run(into, id);
  db.prepare("UPDATE ingredient SET merged_into = ? WHERE id = ? OR merged_into = ?").run(into, id, id);
  db.prepare("UPDATE ingredient SET updated_at = ? WHERE id = ?").run(now, id);
  return { into, rows, aliases };
}
export function unmergeIngredient(db: Db, id: number, b: Omit<MergeBefore, "ingredient">, now = Date.now()): void {
  db.prepare("UPDATE ingredient SET merged_into = NULL, updated_at = ? WHERE id = ?").run(now, id);
  for (const a of b.aliases) db.prepare("UPDATE ingredient SET merged_into = ? WHERE id = ? AND merged_into = ?").run(id, a, b.into);
  // Rows of a recipe that was edited in the meantime have new ids and stay with the product that was kept.
  for (const r of b.rows) db.prepare("UPDATE meal_item SET ingredient_id = ? WHERE id = ? AND meal_id = ? AND ingredient_id = ?").run(id, r.id, r.mealId, b.into);
}

// ---------- meals ----------

export interface MealItem {
  nevo?: NevoChoice;
  label?: Facts;
  id: number;
  ingredientId: number;
  ingredient: string;
  grams: number;
  carbsPer100g: number | null;
  carbs: number | null;
}
interface RecipeDetail {
  estimated?: boolean;
  estimatedPortionGrams?: number;
  servings: number;
  yieldGrams: number | null;
  /** Volume of the whole cooked dish, such as a pan of soup. */
  yieldMl?: number;
  source: string | null;
  preparation: string | null;
  hasPhoto: boolean;
}

// Ingredient quantities always refer to one portion. The yield is the weighed,
// cooked contents of the entire pan. Never infer it by summing raw weights.
function saveDetails(db: Db, mealId: number, raw: unknown) {
  if (raw === undefined) return;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RefDataError("Ongeldig recept.");
  const b = raw as Body;
  const servings = b.servings;
  if (typeof servings !== "number" || !Number.isInteger(servings) || servings < 1 || servings > 100)
    throw new RefDataError("Kies 1 tot 100 porties.");
  const weight = optNum(b, "yieldGrams", 1, 200000);
  const volume = b.yieldMl === undefined ? undefined : optNum(b, "yieldMl", 1, 200000);
  const preparation = str(b, "preparation", 4000);
  const source = str(b, "source", 1024);
  if (source) {
    try {
      const url = new URL(source);
      if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") ||
          /[\s\\]/.test(source) || !source.startsWith("https://")) throw new Error();
    } catch { throw new RefDataError("Gebruik een geldige https-link zonder inloggegevens."); }
  }
  if (b.photo != null && !jpeg(b.photo)) throw new RefDataError("Ongeldige receptfoto.");
  db.prepare(`INSERT INTO recipe_details(meal_id,servings,yield_g,source,preparation,photo) VALUES (?,?,?,?,?,?)
    ON CONFLICT(meal_id) DO UPDATE SET servings=excluded.servings,yield_g=excluded.yield_g,
    source=excluded.source,preparation=excluded.preparation,
    photo=CASE WHEN ?=1 THEN excluded.photo ELSE recipe_details.photo END`)
    .run(mealId, servings, weight, source, preparation, b.photo ?? null, b.photo === undefined ? 0 : 1);
  if (volume !== undefined) db.prepare("UPDATE recipe_details SET yield_ml = ? WHERE meal_id = ?").run(volume, mealId);
}

export interface Meal {
  recipe?: RecipeDetail;
  id: number;
  name: string;
  origin: string;
  items: MealItem[];
  /** Sum of known carbs. */
  carbs: number;
  /** Ingredients without a known carbs value; the total is then a lower bound. */
  unknownItems: number;
  lastUsedUtc: number | null;
  timesUsed: number;
  createdAt: number;
  updatedAt: number;
  favorite: boolean;
}

export function listMeals(db: Db): Meal[] {
  const meals = db
    .prepare(
      `SELECT m.id, m.name, m.origin, m.created_at AS createdAt, m.updated_at AS updatedAt, m.favorite,
              MAX(l.occurred_utc) AS lastUsedUtc, COUNT(l.meal_id) AS timesUsed
         FROM meal m LEFT JOIN log_entry l ON l.meal_id = m.id GROUP BY m.id`,
    )
    .all() as unknown as (Pick<Meal, "id" | "name" | "origin" | "createdAt" | "updatedAt" | "lastUsedUtc" | "timesUsed"> & { favorite: number })[];
  const items = db
    .prepare(
      `SELECT mi.id, mi.meal_id AS mealId, mi.ingredient_id AS ingredientId, i.name AS ingredient, mi.grams, i.carbs_per_100g AS carbsPer100g
         FROM meal_item mi JOIN ingredient i ON i.id = mi.ingredient_id ORDER BY mi.meal_id, mi.position, mi.id`,
    )
    .all() as unknown as (Omit<MealItem, "carbs"> & { mealId: number })[];
  const sources = choices(db), labels = ownFacts(db);
  const details = new Map((db.prepare(`SELECT meal_id,servings,yield_g AS yieldGrams,yield_ml AS yieldMl,source,preparation,estimated,estimated_portion_g AS estimatedPortionGrams,
    photo IS NOT NULL AS hasPhoto FROM recipe_details`).all() as unknown as (RecipeDetail & {meal_id:number})[])
    .map(({meal_id, estimated, estimatedPortionGrams, yieldMl, ...item}) => [meal_id, {
      ...item, ...(yieldMl ? {yieldMl} : {}), hasPhoto: Boolean(item.hasPhoto), ...(estimated ? {estimated:true} : {}),
      ...(estimatedPortionGrams ? {estimatedPortionGrams} : {}),
    }]));
  const byMeal = new Map<number, MealItem[]>();
  for (const { mealId, ...it } of items) {
    const source = sources.get(it.ingredientId);
    if (source) it.nevo = source;
    const label = labels.get(it.ingredientId);
    if (label) it.label = label;
    const carbs = it.carbsPer100g === null ? null : Math.round(it.grams * it.carbsPer100g) / 100;
    (byMeal.get(mealId) ?? byMeal.set(mealId, []).get(mealId)!).push({ ...it, carbs });
  }
  return meals
    .map((m) => {
      const its = byMeal.get(m.id) ?? [];
      return {
        ...m, favorite: Boolean(m.favorite),
        ...(details.has(m.id) ? { recipe: details.get(m.id)! } : {}),
        items: its,
        carbs: Math.round(its.reduce((s, i) => s + (i.carbs ?? 0), 0) * 10) / 10,
        unknownItems: its.filter((i) => i.carbs === null).length,
      };
    })
    // Recently used first (Excel: "laatst gebruikte maaltijden bovenaan"), then alphabetical.
    .sort((a, b) => (b.lastUsedUtc ?? 0) - (a.lastUsedUtc ?? 0) || a.name.localeCompare(b.name, "nl"));
}

/** One ingredient of a meal as it was when logged (GP-030). Units are explicit; unknown carbs stay null. */
export interface MealItemSnapshot {
  estimated?: boolean;
  nevo?: NevoChoice;
  /** Own label values and where they came from, as they were when logged. */
  label?: FactSnapshot;
  ingredient: string;
  amount: number;
  unit: "g";
  carbsPer100: number | null;
  carbs: number | null;
}

export function mealCarbs(db: Db, mealId: number): { name: string; carbs: number; complete: boolean; items: MealItemSnapshot[] } | null {
  const m = listMeals(db).find((x) => x.id === mealId);
  return m
    ? {
        name: m.name, carbs: m.carbs, complete: m.unknownItems === 0,
        items: m.items.map((i) => {
          const label = factSnapshot(i.label, i.carbsPer100g);
          return { ...(m.recipe?.estimated ? {estimated:true} : {}), ingredient: i.ingredient, amount: i.grams, unit: "g" as const, carbsPer100: i.carbsPer100g, carbs: i.carbs, ...(i.nevo ? { nevo: i.nevo } : {}), ...(label ? { label } : {}) };
        }),
      }
    : null;
}

function mealItems(db: Db, b: Body): { ingredientId: number; grams: number }[] {
  const raw = b.items;
  if (!Array.isArray(raw) || raw.length === 0) throw new RefDataError("a meal needs at least one ingredient");
  if (raw.length > 40) throw new RefDataError("a meal can have at most 40 ingredients");
  const exists = db.prepare(`SELECT s.code, s.version FROM ingredient i
    LEFT JOIN ingredient_source s ON s.ingredient_id = i.id WHERE i.id = ? AND i.merged_into IS NULL`);
  return raw.map((it, i) => {
    if (typeof it !== "object" || it === null) throw new RefDataError(`items[${i}] is invalid`);
    const o = it as Body;
    const ingredientId = Number(o.ingredientId);
    const source = Number.isSafeInteger(ingredientId) ? exists.get(ingredientId) : undefined;
    if (!source) throw new RefDataError(`items[${i}]: unknown ingredient`);
    const grams = optNum(o, "grams", 0.1, 5000);
    if (grams === null) throw new RefDataError(`items[${i}]: grams is required`);
    if (o.measure != null) {
      if (!source.code) throw new RefDataError("Geen NEVO-bron voor deze maat.");
      resolveMeasure(o.measure, Number(source.code), String(source.version), grams);
    }
    return { ingredientId, grams };
  });
}

export function saveMeal(db: Db, id: number | null, b: Body, now = Date.now()): number {
  const name = str(b, "name", 120, true)!;
  const items = mealItems(db, b);
  try {
    return inTransaction(db, () => writeMeal(db, id, name, items, now, b.recipe));
  } catch (e) {
    if (e instanceof RefDataError) throw e;
    return unique(e, "A meal");
  }
}

/** Writes a recipe inside the transaction of the caller. */
export function writeMeal(db: Db, id: number | null, name: string, items: { ingredientId: number; grams: number }[], now: number, details: unknown) {
  let mealId = id;
  if (mealId === null) {
    mealId = Number(db.prepare("INSERT INTO meal (name, origin, created_at, updated_at) VALUES (?, 'user', ?, ?)").run(name, now, now).lastInsertRowid);
  } else {
    const r = db.prepare("UPDATE meal SET name = ?, updated_at = ? WHERE id = ?").run(name, now, mealId);
    if (Number(r.changes) !== 1) throw new RefDataError("meal not found", 404);
    db.prepare("DELETE FROM meal_item WHERE meal_id = ?").run(mealId);
  }
  const ins = db.prepare("INSERT INTO meal_item (meal_id, ingredient_id, grams, position) VALUES (?, ?, ?, ?)");
  items.forEach((it, pos) => ins.run(mealId, it.ingredientId, it.grams, pos));
  saveDetails(db, mealId, details);
  return mealId;
}

/** The own ingredient for a NEVO product: an unedited copy when there is one, otherwise a new copy with a free name. */
export function ingredientForNevo(db: Db, food: NevoFood, now = Date.now()): number {
  const existing = db.prepare(`SELECT s.ingredient_id AS id FROM ingredient_source s
    JOIN ingredient i ON i.id=s.ingredient_id WHERE s.version=? AND s.code=? AND i.carbs_per_100g=? AND i.merged_into IS NULL
    ORDER BY s.ingredient_id LIMIT 1`).get(NEVO.version, food.code, food.per100.carbs);
  if (existing) return Number(existing.id);
  const occupied = db.prepare("SELECT 1 FROM ingredient WHERE name = ? COLLATE NOCASE");
  const base = food.name.slice(0, 94);
  let label = base;
  for (let i = 1; occupied.get(label); i++) label = `${base} (NEVO ${food.code}${i === 1 ? "" : "-" + i})`;
  return insertNevoCopy(db, food, label, null, null, now);
}

/** A saved recipe can contribute its own ingredients. Never take nutrient values from the client. */
export function createAssistedMeal(db: Db, body: Body, now = Date.now()): number {
  const name = str(body, "name", 120, true)!;
  const quick = body.quickSave === true && body.confirmed === false;
  const estimate = optNum(body, "estimatedPortionGrams", 1, 5000);
  if ((quick ? !getSettings(db).mealAssistant.quickSave : body.confirmed !== true) || body.version !== NEVO.version) {
    throw new RefDataError("Controleer de bronversie en bevestig het recept.");
  }
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 40) {
    throw new RefDataError("Kies 1 tot 40 producten.");
  }
  // Resolve the temporary catalogue before opening the write transaction.
  const validated = body.items.map((row: unknown) => {
    if (!row || typeof row !== "object") throw new RefDataError("Ongeldige regel.");
    const { code, grams, ingredientId } = row as Body;
    if (typeof grams !== "number" || !Number.isFinite(grams) || grams < 0.1 || grams > 5000 ||
        Math.round(grams * 100) / 100 !== grams) throw new RefDataError("Controleer het gewicht in gram.");
    if (ingredientId !== undefined) {
      if (code !== undefined || typeof ingredientId !== "number" || !Number.isSafeInteger(ingredientId) ||
          typeof body.recipeId !== "number" || !Number.isSafeInteger(body.recipeId)) {
        throw new RefDataError("Ongeldig ingrediënt van een bewaarde maaltijd.");
      }
      return { ingredientId, grams };
    }
    const food = typeof code === "number" && Number.isSafeInteger(code) ? nevoFood(db, code) : null;
    if (!food || food.unit !== "g") throw new RefDataError("Kies een NEVO-product in gram.");
    return { food, grams };
  });
  return inTransaction(db, () => {
    if (db.prepare("SELECT 1 FROM meal WHERE name = ? COLLATE NOCASE").get(name)) {
      throw new RefDataError("Er bestaat al een maaltijd met deze naam. Kies een andere naam.", 409);
    }
    const inRecipe = db.prepare("SELECT 1 FROM meal_item WHERE meal_id = ? AND ingredient_id = ?");
    const items = validated.map(({ food, grams, ingredientId }) => {
      if (!food) {
        if (!inRecipe.get(Number(body.recipeId), ingredientId)) {
          throw new RefDataError("De bewaarde maaltijd is gewijzigd. Zoek het recept opnieuw.", 409);
        }
        return { ingredientId, grams };
      }
      return { ingredientId: ingredientForNevo(db, food, now), grams };
    });
    const markEstimated = quick || estimate != null ||
      (typeof body.recipeId === "number" && db.prepare("SELECT estimated FROM recipe_details WHERE meal_id=?").get(body.recipeId)?.estimated === 1);
    const id = writeMeal(db, null, name, items, now, body.recipe ?? (markEstimated ? {servings:1} : undefined));
    if (markEstimated) db.prepare("UPDATE recipe_details SET estimated=1, estimated_portion_g=? WHERE meal_id=?").run(estimate,id);
    return id;
  });
}

/** Toggle independently of the recipe so a stale tab cannot overwrite edits to it. */
export function setMealFavorite(db: Db, mealId: number, favorite: unknown): void {
  if (typeof favorite !== "boolean") throw new RefDataError("invalid favorite");
  const result = db.prepare("UPDATE meal SET favorite = ? WHERE id = ?").run(Number(favorite), mealId);
  if (!result.changes) throw new RefDataError("meal not found", 404);
}

export function deleteMeal(db: Db, id: number): void {
  // Log entries keep their name and carbs snapshot (ON DELETE SET NULL).
  const r = db.prepare("DELETE FROM meal WHERE id = ?").run(id);
  if (Number(r.changes) !== 1) throw new RefDataError("meal not found", 404);
}

// ---------- insulin types ----------

export interface InsulinType {
  id: number;
  name: string;
  substance: string | null;
  kind: string | null;
  useKind: UseKind;
  onset: string | null;
  peak: string | null;
  duration: string | null;
  note: string | null;
  origin: string;
}

export function listInsulinTypes(db: Db): InsulinType[] {
  return db
    .prepare(
      `SELECT id, name, substance, kind, use_kind AS useKind, onset, peak, duration, note, origin FROM insulin_type ORDER BY id`,
    )
    .all() as unknown as InsulinType[];
}

const USE_KINDS: UseKind[] = ["bolus", "basal", "mix", "other"];

export function saveInsulinType(db: Db, id: number | null, b: Body, now = Date.now()): number {
  const name = str(b, "name", 80, true)!;
  const useKind = b.useKind as UseKind;
  if (!USE_KINDS.includes(useKind)) throw new RefDataError("useKind must be bolus, basal, mix or other");
  if (id!==null && useKind!=="bolus" && db.prepare("SELECT 1 FROM current_meal_agreement WHERE type_id=? AND status='active'").get(id))
    throw new RefDataError("active_meal_agreement",409);
  if (id !== null && useKind !== "basal") {
    const schedule = getSettings(db).basalSchedule;
    if (schedule.enabled && schedule.insulinTypeId === id) throw new RefDataError("active_basal_type", 409);
  }
  const vals = [str(b, "substance", 120), str(b, "kind", 60), useKind, str(b, "onset", 40), str(b, "peak", 40), str(b, "duration", 40), str(b, "note", 300)];
  try {
    if (id === null) {
      return Number(
        db
          .prepare(
            `INSERT INTO insulin_type (name, substance, kind, use_kind, onset, peak, duration, note, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, ?)`,
          )
          .run(name, ...vals, now, now).lastInsertRowid,
      );
    }
    const r = db
      .prepare(
        `UPDATE insulin_type SET name = ?, substance = ?, kind = ?, use_kind = ?, onset = ?, peak = ?, duration = ?, note = ?, updated_at = ? WHERE id = ?`,
      )
      .run(name, ...vals, now, id);
    if (Number(r.changes) !== 1) throw new RefDataError("insulin type not found", 404);
    return id;
  } catch (e) {
    if (e instanceof RefDataError) throw e;
    return unique(e, "An insulin type");
  }
}

// ---------- factors ----------

export interface Factor {
  id: number;
  code?: string;
  category: string;
  name: string;
  effect: string | null;
  timing: string | null;
  explanation: string | null;
  tip: string | null;
  experience: string | null;
  origin: string;
  timesLogged: number;
  /** Most recent logbook moment with this factor (UTC ms), or null. */
  lastLoggedUtc: number | null;
}

export function listFactors(db: Db): Factor[] {
  const counts = factorCounts(db);
  const items = db
    .prepare(
      `SELECT f.id, f.category, f.name, f.effect, f.timing, f.explanation, f.tip, f.experience, f.origin,
              (SELECT COUNT(*) FROM log_entry l WHERE l.factor_id = f.id) AS timesLogged,
              (SELECT MAX(l.occurred_utc) FROM log_entry l WHERE l.factor_id = f.id) AS lastLoggedUtc
         FROM factor f ORDER BY f.id`,
    )
    .all() as unknown as Factor[];
  return items.map(f => {
    const code = factorCode(f), linked = counts.get(code);
    return { ...f, code, timesLogged:f.timesLogged + (linked?.n ?? 0),
      lastLoggedUtc:Math.max(f.lastLoggedUtc ?? 0,linked?.last ?? 0) || null };
  });
}

/** Only "Mijn ervaring" is the user's to edit on seeded factors; user factors are fully editable. */
export function saveFactor(db: Db, id: number | null, b: Body, now = Date.now()): number {
  if (id !== null) {
    const row = db.prepare("SELECT origin FROM factor WHERE id = ?").get(id) as { origin: string } | undefined;
    if (!row) throw new RefDataError("factor not found", 404);
    if (row.origin === "excel") {
      db.prepare("UPDATE factor SET experience = ?, updated_at = ? WHERE id = ?").run(str(b, "experience", 1000), now, id);
      return id;
    }
  }
  const vals = [
    str(b, "category", 60, true), str(b, "name", 120, true), str(b, "effect", 60), str(b, "timing", 80),
    str(b, "explanation", 500), str(b, "tip", 300), str(b, "experience", 1000),
  ];
  try {
    if (id === null) {
      return Number(
        db
          .prepare(
            `INSERT INTO factor (category, name, effect, timing, explanation, tip, experience, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'user', ?, ?)`,
          )
          .run(...vals, now, now).lastInsertRowid,
      );
    }
    db.prepare(
      `UPDATE factor SET category = ?, name = ?, effect = ?, timing = ?, explanation = ?, tip = ?, experience = ?, updated_at = ? WHERE id = ?`,
    ).run(...vals, now, id);
    return id;
  } catch (e) {
    return unique(e, "A factor");
  }
}
