// Pure helpers for the quick photo meal (views/meal-snap.js): turn typed text or an AI answer
// into product rows from the NEVO table. No DOM, so the tests can load it in Node.
import { fold } from "./combobox.js";
import { parseMeal } from "./food-text.js";
import { adultPortions } from "./meal-review.js";
import { recipes } from "./recipe-book.js";
import { matchIngredient } from "./recipe-ingredient.js";

// "Broodje" in the food table matches pastries first (koffiebroodje, kaasbroodje van bladerdeeg).
// A plain roll is a bread roll: wholemeal, multigrain, brown or white, soft unless it says hard.
const ROLL = /\b(broodjes?|bolletjes?|bollen|bol|puntjes?|kadetjes?|pistolets?|kaiserbroodjes?|triangelbroodjes?)\b/;
const PASTRY = /koffie|bladerdeeg|saucijs|worst|bapao|hamburger|frikandel|krent|berliner|olie|pudding|amandel|gezond/;
export function breadRoll(name, data) {
  const s = fold(name);
  if (!ROLL.test(s) || PASTRY.test(s)) return null;
  const hard = /hard|kaiser|pistolet|triangel|knapperig|afbak/.test(s);
  const code = /volkoren/.test(s) ? 2798 : /meergranen|granen|zaden/.test(s) ? (hard ? 2799 : 2800)
    : /bruin/.test(s) ? (hard ? 2796 : 2797) : /wit/.test(s) ? (hard ? 2795 : 230) : hard ? 2796 : 2797;
  return data.byCode.get(code) ?? null;
}
const ROLL_GRAMS = 50;
const TOPPING_GRAMS = 25;
const AI_UNKNOWN_GRAMS = 10;
const WORDS = { een: 1, twee: 2, drie: 3, vier: 4, vijf: 5, half: 0.5, halve: 0.5, anderhalf: 1.5, anderhalve: 1.5 };
function count(name) {
  const m = fold(name).match(/^(\d+(?:[.,]\d+)?|een|twee|drie|vier|vijf|half|halve|anderhalf|anderhalve)\b/);
  const v = !m ? 1 : WORDS[m[1]] ?? Number(m[1].replace(",", "."));
  return v > 0 && v <= 10 ? v : 1;
}
function fixRoll(row, name, data) {
  const roll = breadRoll(name, data);
  if (!roll || (row.food && !/broodje/i.test(row.food.name) && !breadRoll(row.food.name, data))) return row;
  const grams = row.explicit ? row.grams : row.grams && row.food === roll ? row.grams : ROLL_GRAMS * (row.count ?? count(name));
  return { ...row, food: roll, grams, roll: true, estimatedGrams: row.estimatedGrams || !row.explicit };
}

// Common lunch items the food table lacks or matches wrongly ("roomkaas" -> cheesecake).
// The nearest product stands in and is marked as an approximation.
const APPROX = [
  [/\bbagels?\b.*\b(volkoren|bruin|meergranen|spelt)|\b(volkoren|bruine?|meergranen|spelt)\w*\s+bagels?\b/, 2796, 90, true],
  [/\bbagels?\b/, 2795, 90, true],                 // dense, like a hard white roll per 100 g
  [/roomkaas|cream ?cheese|philadelphia|verse kaas/, 719, 25, false],
  [/\b(wraps?|tortillas?)\b(?!.*chips)/, 2359, 60, true],
  [/baguette|stokbrood/, 2793, 60, true],
];
function approximate(row, name, data) {
  const s = fold(name);
  const hit = APPROX.find(([re]) => re.test(s));
  const food = hit && data.byCode.get(hit[1]);
  if (!food || row.food?.code === food.code) return row;
  // Keep a real match unless it is the known-wrong pastry/cake kind.
  if (row.food && !/cheesecake|taart|chips/i.test(row.food.name)) return row;
  return { ...row, food, approximate: true, ...(hit[3] ? { roll: true } : {}), grams: row.explicit && row.grams ? row.grams : row.grams ?? hit[2],
    estimatedGrams: row.estimatedGrams || !row.explicit };
}

/** Never leave a known product without an amount: one usual piece or portion, else 100 g. */
function withAmount(r) {
  if (!r.food || (typeof r.grams === "number" && r.grams >= 0.1)) return r;
  const unit = (r.food.measures ?? []).find((m) => /^(stuks?|stukje|portie|standaardportie)\b/i.test(m.label) && m.grams <= 300);
  return { ...r, grams: unit?.grams ?? 100, estimatedGrams: true };
}

/** "zalm roomkaas bagel" is not one product: try its words one by one. */
function splitUnknown(rows, data) {
  return rows.flatMap((r) => {
    if (r.food || !r.bare || !/\s/.test(r.source ?? "")) return [r];
    const parts = parseMeal(r.source.split(/\s+/).join(", "), data.foods).map((p) => ({ ...p, origin: "typed" }));
    return parts.some((p) => p.food) ? parts : [r];
  });
}

/** Product rows from typed text only (no AI): "broodje kaas" -> roll + cheese with usual portions. */
export function fromText(text, data) {
  // "broodje kaas" means a roll with cheese, not the puff-pastry cheese roll.
  const typed = fold(text).replace(/\b(broodjes?|bolletjes?|puntjes?|kadetjes?)\s+(?!met\b|en\b)(?=[a-z])/g, "$1 met ");
  const rows = splitUnknown(parseMeal(typed, data.foods).filter((r) => r.food || !r.bare || r.source)
    .map((r) => ({ ...r, origin: "typed" })), data)
    .map((r) => approximate(fixRoll(r, r.source, data), r.source, data));
  // On a roll or a slice, toppings without an amount get the "voor 1 snee" amount per roll
  // (cheese 20 g), not a whole cucumber.
  const bread = rows.filter((r) => r.roll);
  const slices = bread.reduce((s, r) => s + (r.approximate ? 1 : Math.max(1, Math.round((r.grams ?? ROLL_GRAMS) / ROLL_GRAMS))), 0);
  return adultPortions(rows.map((r) => {
    if (!slices || !r.food || r.explicit || bread.includes(r)) return r;
    const m = r.food.measures ?? [];
    const per = m.find((x) => /^voor 1 (snee|broodje)/i.test(x.label)) ?? m.find((x) => /^plakje\b/i.test(x.label));
    if (per) return { ...r, grams: Math.round(per.grams * slices * (/^plakje/i.test(per.label) ? 2 : 1) * 10) / 10, estimatedGrams: true };
    return r.grams == null || r.grams > 100 ? { ...r, grams: TOPPING_GRAMS * slices, estimatedGrams: true } : r;
  })).map(withAmount);
}

/** With just a dish name the model is instructed to mark the whole suggested
 * recipe "possible". Keep that case distinct from extras alongside a known
 * product or an image. Only the text-only quick log opts in to a draft. */
export function fromAi(answer, data, textOnly = "") {
  const rows = [], optional = [];
  const seen = new Set();
  const known = answer.ingredients.filter(i => i.source !== "possible");
  const possible = answer.ingredients.filter(i => i.source === "possible");
  const inferred = !!textOnly.trim() && !known.length && possible.length > 0;
  if (inferred) {
    // An explicit weight for a recognised dish outweighs a generic recipe.
    const [item, extra] = parseMeal(textOnly, data.foods);
    const name = fold(textOnly).replace(/\d+(?:[.,]\d+)?\s*(?:kg|gram|gr|g)\b/, "").replace(/\s/g,"");
    const exact = item?.food?.names.some(s => s.replace(/\s/g,"") === name);
    if (!extra && exact && item.explicit && item.grams > 0)
      return { rows: [item], optional: [], weighed: true };
  }
  // When two labels resolve to the same product, keep the direct observation.
  for (const ingredient of [...known, ...possible]) {
    const match = matchIngredient(ingredient, data.foods, 1);
    let row = { ...match, source: ingredient.product, estimatedGrams: inferred || ingredient.estimated || match.estimatedGrams };
    if (ingredient.grams != null) row.explicit = true; // keep the estimated weight from the photo
    row = approximate(fixRoll(row, ingredient.product, data), ingredient.product, data);
    // Keep the entire preparation. Never use just the part before a comma or
    // turn generic herbs into herb butter via a partial catalogue match.
    if (!row.food && !/^(?:kruiden|specerijen)$/.test(fold(ingredient.product))) {
      const [parsed, other] = parseMeal(ingredient.product, data.foods);
      if (!other) row.food = parsed?.food ?? undefined;
      // The quick log offers prepared tomato sauce as an editable substitute.
      // The full recipe editor still requires a choice for an unspecified sauce.
      if (row.food?.code === 1524) row.approximate = true;
    }
    const code = row.food?.code;
    if (code && seen.has(code)) continue;
    if (code) seen.add(code);
    (ingredient.source === "possible" && !inferred ? optional : rows).push(row);
  }
  // Do not assign the small-extra default to a main ingredient with no weight.
  if (inferred) {
    // Only borrow a missing amount from the same dish and the very same
    // prepared product. Do not silently add a side dish such as rice.
    const key = s => fold(s).replace(/\s/g, "");
    const dish = key(textOnly);
    const recipe = recipes.find(([nl, en]) => [key(nl), key(en)].includes(dish));
    if (recipe) {
      const portions = new Map(recipe[4]);
      for (const row of rows) {
        if (row.grams == null && portions.has(row.food?.code)) row.grams = portions.get(row.food.code);
      }
    }
    return { rows: adultPortions(rows), optional: [], inferred: true };
  }
  // The AI leaves grams empty for small or uncertain extras (capers, herbs): count them lightly.
  const small = (r) => r.food && r.grams == null ? { ...r, grams: AI_UNKNOWN_GRAMS, estimatedGrams: true } : r;
  return { rows: adultPortions(rows).map(small), optional: optional.map(small) };
}
