import { fold } from "./combobox.js";
import { t } from "./i18n.js";
import { labels } from "./food-vectors.js";
import { estimateGrams, foodFamily } from "./food-plate.js";

const W = (key) => t("library.mealUi.w." + key);
const normalize = (s) => fold(s).replace(/['’]/g, "").replace(/[^a-z0-9%]+/g, " ").trim();
const aliases = new Map(labels.filter(([code]) => code).map(([code, names]) => [code, names]));
export function catalogue(foods) {
  return foods.map((food) => {
    const names = [food.name, ...(aliases.get(food.code) ?? []), ...food.synonyms.split(/[;,]/)].map(normalize).filter(Boolean);
    return { ...food, title: aliases.get(food.code)?.[0] ?? food.name, names, tokens: names.join(" ").split(" "), key: names.join(" ") };
  });
}
const quantities = { een: 1, half: 0.5, halve: 0.5, anderhalf: 1.5, anderhalve: 1.5,
  twee: 2, drie: 3, vier: 4, vijf: 5, zes: 6, zeven: 7, acht: 8, negen: 9, tien: 10 };
const amounts = /^(?:(\d+\s+)?(\d+)\/(\d+)|(\d+(?:[.,]\d+)?)|(een|half|halve|anderhalf|anderhalve|twee|drie|vier|vijf|zes|zeven|acht|negen|tien)\b)\s*(?:x\s+|×\s*)?/;
const units = /^(kilogram|kilo|kg|grammen|gram|gr|g|milliliter|ml|liter|dl|cl|l|opscheplepels?|eetlepels?|theelepels?|el|tl|plakjes?|plakken|plak|sneetjes?|sne[eë]n|snee|stuks?|stukjes?|handjes?|kommen|kommetjes?|kom|schaaltjes?|bakjes?|kopjes?|glazen|glas|porties?)\b\.?\s*/;
const canonical = (x) => {
  if (/^(kilo|kg)/.test(x)) return "kg";
  if (/^(g|gr|gram|grammen)$/.test(x)) return "g";
  if (/^(ml|cl|dl|l|liter|milliliter|glas|glazen)$/.test(x)) return "volume";
  if (x.startsWith("sne")) return "snee";
  if (x.startsWith("plak")) return "plak";
  if (x === "el") return "eetlepel";
  if (x === "tl") return "theelepel";
  if (x.startsWith("stuk")) return "stuks";
  if (x.startsWith("kom")) return "kom";
  return x.replace(/s$/, "");
};

// Singular "aardappel" must not select the shorter name for sweet potato.
// Keep ambiguous products unresolved instead of guessing a preparation.
const direct = new Map([
  ["aardappel gekookt", 982], ["aardappelen gekookt", 982], ["gekookte aardappel", 982],
  ["gekookte aardappelen", 982], ["aardappel rauw", 1], ["aardappel", 982],
  ["zoete aardappel gekookt", 2112], ["zwarte peper", 823], ["peper zwart", 823],
  ["bruine bonen gedroogd", 117], ["gedroogde bruine bonen", 117], ["bruine bonen droog", 117],
  ["gekookte bruine bonen", 5168], ["knolselderij", 558], ["peterselie", 128],
  ["water", 1885], ["ui", 63], ["roomboter", 310],
  ["chiliconcarne", 1595], ["chilliconcarne", 1595],
  ["tomatensaus", 1524], ["plantaardige olie", 5041], ["olie", 5041],
  ["tomaten uit blik", 2293], ["tomatenblokjes", 2293],
]);
function identify(term, foods) {
  if (direct.has(term)) return foods.find(f => f.code === direct.get(term));
  if (!term) return null;
  const exact = foods.find((food) => food.names.includes(term));
  if (exact) return exact;
  const words = term.split(" ").map((word) => word.replace(/^(gekookt|gebakken|bereid|gedroogd|rauw|wit|bruin)e$/, "$1"));
  if (words.some((w) => w.length < 2)) return null;
  const matches = foods.filter((food) => words.every((word) => food.tokens.some((w) => w.startsWith(word))));
  if (words.some(w => w.startsWith("aardappel")) && !words.some(w => w.startsWith("zoet"))) {
    return matches.filter(f => !f.tokens.includes("zoete") && !f.tokens.includes("zoet"))
      .sort((a,b) => a.name.length - b.name.length)[0];
  }
  return matches.sort((a, b) => a.name.length - b.name.length)[0] ?? null;
}

function resolve(food, number, unit, size) {
  if (unit === "volume") return { warning: W("volume") };
  if (number !== null && !(number > 0 && Number.isFinite(number))) return { warning: W("count") };
  if (unit === "g" || unit === "kg") {
    if (!number) return { warning: W("weight") };
    const grams = Math.round(number * (unit === "kg" ? 1000 : 1) * 100) / 100;
    return { grams, explicit: true };
  }
  if (!food) return {};
  const measures = food.measures;
  const wanted = unit || ([246, 2351, 236].includes(food.code) ? "snee" : "stuks");
  const candidates = measures.map((m, index) => ({ index, label: fold(m.label), grams: m.grams }))
    .filter((m) => m.label === wanted || m.label.startsWith(wanted + " ") ||
      (wanted === "plak" && m.label.startsWith("plakje")) ||
      (wanted === "stuks" && /^(stuk|stuks|heel exemplaar)( |$)/.test(m.label)));
  const sized = size ? candidates.find((m) => m.label.includes(size)) : null;
  const best = size ? sized : candidates.find((m) => m.label === wanted)
    ?? candidates.find((m) => /middel|medium|gemiddeld/.test(m.label))
    ?? (candidates.length === 1 ? candidates[0] : null);
  if (!best) return { warning: W("measure") };
  const count = number ?? 1;
  return { grams: Math.round(count * best.grams * 100) / 100, measure: best.index, count,
    warning: number == null ? W("onePortion") : W("checkMeasure") };
}

export function parseMeal(text, foods) {
  return text.replaceAll("½", " 1/2").replaceAll("¼", " 1/4").replaceAll("¾", " 3/4")
    .split(/,(?!\d)|(?<!\d),|[;+\n]|\s+(?:en|met|plus|&)\s+/i).map((s) => s.trim()).filter(Boolean)
    .slice(0, 41).map((source) => {
      let s = fold(source).replace(/^(?:ik (?:heb |at |eet )|mijn (?:ontbijt|lunch|avondeten)[: ]+|(?:ontbijt|lunch|diner):\s*)/, "")
        .replace(/\s+gegeten[.!]?$/, "").replace(/\s+/g, " ").trim();
      // Also accept "kwark 150 g" and "kwark (150 g)".
      s = s.replace(/^(.+?)\s+\(?(\d+(?:[.,]\d+)?\s*(?:kg|gram|gr|g|ml|dl|cl|l))\)?$/i, "$2 $1");
      s = s.replace(/^een (half|halve)\b/, "$1");
      if (/^[-−]/.test(s)) return { source, warning: W("checkProduct") };
      const q = amounts.exec(s);
      let number = null;
      if (q) {
        number = q[2] ? Number(q[1] ?? 0) + Number(q[2]) / Number(q[3]) :
          q[4] ? Number(q[4].replace(",", ".")) : quantities[q[5]];
        s = s.slice(q[0].length);
      }
      const u = units.exec(s);
      const unit = u ? canonical(u[1]) : "";
      if (u) s = s.slice(u[0].length);
      const size = s.match(/\b(klein|middel|groot|grot)(?:e|groot|grote)?\b/);
      if (size) s = s.replace(size[0], "");
      const term = normalize(s.replace(/^van\s+/, ""));
      const food = identify(term, foods);
      const amount = resolve(food, number, unit, size?.[1] === "grot" ? "groot" : size?.[1]);
      return { source, food, ...amount, bare: !q && !u && !size, warning: !food ? W("pickRight") : amount.warning };
    });
}

export function photoDraft(food) {
  return { source: W("photoSource"), food, ...resolve(food, null, "", null),
    warning: W("photo") };
}

// Preserve typed portions, including invalid or volume-only entries that still need review.
export function mergePlate(rows, items, byCode, diameter) {
  for (const item of items) {
    const food = byCode.get(item.code);
    if (!food) continue; // The server catalogue contains only products defined per 100 g.
    const typed = rows.find((row) => row.food && foodFamily(row.food.code) === foodFamily(food.code));
    if (typed && (!typed.bare || typed.food.code !== food.code)) continue;
    const row = typed ?? photoDraft(food);
    if (items.length > 1 || !row.grams) {
      const estimate = estimateGrams(food, item.area, diameter);
      if (estimate !== null) {
        row.grams = estimate;
        row.estimated = true;
        delete row.measure;
        delete row.count;
      }
    }
    row.cell = item.cell;
    row.fromPhoto = true;
    if (!typed && rows.length < 40) rows.push(row);
  }
}
