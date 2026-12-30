import { createHash } from "node:crypto";
import type { Db } from "./db.ts";
import type { Confidence, FoodItem, MealPayload, NewProposal, ProductPayload } from "./food-proposal.ts";
import { tr, type Lang } from "./i18n.ts";
import type { MessageKey } from "./i18n/nl.ts";
import { listEntries, mealRevisions, type LogEntry } from "./logbook.ts";
import { itemNutrient } from "./analytics/nutrition.ts";
import { brandOf, foodWords, isPackaged, matchNevo, nevoHeads, preparationOf, samePreparation, type NevoMatch } from "./nevo-match.ts";
import { NEVO, nevoFood } from "./nevo.ts";
import { facts, isVerified, KJ, NUTRIENT_KEYS, type Facts, type NutrientKey, type OwnSource } from "./nutrients.ts";
import { listIngredients, listMeals, type Ingredient, type Meal, type MealItemSnapshot } from "./reference.ts";

/**
 * Nutrition data quality engine (docs/nutrition-quality.md), shared by the app, the MCP server and the scheduled check.
 *
 * It only reads. Every rule returns findings; a finding can carry a ready proposal, which goes through the same
 * preview, approval and undo as any other food proposal. Nothing here changes a product, recipe or meal.
 */
export const PRODUCT_RULES = ["missing_carbs", "nevo_suggestion", "nevo_edited", "nevo_outdated", "raw_cooked", "per_serving", "kj_as_kcal", "energy_mismatch", "impossible_values", "source_difference",
  "branded_generic", "portion_weight", "duplicate_exact", "duplicate_possible", "no_source", "label_missing", "missing_nutrients"] as const;
export const RECIPE_RULES = ["recipe_empty", "recipe_missing_carbs", "recipe_ingredient_missing", "recipe_portion_weight", "recipe_yield", "recipe_low_carb", "recipe_differs_from_meals"] as const;
export const MEAL_RULES = ["meal_missing_carbs", "meal_weight", "meal_outdated_value"] as const;
export const RULES = [...PRODUCT_RULES, ...RECIPE_RULES, ...MEAL_RULES] as const;
export type Rule = (typeof RULES)[number];
/** error: a value is most likely wrong. check: needs a look. info: works, but the source or completeness can be better. */
export const SEVERITIES = ["error", "check", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];
export type EntityType = "product" | "recipe" | "meal";

export interface Finding {
  /** Stays the same while the evidence is the same. New values give a new key, so a dismissed finding returns only with new evidence. */
  key: string;
  rule: Rule;
  severity: Severity;
  entity: { type: EntityType; id: number; name: string; at?: number };
  current: string | null;
  recommended: string | null;
  reason: string;
  /** What the finding rests on: source, code, version and values. */
  evidence: string[];
  confidence: Confidence;
  impact: { recipes: number; meals: number };
  proposal: NewProposal | null;
}

const DAY = 86_400_000, MEAL_DAYS = 365;
const r1 = (x: number) => Math.round(x * 10) / 10;
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const apart = (a: number, b: number) => Math.abs(a - b);
/** Clearly another value: more than 2 g and more than 15% of the larger one. */
const differs = (a: number, b: number) => apart(a, b) > Math.max(2, 0.15 * Math.max(a, b));
const near = (a: number, b: number, part = 0.1) => apart(a, b) <= Math.max(0.5, part * Math.max(a, b));

type Draft = Omit<Finding, "key" | "reason" | "evidence" | "current" | "recommended" | "proposal"> & {
  vars?: Record<string, string | number>; evidence?: string[]; current?: string | null; recommended?: string | null; proposal?: { targetId: number; kind: "product" | "recipe" | "meal"; payload: object; at?: number } | null; seed?: unknown;
};

const matches = new WeakMap<Db, Map<number, { at: number; match: NevoMatch }>>();
/** Matching the whole library costs most, and only changes with the product. */
function matchOf(db: Db, i: Ingredient): NevoMatch {
  const cache = matches.get(db) ?? matches.set(db, new Map()).get(db)!;
  const known = cache.get(i.id);
  if (known?.at === i.updatedAt) return known.match;
  const match = matchNevo(db, i);
  cache.set(i.id, { at: i.updatedAt, match });
  return match;
}

/** How many logged meals hold a product, by the name it had when it was logged. */
function mealUse(db: Db): (i: Ingredient) => number {
  const use = new Map<string, number>();
  for (const r of db.prepare("SELECT DISTINCT l.id, json_extract(j.value, '$.ingredient') AS name FROM log_entry l, json_each(l.meal_items_json) j WHERE l.meal_items_json IS NOT NULL").all() as { name: string }[])
    use.set(r.name.toLowerCase(), (use.get(r.name.toLowerCase()) ?? 0) + 1);
  return (i) => sum([i.name, ...(i.aliases ?? [])].map((n) => use.get(n.toLowerCase()) ?? 0));
}

// ---------- products ----------

/** What a portion label says about its weight. Wide on purpose: only a clear mistake counts. */
const PORTION: [RegExp, number, number][] = [
  [/theelepel|\btl\b/i, 1, 15], [/eetlepel|\bel\b/i, 3, 40], [/\bsne(e|de|etje)/i, 10, 110], [/\bplak/i, 3, 250], [/handje|handvol/i, 8, 80], [/\bglas/i, 80, 600], [/kop(je)?\b|beker/i, 80, 600], [/bord\b/i, 100, 900],
];
const kcalPer = (f: Facts) => {
  const v = (k: NutrientKey) => f[k]?.value;
  const [carbs, protein, fat] = [v("carbs"), v("protein"), v("fat")];
  if (carbs === undefined || protein === undefined || fat === undefined) return null;
  // European labels: 4 kcal per gram of carbohydrate and protein, 9 for fat, 2 for fibre. Polyols give 2.4, so without that figure the low end is lower.
  const high = 4 * carbs + 4 * protein + 9 * fat + 2 * (v("fibre") ?? 0);
  const polyols = v("sugars") === undefined ? 0 : 1.6 * Math.max(0, carbs - v("sugars")!);
  return { high, low: 4 * carbs + 4 * protein + 9 * fat - polyols };
};
const DRINKS = /wijn|bier|likeur|drank|sterke|cider|port\b|alcohol/i;

function productFindings(db: Db, i: Ingredient, all: Ingredient[], impact: Finding["impact"]): Draft[] {
  const out: Draft[] = [], f = facts(i), carbs = i.carbsPer100g, packaged = isPackaged(i), linked = i.nevo && !i.nevo.carbsEdited;
  const entity = { type: "product" as const, id: i.id, name: i.name };
  const used = impact.recipes + impact.meals > 0;
  const add = (rule: Rule, severity: Severity, confidence: Confidence, d: Partial<Draft> = {}) => { out.push({ rule, severity, entity, confidence, impact, ...d }); };
  const change = (payload: ProductPayload) => ({ kind: "product" as const, targetId: i.id, payload });
  const g = (x: number | null) => (x === null ? null : `${r1(x)} g`);
  const m = i.nevo ? null : matchOf(db, i), best = m?.candidates[0];
  const source = (c: { name: string; code: number; per100: { carbs: number } }, version: string = NEVO.version) => `NEVO ${version} · ${c.name} (${c.code}) · ${r1(c.per100.carbs)} g`;
  let explained = false; // The value itself is already questioned, so do not also suggest a plain link.

  if (i.nevo && i.nevo.version !== NEVO.version) {
    const now = nevoFood(db, i.nevo.food.code);
    add("nevo_outdated", "check", now?.name === i.nevo.food.name ? "high" : "medium", { vars: { version: i.nevo.version, now: NEVO.version }, current: g(carbs), recommended: now && g(now.per100.carbs),
      evidence: now ? [source(i.nevo.food, i.nevo.version), source(now)] : [source(i.nevo.food, i.nevo.version)], proposal: now?.unit === "g" ? change({ nevo: now.code }) : null });
  } else if (i.nevo?.carbsEdited && !isVerified(f.carbs?.source)) {
    add("nevo_edited", "check", "medium", { vars: { nevo: i.nevo.food.name }, current: g(carbs), recommended: g(i.nevo.food.per100.carbs), evidence: [source(i.nevo.food, i.nevo.version)], proposal: change({ nevo: i.nevo.food.code }) });
    explained = true;
  }

  // Raw and cooked: the stated preparation must be the one the value belongs to.
  const prep = preparationOf(i.name);
  if (linked && prep && !samePreparation(prep, preparationOf(i.nevo!.food.name))) {
    add("raw_cooked", "error", "high", { vars: { nevo: i.nevo!.food.name }, current: i.nevo!.food.name, evidence: [source(i.nevo!.food, i.nevo!.version)] });
  } else if (!i.nevo && prep && carbs !== null && best && best.score >= 0.85 && !isVerified(f.carbs?.source) && samePreparation(prep, best.preparation) && best.preparation && differs(carbs, best.per100.carbs)) {
    const { candidates } = matchNevo(db, { name: i.name.replace(/\([^)]*\)/g, " ").replace(/\b(rauwe?|droge?|droog|gekookte?|gebakken|gestoomde?|gefrituurde?|gegrilde?)\b/gi, " "), carbsPer100g: carbs }, 12);
    const other = candidates.find((c) => c.preparation && !samePreparation(prep, c.preparation) && near(c.per100.carbs, carbs, 0.12));
    if (other) {
      add("raw_cooked", "error", "medium", { vars: { nevo: other.name }, current: g(carbs), recommended: g(best.per100.carbs), evidence: [source(other), source(best)], proposal: change({ nevo: best.code }) });
      explained = true;
    }
  }

  // A value per portion that was stored as if it were per 100 g.
  if (!explained && !linked && carbs !== null && i.portionG !== null && apart(i.portionG, 100) >= 25 && best && best.score >= 0.85 && best.per100.carbs >= 3 && !isVerified(f.carbs?.source)
    && differs(carbs, best.per100.carbs) && near(carbs, (best.per100.carbs * i.portionG) / 100, 0.08)) {
    add("per_serving", "error", "medium", { vars: { portion: i.portionG }, current: g(carbs), recommended: g(best.per100.carbs), evidence: [source(best)], proposal: change({ nevo: best.code }) });
    explained = true;
  }

  if (m && best && !explained && !isVerified(f.carbs?.source)) {
    const value = carbs === null ? "check" as const : differs(carbs, best.per100.carbs) ? "check" as const : "info" as const;
    const others = m.candidates.slice(1, 4).filter((c) => c.score >= best.score - 0.15);
    if (m.confidence && m.confidence !== "low") {
      add(carbs === null ? "missing_carbs" : "nevo_suggestion", carbs === null && used ? "error" : value, m.confidence, {
        vars: { nevo: best.name, note: m.ambiguous ?? "clear" }, current: g(carbs), recommended: `${g(best.per100.carbs)} · ${best.name}`, evidence: [source(best), ...others.map((c) => source(c))], proposal: change({ nevo: best.code }) });
      explained = true;
    }
  }
  if (carbs === null && !explained) add("missing_carbs", used ? "error" : "check", "high", { evidence: m?.candidates.slice(0, 3).map((c) => source(c)) ?? [] });
  // Where the value came from. A generic product without a sure match needs a choice by the owner.
  else if (carbs !== null && !isVerified(f.carbs?.source) && !explained) add(packaged ? "label_missing" : "no_source", "info", "high", { current: g(carbs), evidence: m?.candidates.slice(0, 3).map((c) => source(c)) ?? [] });
  else if (isVerified(f.carbs?.source)) {
    const missing = NUTRIENT_KEYS.filter((k) => !f[k]);
    if (missing.length) add("missing_nutrients", "info", "high", { current: missing.join(", ") });
  }

  // Own values that contradict each other.
  const kcal = f.kcal, energy = kcalPer(f), own = i.label && Object.keys(i.label).length > 0;
  if (own && kcal && energy && !DRINKS.test(`${i.name} ${i.category ?? ""}`)) {
    const shown = `${Math.round(kcal.value)} kcal`, expected = `${Math.round(energy.high)} kcal`;
    if (energy.high >= 20 && kcal.value / energy.high > 3.6 && kcal.value / energy.high < 4.8) {
      const value = r1(kcal.value / KJ);
      add("kj_as_kcal", "error", "high", { current: shown, recommended: `${value} kcal`, vars: { expected }, proposal: i.label!.kcal ? change({ label: { basis: "100g", basisGrams: 100, source: i.label!.kcal.source as OwnSource, reference: i.label!.kcal.reference, version: i.label!.kcal.version, values: { kcal: value } } }) : null });
    } else if (kcal.value > energy.high + Math.max(25, 0.2 * energy.high) || kcal.value < energy.low - Math.max(25, 0.2 * energy.high)) add("energy_mismatch", "check", "medium", { current: shown, vars: { expected } });
  }
  const over = ([["sugars", "carbs"], ["saturatedFat", "fat"]] as const).find(([part, whole]) => f[part] && f[whole] && f[part]!.value > f[whole]!.value + 0.5);
  const total = sum((["carbs", "protein", "fat", "fibre", "salt"] as const).map((k) => f[k]?.value ?? 0));
  if (own && (over || total > 105)) add("impossible_values", "error", "high", { current: over ? over.map((k) => `${k} ${r1(f[k]!.value)} g`).join(" > ") : `${r1(total)} g` });

  // A checked label stays when NEVO says something else: NEVO holds averages.
  const other = i.nevo?.food ?? (best && best.score >= 0.85 ? { ...best } : null);
  if (carbs !== null && other && (f.carbs?.source === "manufacturer" || f.carbs?.source === "package") && differs(carbs, other.per100.carbs))
    add("source_difference", "info", "medium", { current: g(carbs), evidence: [source(other), ...(f.carbs.reference ? [f.carbs.reference] : [])], vars: { nevo: g(other.per100.carbs)! } });
  if (linked && packaged) add("branded_generic", "check", "medium", { current: g(carbs), vars: { nevo: i.nevo!.food.name }, evidence: [source(i.nevo!.food, i.nevo!.version)] });

  if (i.portionG !== null) {
    const rule = PORTION.find(([re]) => i.portionLabel && re.test(i.portionLabel)), count = Number(/^\s*(\d+)/.exec(i.portionLabel ?? "")?.[1] ?? 1) || 1;
    if (i.portionG > 1000 || (rule && (i.portionG < rule[1] * count * 0.5 || i.portionG > rule[2] * count))) add("portion_weight", "check", "medium", { current: `${i.portionLabel ?? "1"} = ${i.portionG} g` });
  }

  // Duplicates, reported once: on the product that would go.
  const words = foodWords(i.name).sort().join(" "), brand = brandOf(i), plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}%+]+/gu, " ").trim().split(" ").sort().join(" ");
  for (const o of all) {
    if (o.id === i.id || preferred(i, o) === i) continue;
    const barcode = i.barcode !== null && i.barcode === o.barcode;
    if (!barcode && (brandOf(o) !== brand || preparationOf(o.name) !== prep || !words || foodWords(o.name).sort().join(" ") !== words)) continue;
    // Other values mean another product, whatever the names say.
    if (carbs !== null && o.carbsPer100g !== null && !near(carbs, o.carbsPer100g, 0.1)) continue;
    const exact = barcode || (plain(i.name) === plain(o.name) && carbs === o.carbsPer100g);
    add(exact ? "duplicate_exact" : "duplicate_possible", "check", exact ? "high" : "medium", { current: `${i.name} · ${g(carbs) ?? "?"}`, recommended: `${o.name} · ${g(o.carbsPer100g) ?? "?"}`, vars: { other: o.name },
      evidence: barcode ? [`barcode ${i.barcode}`] : [], proposal: change({ mergeInto: o.id }), seed: o.id });
    break;
  }
  return out;
}

/** The product to keep of two: a checked source first, then the one recipes use, then the oldest. */
function preferred(a: Ingredient, b: Ingredient): Ingredient {
  const rank = (i: Ingredient) => [Number(isVerified(facts(i).carbs?.source)), i.usedInMeals, Number(i.carbsPer100g !== null), -i.id];
  const [x, y] = [rank(a), rank(b)];
  const k = x.findIndex((v, n) => v !== y[n]);
  return k < 0 || x[k]! > y[k]! ? a : b;
}

// ---------- recipes and meals ----------

const VOLUME = /(\d+(?:[.,]\d+)?)\s?(ml|cl|dl|l|liter)\b/i;
/** A volume that is named, in ml. */
export function namedVolume(text: string | null): number | null {
  const m = VOLUME.exec(text ?? "");
  if (!m) return null;
  const v = Number(m[1]!.replace(",", ".")) * ({ ml: 1, cl: 10, dl: 100 }[m[2]!.toLowerCase()] ?? 1000);
  return v >= 50 && v <= 20_000 ? v : null;
}
/** A bowl holds at most about this many grams per ml, thick stew included. */
const DENSE = 1.5;
/** More than anyone eats of one dish; a pan, not a plate. */
const PLATE = 1300;
/** Words in a recipe name that describe the dish, not something in it. */
const DISH = new Set(foodWords("soep salade ovenschotel ontbijt lunch diner avondeten tussendoortje snack maaltijd gerecht schotel stamppot stoofpot roerbak wok wrap bowl kom bord glas portie saus pan gebakken broodje tosti pizza smoothie shake ovengerecht hapje toetje dessert borrel bereid standaard familie recept Hollandse Italiaanse Griekse Mexicaanse Indiase Aziatische zelfgemaakt zelfgemaakte huisgemaakt huisgemaakte bruin bruine wit witte rood rode groen groene vol volle mager magere mix bolognese fruit groente groenten vlees vis kruiden"));
/** Foods that decide the carbohydrates, looked for in the preparation text. */
const CARB_WORDS = new Set(foodWords("rijst pasta aardappel aardappelen brood bloem meel suiker honing melk banaan bonen linzen kikkererwten couscous quinoa noedels bami havermout siroop maizena paneermeel"));
const LOW_CARB = /koolhydraat\s?arm|low[\s-]?carb|\bketo\b/i;
/** A product for cold cuts in general covers the ones a recipe name mentions. */
const COLD_CUTS = foodWords("vleeswaren")[0]!;
const STARCH = new Set(foodWords("brood pasta rijst wrap tortilla noedels aardappel stokbrood"));

const holds = (word: string, have: string[]) => have.some((h) => h === word || (word.length >= 3 && h.startsWith(word)) || (word.length >= 4 && h.includes(word)) || (h.length >= 4 && word.includes(h)));

function recipeFindings(db: Db, m: Meal, meals: LogEntry[], products: Ingredient[]): Draft[] {
  const out: Draft[] = [], entity = { type: "recipe" as const, id: m.id, name: m.name }, impact = { recipes: 1, meals: m.timesUsed };
  const add = (rule: Rule, severity: Severity, confidence: Confidence, d: Partial<Draft> = {}) => { out.push({ rule, severity, entity, confidence, impact, ...d }); };
  if (!m.items.length) { add("recipe_empty", "check", "high"); return out; }
  const missing = m.items.filter((i) => i.carbsPer100g === null);
  if (missing.length) add("recipe_missing_carbs", "error", "high", { current: missing.map((i) => i.ingredient).join(", "), vars: { n: missing.length } });

  const have = m.items.flatMap((i) => [...foodWords(i.ingredient), ...(i.nevo ? foodWords(i.nevo.food.name) : [])]).flatMap((w) => (w === COLD_CUTS ? [w, "ham", "salami", "kipfilet"] : [w])), heads = nevoHeads(db);
  const words = (text: string) => [...new Set((text.match(/[\p{L}'’-]+/gu) ?? []))].flatMap((w) => foodWords(w).map((stemmed) => ({ w, stemmed })));
  const inName = words(m.name.replace(/\b(zonder|geen)\s+[\p{L}-]+/giu, "")).filter((x) => heads.has(x.stemmed) && !DISH.has(x.stemmed) && !holds(x.stemmed, have));
  if (inName.length) add("recipe_ingredient_missing", "check", "medium", { current: inName.map((x) => x.w).join(", "), vars: { where: "name" } });
  const inText = words((m.recipe?.preparation ?? "").replace(/\b(zonder|geen)\s+[\p{L}-]+/giu, "")).filter((x) => CARB_WORDS.has(x.stemmed) && !holds(x.stemmed, have) && !inName.some((n) => n.stemmed === x.stemmed));
  if (inText.length) add("recipe_ingredient_missing", "check", "low", { current: [...new Set(inText.map((x) => x.w.toLowerCase()))].join(", "), vars: { where: "preparation" } });

  // Amounts of the whole pan that were stored as one portion.
  const grams = sum(m.items.map((i) => i.grams)), servings = m.recipe?.servings ?? 1, volume = namedVolume(m.name);
  const yieldMl = m.recipe?.yieldMl ?? null, yieldG = m.recipe?.yieldGrams ?? null;
  const portionMl = volume ?? (yieldMl ? yieldMl / servings : null);
  if (grams > PLATE || (portionMl !== null && grams > portionMl * DENSE)) {
    const divided = (n: number): FoodItem[] => m.items.map((i) => ({ ingredientId: i.ingredientId, grams: Math.max(0.1, r1(i.grams / n)), estimated: m.recipe?.estimated === true }));
    const plausible = (g: number) => g >= 100 && g <= PLATE && (portionMl === null || (g <= portionMl * DENSE && g >= portionMl * 0.3));
    const fits = servings > 1 && plausible(grams / servings);
    // Without a number of portions the size of the bowl gives an estimate, never a certainty.
    const guess = !fits && servings === 1 && volume !== null ? Math.max(2, Math.round((yieldMl ?? yieldG ?? grams) / volume)) : null;
    add("recipe_portion_weight", "error", fits ? (portionMl !== null ? "high" : "medium") : "low", {
      current: `${Math.round(grams)} g`, recommended: fits ? `${Math.round(grams / servings)} g` : guess ? `${guess} × ${Math.round(grams / guess)} g` : null, vars: { servings, note: portionMl === null ? "plate" : "volume", volume: Math.round(portionMl ?? 0) },
      proposal: fits ? { kind: "recipe", targetId: m.id, payload: { items: divided(servings) } } : guess && guess <= 100 && plausible(grams / guess) ? { kind: "recipe", targetId: m.id, payload: { items: divided(guess), servings: guess } } : null });
  } else if (yieldG !== null) {
    const raw = grams * servings;
    if (servings > 1 && near(yieldG, grams, 0.1)) add("recipe_yield", "check", "medium", { current: `${yieldG} g`, recommended: `${Math.round(raw)} g`, vars: { note: "one" } });
    else if (yieldG < raw * 0.35 || yieldG > raw * 3) add("recipe_yield", "check", "low", { current: `${yieldG} g`, vars: { note: "far" }, recommended: null, evidence: [`${Math.round(raw)} g`] });
  }

  if (LOW_CARB.test(m.name) && m.carbs >= 30) {
    const heavy = m.items.filter((i) => !LOW_CARB.test(i.ingredient) && (i.carbsPer100g ?? 0) >= 20 && foodWords(i.ingredient).some((w) => [...STARCH].some((s) => w.includes(s))));
    if (heavy.length) add("recipe_low_carb", "check", "medium", { current: `${heavy.map((i) => `${i.ingredient} ${r1(i.carbsPer100g!)} g`).join(", ")}`, vars: { carbs: m.carbs } });
  }

  // The same correction, meal after meal, says something about the recipe. Only meals from after its last change count.
  const recent = meals.filter((e) => e.mealId === m.id && e.occurredUtc > m.updatedAt && e.mealItems).slice(-3);
  if (recent.length >= 2) {
    const base = new Map(m.items.map((i) => [i.ingredient.toLowerCase(), i]));
    const seen = recent.map((e) => new Map(e.mealItems!.map((i) => [i.ingredient.toLowerCase(), { name: i.ingredient, grams: i.amount, estimated: i.estimated === true }])));
    const changed = new Map<string, { name: string; grams: number; estimated: boolean }>();
    for (const name of new Set([...base.keys(), ...seen.flatMap((s) => [...s.keys()])])) {
      const was = base.get(name)?.grams ?? 0, now = seen.map((s) => s.get(name)?.grams ?? 0);
      const off = now.filter((g) => apart(g, was) > Math.max(5, 0.25 * Math.max(g, was)));
      if (off.length < 2) continue;
      const grams = off.sort((a, b) => a - b)[Math.floor(off.length / 2)]!;
      changed.set(name, { name: base.get(name)?.ingredient ?? seen.find((s) => s.has(name))!.get(name)!.name, grams: r1(grams), estimated: seen.some((s) => s.get(name)?.estimated) });
    }
    if (changed.size) {
      const ids = new Map(products.map((p) => [p.name.toLowerCase(), p.id]));
      const items: FoodItem[] = m.items.flatMap((i) => {
        const c = changed.get(i.ingredient.toLowerCase());
        return c?.grams === 0 ? [] : [{ ingredientId: i.ingredientId, grams: c?.grams ?? i.grams, estimated: c?.estimated ?? m.recipe?.estimated === true }];
      });
      const added = [...changed].filter(([n]) => !base.has(n));
      const complete = added.every(([n]) => ids.has(n));
      for (const [n, c] of added) if (ids.has(n)) items.push({ ingredientId: ids.get(n)!, grams: c.grams, estimated: c.estimated });
      const show = (list: { name: string; grams: number }[]) => list.map((x) => `${x.name} ${x.grams} g`).join(", ");
      add("recipe_differs_from_meals", "check", "medium", { vars: { n: recent.length }, current: show([...changed].map(([n, c]) => ({ name: c.name, grams: base.get(n)?.grams ?? 0 }))), recommended: show([...changed.values()]),
        proposal: complete && items.length ? { kind: "recipe", targetId: m.id, payload: { items } } : null });
    }
  }
  return out;
}

function mealFindings(e: LogEntry, recipe: Meal | undefined, byName: Map<string, Ingredient>): Draft[] {
  const out: Draft[] = [], entity = { type: "meal" as const, id: e.id, name: e.mealName!, at: e.occurredUtc }, impact = { recipes: 0, meals: 1 };
  const add = (rule: Rule, severity: Severity, confidence: Confidence, d: Partial<Draft> = {}) => { out.push({ rule, severity, entity, confidence, impact, ...d }); };
  const items = e.mealItems, portion = e.portion ?? 1;
  const propose = (payload: MealPayload) => ({ kind: "meal" as const, targetId: e.id, payload, at: e.occurredUtc });
  if (!items?.length) return out;

  // A bowl of 400 ml cannot hold a pan of 1.6 kg. The size that was named wins from the size of the recipe.
  const grams = sum(items.map((i) => i.amount)) * portion, volume = namedVolume(e.mealName) ?? namedVolume(e.note);
  if (grams > PLATE * 1.2 || (volume !== null && grams > volume * DENSE)) {
    const servings = recipe?.recipe?.servings ?? 1, whole = recipe?.recipe?.yieldMl ?? null;
    const target = volume === null ? null : whole ? (volume * servings) / whole : (portion * volume) / grams;
    const next = target === null ? null : Math.round(target * 100) / 100;
    add("meal_weight", "error", volume === null ? "low" : whole ? "high" : "medium", { current: `${Math.round(grams)} g`, recommended: next ? `${Math.round((grams / portion) * next)} g` : null, vars: { note: volume === null ? "plate" : "volume", volume: volume ?? 0 },
      proposal: next && next >= 0.1 && next <= 10 && next < portion ? propose({ portion: next }) : null });
  }

  // A product was corrected after this meal. The meal keeps its values until the owner accepts the correction.
  const next = items.map((i) => ({ i, p: byName.get(i.ingredient.toLowerCase()) }));
  const changed = next.filter(({ i, p }) => p && p.updatedAt > e.occurredUtc && p.carbsPer100g !== null && p.carbsPer100g !== i.carbsPer100);
  const total = (f: (x: (typeof next)[number]) => number | null) => sum(next.map((x) => ((f(x) ?? 0) * x.i.amount * portion) / 100));
  const was = total(({ i }) => i.carbsPer100), now = total(({ i, p }) => (changed.some((c) => c.i === i) ? p!.carbsPer100g : i.carbsPer100));
  const fills = changed.some(({ i }) => i.carbsPer100 === null);
  if (changed.length && (fills || apart(now, was) >= 1)) {
    const kept = (i: MealItemSnapshot) => { const { amount: _a, carbs: _c, estimated: _e, ...rest } = i; return rest; };
    const sure = changed.every(({ p }) => isVerified(facts(p!).carbs?.source));
    add("meal_outdated_value", apart(now, was) >= Math.max(5, 0.1 * was) ? "error" : "check", sure ? "high" : "medium", { current: `${r1(was)} g`, recommended: `${r1(now)} g`,
      vars: { products: changed.map(({ i }) => i.ingredient).join(", ") }, evidence: changed.map(({ i, p }) => `${i.ingredient} · ${i.carbsPer100 ?? "?"} → ${p!.carbsPer100g} g`), seed: changed.map(({ p }) => p!.carbsPer100g),
      proposal: propose({ items: next.map(({ i, p }): FoodItem => ({ ...(changed.some((c) => c.i === i) ? { ingredientId: p!.id } : { kept: kept(i) }), grams: Math.round(i.amount * portion * 100) / 100, estimated: i.estimated === true })) }) });
  }
  if (e.carbsComplete === false && !fills) add("meal_missing_carbs", "check", "high", { current: items.filter((i) => i.carbsPer100 === null).map((i) => i.ingredient).join(", ") });
  return out;
}

// ---------- audit ----------

const ORDER: Record<Severity, number> = { error: 0, check: 1, info: 2 };
const SURE: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
export interface AuditScope { products?: Set<number>; recipes?: Set<number>; meals?: Set<number> }

/** Everything the rules find now, most important first. `scope` limits it to what changed; without it everything is checked. */
export function audit(db: Db, tz: string, lang: Lang, now = Date.now(), scope: AuditScope = {}): Finding[] {
  const products = listIngredients(db), recipes = listMeals(db), use = mealUse(db);
  const meals = listEntries(db, now - MEAL_DAYS * DAY, now + DAY, tz).filter((e) => e.mealName !== null);
  const byName = new Map(products.flatMap((p) => [p.name, ...(p.aliases ?? [])].map((n) => [n.toLowerCase(), p] as const)));
  const byId = new Map(recipes.map((m) => [m.id, m]));
  const drafts = [
    ...products.filter((p) => !scope.products || scope.products.has(p.id)).flatMap((p) => productFindings(db, p, products, { recipes: p.usedInMeals, meals: use(p) })),
    ...recipes.filter((m) => !scope.recipes || scope.recipes.has(m.id)).flatMap((m) => recipeFindings(db, m, meals, products)),
    ...meals.filter((e) => !scope.meals || scope.meals.has(e.id)).flatMap((e) => mealFindings(e, e.mealId === null ? undefined : byId.get(e.mealId), byName)),
  ];
  const texts = (d: Draft) => {
    // A text can have variants, chosen by a word in vars.note or vars.where.
    const variant = d.vars?.note ?? d.vars?.where;
    return tr(lang, (`quality.${d.rule}` + (variant === undefined ? "" : `.${variant}`)) as MessageKey, d.vars ?? {});
  };
  return drafts.map((d): Finding => {
    const current = d.current ?? null, recommended = d.recommended ?? null;
    const key = createHash("sha256").update(JSON.stringify([d.rule, d.entity.type, d.entity.id, current, recommended, d.seed ?? null])).digest("hex").slice(0, 20);
    const reason = texts(d);
    return { key, rule: d.rule, severity: d.severity, entity: d.entity, current, recommended, reason, evidence: d.evidence ?? [], confidence: d.confidence, impact: d.impact,
      proposal: d.proposal ? ({ kind: d.proposal.kind, targetId: d.proposal.targetId, occurredUtc: d.proposal.at ?? null, payload: d.proposal.payload, reason: reason.slice(0, 300) } as NewProposal) : null };
  }).sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || b.impact.meals + b.impact.recipes - a.impact.meals - a.impact.recipes || SURE[a.confidence] - SURE[b.confidence] || a.entity.name.localeCompare(b.entity.name));
}

/** Remembers when a finding was first seen and which ones the owner set aside. */
export function dismissed(db: Db): Set<string> {
  return new Set((db.prepare("SELECT key FROM nutrition_finding WHERE dismissed_at IS NOT NULL").all() as { key: string }[]).map((r) => r.key));
}
export function setDismissed(db: Db, key: string, yes: boolean, now = Date.now()): void {
  db.prepare("INSERT INTO nutrition_finding (key, first_seen, dismissed_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET dismissed_at = ?3").run(key, now, yes ? now : null);
}

// ---------- quality of products and meals ----------

export type Level = "verified" | "partial" | "review";
export interface ProductQuality { level: Level; score: number; missing: NutrientKey[]; packaged: boolean; facts: Facts }

/** 40 points for known carbs, 40 for a source that can be checked, 20 for the other nutrients. NEVO and a label count the same. */
export function productQuality(i: Ingredient): ProductQuality {
  const f = facts(i), missing = NUTRIENT_KEYS.filter((k) => !f[k]), carbs = f.carbs;
  const trust = !carbs ? 0 : isVerified(carbs.source) ? 1 : carbs.source === "user" ? 0.5 : carbs.source === "unknown" ? 0.25 : 0;
  const score = Math.round((carbs ? 40 : 0) + 40 * trust + 20 * ((NUTRIENT_KEYS.length - missing.length) / NUTRIENT_KEYS.length));
  return { level: !carbs ? "review" : !isVerified(carbs.source) ? "partial" : missing.length <= 2 ? "verified" : "partial", score, missing, packaged: isPackaged(i), facts: f };
}

export interface MealQuality {
  level: Level;
  /** Nothing is missing from the carbohydrate total. */
  carbsComplete: boolean;
  /** Part of the known carbohydrates whose source can be checked, 0 to 100. */
  verifiedCarbsPercent: number | null;
  estimatedAmounts: number;
  missingNutrients: NutrientKey[];
  partialNutrients: NutrientKey[];
  sources: string[];
  /** Times the food of this meal was changed after it was logged. */
  revisions: number;
  correctedAt: number | null;
}

/** How far the numbers of one logged meal can be trusted. Says nothing about the food itself. */
export function mealQuality(db: Db, e: LogEntry): MealQuality {
  const items = e.mealItems ?? [], revisions = mealRevisions(db, e.id), sources = new Set<string>();
  let known = 0, verified = 0;
  for (const i of items) {
    if (i.carbs === null) { sources.add("missing"); continue; }
    const source = i.label?.carbs?.source ?? (i.nevo && !i.nevo.carbsEdited ? "nevo" : "own");
    sources.add(source); known += i.carbs;
    if (source === "nevo" || source === "manufacturer" || source === "package") verified += i.carbs;
  }
  if (e.carbsExtra) { sources.add("own"); known += e.carbsExtra / (e.portion ?? 1); }
  const values = NUTRIENT_KEYS.filter((k) => k !== "carbs").map((k) => ({ k, v: itemNutrient(items, k as Exclude<NutrientKey, "carbs">) }));
  const missingNutrients = values.filter((x) => x.v.value === null).map((x) => x.k), partialNutrients = values.filter((x) => x.v.value !== null && (x.v.partial || Boolean(e.carbsExtra))).map((x) => x.k);
  const carbsComplete = items.length > 0 && e.carbsComplete !== false, estimatedAmounts = items.filter((i) => i.estimated).length;
  const share = known > 0 ? Math.round((verified / known) * 100) : items.length && !sources.has("missing") ? (sources.has("own") ? 0 : 100) : null;
  return {
    level: !carbsComplete ? "review" : (share ?? 0) >= 80 && !estimatedAmounts ? "verified" : "partial",
    carbsComplete, verifiedCarbsPercent: share, estimatedAmounts, missingNutrients, partialNutrients, sources: [...sources].sort(), revisions: revisions.length, correctedAt: revisions.at(-1)?.changedAt ?? null,
  };
}

/** Totals for the dashboard. The score rewards a source that fits the product, so a label counts as much as NEVO. */
export function qualityOverview(db: Db, findings: Finding[]) {
  const products = listIngredients(db), recipes = listMeals(db), use = mealUse(db);
  const q = products.map((p) => ({ p, q: productQuality(p), used: p.usedInMeals > 0 || use(p) > 0 }));
  const count = (f: (x: (typeof q)[number]) => boolean) => q.filter(f).length;
  const mean = (list: typeof q) => (list.length ? Math.round(sum(list.map((x) => x.q.score)) / list.length) : null);
  const label = (x: (typeof q)[number]) => x.q.facts.carbs?.source === "manufacturer" || x.q.facts.carbs?.source === "package";
  const rule = (...r: Rule[]) => new Set(findings.filter((f) => r.includes(f.rule)).map((f) => f.entity.id)).size;
  const last = db.prepare("SELECT MAX(at) AS at FROM nutrition_audit").get() as { at: number | null };
  return {
    products: products.length, productsInUse: count((x) => x.used), recipes: recipes.length,
    verified: count((x) => isVerified(x.q.facts.carbs?.source)), nevoLinked: count((x) => x.q.facts.carbs?.source === "nevo"), manufacturerVerified: count(label),
    withoutCarbs: count((x) => !x.q.facts.carbs), missingNutrients: count((x) => x.q.missing.length > 0),
    duplicates: rule("duplicate_exact", "duplicate_possible"), recipesIncomplete: rule("recipe_empty", "recipe_missing_carbs", "recipe_ingredient_missing"),
    recipesWithoutTotals: recipes.filter((m) => m.items.length > 0 && m.items.every((i) => !facts({ carbsPer100g: i.carbsPer100g, nevo: i.nevo, label: i.label }).kcal)).length,
    score: mean(q), scoreInUse: mean(q.filter((x) => x.used)), lastAudit: last.at,
  };
}
