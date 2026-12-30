// Client-side language and glucose unit (plan 2026-12-18). No library: catalogs are plain JSON per
// language and namespace under /i18n/<lang>/<ns>.json, Dutch is the source and the fallback.
//
// Language and unit are stored in the server settings (so every device agrees) and cached in
// localStorage so the first paint is already in the right language. All glucose values from the API are
// mmol/L; the unit only changes how they are shown and entered (docs/i18n-server.md).

export const LANGS = ["nl", "en"];
export const NAMESPACES = [
  "research", "coach", "common", "nav", "today", "insights", "forecast", "dashboard", "logbook", "journal", "events", "days", "sport",
  "library", "nevo", "data", "settings", "help", "report", "training", "sportglucose", "body", "personal", "plan", "overview", "life", "strength", "quality", "sources", "watch", "recovery", "fitness",
];

let lang = "nl";
let unit = "mmol";
let dict = {};
let base = {};
const listeners = new Set();

async function loadLang(l) {
  const parts = await Promise.all(
    NAMESPACES.map((ns) =>
      fetch(`/i18n/${l}/${ns}.json`, { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({}))),
  );
  const out = {};
  NAMESPACES.forEach((ns, i) => flatten(parts[i], ns, out));
  return out;
}

/** {"tile": {"tir": "x"}} in namespace "dashboard" -> "dashboard.tile.tir": "x". Plural objects stay whole. */
function flatten(obj, prefix, out) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = `${prefix}.${k}`;
    if (v && typeof v === "object" && !Array.isArray(v) && !isPlural(v)) flatten(v, key, out);
    else out[key] = v;
  }
}
const PLURAL_KEYS = new Set(["zero", "one", "two", "few", "many", "other"]);
function isPlural(v) {
  const ks = Object.keys(v);
  return ks.length > 0 && ks.includes("other") && ks.every((k) => PLURAL_KEYS.has(k));
}

export function detectLang() {
  const saved = localStorage.getItem("glidepath.lang");
  if (LANGS.includes(saved)) return saved;
  return (navigator.language || "nl").toLowerCase().startsWith("nl") ? "nl" : "en";
}

/** Load catalogs before the first render. `prefs` comes from the server settings when available. */
export async function initI18n(prefs = {}) {
  lang = LANGS.includes(prefs.language) ? prefs.language : detectLang();
  unit = prefs.glucoseUnit === "mgdl" ? "mgdl" : prefs.glucoseUnit === "mmol" ? "mmol" : localStorage.getItem("glidepath.unit") === "mgdl" ? "mgdl" : "mmol";
  base = await loadLang("nl");
  dict = lang === "nl" ? base : await loadLang(lang);
  persist();
}

function persist() {
  localStorage.setItem("glidepath.lang", lang);
  localStorage.setItem("glidepath.unit", unit);
  document.documentElement.lang = lang;
}

/** Switch language and/or unit without a reload; listeners re-render. */
export async function setPrefs({ language, glucoseUnit }) {
  if (LANGS.includes(language) && language !== lang) {
    lang = language;
    dict = lang === "nl" ? base : await loadLang(lang);
  }
  if (glucoseUnit === "mmol" || glucoseUnit === "mgdl") unit = glucoseUnit;
  persist();
  for (const fn of listeners) fn();
}
export const onPrefsChange = (fn) => listeners.add(fn);

export const getLang = () => lang;
export const getUnit = () => unit;
export const locale = () => (lang === "en" ? "en-GB" : "nl-NL");

/**
 * Translate a key. Params fill {name} placeholders; a numeric `count` picks the plural form
 * ({"one": "...", "other": "..."}). A missing key shows the Dutch text, then the key itself, so a gap is
 * visible but never breaks a screen.
 */
export function t(key, params = {}) {
  let v = dict[key] ?? base[key];
  if (v === undefined) {
    if (globalThis.location?.hostname === "localhost") console.warn(`i18n: missing ${key}`);
    return key;
  }
  if (typeof v === "object" && v !== null) {
    const cat = typeof params.count === "number" ? new Intl.PluralRules(locale()).select(params.count) : "other";
    v = v[cat] ?? v.other;
  }
  return String(v).replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined || params[k] === null ? m : String(params[k])));
}

/** Does the key exist (in this language or Dutch)? Used for optional help entries. */
export const has = (key) => dict[key] !== undefined || base[key] !== undefined;

/** All keys that start with `prefix`, in catalog order (Dutch order, plus any keys only this language has). */
export function keysWith(prefix) {
  const out = Object.keys(base).filter((k) => k.startsWith(prefix));
  for (const k of Object.keys(dict)) if (k.startsWith(prefix) && base[k] === undefined) out.push(k);
  return out;
}

/** Apply data-i18n (text), data-i18n-aria (aria-label) and data-i18n-title attributes under root. */
export function applyStatic(root = document) {
  for (const el of root.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll("[data-i18n-aria]")) el.setAttribute("aria-label", t(el.dataset.i18nAria));
  for (const el of root.querySelectorAll("[data-i18n-title]")) el.setAttribute("title", t(el.dataset.i18nTitle));
}

// ---------- glucose unit ----------

const FACTOR = 18.016;
/** Consensus thresholds have agreed mg/dL values; plain multiplication would show 70.3 or 141 (plan, risks). */
const PAIRS = [[3.0, 54], [3.9, 70], [7.8, 140], [10.0, 180], [13.9, 250]];

export function toMgdl(mmol) {
  if (mmol === null || mmol === undefined || Number.isNaN(mmol)) return null;
  const pair = PAIRS.find(([m]) => Math.abs(m - mmol) < 1e-9);
  return pair ? pair[1] : Math.round(mmol * FACTOR);
}
export function fromMgdl(mg) {
  if (mg === null || mg === undefined || Number.isNaN(mg)) return null;
  const pair = PAIRS.find(([, g]) => g === mg);
  return pair ? pair[0] : Math.round((mg / FACTOR) * 100) / 100;
}
export const unitLabel = () => (unit === "mgdl" ? "mg/dL" : "mmol/L");

/** A glucose level (mmol/L from the API) as a number in the chosen unit, or null. */
export const glucoseValue = (mmol) => (mmol === null || mmol === undefined ? null : unit === "mgdl" ? toMgdl(mmol) : mmol);
/** A glucose difference (rise, drop, SD): plain factor, no threshold pairs. */
export const glucoseDelta = (mmol) => (mmol === null || mmol === undefined ? null : unit === "mgdl" ? Math.round(mmol * FACTOR) : mmol);
/** Decimals to show for a glucose number in the chosen unit. */
export const glucoseDecimals = () => (unit === "mgdl" ? 0 : 1);
/** A number typed in the chosen unit back to mmol/L (for saving). */
export const glucoseFromInput = (v) => (v === null || v === undefined || typeof v !== "number" ? v : unit === "mgdl" ? fromMgdl(v) : v);
/** A delta typed in the chosen unit back to mmol/L. */
export const deltaFromInput = (v) => (typeof v !== "number" ? v : unit === "mgdl" ? Math.round((v / FACTOR) * 100) / 100 : v);
