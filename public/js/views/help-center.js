// Uitleg (help centre). The overview has a search over every help text, a "getting started" card, the
// screens grouped like the menu, and the guides grouped by purpose. A screen page (#/uitleg?topic=<screen>)
// lists every explanation of that screen, the same texts as behind its (i) buttons, so there is one text per
// item; ?item=<ns>.<item> opens one of them. A guide page (#/uitleg?topic=<guide>) renders one guide.
// All texts live in the catalogs: "help" for screens, guides and glossary, "<ns>.help.<item>" per screen.
import { h, t, gl, glu, gdiff, unitLabel, pageHead, notice } from "../lib.js";
import { has, keysWith } from "../i18n.js";
import { screenIntro } from "../help.js";

/** Screens (help topics) grouped by menu section, the routes each one links to and its catalog namespaces. */
const GROUPS = [
  ["today", ["today", "compass"]],
  ["life", ["life"]],
  ["log", ["logbook"]],
  ["analysis", ["personal", "trials", "dashboard", "events", "days", "forecasts"]],
  ["sport", ["training", "sportglucose", "sport", "body"]],
  ["library", ["library", "nevo", "quality"]],
  ["data", ["data", "sources"]],
  ["settings", ["settings"]],
];
const SCREENS = {
  today: { routes: ["vandaag"], ns: ["today"] },
  life: { routes: ["leven", "terugblik", "voorraad", "noodkaart"], ns: ["life"] },
  compass: { routes: ["controles"], ns: ["plan"] },
  trials: { routes: ["proeven"], ns: [] },
  logbook: { routes: ["logboek"], ns: ["logbook", "journal"] },
  body: { routes: ["lichaam"], ns: ["body"] },
  personal: { routes: ["inzichten"], ns: ["overview"] },
  forecasts: { routes: ["experiment"], ns: [] },
  dashboard: { routes: ["dashboard", "rapport"], ns: ["dashboard", "report"] },
  events: { routes: ["momenten"], ns: ["events"] },
  days: { routes: ["dagen"], ns: ["days"] },
  sport: { routes: ["sport"], ns: ["sport", "fitness", "recovery"] },
  sportglucose: { routes: ["sport-glucose"], ns: ["sportglucose"] },
  strength: { routes: ["kracht"], ns: ["strength"] },
  training: { routes: ["trainingen"], ns: ["training"] },
  library: { routes: ["maaltijden", "ingredienten", "insuline", "factoren"], ns: ["library"] },
  nevo: { routes: ["ingredienten"], ns: ["nevo"] },
  quality: { routes: ["voedingsdata"], ns: ["quality"] },
  data: { routes: ["gegevens"], ns: ["data"] },
  sources: { routes: ["broncontrole"], ns: ["sources"] },
  settings: { routes: ["instellingen"], ns: ["settings"] },
};

const GUIDE_GROUPS = [
  ["begin", ["start", "sources", "meals", "assistant"]],
  ["understand", ["glossary", "agp", "calc"]],
  ["care", ["consult", "safety", "privacy"]],
  ["questions", ["faq"]],
];
const GUIDES = GUIDE_GROUPS.flatMap(([, g]) => g);

const GLOSSARY = ["tir", "tbr", "tar", "titr", "gmi", "cv", "coverage", "agp", "carbs", "units", "iob", "carbRatio", "isf",
  "event", "journal", "hrv", "resources", "nevo", "llu", "mcp"];
const CALC = ["source", "shares", "gmi", "morning", "duplicates", "reaction", "complement", "snapshot", "kind", "dayParts", "double", "carbs"];
const CONSULT = ["q1", "q2", "q3", "q4", "q5", "q6"];
const START = ["s1", "s2", "s3", "s4", "s5", "s6"];
const SOURCES = ["libreview", "llu", "finger", "suunto", "garmin", "upload", "own", "assistant"];
const MEALS = ["complement", "quick", "recipe", "describe", "photo", "ai", "nevo", "weigh"];
const PRIVACY = ["where", "originals", "external", "ai", "export", "delete"];
const FAQ = ["stale", "double", "gmi", "excluded", "workout", "noGlucose", "lower", "dose", "language", "phone"];

const paras = (text) => String(text).split(/\n{2,}/).map((p) => h("p", {}, p));
const link = (route) => h("a", { class: "btn secondary small", href: `#/${route}` }, t(`help.links.${route}`));
const topicHref = (topic, item) => `#/uitleg?topic=${topic}${item ? `&item=${encodeURIComponent(item)}` : ""}`;
const topicTitle = (topic) => t(SCREENS[topic] ? `help.screens.${topic}.title` : `help.guides.${topic}.title`);
/** Glucose numbers inside help texts follow the chosen unit. */
const gParams = () => ({ veryLow: gl(3.0), low: gl(3.9), high: gl(10), veryHigh: gl(13.9), tight: gl(7.8), unit: unitLabel(), delta: gdiff(0.15) });
const itemId = (ns, item) => `item-${ns}-${item}`;

/** Item names with a help text in a namespace ("<ns>.help.<item>.what"), in catalog order. */
function helpItems(ns) {
  const prefix = `${ns}.help.`;
  const seen = new Set();
  for (const k of keysWith(prefix)) {
    const [item, field] = k.slice(prefix.length).split(".");
    if (field === "what") seen.add(item);
  }
  return [...seen];
}

/** One field explanation, folded: everyone's part open, the professional part folded again. */
function itemBlock(ns, item, open) {
  const k = `${ns}.help.${item}`;
  const f = (name) => (has(`${k}.${name}`) ? t(`${k}.${name}`, gParams()) : null);
  const section = (name) => (f(name) ? h("div", {}, h("h4", {}, t(`common.help.${name}`)), paras(f(name))) : null);
  const pro = ["calc", "limits", "source"].map(section).filter(Boolean);
  return h("details", { class: "more", id: itemId(ns, item), open },
    h("summary", {}, f("title") ?? item),
    ["what", "read", "watch"].map(section),
    pro.length ? h("details", { class: "help-pro" }, h("summary", {}, t("common.help.forProfessionals")), pro) : null);
}

function topicNav(current) {
  const li = (topic) => h("li", {}, topic === current
    ? h("b", { "aria-current": "page" }, topicTitle(topic))
    : h("a", { href: topicHref(topic) }, topicTitle(topic)));
  return h("nav", { "aria-label": t("help.allTopics") },
    h("h3", {}, t("help.screensTitle")), h("ul", {}, Object.keys(SCREENS).map(li)),
    h("h3", {}, t("help.guidesTitle")), h("ul", {}, GUIDES.map(li)));
}

function screenPage(topic, wanted) {
  const k = `help.screens.${topic}`;
  const items = SCREENS[topic].ns.flatMap((ns) => helpItems(ns).map((item) => itemBlock(ns, item, `${ns}.${item}` === wanted)));
  return [
    h("section", { class: "card prose" },
      h("h2", {}, t(`${k}.title`)),
      paras(t(`${k}.body`, gParams())),
      h("div", { class: "toolbar" }, SCREENS[topic].routes.map(link))),
    items.length ? h("section", { class: "card prose" }, h("h2", {}, t("help.fieldsTitle")), h("p", { class: "muted small" }, t("help.fieldsIntro")), items) : null,
    h("p", { class: "muted small" }, t("help.infoHint")),
  ];
}

/** A guide section: heading plus a definition list of {term, text} items. */
const termList = (base, ids) => h("dl", {}, ids.flatMap((id) => [h("dt", {}, t(`${base}.${id}.term`)), h("dd", {}, t(`${base}.${id}.text`, gParams()))]));
const listOf = (tag, base, ids) => h(tag, {}, ids.map((id) => h("li", {}, t(`${base}.${id}`, gParams()))));
const guideCard = (id, ...children) => h("section", { class: "card prose" }, h("h2", {}, t(`help.guides.${id}.title`)), children);

const GUIDE_PAGES = {
  start: () => guideCard("start",
    paras(t("help.guides.start.intro")),
    h("h3", {}, t("help.guides.start.stepsTitle")),
    listOf("ol", "help.guides.start", START),
    h("div", { class: "toolbar" }, link("instellingen"), link("gegevens"), link("logboek")),
    h("h3", {}, t("help.guides.start.tipsTitle")),
    listOf("ul", "help.guides.start", ["t1", "t2", "t3"]),
    notice(t("common.disclaimer"))),
  sources: () => guideCard("sources",
    paras(t("help.guides.sources.intro")),
    termList("help.guides.sources.items", SOURCES),
    h("h3", {}, t("help.guides.sources.dupTitle")),
    paras(t("help.guides.sources.dup")),
    h("p", { class: "small muted" }, t("help.guides.sources.tz")),
    h("div", { class: "toolbar" }, link("gegevens"))),
  meals: () => guideCard("meals",
    paras(t("help.guides.meals.intro")),
    termList("help.guides.meals.items", MEALS),
    notice(t("help.guides.meals.note")),
    h("div", { class: "toolbar" }, link("logboek"), link("maaltijden"), link("ingredienten"))),
  assistant: () => guideCard("assistant",
    paras(t("help.guides.assistant.intro")),
    h("h3", {}, t("help.guides.assistant.canTitle")),
    listOf("ul", "help.guides.assistant", ["c1", "c2", "c3", "c4"]),
    h("h3", {}, t("help.guides.assistant.cannotTitle")),
    listOf("ul", "help.guides.assistant", ["n1", "n2", "n3"]),
    h("h3", {}, t("help.guides.assistant.setupTitle")),
    paras(t("help.guides.assistant.setup")),
    h("h3", {}, t("help.guides.assistant.examplesTitle")),
    listOf("ul", "help.guides.assistant", ["e1", "e2", "e3", "e4", "e5", "e6"]),
    h("div", { class: "toolbar" }, link("gegevens"))),
  glossary: () => guideCard("glossary",
    paras(t("help.guides.glossary.intro")),
    h("dl", { class: "glossary" }, GLOSSARY.flatMap((id) => {
      const k = `help.glossary.${id}`;
      return [
        h("dt", { id: `term-${id}` }, t(`${k}.abbr`) !== "–" ? [h("b", {}, t(`${k}.abbr`)), " · "] : null, h("span", { lang: "nl" }, t(`${k}.nl`)), " / ", h("span", { lang: "en" }, t(`${k}.en`))),
        h("dd", {}, t(`${k}.meaning`, gParams())),
      ];
    })),
    h("p", { class: "muted small" }, t("help.guides.glossary.note"))),
  agp: () => guideCard("agp",
    paras(t("help.guides.agp.body", gParams())),
    h("h3", {}, t("help.guides.agp.stepsTitle")),
    listOf("ol", "help.guides.agp", ["s1", "s2", "s3", "s4", "s5"]),
    h("details", { class: "help-pro" }, h("summary", {}, t("common.help.forProfessionals")), paras(t("help.guides.agp.pro"))),
    h("div", { class: "toolbar" }, link("dashboard"), link("rapport"))),
  calc: () => guideCard("calc",
    paras(t("help.guides.calc.intro")),
    h("details", { class: "help-pro", open: true }, h("summary", {}, t("common.help.forProfessionals")), termList("help.guides.calc.items", CALC))),
  consult: () => guideCard("consult",
    paras(t("help.guides.consult.body")),
    h("h3", {}, t("help.guides.consult.bringTitle")),
    listOf("ul", "help.guides.consult", ["b1", "b2", "b3"]),
    h("div", { class: "toolbar" }, link("rapport")),
    h("h3", {}, t("help.guides.consult.questionsTitle")),
    listOf("ul", "help.guides.consult", CONSULT),
    notice(t("help.guides.consult.note"))),
  safety: () => guideCard("safety",
    notice(t("help.guides.safety.notice")),
    h("h3", {}, t("help.guides.safety.doseTitle")),
    h("p", { class: "small" }, t("help.guides.safety.dose", { floor: glu(3.9) })),
    h("p", { class: "small muted" }, t("help.guides.safety.lag")),
    h("div", { class: "toolbar" }, link("instellingen"))),
  privacy: () => guideCard("privacy",
    paras(t("help.guides.privacy.intro")),
    termList("help.guides.privacy.items", PRIVACY),
    h("div", { class: "toolbar" }, link("gegevens"), link("instellingen"))),
  faq: () => guideCard("faq",
    paras(t("help.guides.faq.intro")),
    FAQ.map((id) => h("details", { class: "more", id: `faq-${id}` },
      h("summary", {}, t(`help.guides.faq.items.${id}.q`)),
      paras(t(`help.guides.faq.items.${id}.a`, gParams()))))),
};

// ---------- search ----------

const fold = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
/** Every text worth searching: screens, guides, glossary terms and all field explanations. */
function searchIndex() {
  const p = gParams();
  const text = (prefix) => keysWith(prefix).map((k) => t(k, p)).join(" ");
  const entries = [];
  for (const topic of Object.keys(SCREENS)) {
    entries.push({ kind: "screen", title: t(`help.screens.${topic}.title`), summary: t(`help.screens.${topic}.summary`), href: topicHref(topic), body: text(`help.screens.${topic}.`) });
    for (const ns of SCREENS[topic].ns) {
      for (const item of helpItems(ns)) {
        const k = `${ns}.help.${item}`;
        entries.push({ kind: "item", title: has(`${k}.title`) ? t(`${k}.title`) : item, summary: `${topicTitle(topic)} · ${t(`${k}.what`, p)}`,
          href: topicHref(topic, `${ns}.${item}`), body: text(`${k}.`) });
      }
    }
  }
  for (const id of GUIDES) entries.push({ kind: "guide", title: t(`help.guides.${id}.title`), summary: t(`help.guides.${id}.summary`), href: topicHref(id), body: text(`help.guides.${id}.`) });
  for (const id of GLOSSARY) {
    const k = `help.glossary.${id}`;
    const abbr = t(`${k}.abbr`);
    entries.push({ kind: "term", title: abbr !== "–" ? `${abbr} · ${t(`${k}.nl`)}` : t(`${k}.nl`), summary: t(`${k}.meaning`, p), href: topicHref("glossary"), body: `${t(`${k}.en`)} ${t(`${k}.meaning`, p)}` });
  }
  for (const e of entries) { e.foldTitle = fold(e.title); e.foldBody = fold(`${e.title} ${e.summary} ${e.body}`); }
  return entries;
}

function searchBox() {
  let index = null;
  const input = h("input", { type: "search", id: "help-search", placeholder: t("help.search.placeholder"), autocomplete: "off", "aria-describedby": "help-search-count" });
  const count = h("p", { class: "muted small", id: "help-search-count", "aria-live": "polite" });
  const list = h("ul", { class: "help-results" });
  const run = () => {
    const q = input.value.trim();
    if (q.length < 2) { count.textContent = ""; list.replaceChildren(); return; }
    index ??= searchIndex();
    const words = fold(q).split(/\s+/).filter(Boolean);
    const hits = index
      .filter((e) => words.every((w) => e.foldBody.includes(w)))
      .map((e) => ({ e, score: (words.every((w) => e.foldTitle.includes(w)) ? 2 : 0) + (e.kind === "term" || e.kind === "guide" ? 1 : 0) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 25);
    count.textContent = hits.length ? t("help.search.results", { count: hits.length }) : t("help.search.none", { q });
    list.replaceChildren(...hits.map(({ e }) => h("li", {},
      h("a", { href: e.href }, e.title), " ", h("span", { class: "pill" }, t(`help.search.kind.${e.kind}`)),
      h("div", { class: "muted small" }, e.summary.length > 160 ? `${e.summary.slice(0, 157)}…` : e.summary))));
  };
  input.addEventListener("input", run);
  return h("section", { class: "card help-search" },
    h("label", { class: "field", for: "help-search" }, h("span", {}, t("help.search.label")), input), count, list);
}

function overview() {
  const entry = (topic, kind) => h("li", {}, h("a", { href: topicHref(topic) }, t(`help.${kind}.${topic}.title`)), " – ", h("span", { class: "muted" }, t(`help.${kind}.${topic}.summary`)));
  return [
    searchBox(),
    h("section", { class: "card help-start" },
      h("div", {}, h("h2", {}, t("help.startCta.title")), h("p", {}, t("help.startCta.text"))),
      h("a", { class: "btn", href: topicHref("start") }, t("help.startCta.button"))),
    h("div", { class: "grid grid-2 help-grid" },
      h("section", { class: "card prose" }, h("h2", {}, t("help.screensTitle")),
        GROUPS.map(([section, topics]) => h("details", { class:"gp-help-group" },
          h("summary", {}, t(`nav.section.${section}`)), h("ul", {}, topics.map((s) => entry(s, "screens")))))),
      h("section", { class: "card prose" }, h("h2", {}, t("help.guidesTitle")),
        GUIDE_GROUPS.map(([group, ids]) => h("details", { class:"gp-help-group" },
          h("summary", {}, t(`help.guideGroups.${group}`)), h("ul", {}, ids.map((g) => entry(g, "guides"))))),
        notice(t("common.disclaimer")))),
  ];
}

export async function helpView(root, params = new URLSearchParams()) {
  const topic = params.get("topic") === "journal" ? "logbook" : params.get("topic");
  const known = SCREENS[topic] ? "screen" : GUIDE_PAGES[topic] ? "guide" : null;
  if (!known) {
    root.replaceChildren(pageHead(t("help.kicker"), t("help.title"), t("help.intro")), screenIntro("help"), ...overview());
    return;
  }
  const wanted = params.get("item");
  const body = known === "screen" ? screenPage(topic, wanted) : [GUIDE_PAGES[topic]()];
  root.replaceChildren(
    pageHead(t("help.kicker"), topicTitle(topic), null, h("a", { class: "btn ghost small", href: "#/uitleg" }, t("help.backToIndex"))),
    h("div", { class: "help-layout" },
      h("div", { class: "stack" }, body),
      h("details", { class: "more help-topics" }, h("summary", {}, t("help.allTopics")), topicNav(topic))));
  if (wanted) {
    const [ns, item] = wanted.split(".");
    document.getElementById(itemId(ns, item))?.scrollIntoView({ block: "start" });
  }
}
