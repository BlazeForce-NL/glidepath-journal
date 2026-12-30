// Stable identifiers only. No entered values, searches, dates or health data
// go into preferences. Keep deep links separate from the primary routes.
export const SECTIONS = [
  { id: "today", routes: ["vandaag", "controles"] },
  { id: "life", routes: ["leven", "terugblik", "voorraad", "noodkaart"] },
  { id: "log", routes: ["logboek"] },
  { id: "analysis", routes: ["inzichten", "onderzoek", "dashboard", "dagen", "momenten", "vergelijken", "proeven", "sport-glucose", "sport", "experiment", "rapport"] },
  { id: "sport", routes: ["trainingen", "kracht", "coach", "lichaam"] },
  { id: "library", routes: ["maaltijden", "ingredienten", "voedingsdata", "insuline", "factoren"] },
  { id: "settings", routes: ["gegevens", "broncontrole", "instellingen", "uitleg"] },
];
// Resolve old diary links before routing. A journal id can equal a log id.
export function logRoute(name, params) {
  // Kompas moved into the overview, and the dashboard's day and night chart is the one Timeline now.
  if (name === "kompas") return "inzichten";
  if (name === "dashboard" && params.get("focus") === "timeline") {
    params.delete("focus");
    params.delete("period");
    params.set("tab", "timeline");
    return "inzichten";
  }
  // Calendar week and month looked the same as 7 and 28 days, so the hub offers only the latter.
  if (name === "dashboard" && ["week", "month"].includes(params.get("period"))) params.set("period", params.get("period") === "week" ? "last7" : "last28");
  if (name !== "dagboek") return name;
  if (params.has("edit")) {
    params.set("journalEdit", params.get("edit"));
    params.delete("edit");
  }
  if (!params.has("days") && (!params.has("journalEdit") || !params.has("date")) && !params.has("context")) params.set("days", "30");
  return "logboek";
}
export const sectionOf = route => SECTIONS.find(s => s.routes.includes(route));
export const TABS = ["today", "log", "add", "analysis", "sport"];
// A repeated tap does not fire hashchange. Keep the mounted view (including
// the selected date, filters, workout or draft) and leave other links native.
export function onTabLink(event, browser = window) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const [route, query] = browser.location.hash.split("?");
  if (event.currentTarget.hash !== route) return;
  // Today is also the way back from the compact home screen shortcut.
  if (route === "#/vandaag" && new URLSearchParams(query).has("mode")) return;
  event.preventDefault();
  browser.scrollTo(0, 0);
}

export const INSIGHTS = ["morning", "timeline", "trend", "meals", "sports", "context"];

/**
 * The analysis hub: one menu for every analysis screen. A view is an INSIGHTS tab of #/inzichten, a route of
 * its own, or "overview" (#/inzichten without a tab). `period` says how the screen takes the shared period:
 * "days" (?days&date), "kind" (?period&date), "range" (?from&to, end exclusive) or null (none).
 */
export const THEMES = [
  { id: "overview", views: ["overview", "onderzoek"] },
  { id: "glucose", views: ["dashboard", "timeline", "dagen", "momenten"] },
  { id: "food", views: ["meals", "vergelijken", "proeven"] },
  { id: "sleep", views: ["morning", "trend"] },
  { id: "sport", views: ["sport-glucose", "sports", "sport"] },
  { id: "context", views: ["context", "experiment"] },
  { id: "report", views: ["rapport"] },
];
export const INSIGHT_DAYS = [7, 28, 90];
/** Glucose figures also have one day. Sport has one day and half a year, like the watch app. */
export const daysOf = view => view === "rapport" ? [7,14,28,30,90] : view === "sport" ? [1, ...INSIGHT_DAYS, 182] : view === "dashboard" ? [1, ...INSIGHT_DAYS] : INSIGHT_DAYS;
export const SPORT_TABS = ["training", "progress", "recovery", "daily"];
const PERIOD_OF = { dashboard: "kind", dagen: "range", momenten: "range", "sport-glucose": "range", sport: "range",
  timeline: null, onderzoek: null, vergelijken: null, proeven: null, experiment: null, rapport: null };
export const periodOf = view => Object.hasOwn(PERIOD_OF, view) ? PERIOD_OF[view] : "days";
export const insightView = (route, params) => route !== "inzichten" ? route
  : INSIGHTS.includes(params.get("tab")) ? params.get("tab") : "overview";
export const themeOf = view => THEMES.find(x => x.views.includes(view));
const shiftDate = (date, days) => new Date(Date.parse(date + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);

/** Link to an analysis screen that keeps the chosen period and date. Without a date the screen follows today. */
export function insightHref(view, { days, date, today, tab } = {}) {
  const own = INSIGHTS.includes(view), q = new URLSearchParams(own ? { tab: view } : {});
  const type = periodOf(view);
  if (view === "rapport" && daysOf(view).includes(days) && date) {
    q.set("period","last"+days);
    q.set("date",date);
  } else if (type === "range") {
    q.set("from", shiftDate(date, 1 - days));
    q.set("to", shiftDate(date, 1));
    if (view === "sport" && SPORT_TABS.includes(tab) && tab !== SPORT_TABS[0]) q.set("tab", tab);
  } else if (type === "kind") {
    q.set("period", days === 1 ? "day" : "last" + days);
    q.set("date", date);
  } else if (type === "days" || view === "timeline") {
    q.set("days", days);
    if (date !== today) q.set("date", date);
  }
  return "#/" + (own || view === "overview" ? "inzichten" : view) + (q.size ? "?" + q : "");
}

/** What the address says about the period, for the shared controls. `days` is null for a period of its own. */
export function readPeriod(view, params, { days, date, today }) {
  const type = periodOf(view);
  if (type === "range") {
    const to = params.get("to") ?? shiftDate(date, 1), from = params.get("from") ?? shiftDate(to, -days);
    const length = Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
    return { date: shiftDate(to, -1), days: daysOf(view).includes(length) ? length : null, length };
  }
  if (type === "kind" || view === "rapport") {
    const kind = params.get("period") ?? (view==="rapport" ? "last14" : "last"+days), length = kind === "day" ? 1 : Number(kind.slice(4)) || days;
    return { date: params.get("date") ?? date, days: daysOf(view).includes(length) ? length : null, length };
  }
  const asked = Number(params.get("days")), length = INSIGHT_DAYS.includes(asked) ? asked : days;
  return { date: params.get("date") ?? today, days: length, length };
}
export const JOURNAL = {
  medication: "note", symptom: "symptom", illness: "symptom", sideEffect: "symptom",
  stress: "stress", blood_pressure: "blood_pressure", workplace: "note", waking: "note", alcohol: "note",
};
export const LOG_GROUPS = [
  ["common", ["speak", "meal", "insulin", "note", "feeling", "weight", "medication"]],
  ["health", ["dextrose", "symptom", "illness", "sideEffect", "stress", "blood_pressure"]],
  ["routine", ["factor", "exercise", "workplace", "alcohol", "waking"]],
];
export const DESTINATIONS = Object.fromEntries([
  ...SECTIONS.flatMap(s => s.routes.map(r => [r, "#/" + r])),
  ...INSIGHTS.map(tab => [tab, "#/inzichten?tab=" + tab]),
  ["sportMode", "#/vandaag?mode=sport"], ["compact", "#/vandaag?mode=compact"],
  ["full", "#/logboek?new=1"], ["exercise", "#/logboek?new=1&mode=exercise"],
]);
export const LOG_IDS = [...LOG_GROUPS.flatMap(([, ids]) => ids), "full"];
export const VIEW_IDS = Object.keys(DESTINATIONS).filter(id => !LOG_IDS.includes(id));
export const DEFAULT_PINS = {
  phone: ["meal", "sportMode", "note"],
  tablet: ["meal", "note", "timeline", "trend"],
  desktop: ["meal", "insulin", "note", "timeline", "trend", "rapport"],
};
export const PIN_OPTIONS = [...LOG_IDS, ...VIEW_IDS.filter(id => id !== "vandaag")];
export const pinKey = device => "glidepath.shortcuts." + device;
export function readPins(device, stored) {
  const defaults = DEFAULT_PINS[device];
  try {
    let pins = JSON.parse(stored);
    for (const [old, now] of [["dagboek", "logboek"], ["kompas", "inzichten"]]) {
      if (!Array.isArray(pins) || !pins.includes(old)) continue;
      pins = pins.filter(id => id !== old || !pins.includes(now)).map(id => id === old ? now : id);
    }
    if (Array.isArray(pins) && pins.length && pins.length <= defaults.length &&
        pins.every(id => PIN_OPTIONS.includes(id)) && new Set(pins).size === pins.length) return pins;
  } catch { /* Invalid preferences fall back to the device defaults. */ }
  return [...defaults];
}

const simplify = value => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// Match all words in any order. Exact names come first, even when both
// a screen and a logging action mention the same thing (e.g. insulin).
export function findTasks(items, query) {
  const q = simplify(query);
  if (!q) return items;
  const tokens = q.split(" ");
  const ranks = [[], [], [], [], []];
  for (const item of items) {
    const name = simplify(item.name);
    const words = simplify([item.name, item.action, item.terms].join(" "));
    if (!tokens.every(token => words.includes(token))) continue;
    // The first keyword is the primary alias, e.g. heart rate for Timeline.
    const alias = simplify(item.terms ?? "");
    ranks[name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : alias.startsWith(q) ? 3 : 4].push(item);
  }
  return ranks.flat();
}
