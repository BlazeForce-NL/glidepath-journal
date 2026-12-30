// The same destinations back the phone tabs, tablet rail, desktop sidebar
// and searchable menu. Preserve all existing hashes, including deep links.
import { SECTIONS, TABS, sectionOf, logRoute, onTabLink, insightView } from "./navigation.js";
import { openLogMenu, openMenu, openGuide, restoreHelp } from "./navigation-ui.js";
import { icon } from "./panel.js";
import { drawHub } from "./hub.js";
import { h, get, send } from "./lib.js";
import { t, initI18n, applyStatic, onPrefsChange } from "./i18n.js";
import { installFilters } from "./combobox.js";
import { forecastView } from "./views/forecast.js";
import { personalView } from "./views/personal.js";
import { dashboardView } from "./views/dashboard.js";
import { logbookView } from "./views/logbook.js";
import { eventsView, daysView } from "./views/tables.js";
import { mealsView, ingredientsView, insulinView, factorsView } from "./views/reference.js";
import { nutritionQualityView } from "./views/nutrition-quality.js";
import { settingsView } from "./views/settings.js";
import { sourceCheckView } from "./views/source-check.js";
import { dataView } from "./views/data.js";
import { helpView } from "./views/help-center.js";
import { sportView } from "./views/sport.js";
import { sportGlucoseView } from "./views/sport-glucose.js";
import { trainingView } from "./views/training.js";
import { compareView } from "./views/compare.js";
import { coachView } from "./views/coach.js";
import { bodyView } from "./views/body.js";
import { todayView } from "./views/today.js";
import { reportView } from "./views/report.js";
import { researchView } from "./views/research.js";
import { overviewView } from "./views/overview.js";
import { careView } from "./views/care.js";
import { trialsView } from "./views/trials.js";
import { lifeView } from "./views/life.js";
import { highlightsView, suppliesView } from "./views/life-more.js";
import { emergencyView } from "./views/life-card.js";
import { strengthView } from "./views/strength.js";
import { startLive, followAnalysis } from "./live.js";
import { refreshMonitor } from "./personal.js";

installFilters();

const ROUTES = {
  vandaag: todayView,
  controles: careView,
  leven: lifeView,
  terugblik: highlightsView,
  voorraad: suppliesView,
  noodkaart: emergencyView,
  proeven: trialsView,
  onderzoek: researchView,
  logboek: logbookView,
  lichaam: bodyView,
  kracht: strengthView,
  coach: coachView,
  dashboard: dashboardView,
  inzichten: (root, params) => (insightView("inzichten", params) === "overview" ? overviewView : personalView)(root, params),
  experiment: forecastView,
  momenten: eventsView,
  vergelijken: compareView,
  dagen: daysView,
  rapport: reportView,
  sport: sportView,
  "sport-glucose": sportGlucoseView,
  trainingen: trainingView,
  maaltijden: mealsView,
  ingredienten: ingredientsView,
  voedingsdata: nutritionQualityView,
  insuline: insulinView,
  factoren: factorsView,
  gegevens: dataView,
  broncontrole: sourceCheckView,
  instellingen: settingsView,
  uitleg: helpView,
};

const TOPIC = {
  leven: "life", terugblik: "life", voorraad: "life", noodkaart: "life",
  controles: "compass", proeven: "trials", onderzoek: "personal",
  vandaag: "today", logboek: "logbook", lichaam: "body", dashboard: "dashboard", experiment: "forecasts", momenten: "events", dagen: "days",
  vergelijken: "events", coach:"sport", kracht: "strength",
  inzichten:"personal", rapport: "dashboard", sport: "sport", "sport-glucose": "sportglucose", trainingen: "training", maaltijden: "library", ingredienten: "library", voedingsdata: "quality",
  insuline: "library", factoren: "library", gegevens: "data", broncontrole: "sources", instellingen: "settings",
};

let current = "vandaag";
let counted = null;
// The active log search is private to this visit. A date/period change keeps
// it, leaving the log or following a link to a specific editor clears it.
let logFilters = {};
const saved = () => {
  // Avoid replacing another editor or an unsaved form in the underlying view.
  if (document.querySelector("#view .editor, #view [aria-busy=true]")) return;
  if (["vandaag", "logboek", "lichaam", "dashboard", "inzichten", "dagen", "momenten"].includes(current)) render();
};
const menu = () => openMenu(saved, current);
const quickLog = () => openLogMenu(saved);
addEventListener("moment-restored", saved);
const guide = () => openGuide(current, TOPIC[current]);

function buildNav() {
  const sectionLink = id => {
    const sec = SECTIONS.find(s => s.id === id);
    return h("a", { href:"#/" + sec.routes[0], "data-section":id, onclick:onTabLink }, icon(id), t("nav.section." + id));
  };
  // Scroll before the log picker locks the page. Keyboard shortcuts keep their context.
  const logFromNav = () => { scrollTo(0, 0); quickLog(); };
  const add = cls => h("button", { class:cls, type:"button", "aria-haspopup":"dialog", onclick:logFromNav },
    h("span", { class:"add-dot" }, icon("add")), t("nav.quickLog"));
  document.getElementById("side").replaceChildren(
    h("a", { class:"brand", href:"#/vandaag" }, h("img", { src:"/icon.svg", alt:"", width:28, height:28 }), h("span", {}, "Glidepath")),
    add("rail-add"),
    ...TABS.filter(id => id !== "add").map(sectionLink),
    h("div", { class:"rail-divider" }),
    sectionLink("life"),
    sectionLink("library"),
    h("a", { href:"#/gegevens", "data-route":"gegevens" }, icon("data"), t("nav.section.data")),
    h("a", { href:"#/instellingen", "data-route":"instellingen" }, icon("settings"), t("nav.route.instellingen")),
    h("p", { class:"side-note" }, t("nav.shortcuts")));

  document.getElementById("tabbar").replaceChildren(...TABS.map(id => id === "add" ? add("tab-add") : sectionLink(id)));
  const top = (label, action, symbol, cls = "") => h("button", {
    class:"top-btn " + cls, type:"button", "aria-haspopup":"dialog", onclick:action,
    "aria-label":label, title:label
  }, icon(symbol), h("span", {}, label));
  document.getElementById("top-actions").replaceChildren(
    top(t("nav.menu"), menu, "find", "gp-menu-btn"),
    top(t("nav.quickLogLong"), logFromNav, "add", "primary desktop-only"),
    top(t("nav.help"), guide, "help", "gp-guide-btn"));
  applyStatic();
}

function markCurrent(params) {
  const sec = sectionOf(current);
  const activeSection=["sport","sport-glucose","sports"].includes(insightView(current,params))?"sport":sec.id;
  for (const a of document.querySelectorAll("#side a[data-section], #side a[data-route], #tabbar a[data-section]")) {
    const on = a.dataset.route ? a.dataset.route === current : a.dataset.section === activeSection;
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  const sub = document.getElementById("subnav");
  sub.setAttribute("aria-label", t("nav.sectionMenu", { section:t("nav.section." + sec.id) }));
  sub.replaceChildren();
  sub.classList.toggle("hub", sec.id === "analysis");
  const link = r => h("a", {
    href:"#/" + r, "aria-current":r === current ? "page" : null
  }, t("nav.route." + r));
  if (sec.id === "analysis") {
    drawHub(sub, insightView(current, params), params);
    if(activeSection==="sport")sub.querySelector(".hub-views")?.prepend(link("trainingen"));
  } else if(sec.id==="sport"){
    const extra=h("details",{class:"sport-more",open:current==="lichaam"},
      h("summary",{},t("nav.section.moreSport")),link("lichaam"),link("sport"),link("sport-glucose"));
    sub.append(...sec.routes.filter(r=>r!=="lichaam").map(link),extra);
  } else if (sec.routes.length > 1) {
    sub.append(...sec.routes.map(link));
    // Leven has no tab of its own on a phone: it opens from Today.
    if (sec.id === "today") sub.append(h("a", { href:"#/leven" }, t("nav.section.life")));
  }
  document.getElementById("top-title").textContent = t("nav.route." + current);
  document.getElementById("top-title").title = t("nav.route." + current);
}

async function render() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [name, query = ""] = raw.split("?");
  const params = new URLSearchParams(query);
  const route = logRoute(name, params);
  if (route !== name) history.replaceState(null, "", "#/" + route + (params.size ? "?" + params : ""));
  const key = Object.hasOwn(ROUTES, route) ? route : "vandaag";
  if (key !== "logboek" || !params.has("date") || ["edit", "journalEdit", "new", "context"].some(k => params.has(k))) logFilters = {};
  current = key;
  // Count a screen once when it opens, not when it redraws. Only its fixed name goes to the own server.
  if (counted !== key) {
    counted = key;
    send("POST", "/api/v1/usage", { screen: key }).catch(() => { /* Counting never gets in the way. */ });
  }
  document.getElementById("sync-alert").hidden = true;

  // Consult mode (report on a tablet during an appointment) hides the app's menus.
  document.body.classList.toggle("consult", key === "rapport" && params.get("consult") === "1");
  // During a strength session only the training itself is on the screen.
  document.body.classList.toggle("st-live", key === "kracht" && params.get("do") === "1");
  markCurrent(params);
  document.title = `${t(`nav.route.${key}`)} · Glidepath`;
  // Each render gets its own container; a slow, superseded view then renders into a detached node, harmlessly.
  const target = h("div", { class: "view" }, h("p", { class: "muted" }, t("common.loading")));
  const view = document.getElementById("view");
  view.toggleAttribute("data-intro", ["logboek", "lichaam", "dagen", "trainingen", "sport-glucose", "sport"].includes(key));
  view.replaceChildren(target);
  // Today shows the outcome below the curve and asks for it once that place exists.
  if (key !== "gegevens" && (key !== "vandaag" || params.get("mode") === "compact")) void refreshMonitor();
  try {
    if (key === "logboek") await logbookView(target, params, logFilters);
    else await ROUTES[key](target, params);
    followAnalysis(target, key, ROUTES[key], params);
  } catch (err) {
    console.error(err);
    target.replaceChildren(h("div", { class: "notice warn" }, t("common.loadFailed", { detail: err?.message ? `: ${err.message}` : "" })));
  }
}

document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.isComposing || document.body.classList.contains("consult") || document.querySelector("dialog[open], .help-panel")) return;
  if (e.target.closest("dialog, input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === "n") { e.preventDefault(); quickLog(); }
  if (e.key === "/") { e.preventDefault(); menu(); }
  if (e.key === "?") { e.preventDefault(); guide(); }
});

// The skip link moves focus to the content without changing the route (review GP-022).
document.querySelector(".skip")?.addEventListener("click", (e) => {
  e.preventDefault();
  document.getElementById("view").focus();
});

// Keep tab navigation visible above both fixed bars, also with a zoomed viewport.
document.addEventListener("focusin",({target})=>{
  // WebKit can focus the page itself while a button is held down. Scrolling
  // the whole main region into view moves the button before pointerup.
  if (target === document.getElementById("view")) return;
  if (!target.closest?.("main,#subnav")||target.closest("dialog,[role=dialog]")) return;
  requestAnimationFrame(()=>{
    if(document.activeElement!==target)return;
    const top=(document.querySelector("header.top")?.getBoundingClientRect().bottom||0)+8;
    const bottom=(document.getElementById("tabbar")?.getBoundingClientRect().top||innerHeight)-8;
    const rect=target.getBoundingClientRect();
    if(rect.height>0&&rect.height<bottom-top){
      if(rect.top<top)scrollBy(0,rect.top-top);
      else if(rect.bottom>bottom)scrollBy(0,rect.bottom-bottom);
    }
  });
});
// Only same-tab history stores the scroll position. Never persist page text or form data.
history.scrollRestoration="manual";
const visits=new Map();
let activeVisit=0,sequence=0;
function markVisit(){
  activeVisit=history.state?.gpVisit || ++sequence;
  sequence=Math.max(sequence,activeVisit);
  if(!history.state?.gpVisit)history.replaceState({...history.state,gpVisit:activeVisit},"");
}
markVisit();
addEventListener("scroll",()=>{
  if(activeVisit)visits.set(activeVisit,scrollY);
  if(visits.size>80)visits.delete(visits.keys().next().value);
},{passive:true});
let navigation=0;
addEventListener("hashchange", async () => {
  const request=++navigation;
  activeVisit=0;
  scrollTo(0,0);
  await render();
  if(request!==navigation)return;
  markVisit();
  const pos=visits.get(activeVisit);
  if(pos>0)requestAnimationFrame(()=>{if(request===navigation)scrollTo(0,pos);});
});

async function start() {
  // The old standalone training page (/trainingen?id=…) is now a screen of the app.
  if (location.pathname === "/trainingen") history.replaceState(null, "", `/#/trainingen${location.search}`);
  let prefs = {};
  try {
    prefs = await get("/api/v1/settings");
  } catch {
    // Offline or not signed in yet: the cached language and unit are used.
  }
  await initI18n(prefs);
  restoreHelp();
  startLive(refreshMonitor);
  buildNav();
  onPrefsChange(() => {
    buildNav();
    render();
  });
  if (!location.hash) history.replaceState(null, "", "#/vandaag");
  render();
}
start();
