// Small helpers shared by all views. No framework, no build step.
import { t, locale, glucoseValue, glucoseDelta, glucoseDecimals, unitLabel } from "./i18n.js";
export { t } from "./i18n.js";

/** Element builder: h("div", { class: "x", onclick }, child, "text"). Children may be arrays, null or strings. */
export function h(tag, attrs = {}, ...children) {
  const svg = tag.startsWith("svg:");
  const el = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.setAttribute("class", v);
    // The CSP forbids style attributes; setting properties through CSSOM is allowed.
    else if (k === "style") for (const decl of String(v).split(";")) {
      const i = decl.indexOf(":");
      if (i > 0) el.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim());
    }
    else if (k === "value" && !svg) el.value = v;
    else if (k === "checked" || k === "selected" || k === "disabled") el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

// Both Menu and Settings use the same local preference. theme.js also applies it before first paint.
export function themePicker() {
  const mode = document.documentElement.dataset.appearance;
  const title = t("common.theme.title");
  return h("div", { class: "gp-theme" },
    h("span", { class: "small" }, title),
    h("div", { role: "group", "aria-label": title },
      ["auto", "light", "dark"].map(value => h("button", {
        type: "button", "data-appearance": value, "aria-pressed": String(mode === value)
      }, t("common.theme." + value)))));
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function get(path) {
  const res = await fetch(path, { credentials: "same-origin", cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, body.error || `HTTP ${res.status}`);
  return body;
}

/** Writes carry X-Glidepath-Action (CSRF guard, see server.ts). */
export async function send(method, path, data) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "X-Glidepath-Action": "1", ...(data !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: data !== undefined ? JSON.stringify(data) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, body.error || `HTTP ${res.status}`);
  return body;
}

const nfCache = new Map();
/** Number with fixed decimals in the notation of the chosen language, or "–" for null. */
export function n(v, d = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  const k = `${locale()}|${d}`;
  if (!nfCache.has(k)) nfCache.set(k, new Intl.NumberFormat(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }));
  return nfCache.get(k).format(v);
}
export const pct = (v, d = 0) => (v === null || v === undefined ? "–" : `${n(v * 100, d)}%`);
/** One formatter for glucose shares everywhere (tiles, legend, labels): one decimal (review GP-011). */
export const share = (v) => pct(v, 1);
/** Signed change without a double sign: +1,2 / −0,8 / 0 (review GP-014). */
export const signed = (v, d = 1) => (v === null || v === undefined ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${n(Math.abs(v), d)}`);
/** Grams: whole numbers without decimals, otherwise one decimal (12,5 g stays 12,5 g). */
export const grams = (v) => (v === null || v === undefined ? "–" : n(v, Math.round(v * 10) % 10 === 0 ? 0 : 1));

/** A glucose level from the API (mmol/L) in the chosen unit, without unit: "5,4" or "97". */
export const gl = (mmol) => n(glucoseValue(mmol), glucoseDecimals());
/** The same with its unit: "5,4 mmol/L". */
export const glu = (mmol) => (mmol === null || mmol === undefined ? "–" : `${gl(mmol)} ${unitLabel()}`);
/** A glucose difference (rise, drop, SD) in the chosen unit, signed. */
export const gdelta = (mmol) => signed(glucoseDelta(mmol), glucoseDecimals());
/** Unsigned glucose difference. */
export const gdiff = (mmol) => n(glucoseDelta(mmol), glucoseDecimals());
export { unitLabel };

const dtfCache = new Map();
function dtf(opts) {
  const k = `${locale()}|${JSON.stringify(opts)}`;
  if (!dtfCache.has(k)) dtfCache.set(k, new Intl.DateTimeFormat(locale(), opts));
  return dtfCache.get(k);
}
/** Distinguish repeated local times when the clocks change during a selection. */
export function clockOffset(ms, timeZone) {
  return dtf({timeZone, timeZoneName:"shortOffset", hour:"numeric"})
    .formatToParts(ms).find(p => p.type === "timeZoneName")?.value ?? "";
}
/** "2026-12-16" -> "wo 16 dec" / "Wed 16 Dec". */
export function fmtDate(date, withDay = true) {
  const d = new Date(`${date}T12:00:00Z`);
  return dtf({ timeZone: "UTC", day: "numeric", month: "short", ...(withDay ? { weekday: "short" } : {}) }).format(d).replace(/\./g, "").replace(",", "");
}
/** A UTC timestamp in local time, e.g. "16 dec 2026 14:05". style: "medium" | "short" | "date" | "dateLong". */
export function fmtStamp(ms, style = "medium", timeZone) {
  if (ms === null || ms === undefined) return "–";
  const opts = style === "date" ? { dateStyle: "short" } : style === "dateLong" ? { day: "numeric", month: "short", year: "numeric" } : style === "short" ? { dateStyle: "short", timeStyle: "short" } : style === "weekday" ? { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" } : { dateStyle: "medium", timeStyle: "short" };
  return dtf(timeZone ? {...opts,timeZone} : opts).format(new Date(ms));
}
export const fmtMinute = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export function addDays(date, k) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}
export function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/**
 * One date selection shared by all screens (review GP-022): the last date you picked anywhere,
 * otherwise today in local time. Kept for this browser tab only.
 */
export function chosenDate() {
  return sessionStorage.getItem("glidepath.date") || todayLocal();
}
export function rememberDate(date) {
  // Today is not a choice: an app left open overnight then moves on with the calendar.
  if (date === todayLocal()) sessionStorage.removeItem("glidepath.date");
  else if (/^\d{4}-\d{2}-\d{2}$/.test(date)) sessionStorage.setItem("glidepath.date", date);
}

/** "3 uur geleden" / "3 hours ago" for a UTC timestamp. */
export function ago(ms, now = Date.now()) {
  const m = Math.round((now - ms) / 60_000);
  if (m < 60) return t("common.ago.minutes", { count: m });
  if (m < 48 * 60) return t("common.ago.hours", { count: Math.round(m / 60) });
  return t("common.ago.days", { count: Math.round(m / 1440) });
}

export function nowHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Class for a glucose value against the thresholds. */
export function gClass(v, s) {
  if (v === null || v === undefined) return "";
  if (v < s.low) return "lo";
  if (v > s.high) return "hi";
  return "";
}

export function field(label, input, cls) {
  return h("label", { class: `field ${cls ?? ""}` }, label, input);
}

export function select(options, value, attrs = {}) {
  return h(
    "select",
    attrs,
    options.map((o) => {
      const [v, label] = Array.isArray(o) ? o : [o, o];
      return h("option", { value: v ?? "", selected: String(v ?? "") === String(value ?? "") }, label);
    }),
  );
}

/** Phone-only button that shows the columns a compact table hides (review GP-023). */
export function columnsToggle(wrap) {
  const table = wrap.querySelector("table");
  const btn = h("button", { class: "btn secondary small cols-toggle", type: "button", "aria-pressed": "false" }, t("common.allColumns"));
  btn.addEventListener("click", () => {
    const all = table.classList.toggle("all");
    btn.setAttribute("aria-pressed", String(all));
    btn.textContent = all ? t("common.fewerColumns") : t("common.allColumns");
  });
  return btn;
}

export function notice(text, kind = "") {
  return h("div", { class: `notice ${kind}`, role: kind === "error" ? "alert" : "status" }, text);
}

const NUM = /^-?\d+([.,]\d+)?$/;

/**
 * Read a numeric input for sending; "" -> null; Dutch comma allowed. Text that is not a number
 * ("2g") is sent as is, so the server refuses it with a field error instead of it silently
 * becoming null (GP-024). The field is marked invalid for screen readers.
 */
export function numVal(input) {
  const raw = input.value.trim();
  if (raw === "") {
    input.removeAttribute("aria-invalid");
    return null;
  }
  if (!NUM.test(raw)) {
    input.setAttribute("aria-invalid", "true");
    return raw;
  }
  input.removeAttribute("aria-invalid");
  return Number(raw.replace(",", "."));
}

/** Numeric input for live calculations: null when empty or not a number. */
export function numCalc(input) {
  const raw = input.value.trim();
  return NUM.test(raw) ? Number(raw.replace(",", ".")) : null;
}

/** Labels of the given inputs that hold text that is not a number. */
export function invalidNumbers(fields) {
  return Object.entries(fields)
    .filter(([, el]) => el.value.trim() !== "" && !NUM.test(el.value.trim()))
    .map(([label, el]) => {
      el.setAttribute("aria-invalid", "true");
      return label;
    });
}

export function pageHead(kicker, title, intro, ...right) {
  return h("div", { class: "page-head" }, h("div", {}, h("p", { class: "kicker" }, kicker), h("h1", {}, title), intro ? h("p", {}, intro) : null), right.length ? h("div", { class: "toolbar" }, right) : null);
}

/** Event kinds are codes from the server (docs/i18n-server.md); labels come from the catalog. */
export const KIND_ORDER = ["meal", "exercise", "insulin", "note", "measurement"];
export const kindLabel = (k) => t(`common.kind.${k}`);
export const kindPill = (k) => h("span", { class: `pill k-${k}` }, kindLabel(k));
export const dayPartLabel = (p) => (p ? t(`common.dayPart.${p}`) : "–");

export function assessmentPill(a) {
  if (!a) return null;
  const cls = a === "big_peak" ? "flinke" : a === "calm" || a === "clear_drop" ? "rustig" : a === "moderate_rise" ? "matig" : "";
  return h("span", { class: `pill ${cls}` }, t(`common.assessment.${a}`));
}

// GP-036. A logged zero, an unknown amount and an empty log are distinct.
export function carbDisplay(d) {
  const hasValue = d.carbsKnownCount > 0 || d.carbsEstimateCount > 0;
  const partial = d.mealsWithoutCarbs || d.partialCount;
  const value = hasValue ? (partial ? "≥ " : d.carbsEstimateCount ? "≈ " : "") + grams(d.carbs) : "–";
  const detail = [
    d.carbsKnownCount ? t("dashboard.tile.carbsConfirmed", { g: grams(d.carbsConfirmed) }) : "",
    d.carbsEstimateCount ? t("dashboard.tile.carbsEstimated", { g: grams(d.carbsEstimated) }) : "",
    d.carbsSuggestionCount ? t("dashboard.proposedCount", { amount: d.carbsSuggestionCount }) : "",
    d.mealsWithoutCarbs ? t("dashboard.tile.carbsMissing", { count: d.mealsWithoutCarbs, n: n(d.mealsWithoutCarbs, 0) }) : "",
    d.partialCount ? t("dashboard.partialCount", { amount: d.partialCount }) : "",
  ].filter(Boolean).join(" ").trim().replace(/^[·, ]+/, "");
  return { value, detail: detail || t("dashboard.tile.carbsNone"), hasValue };
}
