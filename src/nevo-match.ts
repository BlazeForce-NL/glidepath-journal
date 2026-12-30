import type { Db } from "./db.ts";
import { loadNevo, NEVO, type NevoFood } from "./nevo.ts";
import type { Ingredient } from "./reference.ts";
import type { Confidence } from "./food-proposal.ts";

/**
 * Suggests NEVO foods for a generic product, on name and preparation (docs/nutrition-quality.md). Only suggests:
 * nothing is linked here. A packaged product gets no suggestion, because its own label is the better source.
 */
export const PREPARATIONS = ["raw", "dry", "cooked", "steamed", "baked", "fried", "grilled", "smoked"] as const;
export type Preparation = (typeof PREPARATIONS)[number];
const PREP: [Preparation, RegExp][] = [
  ["dry", /\b(droog|droge|gedroogde?)\b/], ["raw", /\b(rauwe?|ongekookte?|onbereide?|ongebakken)\b/], ["steamed", /\b(gestoomde?|stoom)\b/],
  ["cooked", /\b(gekookte?|gekookt|bereide?|gare?|opgewarmde?)\b/], ["fried", /\b(gefrituurde?|frituur)\b/], ["baked", /\b(gebakken|gebraden|oven|voorgebakken)\b/],
  ["grilled", /\b(gegrilde?|geroosterde?|bbq)\b/], ["smoked", /\b(gerookte?)\b/],
];
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function preparationOf(name: string): Preparation | null {
  const n = plain(name);
  return PREP.find(([, re]) => re.test(n))?.[0] ?? null;
}
/** A different state holds a different amount of water, so values per 100 g are not comparable. NEVO writes "rauw" for dry rice and pasta. */
export function samePreparation(a: Preparation | null, b: Preparation | null): boolean {
  if (a === null || b === null || a === b) return true;
  const dry = (p: Preparation) => p === "raw" || p === "dry";
  return dry(a) && dry(b);
}

/** Makers and house brands that show a product is packaged. Used only when the owner did not fill in a brand. */
const BRANDS = ("activia|ah|albert heijn|alpro|appelsientje|arla|becel|blue band|bolletje|bonduelle|boursin|brinta|calve|campina|cereal|chio|coca.cola|conimex|danone|de zaanse hoeve|del monte|dextro energy|" +
  "dr\\.? oetker|duyvis|eru|excellent|extra lang lekker|ell|fairtrade original|faja lobi|fruittella|go.tan|grand'? italia|hak|hamlet|haribo|heinz|hipro|honig|iglo|johma|jumbo|karvan cevitam|kellogg'?s|" +
  "klene|knorr|kuhne|la morena|laurieri|lay'?s|leev|lidl|lipton|lu|magioni|maille|melkunie|milka|molensteen|mutti|nestle|oatly|optimel|patak'?s|peijnenburg|perla|plus|quaker|red band|remia|royal club|" +
  "santa maria|schar|slimpie|smarties|snickers|soubry|spa|streeckgenoten|sweet baby ray'?s|terra|tillman'?s|tony'?s|unox|upfront|van wijngaarden'?s|venco|venz|verstegen|wasa|yaya|zonnatura").split("|");
const BRAND = new RegExp(`(?:^|[\\s(])(${BRANDS.join("|")})(?=$|[\\s)])`, "i");
export const brandOf = (i: { name: string; brand?: string | null }): string | null => i.brand ?? BRAND.exec(plain(i.name))?.[1] ?? null;
const PACK = /\b(\d+[\s-]?(pack|stuks)|grootverpakking|partypack|voordeel|xxl|xl)\b|(\d+\s?g)\b/;
/** Sold as one maker's product, so a generic average is not its value. */
export const isPackaged = (i: { name: string; brand?: string | null; barcode?: string | null }): boolean =>
  Boolean(brandOf(i) || i.barcode || PACK.test(plain(i.name)));

/** NEVO shorthand and words that do not say which food it is. */
const FILLER = new Set(("gem gemiddeld m met z zonder ed en of e d de het een van voor in op per tot stuk stuks natuurlijk naturel gewoon gewone vers verse los losse toev toevoeging diverse div soorten soort " +
  "biologisch bio kippen kweek ongezouten schil").split(" "));
const SYNONYM: Record<string, string> = {
  mais: "suikermais", jus: "sap", sinasappelsap: "sinasapelsap", friet: "patat", frites: "patat", patates: "patat", spaghetti: "pasta", macaroni: "pasta", penne: "pasta", basmati: "rijst", pandan: "rijst",
  courget: "courget", bosbes: "besblauw", blauwebes: "besblauw", spruitje: "spruit", spruitjes: "spruit", kipfilet: "kipfilet", rundergehakt: "gehaktrunder", runergehakt: "gehaktrunder",
  boterham: "brood", boterhammen: "brood", snee: "brood", taugee: "tauge", aubergin: "aubergin",
};
/** Crude Dutch stem: plural, inflected and doubled forms fall together (banaan/bananen, bes/bessen, wit/witte). */
export function stem(w: string): string {
  let s = w.replace(/(ij)/g, "y");
  if (s.length > 4) s = s.replace(/(tjes|jes)$/, "").replace(/(eren)$/, "er").replace(/(en|e|s|n)$/, (e, _g, at: number) => (at >= 3 ? "" : e));
  s = s.replace(/([aeou])\1/g, "$1").replace(/([bcdfgklmnprstz])\1/g, "$1").replace(/v$/, "f").replace(/z$/, "s");
  return s;
}
const SYN = new Map(Object.entries(SYNONYM).map(([a, b]) => [stem(a), stem(b)]));
/** Compounds NEVO writes apart, or the other way around ("Brood tarwe volkoren", "Olie olijf-"). */
const SPLIT: [RegExp, string][] = [
  [/\bvolkorenbrood\b/g, "brood volkoren"], [/\bwitbrood\b/g, "brood wit"], [/\bbruinbrood\b/g, "brood bruin"], [/\bvolkorenpasta\b/g, "pasta volkoren"], [/\bzilvervliesrijst\b/g, "rijst zilvervlies"],
  [/\bolijfolie\b/g, "olie olijf"], [/\bzonnebloemolie\b/g, "olie zonnebloem"], [/\bblauwe bes(sen)?\b/g, "besblauw"], [/\bbosbes(sen)?\b/g, "besblauw"], [/\bbes(sen)? blauwe\b/g, "besblauw"],
  [/\bsinaasappelsap\b/g, "sap sinaasappel"], [/\bappelsap\b/g, "sap appel"], [/\brundergehakt\b/g, "gehakt runder"], [/\btomatensoep\b/g, "soep tomaten"], [/\bchampignonsoep\b/g, "soep champignon"],
  [/\bvruchtenyoghurt\b/g, "yoghurt vruchten"], [/\bchocolademelk\b/g, "chocolademelk"], [/\bzuurkoolstamppot\b/g, "stamppot zuurkool"], [/\bprei(soep)\b/g, "soep prei"],
];
export function foodWords(name: string): string[] {
  let n = plain(name).replace(/['’]/g, "");
  for (const [, re] of PREP) n = n.replace(new RegExp(re.source, "g"), " ");
  for (const [re, to] of SPLIT) n = n.replace(re, to);
  return [...new Set((n.match(/[a-z]+|\d+%?\+?/g) ?? []).filter((w) => !FILLER.has(w)).map(stem).map((w) => SYN.get(w) ?? w))];
}

interface Entry { food: NevoFood; words: string[]; aliases: string[][]; prep: Preparation | null }
const tables = new WeakMap<Db, { list: Entry[]; byWord: Map<string, Entry[]> }>();
function table(db: Db) {
  const known = tables.get(db);
  if (known) return known;
  loadNevo(db);
  const list = (db.prepare("SELECT food FROM temp.nevo_food ORDER BY code").all() as { food: string }[]).map((r) => JSON.parse(r.food) as NevoFood).filter((f) => f.unit === "g")
    .map((food): Entry => ({ food, words: foodWords(food.name), aliases: food.synonyms.split(/[,;/]/).map(foodWords).filter((a) => a.length), prep: preparationOf(food.name) }));
  const byWord = new Map<string, Entry[]>();
  for (const e of list) for (const w of new Set([...e.words, ...e.aliases.flat()])) byWord.set(w, [...(byWord.get(w) ?? []), e]);
  const t = { list, byWord };
  tables.set(db, t);
  return t;
}
/** Head nouns NEVO knows, to recognise food words in the name of a recipe. */
export const nevoHeads = (db: Db): Set<string> => new Set(table(db).list.flatMap((e) => [...(e.words[0] ? [e.words[0]] : []), ...e.aliases.flatMap((a) => (a.length === 1 ? a : []))]));

export interface NevoCandidate {
  code: number; name: string; group: string; preparation: Preparation | null; per100: NevoFood["per100"]; version: string;
  score: number; carbsDifference: number | null;
}
export interface NevoMatch { candidates: NevoCandidate[]; confidence: Confidence | null; ambiguous: "preparation" | "variant" | null }

const scoreWords = (want: string[], have: string[]) => {
  const hit = want.filter((w) => have.includes(w)).length;
  if (!hit) return 0;
  // Missing what the owner wrote weighs more than an extra word on the side of NEVO.
  return 0.7 * (hit / want.length) + 0.3 * (hit / have.length);
};

/** The best NEVO foods for a product, best first, and how certain the first one is. */
export function matchNevo(db: Db, i: Pick<Ingredient, "name" | "carbsPer100g"> & { brand?: string | null; barcode?: string | null }, limit = 5): NevoMatch {
  const want = foodWords(i.name), prep = preparationOf(i.name), t = table(db);
  if (!want.length || isPackaged(i)) return { candidates: [], confidence: null, ambiguous: null };
  const pool = new Set(want.flatMap((w) => t.byWord.get(w) ?? []));
  const found = [...pool].map((e) => {
    const score = Math.max(scoreWords(want, e.words), ...e.aliases.map((a) => scoreWords(want, a) - 0.02));
    // The dish or product word comes first in NEVO: "Rijst witte" is rice, "Wafel rijst-" is not.
    const head = e.words[0] !== undefined && want.includes(e.words[0]) || e.aliases.some((a) => want.includes(a[0]!));
    return { e, score: score - (head ? 0 : 0.35) - (samePreparation(prep, e.prep) ? 0 : 0.4) - (prep && !e.prep ? 0.05 : 0) - (!prep && (e.prep === "smoked" || e.prep === "fried" || e.prep === "dry") ? 0.04 : 0) };
  }).filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score || a.e.food.code - b.e.food.code);
  const candidates = found.slice(0, limit).map(({ e, score }) => ({
    code: e.food.code, name: e.food.name, group: e.food.group, preparation: e.prep, per100: e.food.per100, version: NEVO.version, score: Math.round(score * 100) / 100,
    carbsDifference: i.carbsPer100g === null ? null : Math.round((e.food.per100.carbs - i.carbsPer100g) * 10) / 10,
  }));
  const best = found[0];
  if (!best) return { candidates, confidence: null, ambiguous: null };
  // Rivals that fit the name about as well. They only matter when they would give other carbs.
  const rivals = found.filter((x) => x.score >= best.score - 0.08 && Math.abs(x.e.food.per100.carbs - best.e.food.per100.carbs) > 2);
  const ambiguous = !rivals.length ? null : prep === null && rivals.some((x) => !samePreparation(x.e.prep, best.e.prep)) ? "preparation" as const : "variant" as const;
  const full = want.every((w) => best.e.words.includes(w) || best.e.aliases.some((a) => a.includes(w)));
  const carbs = best.e.food.per100.carbs, near = i.carbsPer100g === null || Math.abs(carbs - i.carbsPer100g) <= Math.max(2, 0.2 * Math.max(carbs, i.carbsPer100g));
  const confidence: Confidence = full && !ambiguous && near && best.score >= 0.85 ? "high" : full && best.score >= 0.7 && (near || !ambiguous) ? "medium" : "low";
  return { candidates, confidence, ambiguous };
}
