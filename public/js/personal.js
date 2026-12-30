// Personal trial. No tracking, analytics, screenshots or automatic sharing.
import { h, get, send, t, fmtStamp, field } from "./lib.js";
import { fold } from "./combobox.js";

const M = (key, vars) => t(`nav.monitor.${key}`, vars);
const F = (key, vars) => t(`nav.feedback.${key}`, vars);
const button = (text, onclick, style = "secondary") => h("button", { type: "button", class: `btn ${style}`, onclick }, text);

let revision = 0;
const issue = (s) => s.state !== "ok" && (s.state !== "empty" || s.source === "backup");

export function monitorCard() {
  const panel = h("div", { id: "monitor-panel", "aria-live": "polite" }, t("common.loading"));
  return h("section", { class: "card sync-card", "aria-labelledby": "monitor-title" },
    h("div", { class: "sheet-head" }, h("h2", { id: "monitor-title" }, M("title")),
      button(M("refresh"), () => refreshMonitor(), "secondary small")), panel);
}

function coverageCard(check, expanded) {
  if (!check?.since) return null;
  const { expired, incomplete, waiting, periods, coarse } = check;
  const warning = expired + incomplete;
  const heading = warning ? M("gaps", { count: warning }) : waiting ? M("catchingUp") : M("complete");
  const details = periods.length ? h("details", { class: "coverage-periods", open: expanded },
    h("summary", {}, M("periods", { count: periods.length })),
    h("ul", {}, periods.map(g => h("li", {},
      h("span", {}, fmtStamp(g.from, "weekday"), " – ", g.open ? M("untilNow") : fmtStamp(g.to, "weekday")),
      " · ", M(g.kind))))) : null;
  return h("div", { class: "coverage" },
    h("div", { class: "sync-name" }, h("strong", {}, M("history")),
      h("span", { class: `sync-pill ${warning || waiting ? "warn" : "ok"}` }, heading)),
    h("p", { class: "small muted" }, M("window", { time: fmtStamp(check.since, "weekday") })),
    waiting ? h("p", { class: "small" }, M("waitingHelp")) : null,
    incomplete ? h("p", { class: "small" }, M("recoveryHelp")) : null,
    expired ? h("p", { class: "small" }, M("csvHelp"), " ",
      button(M("csvOpen"), () => {
        const input = document.querySelector("#libre-import input[type=file]");
        if (input) input.click();
      }, "secondary small")) : null,
    coarse ? h("p", { class: "small" }, M("coarse", { count: coarse })) : null,
    details,
    h("p", { class: "small muted" }, check.lastDailyAt ? M("daily", { time: fmtStamp(check.lastDailyAt, "weekday") }) : M("dailyPending")));
}

export async function refreshMonitor() {
  const version = ++revision;
  // Today has its own place for this, below the glucose curve.
  const slot = document.getElementById("home-alert"), top = document.getElementById("sync-alert");
  if (slot && top) top.hidden = true;
  const banner = slot ?? top;
  const previous = document.getElementById("monitor-panel");
  previous?.setAttribute("aria-busy", "true");
  let next;
  try {
    next = await get("/api/v1/monitor");
    if (!Array.isArray(next.sources) || !next.sources.length) next = null;
  } catch { next = null; }
  if (version !== revision) return;
  const snapshot = next;
  const panel = document.getElementById("monitor-panel");
  const errors = snapshot?.sources.filter(issue) ?? [];
  const review = snapshot?.coverage;
  const missing = review ? review.incomplete + review.expired : 0;
  if (banner) {
    banner.hidden = !!panel || (!!snapshot && !errors.length && !missing);
    banner.replaceChildren();
    if (!banner.hidden) banner.append(h("div", { class: "notice" },
      !snapshot ? M("unavailable") : errors.length ? M("attention", { names: errors.map(item => M(item.source)).join(", ") }) : "",
      missing ? " " + M("gaps", { count: missing }) + " " + M(review.expired ? "csvAdvice" : "autoRetry") : "",
      " ", h("a", { href: "#/gegevens" }, M("details"))));
  }
  if (!panel) return;
  panel.removeAttribute("aria-busy");
  if (!snapshot) {
    panel.replaceChildren(h("p", { class: "notice" }, M("unavailable")));
    return;
  }
  const rows = snapshot.sources.map((s) => {
    const advice = issue(s) ? M(`${s.source}Help`) : s.state === "empty" ? M("emptyHelp") : null;
    return h("div", { class: "sync-item" },
      h("div", { class: "sync-name" }, h("strong", {}, M(s.source)),
        h("span", { class: `sync-pill ${issue(s) ? "warn" : s.state}` }, M(s.state))),
      h("span", { class: "small" }, M(`${s.source}Time`, { time: s.lastAt ? fmtStamp(s.lastAt) : "–" })),
      h("span", { class: "small muted" }, M(`${s.source}Rule`, { minutes: s.limitMinutes })),
      advice ? h("p", { class: "small" }, advice) : null);
  });
  const expanded = panel.querySelector(".coverage-periods")?.open ?? false;
  panel.replaceChildren(h("div", { class: "sync-grid" }, rows), coverageCard(review, expanded) ?? "",
    h("p", { class: "small muted" }, M("checked", { time: fmtStamp(snapshot.checkedAt) })));
}

export function openFeedback(screen) {
  const api = "/api/v1/feedback";
  const dialog = h("dialog", { class: "feedback-box", "aria-labelledby": "feedback-title" });
  const result = h("div", { role: "status", class: "feedback-result" });
  const editor = h("textarea", { maxlength: 1000, rows: 4, required: true, placeholder: F("placeholder") });
  const kinds = ["friction", "idea", "positive"];
  const choice = (values, initial, choose) => {
    const group = h("div", { class: "seg" });
    for (const value of values) group.append(h("button", { type: "button", "aria-pressed": String(initial === value), onclick: (event) => {
      for (const el of group.children) el.setAttribute("aria-pressed", String(el === event.currentTarget));
      choose(value);
    } }, F(value)));
    return group;
  };
  let kind = kinds[0], filter = "open", items = [];
  const save = h("button", { type: "submit", class: "btn" }, F("save"));
  const list = h("div", { class: "feedback-list" });
  const search = h("input", { type: "search", placeholder: F("find"), "aria-label": F("find"), oninput: showItems });
  const history = h("details", { class: "feedback-history", ontoggle: () => {
    if (history.open) void reload();
  } }, h("summary", {}, F("mine")), search, choice(["open", "done", "all"], filter, (v) => { filter = v; showItems(); }), list);
  let generation = 0;
  async function reload() {
    const request = ++generation;
    list.textContent = t("common.loading");
    try {
      const data = await get(api);
      if (request !== generation) return;
      items = data.items;
      showItems();
    } catch { if (request === generation) list.textContent = F("loadFailed"); }
  }
  async function edit(item, remove) {
    if (remove && !confirm(F("confirm"))) return;
    try {
      await send(remove ? "DELETE" : "PUT", `${api}/${item.id}`, remove ? undefined : { resolved: !item.resolvedAt });
      result.textContent = F(remove ? "removed" : "updated");
      await reload();
    } catch { result.textContent = F("failed"); }
  }
  function showItems() {
    const matches = items.filter((item) => {
      const label = t(`nav.route.${item.screen}`);
      return (filter === "all" || !!item.resolvedAt === (filter === "done"))
        && fold([label, F(item.kind), item.message].join(" ")).includes(fold(search.value));
    });
    list.replaceChildren(...matches.map((item) => h("article", {},
      h("div", { class: "small muted" }, [t(`nav.route.${item.screen}`), F(item.kind), fmtStamp(item.createdAt), F(item.resolvedAt ? "done" : "open")].join(" · ")),
      h("p", {}, item.message),
      h("div", { class: "toolbar" }, button(F(item.resolvedAt ? "reopen" : "resolve"), () => edit(item, false), "secondary small"),
        button(F("delete"), () => edit(item, true), "danger small")))));
    if (!matches.length) list.textContent = F("empty");
  }
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    const message = editor.value.trim();
    if (!message) { result.textContent = F("required"); editor.focus(); return; }
    if (save.disabled) return;
    editor.readOnly = save.disabled = true;
    try {
      await send("POST", api, { screen, kind, message });
      editor.value = "";
      result.textContent = F("saved");
      if (history.open) void reload();
    } catch { result.textContent = F("failed"); }
    finally { editor.readOnly = save.disabled = false; }
  } },
    h("div", { class: "small muted" }, F("screen", { name: t(`nav.route.${screen}`) })),
    choice(kinds, kind, (v) => { kind = v; }),
    field(F("label"), editor), h("div", { class: "small muted" }, F("privacy")), save, result);
  dialog.append(h("div", { class: "sheet-head" }, h("h2", { id: "feedback-title" }, F("title")),
    button(t("common.close"), () => dialog.close(), "ghost small")), form, history);
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  if (!matchMedia("(pointer: coarse)").matches) editor.focus({ preventScroll: true });
}
