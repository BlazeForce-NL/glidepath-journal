import { fold } from "./combobox.js";
import { recipes } from "./recipe-book.js";
import { estimateGrams, foodFamily } from "./food-plate.js";

const normal = (s) => fold(s).replace(/[^a-z0-9]+/g, " ").trim();
const ignore = new Set("van met een the and for with het heb vandaag gegeten portie bord eet mijn gram was wil had wat ongeveer kleine grote geen zonder extra".split(" "));
const words = (s) => [...new Set(normal(s).split(" ").filter(w => w.length > 2 && !ignore.has(w) && !/^\d+$/.test(w)))];
const related = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
const textMatch = (term, tokens) => tokens.some(t => related(t, term));
// Group dry and cooked staples for replacement only. Do not assign the
// weight seen in a cooked dish to dry pasta or rice.
const dry = new Map([[117,5168],[4, 659], [811, 659], [5, 658], [712, 658], [3153, 3154], [5518, 5539]]);
const key = (food) => foodFamily(food.nevoCode ?? food.code);
const replaceKey = (food) => dry.get(key(food)) ?? key(food);
const wholeDishes = new Set(recipes.map(r => r[3]).filter(Boolean));
const localAliases = new Map([
  ["witte rijst gekookt", 658], ["rijst gekookt", 658], ["zilvervliesrijst gekookt", 1014],
  ["pasta gekookt", 659], ["kwark mager", 305], ["havermout droog", 213], ["melk halfvol", 286],
]);

// Quantities copied from a recipe often describe the entire pan. Scale only
// entered amounts and never infer an amount from an unsupported unit.
export function perServing(rows, servings) {
  if (!Number.isInteger(servings) || servings < 1 || servings > 100) throw new RangeError();
  if (servings === 1) return rows;
  return rows.map(row => {
    if (row.grams == null || row.bare) return row;
    return { ...row, grams: Math.round(row.grams * 100 / servings) / 100,
      count: undefined, measure: undefined, dividedBy: servings };
  });
}

export function recipeBook(data, meals, lang) {
  const builtIn = recipes.map(([nl, en, tags, dish, portions, details]) => ({
    name: lang === "en" ? en : nl, titles: [nl, en], tags, dish, details,
    parts: portions.map(([code, grams, meta]) => ({ food: data.byCode.get(code), grams, ...meta })),
  })).filter(r => r.parts.every(p => p.food));
  const saved = meals.filter(m => m.items.length > 0 && m.items.length <= 40).map(m => ({
    name: m.name, titles: [m.name], tags: "", id: m.id, details: m.recipe,
    parts: m.items.map(i => {
      // Keep local products, including custom carb values. A name match is
      // used for ranking only, never to silently substitute a different food.
      const linked = i.nevo?.food;
      const label = normal(i.ingredient);
      const match = linked ?? data.byCode.get(localAliases.get(label)) ?? data.foods.find(f => f.names.includes(label));
      return { grams: i.grams, food: {
        code: -i.ingredientId, ingredientId: i.ingredientId, nevoCode: match?.code,
        title: i.ingredient, name: i.ingredient, measures: linked ? data.byCode.get(linked.code)?.measures ?? [] : [],
        per100: { ...linked?.per100, carbs: i.carbsPer100g },
      }};
    }),
  }));
  return [...saved, ...builtIn];
}

// Rank explicit names first, then corroborating ingredients. Weak photo
// alternatives never influence a recipe and do not enter its nutrition totals.
export function findRecipes(book, text, detections) {
  const query = words(text);
  const normalized = " " + normal(text) + " ";
  const photo = new Set(detections.map(i => foodFamily(i.code)));
  return book.map(recipe => {
    const titles = recipe.titles.map(normal);
    const exact = titles.some(t => t && (normalized.includes(" " + t + " ") ||
      (t.length >= 5 && normalized.replaceAll(" ", "").startsWith(t.replaceAll(" ", "")))));
    const titleWords = titles.flatMap(words);
    const terms = words([recipe.tags, ...recipe.parts.map(p => p.food.title)].join(" "));
    const titleHits = query.filter(q => textMatch(q, titleWords)).length;
    const matches = query.filter(q => textMatch(q, titleWords) || textMatch(q, terms));
    const visible = recipe.parts.filter(p => photo.has(key(p.food))).map(p => p.food.title);
    const whole = Boolean(recipe.dish && photo.has(recipe.dish));
    const score = (exact ? 32 : 0) + titleHits * 3 + matches.length * 2 +
      (whole ? 14 : 0) + (visible.length >= 2 ? 5 : 0) + visible.length * 2 +
      visible.length / recipe.parts.length + (titleHits ? titleHits / titleWords.length : 0) +
      (recipe.id ? (exact ? 16 : 0.5) : 0);
    return { recipe, score, visible, matches, whole, exact };
  }).filter(r => r.exact || r.matches.length || r.whole || r.visible.length >= 2 ||
      (!query.length && (!photo.size || r.visible.length)))
    .sort((a, b) => b.score - a.score || a.recipe.name.localeCompare(b.recipe.name));
}

// Jumbo publishes the same recipe ID and slug at both regional paths.
export function recipeKey(source) {
  const ah=source?.match(/^https:\/\/(?:www\.)?ah\.nl\/allerhande\/recept\/(R-R\d+)(?:\/[a-z0-9-]+)?\/?$/i);
  if (ah) return "https://www.ah.nl/allerhande/recept/"+ah[1].toUpperCase();
  return source?.replace(/^https:\/\/(?:www\.)?jumbo\.com\/(?:nl-(?:be|nl)\/)?recepten\/([a-z0-9-]+-\d+-\d+)\/?$/, "https://www.jumbo.com/recepten/$1");
}
export function recipeAlternatives(book, query, source) {
  const linked = source ? book.filter(r => recipeKey(r.details?.source) === recipeKey(source)) : [];
  const saved = linked.find(r => r.id) ??
    findRecipes(book.filter(r => r.id), query, []).find(match => match.exact)?.recipe;
  return { saved, base: linked.find(r => !r.id) };
}

// A selected recipe is a new draft. Preserve entered quantities (including
// invalid units awaiting review), then use matching plate areas, then the recipe.
export function recipeDraft(recipe, typed, detections, diameter, scale = 1) {
  const remaining = [...typed];
  const rows = [];
  for (const { food, grams, ...meta } of recipe.parts) {
    const family = key(food);
    const idx = remaining.findIndex(r => r.food &&
      (replaceKey(r.food) === replaceKey(food) || normal(r.food.name) === normal(food.name)));
    const input = idx === -1 ? null : remaining.splice(idx, 1)[0];
    const visible = detections.find(i => foodFamily(i.code) === family);
    if (input && (!input.bare || dry.has(key(input.food)) !== dry.has(family))) {
      rows.push({ ...input, origin: "typed" });
    } else {
      const estimate = !recipe.id && !recipe.details && visible && detections.length > 1 &&
        recipe.parts.filter(p => key(p.food) === family).length === 1 ?
        estimateGrams({ ...food, code: food.nevoCode ?? food.code }, visible.area, diameter) : null;
      const chosen = input?.food && !food.ingredientId ? input.food : food;
      rows.push({ ...meta, food: chosen, source: meta.sourceName || chosen.title, grams: estimate ?? Math.round(grams * scale * 100) / 100,
        origin: estimate ? "photo" : recipe.id ? "saved" : "base", estimated: Boolean(estimate), cell: visible?.cell });
    }
  }
  // Whole-dish labels and free prose describe the lookup. Never count them
  // on top of a recipe. Keep separately specified extras for manual review.
  const notes = [];
  for (const row of remaining) {
    const phrase = normal(row.source);
    const describesDish = wholeDishes.has(row.food?.code) ||
      recipe.titles.some(t => normal(t) === phrase || normal(t).startsWith(phrase + " "));
    if (!describesDish && (row.food || row.grams != null || !row.bare)) {
      rows.push({ ...row, origin: "typed" });
    } else if (!describesDish || row.grams != null || (row.food && row.food.code !== recipe.dish)) notes.push(row.source);
  }
  const extras = detections.filter(i => i.code !== recipe.dish && !rows.some(r => r.food && key(r.food) === foodFamily(i.code)));
  return { rows, extras, notes, scale };
}
