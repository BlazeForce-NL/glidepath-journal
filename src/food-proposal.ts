import { inTransaction, type Db } from "./db.ts";
import { getEntry, itemTotals, restoreMeal, saveEntry, type LogEntry } from "./logbook.ts";
import { NEVO, nevoDifference, nevoFood, type NevoDifference } from "./nevo.ts";
import {
  createIngredient, deleteIngredient, deleteMeal, followNevo, ingredientForNevo, listIngredients, listMeals, mergeIngredient, RefDataError, unmergeIngredient, updateIngredient, writeMeal,
  type Ingredient, type Meal, type MealItemSnapshot, type MergeBefore,
} from "./reference.ts";
import { facts, factSnapshot, NUTRIENT_KEYS, restoreFacts, type Label } from "./nutrients.ts";
import { groupMeals, mealGroups, setRating, skipPair, type Rating } from "./meal-rating.ts";
import { itemNutrient } from "./analytics/nutrition.ts";
import { toLocal } from "./analytics/time.ts";

/**
 * Meals, recipes and products that an assistant proposes through MCP (docs/food-mcp.md).
 *
 * The assistant names products by id and gives grams. Carb values come from the own library or NEVO, or are the
 * label values the owner read out for a new product. One plan per proposal feeds both the preview and the write,
 * so what the owner confirms is what gets stored. A target that was edited since the proposal is never overwritten.
 */

/** One ingredient in a proposal. `kept` is an unchanged-composition row of an already logged meal. */
export type FoodRef =
  | { ingredientId: number }
  | { nevo: number }
  | { name: string; carbs: number | null }
  | { kept: Omit<MealItemSnapshot, "amount" | "carbs" | "estimated"> };
export type FoodItem = FoodRef & { grams: number; estimated: boolean };

export interface MealPayload {
  /** Recipe the meal is linked to; null for a one-off meal. Absent on a change that keeps the current one. */
  recipeId?: number | null;
  name?: string;
  portion?: number;
  /** What was eaten, in grams. Absent: the composition of the recipe or of the logged meal stays. */
  items?: FoodItem[];
  extraCarbs?: number | null;
  moment?: string | null;
  sportPhase?: string | null;
  note?: string | null;
  saveAsRecipe?: boolean;
  /** How it went down, in the owner's words to the assistant. */
  rating?: Rating;
}
export interface RecipePayload {
  /** The recipe this new one is a variant of. The original stays as it is; the preview compares the two. */
  variantOf?: number;
  /** Another recipe that counts as the same meal in the ranking. */
  countWith?: number;
  name?: string;
  /** Grams for one portion. */
  items?: FoodItem[];
  servings?: number;
  yieldGrams?: number | null;
  yieldMl?: number | null;
  source?: string | null;
  preparation?: string | null;
}
export interface ProductPayload {
  /** NEVO food this product follows from now on; its carb value replaces the own one. */
  nevo?: number;
  name?: string;
  carbsPer100g?: number | null;
  portionG?: number | null;
  portionLabel?: string | null;
  category?: string | null;
  note?: string | null;
  brand?: string | null;
  barcode?: string | null;
  /** Nutritional values with their source. */
  label?: Label;
  /** The target is a duplicate of this product. Goes alone. */
  mergeInto?: number;
}
type Payloads = { meal: MealPayload; recipe: RecipePayload; product: ProductPayload };
type Kind = keyof Payloads;
export type NewProposal = { [K in Kind]: { kind: K; targetId: number | null; occurredUtc: number | null; payload: Payloads[K]; reason: string | null; proposedBy?: string } }[Kind];
type Stored = NewProposal & { id: number; version: number | null; createdAt: number };

const NUTRIENTS = ["kcal", "protein", "fat", "saturatedFat", "fibre", "sugars", "salt"] as const;
export type Nutrients = Record<(typeof NUTRIENTS)[number], { value: number | null; partial: boolean }>;
export const nutrients = (items: MealItemSnapshot[], portion = 1): Nutrients => Object.fromEntries(NUTRIENTS.map((k) => {
  const v = itemNutrient(items, k, portion);
  return [k, { value: v.value === null ? null : r1(v.value), partial: v.partial }];
})) as Nutrients;

interface Line { name: string; grams: number; carbs: number | null; estimated: boolean; was: number | null; change: "same" | "added" | "removed" | "amount" }
type Value = string | number | null;
export interface FoodPreview {
  kind: Kind;
  action: "new" | "change" | "variant";
  title: string;
  date: string | null;
  time: string | null;
  /** Ingredients as eaten (meal) or for one portion (recipe). */
  lines: Line[];
  carbs: number | null;
  carbsWas: number | null;
  /** Ingredients without a carb value; carbs is then a lower bound. */
  unknown: number;
  /** Totals for the lines above, and before the change or in the original of a variant. */
  nutrients: Nutrients | null;
  nutrientsWas: Nutrients | null;
  variantOf: string | null;
  fields: { field: string; now: Value; was: Value }[];
  saveAsRecipe: boolean;
  usedInMeals: number;
  /** Product changes: what happens to the carbs per portion of the recipes that use it. */
  recipes: { name: string; now: number; was: number }[];
  /** Products whose carb value is not that of the NEVO food they belong to. */
  nevoDiffers: NevoDifference[];
}
interface Plan { preview: FoodPreview; before: unknown; write: (now: number) => number }

const MAX_PENDING = 30;
const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const stale = (message: string) => new RefDataError(message, 409);

const snapshot = (name: string, grams: number, carbsPer100: number | null, estimated: boolean, nevo?: MealItemSnapshot["nevo"], label?: MealItemSnapshot["label"]): MealItemSnapshot => ({
  ...(estimated ? { estimated } : {}), ingredient: name, amount: grams, unit: "g", carbsPer100,
  carbs: carbsPer100 === null ? null : r2((grams * carbsPer100) / 100), ...(nevo ? { nevo } : {}), ...(label ? { label } : {}),
});

/** Looks up current names and carb values. Throws when a product no longer exists. */
function resolve(db: Db, items: FoodItem[], now: number): MealItemSnapshot[] {
  const own = new Map(listIngredients(db).map((i) => [i.id, i]));
  return items.map((it) => {
    if ("kept" in it) return snapshot(it.kept.ingredient, it.grams, it.kept.carbsPer100, it.estimated, it.kept.nevo, it.kept.label);
    if ("name" in it) return snapshot(it.name, it.grams, it.carbs, it.estimated);
    if ("nevo" in it) {
      const food = nevoFood(db, it.nevo);
      if (!food || food.unit !== "g") throw stale("unknown NEVO product, or one that is only listed per 100 ml");
      return snapshot(food.name, it.grams, food.per100.carbs, it.estimated, { version: NEVO.version, confirmedAt: now, food, carbsEdited: false });
    }
    const i = own.get(it.ingredientId);
    if (!i) throw stale("an ingredient no longer exists");
    return snapshot(i.name, it.grams, i.carbsPer100g, it.estimated, i.nevo, factSnapshot(i.label, i.carbsPer100g));
  });
}

/** Turns proposed items into own ingredients for a recipe. NEVO products and new products join the library here. */
function ingredientRows(db: Db, items: FoodItem[], now: number): { ingredientId: number; grams: number }[] {
  const fromName = (name: string, carbs: number | null): number => {
    // The name of a merged duplicate stands for the product it was merged into.
    const same = db.prepare("SELECT i.id, i.carbs_per_100g AS carbs FROM ingredient n JOIN ingredient i ON i.id = COALESCE(n.merged_into, n.id) WHERE n.name = ? COLLATE NOCASE").get(name) as { id: number; carbs: number | null } | undefined;
    if (!same) return createIngredient(db, { name, carbsPer100g: carbs }, now);
    if (same.carbs !== carbs) throw stale(`the library already has "${name}" with another carb value`);
    return same.id;
  };
  return items.map((it) => {
    if ("ingredientId" in it) return { ingredientId: it.ingredientId, grams: it.grams };
    if ("nevo" in it) return { ingredientId: ingredientForNevo(db, nevoFood(db, it.nevo)!, now), grams: it.grams };
    if ("name" in it) return { ingredientId: fromName(it.name, it.carbs), grams: it.grams };
    const { ingredient, carbsPer100, nevo } = it.kept;
    const same = db.prepare("SELECT id FROM ingredient WHERE name = ? COLLATE NOCASE AND carbs_per_100g IS ? AND merged_into IS NULL").get(ingredient, carbsPer100);
    if (same) return { ingredientId: Number(same.id), grams: it.grams };
    return { ingredientId: nevo && !nevo.carbsEdited ? ingredientForNevo(db, nevo.food, now) : fromName(ingredient, carbsPer100), grams: it.grams };
  });
}

function compareLines(now: MealItemSnapshot[], was: MealItemSnapshot[] | null): Line[] {
  const left = [...(was ?? [])];
  const lines = now.map((i): Line => {
    const k = left.findIndex((x) => x.ingredient === i.ingredient);
    const old = k < 0 ? null : left.splice(k, 1)[0]!;
    return { name: i.ingredient, grams: i.amount, carbs: i.carbs, estimated: i.estimated === true, was: old?.amount ?? null,
      change: was === null ? "same" : !old ? "added" : old.amount === i.amount ? "same" : "amount" };
  });
  return [...lines, ...left.map((i): Line => ({ name: i.ingredient, grams: 0, carbs: 0, estimated: false, was: i.amount, change: "removed" }))];
}

/** All given values for something new, only the differences for a change. */
function changedFields(now: Record<string, Value>, was: Record<string, Value> | null) {
  return Object.entries(now).filter(([k, v]) => (was ? v !== was[k] : v !== null)).map(([field, v]) => ({ field, now: v, was: was?.[field] ?? null }));
}

const differences = (db: Db, items: MealItemSnapshot[] | null | undefined): NevoDifference[] =>
  (items ?? []).flatMap((i) => nevoDifference(db, { name: i.ingredient, carbsPer100g: i.carbsPer100, nevo: i.nevo }) ?? []);

const scaled = (items: MealItemSnapshot[], by: number) => items.map((i) => ({ ...i, amount: r2(i.amount * by), carbs: i.carbs === null ? null : r2(i.carbs * by) }));
export const mealSnapshot = (m: Meal): MealItemSnapshot[] =>
  m.items.map((i) => snapshot(i.ingredient, i.grams, i.carbsPer100g, m.recipe?.estimated === true, i.nevo, factSnapshot(i.label, i.carbsPer100g)));
const nameTaken = (db: Db, table: "meal" | "ingredient", name: string, except: number | null) =>
  Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE name = ? COLLATE NOCASE AND id IS NOT ?`).get(name, except));
const clock = (t: number, tz: string) => {
  const { date, minute } = toLocal(t, tz);
  return { date, time: `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}` };
};
const versionOf = (db: Db, kind: Kind, id: number): number | null => {
  const table = { meal: "log_entry", recipe: "meal", product: "ingredient" }[kind];
  // A newer rating by the owner also makes a proposal on that meal stale.
  if (kind === "meal") return (db.prepare("SELECT MAX(l.updated_at, COALESCE(r.updated_at, 0)) AS v FROM log_entry l LEFT JOIN meal_rating r ON r.log_entry_id = l.id WHERE l.id = ?").get(id) as { v: number } | undefined)?.v ?? null;
  return (db.prepare(`SELECT updated_at AS v FROM ${table} WHERE id = ?`).get(id) as { v: number } | undefined)?.v ?? null;
};

/** Score and complaints as one field value, such as "bad:bloated,tired"; the card translates it. */
const ratingText = (r: Rating | null) => r && [r.score, r.complaints.join(",")].filter(Boolean).join(":");

function planMeal(db: Db, tz: string, id: number | null, occurredUtc: number, p: MealPayload, now: number, by: { author: string; reason: string | null }): Plan {
  const old = id === null ? null : getEntry(db, id, tz);
  if (id !== null && old?.mealName == null) throw stale("the logged meal no longer exists");
  const meals = listMeals(db);
  const recipeId = p.recipeId === undefined ? (old?.mealId ?? null) : p.recipeId;
  const recipe = recipeId === null ? null : meals.find((m) => m.id === recipeId);
  if (recipe === undefined) throw stale("the recipe no longer exists");
  // Without new items a change keeps what was logged, unless it points at another recipe.
  const switched = p.recipeId !== undefined && p.recipeId !== old?.mealId;
  const items = p.items ? resolve(db, p.items, now) : old && !switched ? old.mealItems : recipe && mealSnapshot(recipe);
  if (!items && !old) throw stale("a meal needs a recipe or ingredients");
  const name = p.name ?? (old && !switched ? old.mealName! : recipe?.name ?? "");
  if (!items && name !== old!.mealName) throw new RefDataError("this logged meal has no ingredients; pass items to rename it");
  const saveAsRecipe = p.saveAsRecipe === true;
  if (saveAsRecipe && nameTaken(db, "meal", name, null)) throw stale(`a recipe named "${name}" already exists`);
  const portion = p.items ? 1 : (p.portion ?? old?.portion ?? 1);
  const base = items ? itemTotals(items) : { carbs: old!.carbsMeal ?? 0, unknown: old!.carbsComplete === false ? 1 : 0 };
  const extraCarbs = p.extraCarbs === undefined ? (old?.carbsExtra ?? null) : p.extraCarbs;
  const at = clock(occurredUtc, tz);
  const values = {
    name, date: at.date, time: at.time, portion, extraCarbs,
    moment: p.moment === undefined ? (old?.moment ?? null) : p.moment,
    sportPhase: p.sportPhase === undefined ? (old?.sportPhase ?? null) : p.sportPhase,
    note: p.note === undefined ? (old?.note ?? null) : p.note,
    rating: ratingText(p.rating ?? old?.rating ?? null),
  };
  const was = old && { name: old.mealName, date: old.date, time: old.time, portion: old.portion ?? 1, extraCarbs: old.carbsExtra, moment: old.moment, sportPhase: old.sportPhase, note: old.note, rating: ratingText(old.rating) };
  return {
    before: old,
    preview: {
      kind: "meal", action: old ? "change" : "new", title: old?.mealName ?? name, ...at,
      lines: items ? compareLines(scaled(items, portion), old && (old.mealItems ? scaled(old.mealItems, old.portion ?? 1) : [])) : [],
      carbs: r1(base.carbs * portion + (extraCarbs ?? 0)), carbsWas: old?.carbsTotal ?? null, unknown: base.unknown,
      nutrients: items && nutrients(items, portion), nutrientsWas: old?.mealItems ? nutrients(old.mealItems, old.portion ?? 1) : null, variantOf: null,
      // The card shows name, day and time of a new meal in its title.
      fields: changedFields(values, was).filter((f) => old || !["name", "date", "time"].includes(f.field) && !(f.field === "portion" && f.now === 1)),
      saveAsRecipe, usedInMeals: 0, recipes: [], nevoDiffers: differences(db, items),
    },
    write(stamp) {
      // Only a rating: leave the logged line itself alone.
      if (id !== null && p.rating && Object.keys(p).length === 1 && occurredUtc === old!.occurredUtc) {
        setRating(db, id, p.rating, stamp);
        return id;
      }
      let mealId = recipeId;
      if (saveAsRecipe) mealId = writeRecipe(db, null, name, p.items!, undefined, stamp);
      const keep: Partial<LogEntry> = old ?? {};
      const body = {
        glucose: keep.glucose, insulinTypeId: keep.insulinTypeId, insulinUnits: keep.insulinUnits, exerciseMin: keep.exerciseMin,
        exerciseType: keep.exerciseType, factorId: keep.factorId, glucose2h: keep.glucose2h, libreRecordId: keep.libreRecordId, nutritionPurpose: keep.nutritionPurpose,
        date: values.date, time: values.time, moment: values.moment, sportPhase: values.sportPhase, note: values.note, portion, carbsExtra: extraCarbs, mealId,
      };
      // Items or another name than the recipe has need their own snapshot; otherwise the logbook takes it from the recipe or keeps it.
      const saved = saveEntry(db, id, body, tz, stamp, items && (p.items || name !== (old && !switched ? old.mealName : recipe?.name)) ? { name, items } : undefined, { source: "proposal", author: by.author, reason: by.reason });
      if (p.rating) setRating(db, saved, p.rating, stamp);
      return saved;
    },
  };
}

function writeRecipe(db: Db, id: number | null, name: string, items: FoodItem[], details: Record<string, unknown> | undefined, now: number): number {
  const estimated = items.some((i) => i.estimated);
  const mealId = writeMeal(db, id, name, ingredientRows(db, items, now), now, details ?? (estimated ? { servings: 1 } : undefined));
  // Estimated amounts stay marked in everything that is logged from this recipe. A change never clears the mark.
  if (estimated) db.prepare("UPDATE recipe_details SET estimated = 1 WHERE meal_id = ?").run(mealId);
  return mealId;
}

/** The rows of a saved recipe as proposal items. */
export const recipeItems = (m: Meal): FoodItem[] => m.items.map((i) => ({ ingredientId: i.ingredientId, grams: i.grams, estimated: m.recipe?.estimated === true }));

function planRecipe(db: Db, id: number | null, p: RecipePayload, now: number): Plan {
  const old = id === null ? null : (listMeals(db).find((m) => m.id === id) ?? null);
  if (id !== null && !old) throw stale("the recipe no longer exists");
  const name = p.name ?? old?.name ?? "";
  if (nameTaken(db, "meal", name, id)) throw stale(`a recipe named "${name}" already exists`);
  const base = old ?? (p.variantOf === undefined ? null : (listMeals(db).find((m) => m.id === p.variantOf) ?? null));
  const compared = base && mealSnapshot(base);
  const items = p.items ?? recipeItems(old!);
  const rows = resolve(db, items, now), totals = itemTotals(rows);
  const was = old && { name: old.name, servings: old.recipe?.servings ?? 1, yieldGrams: old.recipe?.yieldGrams ?? null, yieldMl: old.recipe?.yieldMl ?? null, source: old.recipe?.source ?? null, preparation: old.recipe?.preparation ?? null };
  const pick = <K extends "servings" | "yieldGrams" | "yieldMl" | "source" | "preparation">(k: K, empty: Value) => (p[k] === undefined ? (was?.[k] ?? empty) : p[k]) as Value;
  const values = { name, servings: pick("servings", 1), yieldGrams: pick("yieldGrams", null), yieldMl: pick("yieldMl", null), source: pick("source", null), preparation: pick("preparation", null) };
  const { name: _n, ...details } = values;
  const partner = p.countWith === undefined ? null : (listMeals(db).find((m) => m.id === p.countWith) ?? null);
  if (p.countWith !== undefined && (!partner || partner.id === id)) throw stale("the recipe to count with no longer exists");
  const together = partner && id !== null && mealGroups(db).some((g) => [id, partner.id].every((x) => g.members.some((m) => m.id === x)));
  return {
    before: old,
    preview: {
      kind: "recipe", action: old ? "change" : base ? "variant" : "new", title: old?.name ?? name, date: null, time: null,
      lines: compareLines(rows, compared), carbs: totals.carbs, carbsWas: base?.carbs ?? null, unknown: totals.unknown,
      nutrients: nutrients(rows), nutrientsWas: compared && nutrients(compared), variantOf: old ? null : (base?.name ?? null),
      fields: [...changedFields(values, was).filter((f) => old || f.field !== "name"), ...(partner && !together ? [{ field: "countWith", now: partner.name, was: null }] : [])],
      saveAsRecipe: false, usedInMeals: 0, recipes: [], nevoDiffers: differences(db, rows),
    },
    write(stamp) {
      const mealId = id !== null && Object.keys(p).every((k) => k === "countWith") ? id : writeRecipe(db, id, name, items, details, stamp);
      if (p.countWith !== undefined) groupMeals(db, [p.countWith, mealId], null, stamp);
      // A variant is made to compare with the original, so do not suggest counting them together.
      else if (p.variantOf !== undefined && base) skipPair(db, p.variantOf, mealId);
      return mealId;
    },
  };
}

function planMerge(db: Db, id: number, into: number): Plan {
  const all = listIngredients(db), old = all.find((i) => i.id === id), keep = all.find((i) => i.id === into);
  if (!old || !keep || id === into) throw stale("one of the two products no longer exists");
  const diff = (k: "carbsPer100g" | "brand") => (old[k] === keep[k] ? [] : [{ field: k, now: keep[k], was: old[k] }]);
  return {
    before: { ingredient: old, into },
    preview: {
      ...productPreview("change", old.name), fields: [{ field: "mergeInto", now: keep.name, was: old.name }, ...diff("carbsPer100g"), ...diff("brand")],
      usedInMeals: old.usedInMeals, recipes: recipeEffect(db, id, keep.carbsPer100g),
    },
    write(stamp) {
      Object.assign(this.before as object, mergeIngredient(db, id, into, stamp));
      return into;
    },
  };
}

const productPreview = (action: "new" | "change", title: string): FoodPreview => ({
  kind: "product", action, title, date: null, time: null, lines: [], carbs: null, carbsWas: null, unknown: 0, nutrients: null, nutrientsWas: null,
  variantOf: null, fields: [], saveAsRecipe: false, usedInMeals: 0, recipes: [], nevoDiffers: [],
});
/** Carbs per portion of every recipe with this product, now and with another carb value. */
function recipeEffect(db: Db, id: number, carbs: number | null): FoodPreview["recipes"] {
  return listMeals(db).filter((m) => m.items.some((i) => i.ingredientId === id)).flatMap((m) => {
    const now = r1(m.items.reduce((s, i) => s + (i.ingredientId === id ? (i.grams * (carbs ?? 0)) / 100 : (i.carbs ?? 0)), 0));
    return now === m.carbs ? [] : [{ name: m.name, now, was: m.carbs }];
  });
}

function planProduct(db: Db, id: number | null, p: ProductPayload): Plan {
  if (p.mergeInto !== undefined) return planMerge(db, id!, p.mergeInto);
  const old = id === null ? null : (listIngredients(db).find((i) => i.id === id) ?? null);
  if (id !== null && !old) throw stale("the product no longer exists");
  const keys = ["name", "carbsPer100g", "portionG", "portionLabel", "category", "note", "brand", "barcode"] as const;
  const of = (x: Partial<Ingredient> | ProductPayload | null, k: (typeof keys)[number]): Value => x?.[k] ?? null;
  const was = old && Object.fromEntries(keys.map((k) => [k, of(old, k)]));
  const values = Object.fromEntries(keys.map((k) => [k, p[k] === undefined ? of(old, k) : p[k]!])) as Record<string, Value>;
  const food = p.nevo === undefined ? null : nevoFood(db, p.nevo);
  if (p.nevo !== undefined && food?.unit !== "g") throw stale("unknown NEVO product, or one that is only listed per 100 ml");
  if (food) values.carbsPer100g = food.per100.carbs;
  const label = p.label, per100 = (v: number | null) => (v === null ? null : r2((v * 100) / label!.basisGrams));
  if (label && label.values.carbs !== undefined) values.carbsPer100g = per100(label.values.carbs);
  const source = (f: { code: number; name: string }) => `${f.name} (${f.code})`;
  const linked = food && (old?.nevo?.food.code !== food.code || old.nevo.version !== NEVO.version || old.nevo.carbsEdited) ? [{ field: "nevo", now: source(food), was: old?.nevo ? source(old.nevo.food) : null }] : [];
  if (nameTaken(db, "ingredient", String(values.name), id)) throw stale(`the library already has a product named "${values.name}"`);
  // Every nutrient the label or NEVO brings, next to what was known before.
  const known = old ? facts(old) : {}, brought = food ? facts({ carbsPer100g: food.per100.carbs, nevo: { version: NEVO.version, confirmedAt: 0, food, carbsEdited: false }, label: old?.label }) : {};
  const nutrition = NUTRIENT_KEYS.filter((k) => k !== "carbs").flatMap((k) => {
    const now = label && label.values[k] !== undefined ? per100(label.values[k]!) : food ? (brought[k]?.value ?? null) : undefined;
    const before = known[k]?.value ?? null;
    return now === undefined || now === before ? [] : [{ field: "per100." + k, now, was: before }];
  });
  const origin = label && (label.source !== known.carbs?.source || label.reference !== known.carbs?.reference) ? [
    { field: "labelSource", now: label.source as Value, was: old ? (known.carbs?.source ?? null) : null },
    ...(label.reference ? [{ field: "reference", now: label.reference as Value, was: known.carbs?.reference ?? null }] : []),
    ...(label.basis === "100g" ? [] : [{ field: "basis", now: `${label.basis === "100ml" ? "100 ml" : "1 ×"} = ${label.basisGrams} g`, was: null }]),
  ] : [];
  return {
    before: old,
    preview: {
      ...productPreview(old ? "change" : "new", old?.name ?? String(values.name)),
      fields: [...linked, ...changedFields(values, was).filter((f) => old || f.field !== "name"), ...nutrition, ...origin], usedInMeals: old?.usedInMeals ?? 0,
      recipes: old && values.carbsPer100g !== old.carbsPer100g ? recipeEffect(db, old.id, values.carbsPer100g as number | null) : [],
      nevoDiffers: food || label ? [] : [nevoDifference(db, { name: String(values.name), carbsPer100g: values.carbsPer100g as number | null, nevo: old?.nevo })].filter((x) => x !== null),
    },
    write(stamp) {
      const body = { ...values, ...(label ? { label: { ...label.values, basis: label.basis, basisGrams: label.basisGrams, source: label.source, reference: label.reference, version: label.version } } : {}) };
      const saved = id ?? createIngredient(db, body, stamp);
      if (id !== null) updateIngredient(db, id, body, stamp);
      if (food) followNevo(db, saved, food, stamp);
      return saved;
    },
  };
}

function plan(db: Db, tz: string, p: NewProposal, now: number): Plan {
  if (p.kind === "meal") return planMeal(db, tz, p.targetId, p.occurredUtc!, p.payload, now, { author: p.proposedBy ?? "owner", reason: p.reason });
  return p.kind === "recipe" ? planRecipe(db, p.targetId, p.payload, now) : planProduct(db, p.targetId, p.payload);
}

/** Separate proposals only; those in a correction batch are reviewed on their own screen. */
export const pendingFoodCount = (db: Db): number => Number(db.prepare("SELECT COUNT(*) AS n FROM food_proposal WHERE status = 'pending' AND batch_id IS NULL").get()!.n);

export type Confidence = "high" | "medium" | "low";
export interface InBatch { batchId: number; confidence: Confidence | null; findingKey: string | null }

/** Checks and stores a proposal. Returns the preview the owner will see. */
export function proposeFood(db: Db, tz: string, p: NewProposal, proposedBy: string, now = Date.now(), batch?: InBatch): { id: number; preview: FoodPreview } {
  if (!batch && pendingFoodCount(db) >= MAX_PENDING) throw new RefDataError(`There are already ${MAX_PENDING} open food proposals. Ask the user to review them in Glidepath first`);
  const { preview } = plan(db, tz, p, now);
  // The same ingredients with a corrected value are a change too.
  const values = preview.carbs !== preview.carbsWas || JSON.stringify(preview.nutrients) !== JSON.stringify(preview.nutrientsWas);
  if (preview.action === "change" && !preview.fields.length && !values && preview.lines.every((l) => l.change === "same")) throw new RefDataError("nothing would change");
  const version = p.targetId === null ? null : versionOf(db, p.kind, p.targetId);
  const id = Number(db.prepare(`INSERT INTO food_proposal (kind, target_id, target_version, occurred_utc, payload_json, reason, proposed_by, created_at, batch_id, confidence, finding_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(p.kind, p.targetId, version, p.occurredUtc, JSON.stringify(p.payload), p.reason, proposedBy, now, batch?.batchId ?? null, batch?.confidence ?? null, batch?.findingKey ?? null).lastInsertRowid);
  return { id, preview };
}

const SELECT = `SELECT id, kind, target_id AS targetId, target_version AS version, occurred_utc AS occurredUtc, payload_json AS payload, reason, created_at AS createdAt, proposed_by AS proposedBy
  FROM food_proposal WHERE status = 'pending'`;
const parse = (r: Record<string, unknown>) => ({ ...r, payload: JSON.parse(String(r.payload)) }) as unknown as Stored;
const outdated = (db: Db, p: Stored) => p.targetId !== null && versionOf(db, p.kind, p.targetId) !== p.version;

/** Open proposals, oldest first. `preview` is null when the proposal can no longer be carried out; it can still be discarded. */
export function foodProposals(db: Db, tz: string, now = Date.now(), batchId: number | null = null) {
  return db.prepare(SELECT + (batchId === null ? " AND batch_id IS NULL ORDER BY id" : " AND batch_id = ? ORDER BY id")).all(...(batchId === null ? [] : [batchId])).map((r) => {
    const p = parse(r);
    const head = { id: p.id, kind: p.kind, targetId: p.targetId, reason: p.reason, createdAt: p.createdAt };
    try {
      return { ...head, name: p.payload.name ?? null, preview: outdated(db, p) ? null : plan(db, tz, p, now).preview };
    } catch (e) {
      if (!(e instanceof RefDataError)) throw e;
      return { ...head, name: p.payload.name ?? null, preview: null };
    }
  });
}

/** The owner accepts or discards a proposal in the app. The change and the decision are one transaction. */
export function decideFoodProposal(db: Db, tz: string, id: number, accept: unknown, now = Date.now()): { id: number | null } {
  if (typeof accept !== "boolean") throw new RefDataError("accept must be true or false");
  return inTransaction(db, () => {
    const row = db.prepare(SELECT + " AND id = ?").get(id);
    if (!row) throw stale("proposal is not pending");
    const p = parse(row);
    let result: number | null = null, before: unknown = null, seen: FoodPreview | null = null;
    if (accept) {
      if (outdated(db, p)) throw stale("changed since the proposal");
      const todo = plan(db, tz, p, now);
      before = todo.before;
      seen = todo.preview;
      result = todo.write(now);
    }
    db.prepare("UPDATE food_proposal SET status = ?, decided_at = ?, before_json = ?, result_id = ?, result_version = ?, preview_json = ?, error = NULL WHERE id = ?")
      .run(accept ? "accepted" : "rejected", now, before ? JSON.stringify(before) : null, result, result === null ? null : versionOf(db, p.kind, p.targetId ?? result), seen && JSON.stringify(seen), id);
    return { id: result };
  });
}

/**
 * Takes an accepted proposal back. Only while nothing else changed the same meal, recipe or product since, so a later
 * edit is never lost. Something that was new is removed, unless it is in use by now.
 */
export function undoFoodProposal(db: Db, id: number, now = Date.now()): void {
  inTransaction(db, () => {
    const r = db.prepare(`SELECT kind, target_id AS targetId, result_id AS resultId, result_version AS version, before_json AS before, payload_json AS payload
      FROM food_proposal WHERE id = ? AND status = 'accepted' AND undone_at IS NULL`).get(id) as
      { kind: Kind; targetId: number | null; resultId: number; version: number | null; before: string | null; payload: string } | undefined;
    if (!r || r.version === null) throw stale("this change cannot be undone");
    const row = r.targetId ?? r.resultId;
    if (versionOf(db, r.kind, row) !== r.version) throw stale("changed again after this correction");
    if (r.targetId === null) {
      if (r.kind === "meal") throw new RefDataError("remove a new meal in the logbook", 409);
      if (r.kind === "recipe") deleteMeal(db, row); else deleteIngredient(db, row);
    } else if (r.kind === "meal") {
      const e = JSON.parse(r.before!) as LogEntry;
      restoreMeal(db, row, e, { source: "undo", author: "owner", reason: null }, now);
      if ((JSON.parse(r.payload) as MealPayload).rating) {
        if (e.rating) setRating(db, row, e.rating, now); else db.prepare("DELETE FROM meal_rating WHERE log_entry_id = ?").run(row);
      }
    } else if (r.kind === "recipe") {
      const m = JSON.parse(r.before!) as Meal, d = m.recipe;
      const items = m.items.map((i) => ({ ingredientId: i.ingredientId, grams: i.grams }));
      if (items.some((i) => !db.prepare("SELECT 1 FROM ingredient WHERE id = ?").get(i.ingredientId))) throw stale("an ingredient no longer exists");
      writeMeal(db, row, m.name, items, now, d && { servings: d.servings, yieldGrams: d.yieldGrams, yieldMl: d.yieldMl ?? null, source: d.source, preparation: d.preparation });
      if (d) db.prepare("UPDATE recipe_details SET estimated = ? WHERE meal_id = ?").run(Number(d.estimated === true), row);
      else db.prepare("DELETE FROM recipe_details WHERE meal_id = ? AND photo IS NULL").run(row);
    } else if ((JSON.parse(r.payload) as ProductPayload).mergeInto !== undefined) {
      unmergeIngredient(db, row, JSON.parse(r.before!) as MergeBefore, now);
    } else {
      const { label, nevo, ...old } = JSON.parse(r.before!) as Ingredient;
      updateIngredient(db, row, { ...old }, now);
      restoreFacts(db, row, label);
      db.prepare("DELETE FROM ingredient_source WHERE ingredient_id = ?").run(row);
      if (nevo) db.prepare("INSERT INTO ingredient_source (ingredient_id, version, code, confirmed_at, food_json) VALUES (?,?,?,?,?)").run(row, nevo.version, nevo.food.code, nevo.confirmedAt, JSON.stringify(nevo.food));
    }
    db.prepare("UPDATE food_proposal SET undone_at = ? WHERE id = ?").run(now, id);
  });
}
