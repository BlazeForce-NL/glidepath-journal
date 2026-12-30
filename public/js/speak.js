// One spoken or typed sentence -> separate proposals. Pure text rules on this device: nothing is sent or
// saved here. Insulin and medication are only recognised to point to their own form; an amount that was
// heard is never carried over.
import { mealFromText } from "./dictation.js";

const ONES = { nul:0, een:1, "één":1, twee:2, drie:3, vier:4, vijf:5, zes:6, zeven:7, acht:8, negen:9, tien:10, elf:11, twaalf:12,
  dertien:13, veertien:14, vijftien:15, zestien:16, zeventien:17, achttien:18, negentien:19,
  one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, thirteen:13, fourteen:14,
  fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19 };
const TENS = { twintig:20, dertig:30, veertig:40, vijftig:50, zestig:60, zeventig:70, tachtig:80, negentig:90,
  twenty:20, thirty:30, forty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90 };
const WORDS = { ...ONES, ...TENS };
for (const [ten, value] of Object.entries(TENS)) for (const [one, add] of Object.entries(ONES)) {
  if (add < 1 || add > 9) continue;
  WORDS[one + (/e$/.test(one) ? "ën" : "en") + ten] = WORDS[one + "en" + ten] = value + add;
  WORDS[ten + "-" + one] = WORDS[ten + " " + one] = value + add;
}
const NUMBER = "(?:\\d+(?:[.,]\\d+)?|" + Object.keys(WORDS).sort((a, b) => b.length - a.length).join("|") + ")";
const L = "(?<![\\p{L}\\p{N}])", R = "(?![\\p{L}\\p{N}])";
const rx = (source, flags = "iu") => new RegExp(L + "(?:" + source + ")" + R, flags);
const value = text => WORDS[text.toLowerCase()] ?? Number(text.replace(",", "."));

const INSULIN = rx("insulin(?:e)?|novorapid|fiasp|humalog|lispro|aspart|lantus|abasaglar|toujeo|tresiba|glargine|degludec|bolus|basaal|eenhe(?:id|den)|eh|spuiten|gespoten|injected");
const MEDICINE = rx("metformine?|ozempic|semaglutide|medicatie|medicijn(?:en)?|medication|medicines?|pil(?:len|letje)?|pills?|tablet(?:ten)?|tablets");
const SPORTS = [
  ["walking", "gewandeld|wandelen|wandeling(?:etje)?|ommetje|walk(?:ed|ing)?"],
  ["running", "hardgelopen|hardlopen|gerend|rennen|ran|run(?:ning)?"],
  ["cycling", "gefietst|fietsen|fietstocht|wielrennen|cycled|cycling|biked"],
  ["strength", "krachttraining|kracht getraind|gewichtheffen|strength training|lifted weights"],
  ["crossfit", "crossfit"],
  ["swimming", "gezwommen|zwemmen|swam|swimming"],
  ["other", "gesport|sporten|getraind|training|gewerkt in de tuin|getuinierd|workout|worked out|exercised"],
].map(([id, words]) => [id, rx(words)]);
const PARTS = [["breakfast", "ontbijt|ontbeten|breakfast"], ["lunch", "lunch|geluncht|middageten"], ["dinner", "avondeten|diner|dinner"],
  ["snack", "tussendoor(?:tje)?|snack"]].map(([id, words]) => [id, rx(words)]);
const EATEN = rx("gegeten|at|eet|eten|gedronken|dronk|ate|eaten|had|drank");
const FEELING = rx("voel(?:de)?(?: ik)?(?: me| mij)?|gevoel|feel(?:ing)?|felt");
const ENERGY = rx("energie|energy");

const pad = n => String(n).padStart(2, "0");
const minutes = text => {
  const m = text.match(new RegExp(L + "(" + NUMBER + ")\\s*(minuten|minuut|minutes?|min|uur|uren|hours?|u|h)" + R, "iu"));
  const whole = m ? value(m[1]) * (/^(u|h)/i.test(m[2]) ? 60 : 1) : 0;
  if (rx("anderhalf uur").test(text)) return 90;
  if (rx("half ?uur(?:tje)?|half an hour|half hour").test(text)) return whole >= 60 ? whole + 30 : 30;
  if (rx("kwartier(?:tje)?|quarter of an hour").test(text)) return whole >= 60 ? whole + 15 : rx("drie kwartier").test(text) ? 45 : 15;
  return whole >= 1 && whole <= 1440 ? Math.round(whole) : null;
};

/** Finds a clock time or "x ago" and returns it with the text that is left. `now.minute` is minutes since midnight. */
function clock(text, now, part, yesterday) {
  const ago = text.match(new RegExp(L + "(een half uur|half an hour|een kwartier|" + NUMBER + "\\s*(?:minuten|minuut|minutes?|min|uur|hours?))\\s+(?:geleden|ago)" + R, "iu"));
  if (ago) {
    const back = minutes(ago[1]);
    if (back != null && back <= now.minute) return { minute: now.minute - back, rest: text.replace(ago[0], " ") };
  }
  const digital = text.match(/(?<!\d)(?:om |at |rond |around )?([01]?\d|2[0-3])[:.]([0-5]\d)(?!\d)(?:\s*uur)?/iu);
  if (digital && (/:/.test(digital[0]) || /^(om|at|rond|around)|uur$/i.test(digital[0].trim())))
    return { minute: digital[1] * 60 + Number(digital[2]), rest: text.replace(digital[0], " ") };
  const spoken = text.match(new RegExp(L + "(?:om|rond|at|around)\\s+(?:(half|kwart over|kwart voor|half past|quarter past|quarter to)\\s+)?(" + NUMBER + ")(?:\\s*(?:uur|o'clock))?" + R, "iu"));
  if (!spoken) return null;
  const hour = value(spoken[2]);
  if (!Number.isInteger(hour) || hour > 24) return null;
  const shift = { half:-30, "kwart over":15, "kwart voor":-15, "half past":30, "quarter past":15, "quarter to":-15 }[spoken[1]?.toLowerCase()] ?? 0;
  const at = (hour % 24) * 60 + shift, options = (hour <= 12 ? [at, at + 720] : [at]).map(m => (m + 1440) % 1440);
  const usual = { breakfast:480, lunch:750, dinner:1110 }[part];
  const past = yesterday ? options : options.filter(m => m <= now.minute);
  const minute = usual != null ? options.reduce((a, b) => (Math.abs(a - usual) <= Math.abs(b - usual) ? a : b))
    : yesterday ? options.find(m => m >= 420) ?? options[0] : past.length ? Math.max(...past) : options[0];
  return { minute, rest: text.replace(spoken[0], " ") };
}

function measured(text) {
  const bp = text.match(/(?<!\d)(\d{2,3})\s*(?:over|op|\/|-)\s*(\d{2,3})(?!\d)/iu);
  if (bp && rx("bloeddruk|blood pressure").test(text) && +bp[1] > +bp[2]) return { type:"blood_pressure", systolic:+bp[1], diastolic:+bp[2] };
  const kg = text.match(new RegExp(L + "(" + NUMBER + ")\\s*(?:kilo(?:gram)?|kg)" + R, "iu"));
  if (kg && rx("weeg|woog|gewogen|gewicht|weigh(?:ed)?|weight").test(text)) return { type:"weight", weightKg:value(kg[1]) };
  const sport = SPORTS.find(([, r]) => r.test(text));
  if (sport) return { type:"exercise", sport:sport[0], minutes:minutes(text) };
  if (!FEELING.test(text)) return null;
  // "Een 4": the article is not the score, so the last number before any mention of energy counts.
  const score = scale(text.split(ENERGY)[0]);
  return score ? { type:"feeling", score, energy:energyOf(text) } : null;
}
const scale = text => [...text.matchAll(new RegExp(L + NUMBER + R, "giu"))].map(m => value(m[0])).filter(x => Number.isInteger(x) && x >= 1 && x <= 5).at(-1) ?? null;
const energyOf = text => (ENERGY.test(text) ? scale(text.split(ENERGY).at(-1)) : null);

/** Exact name first, otherwise the only saved meal that holds every spoken word. */
function savedMeal(text, meals) {
  const exact = mealFromText(text, meals);
  if (exact) return exact;
  const words = s => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const wanted = words(text).filter(w => !["met", "en", "een", "de", "het", "with", "and", "a", "the"].includes(w));
  if (wanted.length < 2) return null;
  const hits = meals.filter(m => { const have = words(m.name); return wanted.every(w => have.includes(w)); });
  return hits.length === 1 ? { meal:hits[0], portion:1 } : null;
}

/**
 * @param text what was said or typed
 * @param options meals = saved meals, insulins = names of own insulins, minute = minutes since midnight
 * @returns proposals in spoken order: { type, time, yesterday, ... }. Types: meal, exercise, weight, blood_pressure, feeling, note, insulin, medication.
 */
export function proposals(text, { meals = [], insulins = [], minute = 0 } = {}) {
  const now = { minute };
  const yesterday = rx("gisteren|gisteravond|gistermiddag|gisterochtend|yesterday").test(text);
  const clean = text.replace(rx("gisteren|gisteravond|gistermiddag|gisterochtend|yesterday", "giu"), " ").slice(0, 600);
  const own = insulins.filter(n => n.trim().length > 2).map(n => n.toLowerCase());
  const care = s => (INSULIN.test(s) || own.some(n => s.toLowerCase().includes(n)) ? "insulin" : MEDICINE.test(s) ? "medication" : null);
  const parts = clean.split(/,(?!\d)|(?<!\d),|[;\n]|[.!?](?=\s|$)/u).flatMap(clause => {
    const pieces = clause.split(/\s+(?:en|and)(?:\s+(?:daarna|toen|then))?\s+|\s+(?:daarna|then)\s+/iu);
    // "Brood en kaas" stays one meal; "soep en 20 minuten gewandeld" becomes two items.
    return pieces.reduce((done, p) => {
      const plain = !measured(p) && !care(p);
      if (plain && done.at(-1)?.plain) done.at(-1).text += " en " + p;
      else done.push({ plain, text:p });
      return done;
    }, []).map(x => x.text);
  }).map(s => s.trim()).filter(Boolean);

  const out = [];
  let meal = null, last = null;
  for (const source of parts) {
    const part = PARTS.find(([, r]) => r.test(source));
    const when = clock(source, now, part?.[0] ?? null, yesterday);
    const rest = (when?.rest ?? source).replace(/\s+/g, " ").trim();
    if (when) last = when.minute;
    const base = { time: last == null ? null : pad(Math.floor(last / 60)) + ":" + pad(last % 60), yesterday, source };
    const medical = care(rest), found = medical ? null : measured(rest);
    if (medical) {
      // Named only, so nobody can mistake a misheard amount for a filled-in dose.
      if (!out.some(x => x.type === medical)) out.push({ type:medical, time:base.time, yesterday });
      // The dose goes through its own form, the food that follows still belongs to this meal.
      meal = part ? { ...base, type:"meal", part:part[0], text:"" } : null;
      if (meal) out.push(meal);
    } else if (out.at(-1)?.type === "exercise" && out.at(-1).minutes == null && !found && minutes(rest)) {
      out.at(-1).minutes = minutes(rest);
    } else if (out.at(-1)?.type === "feeling" && out.at(-1).energy == null && energyOf(rest)) {
      out.at(-1).energy = energyOf(rest);
    } else if (found) {
      out.push({ ...base, ...found });
      meal = null;
    } else {
      const food = rest.replace(part ? new RegExp(part[1].source, "giu") : /$^/u, " ").replace(new RegExp(EATEN.source, "giu"), " ")
        .replace(/^\s*(?:ik|i|heb|have|als|as|met|with|bij|voor|for|was|is|:|\s)+(?=\s|$)/iu, " ").replace(/\b(?:heb|have)\b/giu, " ").replace(/\s+/g, " ").trim();
      if (part || (EATEN.test(rest) && food)) {
        meal = { ...base, type:"meal", part:part?.[0] ?? null, text:food };
        out.push(meal);
      } else if (meal && rest) {
        meal.text = [meal.text, rest].filter(Boolean).join(", ");
        meal.time = base.time;
      } else if (rest) out.push({ ...base, type:"note", text:rest });
      else if (when && out.length) out.at(-1).time = base.time;
    }
  }
  return out.filter(x => x.type !== "meal" || x.text).map(x => (x.type === "meal" ? { ...x, saved:savedMeal(x.text, meals) } : x)).slice(0, 12);
}
