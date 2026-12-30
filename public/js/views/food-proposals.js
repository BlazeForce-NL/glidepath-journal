// Meals, recipes and products an assistant proposed (src/food-proposal.ts). Shows exactly what will be stored,
// next to what is there now. Deciding happens in proposal-inbox.js or, for a batch, nutrition-quality.js.
import { h, grams, n, t, notice, fmtDate } from "../lib.js";
import { ratingLabel } from "./meal-rating.js";
import { momentLabel } from "./logbook.js";

const P = (key, params) => t("data.food." + key, params);
const g = (v) => `${grams(v)} g`;
const PER100 = ["kcal", "carbs", "sugars", "protein", "fat", "saturatedFat", "fibre", "salt"];
const UNIT = { extraCarbs: g, yieldGrams: g, yieldMl: (v) => `${grams(v)} ml`, labelSource: (v) => P("source." + v),
  ...Object.fromEntries(PER100.map((k) => ["per100." + k, k === "kcal" ? (v) => `${grams(v)} kcal` : g])),
  carbsPer100g: g, portionG: g, portion: (v) => `${n(v, Number.isInteger(v) ? 0 : 2)}×`, date: (v) => fmtDate(v), moment: momentLabel, rating: ratingLabel, sportPhase: (v) => t("logbook.sportPhase." + v) };
const show = (field, v) => (v === null ? "–" : UNIT[field] ? UNIT[field](v) : String(v));

const NUTRIENTS = ["kcal", "protein", "fat", "saturatedFat", "fibre", "sugars", "salt"];
/** "≥" marks a sum that misses products without NEVO data. */
const amountOf = (k, x) => (x?.[k]?.value == null ? "–" : `${x[k].partial ? "≥ " : ""}${grams(x[k].value)}${k === "kcal" ? " kcal" : " g"}`);
function nutrition(v) {
  const keys = NUTRIENTS.filter((k) => v.nutrients?.[k]?.value != null || v.nutrientsWas?.[k]?.value != null);
  if (!keys.length) return null;
  return h("dl", { class: "food-fields" }, keys.map((k) => {
    const now = amountOf(k, v.nutrients), was = amountOf(k, v.nutrientsWas);
    return [h("dt", {}, P("nutrient." + k)), h("dd", {}, v.nutrientsWas && was !== now ? P("wasNow", { was, now }) : now)];
  }));
}

function line(l) {
  const amount = l.change === "removed" ? P("removed", { was: g(l.was) }) : l.change === "added" ? P("added", { grams: g(l.grams) }) : l.change === "amount" ? P("wasNow", { was: g(l.was), now: g(l.grams) }) : g(l.grams);
  return h("li", { class: "food-" + l.change }, h("span", {}, l.name), " ",
    h("b", {}, amount, l.estimated ? h("small", { class: "muted" }, " " + P("estimated")) : ""),
    h("small", { class: "muted" }, l.change === "removed" ? "" : l.carbs === null ? P("noCarbs") : P("carbs", { grams: grams(l.carbs) })));
}

export const foodTitle = (v) => P(`${v.action}.${v.kind}`);

/** One proposal in full, also used in a batch (nutrition-quality.js). */
export function proposalBody(p) {
  const v = p.preview;
  if (!v) return [h("p", {}, h("b", {}, P("kind." + p.kind)), p.name ? ` · ${p.name}` : ""), notice(P("outdated"), "warn")];
  const total = `${v.unknown ? "≥ " : ""}${grams(v.carbs)}`;
  return [
    h("p", {}, h("b", {}, foodTitle(v)), ` · ${v.title}`, v.date ? ` · ${fmtDate(v.date)} ${v.time}` : ""),
    v.variantOf ? h("p", { class: "muted small" }, P("variantOf", { name: v.variantOf })) : null,
    p.reason ? h("p", { class: "muted" }, p.reason) : null,
    v.lines.length ? h("ul", { class: "food-lines" }, v.lines.map(line)) : null,
    v.fields.length ? h("dl", { class: "food-fields" }, v.fields.map((f) => [h("dt", {}, P("field." + f.field)),
      h("dd", {}, v.action === "change" ? P("wasNow", { was: show(f.field, f.was), now: show(f.field, f.now) }) : show(f.field, f.now))])) : null,
    v.kind === "product" ? null : h("p", {}, h("b", {}, v.action !== "new" && v.carbsWas !== null && v.carbsWas !== v.carbs
      ? P("totalChange", { was: grams(v.carbsWas), now: total }) : P(v.kind === "recipe" ? "totalPortion" : "total", { grams: total }))),
    nutrition(v),
    v.recipes?.length ? h("details", { class: "small" }, h("summary", {}, P("recipesChange", { count: v.recipes.length })),
      h("ul", {}, v.recipes.map((r) => h("li", {}, `${r.name}: `, P("wasNow", { was: g(r.was), now: g(r.now) }))))) : null,
    ...v.nevoDiffers.map((d) => notice(P("nevoDiffers", { name: d.ingredient, own: d.carbsPer100g === null ? "–" : grams(d.carbsPer100g), nevo: grams(d.nevoCarbsPer100g), code: d.nevoCode }), "warn")),
    v.fields.some((f) => f.field === "nevo") ? h("p", { class: "muted small" }, P("nevoFollow")) : null,
    v.unknown ? notice(P("lowerBound"), "warn") : null,
    v.saveAsRecipe ? h("p", { class: "muted small" }, P("alsoRecipe")) : null,
    v.action === "change" && v.kind !== "meal" ? h("p", { class: "muted small" }, v.kind === "recipe" ? P("historyKept") : P("usedIn", { count: v.usedInMeals })) : null,
  ].filter(Boolean);
}
