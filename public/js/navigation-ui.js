import { h, todayLocal, themePicker } from "./lib.js";
import { t, has } from "./i18n.js";
import { panel, icon } from "./panel.js";
import { draggablePicker } from "./sheet-motion.js";
import { SECTIONS, sectionOf, INSIGHTS, DESTINATIONS, LOG_IDS, LOG_GROUPS, VIEW_IDS, JOURNAL,
  DEFAULT_PINS, PIN_OPTIONS, findTasks, pinKey, readPins } from "./navigation.js";
import { openQuickLog, QUICK_TYPES } from "./views/quicklog.js";
import { openSpeak } from "./views/speak.js";
import { savedMoment } from "./views/moment-actions.js";
import { journalEditor } from "./views/journal.js";
import { openFeedback } from "./personal.js";

const N = (key, p) => t("nav." + key, p);
const taskName = id => {
  if (has("nav.task." + id)) return N("task." + id);
  if (QUICK_TYPES.includes(id)) return t("today.quick.type." + id);
  if (id === "blood_pressure") return t("journal.kind.blood_pressure");
  if (Object.hasOwn(JOURNAL, id) || INSIGHTS.includes(id)) return t("personal." + id);
  return N("route." + id);
};
const taskIcons = { speak:"speak", meal:"meal", meals:"meal", maaltijden:"meal", ingredienten:"library", voedingsdata:"find", insulin:"insulin",
  insuline:"insulin", note:"note", weight:"weight", feeling:"feeling", dextrose:"meal", medication:"medication", full:"log",
  morning:"trend", controles:"rapport", terugblik:"star", voorraad:"box", noodkaart:"shield", proeven:"find", rapport:"rapport", timeline:"timeline", trend:"trend", sportMode:"sport", sports:"sport", exercise:"sport",
  kracht:"strength", context:"log", compact:"today", uitleg:"help", gegevens:"data", broncontrole:"find" };
const taskIcon = id => taskIcons[id] ?? sectionOf(id)?.id ?? "add";
const button = (label, run, cls = "btn secondary small") => h("button", { type:"button", class:cls, onclick:run }, label);
const group = (title, items, cls = "") => h("section", { class:"gp-task-section " + cls },
  title ? h("h3", {}, title) : null, h("div", { class:"gp-task-grid" }, items));

function startLog(id, saved, date = todayLocal()) {
  const back = () => openLogMenu(saved, date);
  if (id === "speak") return openSpeak(saved, { date, back, start:(type, done) => startLog(type, done, date) });
  if (QUICK_TYPES.includes(id)) return openQuickLog(saved, id, { onBack:back, date });
  return openContextLog(id, date, saved, back);
}

export function openContextLog(id, date, saved, back) {
  if (!Object.hasOwn(JOURNAL, id)) return;
  const sheet = panel(taskName(id), "gp-log-form", () => form.getAttribute("aria-busy") === "true");
  const form = journalEditor({
    kind:JOURNAL[id], date, topic:id === "symptom" ? "other" : id, simple:true,
    onCancel:sheet.close, onSaved:(result, time) => {
      sheet.close();
      saved?.();
      savedMoment(t("today.quick.saved", { what:taskName(id) }), { store:"journal", ...result }, time, saved);
    }
  });
  if (back) sheet.head.prepend(h("button", { type:"button", class:"gp-icon-btn", "aria-label":N("chooseLog"),
    onclick:() => { if (!form.inert) { sheet.close(); back(); } } }, icon("back")));
  sheet.content.append(form);
  sheet.open();
}

// Links remain links, including when opened with the keyboard or in a new tab.
function task(id, { saved, close, runSport, result = false, date } = {}) {
  const log = LOG_IDS.includes(id);
  const localSport = id === "sportMode" && runSport;
  let href = DESTINATIONS[id];
  if (href && log) href += "&date=" + (date || todayLocal());
  const action = () => {
    close?.();
    if (localSport) runSport();
    else if (!href) startLog(id, saved, date);
  };
  return h(href && !localSport ? "a" : "button", {
    class:"gp-task" + (result ? " gp-result-row" : ""), "data-task":id,
    ...(href && !localSport ? { href } : { type:"button" }), onclick:action
  }, icon(taskIcon(id)), h("span", {}, taskName(id)),
  result ? h("small", { class:"muted" }, log ? N("quickLog") : N("view")) : null);
}

export function openLogMenu(saved, date) {
  const sheet = panel(N("chooseLog"), "gp-log-menu");
  const drawGroup = ([name, ids]) => group(name === "common" ? null : N("groups." + name),
    ids.map(id => task(id, { saved, date, close:sheet.close })), name === "common" ? "gp-common-log" : "");
  sheet.content.append(drawGroup(LOG_GROUPS[0]),
    h("details", { class:"gp-disclosure" }, h("summary", {}, N("otherLogs")), LOG_GROUPS.slice(1).map(drawGroup)),
    task("full", { close:sheet.close, date }));
  sheet.open();
  draggablePicker(sheet);
}

function searchBox(title, render) {
  const field = h("input", { type:"search", autocomplete:"off", spellcheck:"false", "aria-label":title, placeholder:title });
  field.addEventListener("input", () => render(field.value));
  return field;
}

export function openMenu(saved, current) {
  const sheet = panel(N("menu"), "gp-menu");
  const field = searchBox(N("find"), update);
  const status = h("p", { class:"visually-hidden", role:"status" });
  const list = h("div", { class:"gp-task-list" });
  const items = [...VIEW_IDS, ...LOG_IDS].map(id => ({
    id, name:taskName(id), action:LOG_IDS.includes(id) ? N("quickLog") : N("view"),
    terms:[N("terms." + id), sectionOf(id) ? N("route." + id) : ""].join(" ")
  }));
  function links(ids, result = false) {
    return ids.map(id => task(id, { saved, close:sheet.close, result }));
  }
  const first = ["kracht", "leven", "noodkaart", "inzichten", "dashboard", "timeline", "trend", "controles", "maaltijden", "ingredienten", "rapport"];
  const manage = ["gegevens", "instellingen"];
  const additional = VIEW_IDS.filter(id => !first.includes(id) && !manage.includes(id));
  function update(q) {
    list.replaceChildren();
    list.scrollTop = 0;
    status.textContent = "";
    if (!q.trim()) {
      list.append(group(N("view"), links(first)), group(N("groups.manage"), links(manage)), themePicker(),
        h("details", { class:"gp-disclosure" }, h("summary", {}, N("moreTitle")),
          SECTIONS.map(s => {
            const ids = s.routes.filter(id => additional.includes(id));
            if (s.id === "analysis") ids.push("morning", "meals", "sports", "context");
            if (s.id === "today") ids.push("compact", "sportMode");
            return ids.length ? group(N("section." + s.id), links(ids)) : null;
          })),
        h("div", { class:"gp-menu-footer" },
          button(N("customize"), () => { sheet.close(); editPins(); }, "btn ghost small"),
          button(N("feedback.title"), () => { sheet.close(); openFeedback(current); }, "btn ghost small"),
          h("a", { class:"btn ghost small", href:"#/uitleg", onclick:sheet.close }, N("help"))));
      return;
    }
    const matches = findTasks(items, q);
    status.textContent = matches.length ? N("found", { total:matches.length }) : N("noTasks");
    if (matches.length) list.append(...links(matches.map(i => i.id), true));
    else list.append(h("p", { class:"muted" }, N("noTasks")));
  }
  sheet.content.append(h("div", { class:"gp-find" }, icon("find"), field), status, list);
  update("");
  field.addEventListener("keydown", e => {
    if (e.isComposing) return;
    if (e.key === "Enter" && field.value.trim()) { e.preventDefault(); list.querySelector(".gp-task")?.click(); }
    if (e.key === "ArrowDown") { e.preventDefault(); list.querySelector(".gp-task")?.focus(); }
  });
  list.addEventListener("keydown", e => {
    if (!e.target.closest(".gp-task") || !["ArrowDown", "ArrowUp"].includes(e.key)) return;
    const rows = [...list.querySelectorAll(".gp-task")].filter(el => el.getClientRects().length);
    const pos = rows.indexOf(e.target.closest(".gp-task")) + (e.key === "ArrowDown" ? 1 : -1);
    e.preventDefault();
    (rows[pos] ?? field).focus();
  });
  sheet.open(matchMedia("(pointer:fine)").matches ? field : null);
  draggablePicker(sheet);
}

// Shortcuts belong to this browser and size class. Rotation can change the
// layout without a reload or the loss of an open editor.
const tablet = matchMedia("(min-width:760px)");
const desktop = matchMedia("(min-width:1024px)");
const device = () => desktop.matches ? "desktop" : tablet.matches ? "tablet" : "phone";
const shortcuts = new WeakMap();
const refreshPins = () => document.querySelectorAll(".gp-shortcuts").forEach(el => shortcuts.get(el)?.());
for (const media of [tablet, desktop]) media.addEventListener("change", refreshPins);
function pins(size) {
  try { return readPins(size, localStorage.getItem(pinKey(size))); }
  catch { return readPins(size, null); }
}
function editPins() {
  const size = device(), max = DEFAULT_PINS[size].length;
  let selected = pins(size);
  const sheet = panel(N("customize"), "gp-customize");
  const slots = h("div", { class:"gp-pin-list" });
  const msg = h("p", { class:"small muted", role:"status" });
  const save = button(t("common.save"), () => {
    try { localStorage.setItem(pinKey(size), JSON.stringify(selected)); }
    catch { msg.textContent = N("storeError"); return; }
    refreshPins();
    sheet.close();
  }, "btn");
  function paint() {
    slots.replaceChildren(...Array.from({ length:max }, (_, i) => {
      const current = selected[i];
      const select = h("select", { "aria-label":N("slot", { number:i+1 }), onchange:() => {
        if (select.value) {
          const index = selected.indexOf(select.value);
          if (index >= 0) selected[index] = current;
          selected[i] = select.value;
        } else selected.splice(i, 1);
        selected = selected.filter(Boolean);
        paint();
        // Focusing the new combobox immediately reopens its menu over Save.
        if (!save.disabled) save.focus({ preventScroll:true });
      } }, h("option", { value:"", selected:!current }, N("unused")),
        [LOG_IDS, VIEW_IDS].map(ids => h("optgroup", { label:ids === LOG_IDS ? N("quickLog") : N("view") },
          ids.filter(id => PIN_OPTIONS.includes(id) && (current || !selected.includes(id)))
            .map(id => h("option", { value:id, selected:id === current }, taskName(id))))));
      return h("label", {}, h("span", { class:"num" }, i + 1), select);
    }));
    save.disabled = !selected.length;
    msg.textContent = selected.length ? N("deviceHint") : N("onePin");
  }
  paint();
  sheet.content.append(h("p", { class:"small" }, N("pinHint." + size)), slots, msg,
    h("div", { class:"actions" }, save, button(N("defaults"), () => {
      selected = [...DEFAULT_PINS[size]];
      paint();
    })));
  sheet.open();
}

export function todayShortcuts(saved, sport, feeling) {
  const buttons = h("div", { class:"gp-pin-buttons" });
  const section = h("section", { class:"card quick-row gp-shortcuts", "aria-label":N("pins") },
    h("div", { class:"gp-pin-title" }, h("h2", {}, N("pins")),
      button(N("edit"), editPins, "btn ghost small")),
    buttons, feeling);
  const draw = () => buttons.replaceChildren(...pins(device()).map(id => task(id, { saved, runSport:sport })));
  shortcuts.set(section, draw);
  draw();
  return section;
}

const HINTS = "glidepath.showHelp";
export function restoreHelp() {
  try { document.body.classList.toggle("gp-explain", localStorage.getItem(HINTS) === "1"); }
  catch { /* Start in the compact layout. */ }
}

export function deviceLinks() {
  return h("details", { class: "gp-device" }, h("summary", {}, t("insights.phone")),
    h("p", {}, t("insights.shortcuts")),
    h("div", { class: "gp-inspect-links" }, ["compact", "sport", "note"].map(mode =>
      h("a", { class: "btn secondary", href: "#/vandaag?mode=" + mode }, t("insights." + mode)))),
    h("p", { class: "small muted" }, t("insights.dictationHelp")),
    h("a", { href: "#/lichaam?apple=1" }, t("insights.apple")));
}

export function openGuide(route, topic) {
  const sheet = panel(route === "uitleg" ? N("help") : N("help") + " · " + N("route." + route), "gp-guide");
  const preference = h("input", { type:"checkbox", checked:document.body.classList.contains("gp-explain"),
    onchange:() => {
      document.body.classList.toggle("gp-explain", preference.checked);
      try { localStorage.setItem(HINTS, preference.checked ? "1" : "0"); }
      catch { /* Keep the choice for this tab. */ }
    } });
  const about = topic && has("help.screens." + topic + ".body") ? "#/uitleg?topic=" + topic : null;
  const links = h("div", { class:"gp-guide-actions" },
    about ? h("a", { class:"btn secondary", href:about, onclick:sheet.close }, N("about")) : null,
    h("a", { class:"btn secondary", href:"#/uitleg", onclick:sheet.close }, t("help.allTopics")),
    button(N("feedback.title"), () => { sheet.close(); openFeedback(route); }, "btn ghost"));
  sheet.content.append(h("p", {}, N("guide." + route)),
    h("label", { class:"check gp-help-choice" }, preference, N("showHints")),
    h("p", { class:"small muted" }, N("hintDetail")), ...(route === "vandaag" ? [deviceLinks()] : []), links);
  sheet.open();
}
