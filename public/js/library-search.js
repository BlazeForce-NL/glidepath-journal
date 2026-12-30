import { fold, matches } from "./combobox.js";
import { compareValues } from "./sorting.js";

// Build the index once per reference response. Search terms may come from different
// fields, for example "prei oregano" or "nevo 2296".
const clean = text => fold(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function libraryIndex(rows, meals) {
  return rows.map(item => {
    const fields = meals
      ? [item.recipe?.source, item.recipe?.preparation, ...item.items.flatMap(i => [i.ingredient, i.nevo?.food.code])]
      : [item.category, item.portionLabel, item.note, item.nevo && "nevo", item.nevo?.food.code, item.nevo?.food.name,
        item.nevo?.food.group, ...(item.measures ?? []).map(m => m.label)];
    return { item, labelKey: clean(item.name), key: clean([item.name, ...fields].join(" ")) };
  });
}

export function carbRange(min, max) {
  const parse = v => !v?.trim() ? null : /^\d+([.,]\d+)?$/.test(v.trim()) ? Number(v.replace(",", ".")) : NaN;
  const from = parse(min), to = parse(max);
  if ([from, to].some(v => v != null && !Number.isFinite(v)) || (from != null && to != null && from > to)) return null;
  return { from, to };
}

function inRange(value, range) {
  if (range == null) return false;
  const { from, to } = range;
  if (from == null && to == null) return true;
  return value != null && (from == null || value >= from) && (to == null || value <= to);
}

const mealSort = {
  smart: m => m.createdAt,
  recent: m => m.lastUsedUtc,
  frequent: m => m.timesUsed,
  name: m => m.name,
  carbs: m => m.unknownItems ? null : m.carbs,
  count: m => m.items.length,
};

export function findMeals(index, state) {
  const q = clean(state.q ?? "");
  const range = carbRange(state.min, state.max);
  const items = matches(index, q).map(x => x.item).filter(m =>
    (!state.favorite || m.favorite) && (!state.photo || m.recipe?.hasPhoto) &&
    (!state.method || m.recipe?.preparation) && (!state.estimated || m.recipe?.estimated) &&
    (!state.incomplete || m.unknownItems > 0) && inRange(mealSort.carbs(m), range));
  // Preserve the name / prefix / ingredient relevance tiers when searching in default order.
  const key = state.sort ?? "smart";
  if (key === "smart" && q) return items;
  const desc = ["smart", "recent", "frequent", "-carbs", "-name", "count"].includes(key);
  const value = mealSort[key.replace(/^-/, "")] ?? mealSort.smart;
  return items.sort((a, b) => compareValues(value(a), value(b), desc) || compareValues(a.name, b.name));
}

export const ingredientColumns = ["name", "category", "carbsPer100g", "portionG", "portionLabel", "carbsPerPortion"];
export function findIngredients(index, state, other) {
  const range = carbRange(state.min, state.max);
  const items = matches(index, clean(state.q ?? "")).map(x => x.item).filter(i =>
    (!state.cat || (i.category ?? other) === state.cat) && (!state.nevo || i.nevo) &&
    (!state.used || i.usedInMeals > 0) && (!state.incomplete || i.carbsPer100g == null) &&
    (!state.noPortion || i.portionG == null) && inRange(i.carbsPer100g, range));
  if (state.sort) {
    const key = state.sort.replace(/^-/, "");
    const desc = state.sort.startsWith("-");
    items.sort((a, b) => compareValues(a[key], b[key], desc) || compareValues(a.name, b.name));
  }
  return items;
}
