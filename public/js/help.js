// Explanations where the question arises (plan 2026-12-18, "Uitleg"): a line "what you see here" on top of
// each screen, and an info button next to every tile, chart and column that opens a panel. The panel has a
// short part for everyone and a folded part for healthcare professionals.
//
// Content lives in the catalogs, in the screen's own namespace: "<ns>.help.<item>" with the fields
// title, what, read, watch (everyone) and calc, limits, source (professionals). Only "what" is required.
import { h } from "./lib.js";
import { t, has, getLang } from "./i18n.js";

const FIELDS_ALL = ["what", "read", "watch"];
const FIELDS_PRO = ["calc", "limits", "source"];

let panel = null;
let lastTrigger = null;

function closePanel() {
  if (!panel) return;
  panel.remove();
  panel = null;
  document.body.classList.remove("help-open");
  lastTrigger?.focus();
  lastTrigger = null;
}
addEventListener("keydown", (e) => { if (e.key === "Escape" && panel) { e.preventDefault(); closePanel(); } });
addEventListener("hashchange", closePanel);

/** Open the help panel for "<ns>.help.<item>" (key without the ".help." part is fine too). */
export function openHelp(key, trigger) {
  const k = key.includes(".help.") ? key : key.replace(/^([^.]+)\./, "$1.help.");
  closePanel();
  lastTrigger = trigger ?? document.activeElement;
  const f = (name) => (has(`${k}.${name}`) ? t(`${k}.${name}`) : null);
  const title = f("title") ?? t("common.help.title");
  const block = (name) => {
    const text = f(name);
    return text ? h("section", {}, h("h3", {}, t(`common.help.${name}`)), ...paragraphs(text)) : null;
  };
  const pro = FIELDS_PRO.map(block).filter(Boolean);
  const titleId = "help-title";
  panel = h("aside", { class: "help-panel", role: "dialog", "aria-modal": "false", "aria-labelledby": titleId },
    h("div", { class: "help-head" },
      h("h2", { id: titleId }, title),
      h("button", { class: "btn ghost small help-close", type: "button", onclick: closePanel, "aria-label": t("common.help.close") }, "×")),
    h("div", { class: "help-body" },
      FIELDS_ALL.map(block),
      pro.length ? h("details", { class: "help-pro" }, h("summary", {}, t("common.help.forProfessionals")), pro) : null,
      h("p", { class: "help-note" }, t("common.help.disclaimer")),
      h("p", {}, h("a", { href: moreHref(k) }, t("common.help.more")))));
  const dialog = lastTrigger?.closest("dialog[open]");
  (dialog ?? document.body).append(panel);
  if (dialog) dialog.addEventListener("close", () => {
    if (dialog.contains(panel)) closePanel();
  }, { once: true });
  document.body.classList.add("help-open");
  panel.querySelector(".help-close").focus();
}

/** Help-centre page that lists this explanation, opened at it. Namespaces map to topics, except the report. */
function moreHref(k) {
  const [ns, , item] = k.split(".");
  const topic = ns === "report" ? "dashboard" : ns === "plan" ? "compass" : ns === "fitness" ? "sport" : ns === "overview" ? "personal" : ns;
  return `#/uitleg?topic=${encodeURIComponent(topic)}&item=${encodeURIComponent(`${ns}.${item}`)}`;
}

function paragraphs(text) {
  return String(text).split(/\n{2,}/).map((p) => h("p", {}, p));
}

/** Small (i) button that opens the explanation of one tile, chart or column. Null when there is no text. */
export function info(key, label) {
  const k = key.includes(".help.") ? key : key.replace(/^([^.]+)\./, "$1.help.");
  if (!has(`${k}.what`)) return null;
  const topic = label ?? (has(`${k}.title`) ? t(`${k}.title`) : "");
  const btn = h("button", { class: "info-btn", type: "button", "aria-label": t("common.help.open", { topic }), title: t("common.help.open", { topic }) }, "i");
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    openHelp(k, btn);
  });
  return btn;
}

/**
 * "What you see here": one or two sentences on top of a screen ("<ns>.help.intro"). Folded away once
 * read (remembered per screen and language), one tap brings it back.
 */
export function screenIntro(ns) {
  const key = `${ns}.help.intro`;
  if (!has(key)) return null;
  const store = `glidepath.intro.${ns}.${getLang()}`;
  const box = h("details", { class: "screen-intro", open: !localStorage.getItem(store) },
    h("summary", {}, t("common.help.whatYouSee")),
    ...paragraphs(t(key)),
    has(`${ns}.help.screen.what`) ? h("p", {}, h("button", { class: "btn ghost small", type: "button", onclick: (e) => openHelp(`${ns}.help.screen`, e.currentTarget) }, t("common.help.moreAboutScreen"))) : null);
  box.addEventListener("toggle", () => {
    if (!box.open) localStorage.setItem(store, "1");
    else localStorage.removeItem(store);
  });
  return box;
}
