import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const path = "../public/js/navigation.js";
const { SECTIONS, TABS, INSIGHTS, THEMES, DESTINATIONS, LOG_IDS, VIEW_IDS, JOURNAL, PIN_OPTIONS,
  insightHref, insightView, readPeriod, daysOf, themeOf, sectionOf, logRoute, onTabLink, readPins, pinKey, findTasks } = await import(path);
const read = (file: string) => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");

test("all routes and insight tabs stay reachable, with a single primary section per route", () => {
  const block = /const ROUTES = \{([\s\S]*?)\n\};/.exec(read("js/main.js"))![1]!;
  const routes = [...block.matchAll(/^  "?([\w-]+)"?:/gm)].map(m => m[1]!);
  const links = SECTIONS.flatMap((s: { routes:string[] }) => s.routes);
  assert.deepEqual([...links].sort(), [...routes].sort());
  assert.equal(links.length, 31);
  assert.equal(themeOf("onderzoek").id,"overview");
  assert.equal(sectionOf("vergelijken").id, "analysis");
  assert.deepEqual(sectionOf("vandaag").routes, ["vandaag", "controles"]);
  assert.deepEqual(sectionOf("leven").routes, ["leven", "terugblik", "voorraad", "noodkaart"]);
  assert.deepEqual(sectionOf("logboek").routes, ["logboek"]);
  assert.deepEqual(sectionOf("trainingen").routes, ["trainingen", "kracht", "coach", "lichaam"]);
  assert.equal(sectionOf("dagboek"), undefined);
  assert.deepEqual(TABS, ["today", "log", "add", "analysis", "sport"]);
  for (const route of routes) {
    assert.ok(sectionOf(route));
    assert.equal(DESTINATIONS[route], "#/" + route);
    assert.ok(VIEW_IDS.includes(route));
  }
  // The hub reaches every analysis screen and every insight tab exactly once.
  const views = THEMES.flatMap((x: { views:string[] }) => x.views);
  assert.deepEqual([...views].sort(), ["overview", ...INSIGHTS, ...sectionOf("inzichten").routes.filter((r: string) => r !== "inzichten")].sort());
  assert.equal(new Set(views).size, views.length);
  for (const id of INSIGHTS) assert.equal(DESTINATIONS[id], "#/inzichten?tab=" + id);
  const quick: string[] = JSON.parse(/export const QUICK_TYPES = (\[.*?\]);/.exec(read("js/views/quicklog.js"))![1]!);
  assert.deepEqual([...LOG_IDS].sort(), [...quick, ...Object.keys(JOURNAL), "full", "exercise", "speak"].sort());
  assert.equal(new Set([...LOG_IDS,...VIEW_IDS]).size, LOG_IDS.length + VIEW_IDS.length);
});

test("reselecting a main tab scrolls to the top without dropping the current view or intercepting other navigation", () => {
  function tap(hash: string, href: string, options = {}) {
    const actions: unknown[] = [];
    onTabLink({
      button: 0, currentTarget: { hash: href }, preventDefault: () => actions.push("prevent"), ...options,
    }, { location: { hash }, scrollTo: (x: number, y: number) => actions.push([x, y]) });
    return actions;
  }
  for (const route of ["#/vandaag", "#/logboek", "#/inzichten", "#/trainingen"]) {
    assert.deepEqual(tap(route, route), ["prevent", [0, 0]]);
    for (const options of [{ ctrlKey:true }, { metaKey:true }, { shiftKey:true }, { altKey:true }, { button:1 }, { defaultPrevented:true }])
      assert.deepEqual(tap(route, route, options), []);
  }
  for (const hash of ["#/logboek?date=2026-03-01&days=30", "#/inzichten?tab=trend", "#/trainingen?id=42"])
    assert.deepEqual(tap(hash, hash.split("?")[0]!), ["prevent", [0, 0]]);
  assert.deepEqual(tap("#/vandaag?mode=compact", "#/vandaag"), []);
  assert.deepEqual(tap("#/logboek", "#/inzichten"), []);
  assert.deepEqual(tap("#/dashboard?focus=timeline", "#/inzichten"), []);
  assert.deepEqual(tap("#/sport-glucose", "#/trainingen"), []);
});

test("task search covers both languages, topics and entry types without matching personal entries", () => {
  for (const lang of ["nl","en"]) {
    const nav = JSON.parse(read("i18n/" + lang + "/nav.json"));
    for (const route of Object.keys(nav.route)) assert.ok(nav.guide[route], route);
    const tasks = [...VIEW_IDS,...LOG_IDS].map(id => ({
      id, name:nav.task[id] ?? nav.route[id] ?? id,
      terms:nav.terms[id], action:LOG_IDS.includes(id) ? nav.quickLog : nav.view
    }));
    for (const item of tasks) assert.ok(item.terms, item.id);
    const ids = (q: string) => findTasks(tasks, q).map((item:{id:string}) => item.id);
    assert.ok(ids(lang==="nl" ? "HARTSLAG slaap" : "sleep heart").includes("timeline"));
    assert.equal(ids(lang==="nl" ? "hartslag" : "heart rate")[0], "timeline");
    assert.ok(ids(lang==="nl" ? "foto loggen" : "photo log").includes("meal"));
    assert.equal(ids("metformin")[0], "medication");
    assert.equal(ids("nevo")[0], "ingredienten");
    assert.equal(ids(lang==="nl"?"dagboek":"journal")[0], "logboek");
    assert.ok(ids(lang==="nl"?"nacht dag":"night day").includes("timeline"));
    assert.equal(ids(lang==="nl"?"kompas":"compass")[0], "inzichten");
    assert.deepEqual(ids("nonexistentXYZ"), []);
  }
  const exact = { name:"Ingrediënten", terms:"", action:"Bekijken" };
  assert.equal(findTasks([{ name:"Eten", terms:"ingredienten", action:"Loggen" },exact],"ingredienten")[0],exact);
});

test("one period and date travel along every analysis screen", () => {
  const today = "2026-12-23", stored = { days: 28, date: today, today };
  assert.equal(insightHref("overview", stored), "#/inzichten?days=28");
  assert.equal(insightHref("trend", { ...stored, date: "2026-12-10" }), "#/inzichten?tab=trend&days=28&date=2026-12-10");
  assert.equal(insightHref("dagen", { ...stored, days: 7 }), "#/dagen?from=2026-12-17&to=2026-12-24");
  assert.equal(insightHref("dashboard", stored), "#/dashboard?period=last28&date=" + today);
  // Glucose figures have one day next to the shared periods, and no calendar week or month.
  assert.equal(insightHref("dashboard", { ...stored, days: 1 }), "#/dashboard?period=day&date=" + today);
  assert.deepEqual(daysOf("dashboard"), [1, 7, 28, 90]);
  const oneDay = readPeriod("dashboard", new URLSearchParams("period=day"), stored);
  assert.deepEqual([oneDay.days, oneDay.length], [1, 1]);
  assert.equal(insightHref("rapport", stored), "#/rapport?period=last28&date="+today);
  assert.equal(readPeriod("rapport",new URLSearchParams("period=last30&date="+today),stored).length,30);
  for (const view of ["overview", "trend", "dagen", "momenten", "dashboard", "sport", "sport-glucose"]) for (const days of [7, 28, 90]) {
    const href: string = insightHref(view, { days, date: "2026-11-30", today });
    const params = new URLSearchParams(href.split("?")[1]);
    assert.equal(insightView(href.slice(2).split("?")[0], params), view);
    const now = readPeriod(view, params, stored);
    assert.deepEqual([now.days, now.date], [days, "2026-11-30"], view);
  }
  assert.equal(readPeriod("dagen", new URLSearchParams("from=2026-12-01&to=2026-12-13"), stored).days, null);
  const fortnight = readPeriod("dashboard", new URLSearchParams("period=last14"), stored);
  assert.deepEqual([fortnight.days, fortnight.length], [null, 14]);
  assert.equal(readPeriod("overview", new URLSearchParams("days=13"), stored).days, 28);
  assert.equal(themeOf("proeven").id, "food");
  // Sport also has one day and half a year, and keeps its tab when the period changes.
  for (const days of [1, 182]) {
    const params = new URLSearchParams(insightHref("sport", { ...stored, days, tab: "recovery" }).split("?")[1]);
    assert.deepEqual([readPeriod("sport", params, stored).days, params.get("tab")], [days, "recovery"]);
    assert.equal(readPeriod("dagen", params, stored).days, null);
  }
  assert.equal(insightHref("sport", { ...stored, tab: "nope" }), insightHref("sport", stored));
});

test("old Kompas and dashboard timeline links open their new place", () => {
  assert.equal(logRoute("kompas", new URLSearchParams()), "inzichten");
  const params = new URLSearchParams("date=2026-12-02&period=last14&mode=night&focus=timeline");
  assert.equal(logRoute("dashboard", params), "inzichten");
  assert.equal(params.toString(), "date=2026-12-02&mode=night&tab=timeline");
  for (const [old, now] of [["week", "last7"], ["month", "last28"], ["day", "day"]]) {
    const link = new URLSearchParams("period=" + old);
    assert.equal(logRoute("dashboard", link), "dashboard");
    assert.equal(link.get("period"), now);
  }
  assert.deepEqual(readPins("phone", '["kompas","meal"]'), ["inzichten", "meal"]);
});

test("device defaults and saved pins are bounded, unique and restricted to known tasks", () => {
  const formats = ["phone","tablet","desktop"];
  assert.equal(new Set(formats.map(k => pinKey(k))).size,3);
  assert.deepEqual(formats.map(k => readPins(k,null).length),[3,4,6]);
  for (const key of formats) {
    const defaults = readPins(key,null);
    assert.ok(defaults.every((id:string) => PIN_OPTIONS.includes(id)));
    for (const raw of ["{", "null", "[]", '["note","note"]', '["__proto__"]', '["https://example.test/"]', '["note",null]']) {
      assert.deepEqual(readPins(key,raw),defaults);
    }
    assert.deepEqual(readPins(key,'["timeline","medication"]'),["timeline","medication"]);
  }
  assert.deepEqual(readPins("phone",'["meal","timeline","trend","medication"]'),readPins("phone",null));
});

test("old journal bookmarks and shortcuts migrate without colliding with log ids or dropping pins", () => {
  const edit = new URLSearchParams("date=2026-03-01&edit=34");
  assert.equal(logRoute("dagboek",edit), "logboek");
  assert.equal(edit.toString(), "date=2026-03-01&journalEdit=34");
  const period = new URLSearchParams("date=2026-03-01&deleted=1");
  logRoute("dagboek", period);
  assert.equal(period.toString(), "date=2026-03-01&deleted=1&days=30");
  const personal = new URLSearchParams("date=2026-03-01&edit=34");
  assert.equal(logRoute("logboek",personal), "logboek");
  assert.equal(personal.get("edit"),"34");
  assert.deepEqual(readPins("phone",'["dagboek","meal","sport"]'), ["logboek","meal","sport"]);
  assert.deepEqual(readPins("phone",'["dagboek","logboek","lichaam"]'), ["logboek","lichaam"]);
});
