// Controles: lab results, targets from your care team, check-ups and questions. Targets and dates are only
// what you enter; Glidepath has no opinion about either.
import { h, t, get, send, n, pageHead, notice, field, select, numVal, fmtStamp, todayLocal } from "../lib.js";
import { info } from "../help.js";
import { panel } from "../panel.js";
import { lineChart } from "../charts.js";

const K = (key, params) => t("plan.care." + key, params);
const day = date => fmtStamp(Date.parse(date + "T12:00:00Z"), "dateLong", "UTC");
export const labValue = (l, v) => n(v, l.step < 1 ? 1 : 0) + " " + l.unit;
export const targetText = l => (l.target ? K(l.better === "lower" ? "atMost" : "atLeast", { value: labValue(l, l.target.value) }) : K("noTarget"));

/** One form in a sheet; `fields` maps a body key to its input. */
function sheetForm(title, fields, build, reload, extra) {
  let busy = false;
  const sheet = panel(title, "", () => busy);
  const status = h("div", { role: "alert" }), save = h("button", { type: "submit", class: "btn" }, t("common.save"));
  const post = async body => {
    if (busy) return;
    busy = save.disabled = true;
    try {
      await send("POST", "/api/v1/care", body);
      busy = false;
      sheet.close();
      reload();
    } catch (e) {
      busy = save.disabled = false;
      status.replaceChildren(notice(e.message || K("failed"), "warn"));
    }
  };
  sheet.content.append(h("form", { class: "editor", onsubmit: e => { e.preventDefault(); post(build()); } }, fields, status,
    h("div", { class: "actions" }, save, extra ? h("button", { type: "button", class: "btn secondary", onclick: () => { if (confirm(K("confirmRemove"))) post(extra); } }, K("remove")) : null)));
  sheet.open();
}
const dateInput = (value, max = todayLocal()) => h("input", { type: "date", value: value ?? "", ...(max ? { max } : {}) });

function editLab(labs, test, row, reload) {
  const unit = h("small", { class: "muted" }), value = h("input", { type: "number", inputmode: "decimal", step: "any", value: row?.value ?? "", required: true });
  const pick = select(labs.map(l => [l.test, K("test." + l.test)]), test, { disabled: !!row, onchange: paint });
  const date = dateInput(row?.date ?? todayLocal()), note = h("input", { maxlength: 400, value: row?.note ?? "" });
  function paint() { unit.textContent = labs.find(l => l.test === pick.value).unit; }
  paint();
  sheetForm(K(row ? "editLab" : "addLab"), [field(K("which"), pick), field(K("value"), h("span", { class: "plan-unit" }, value, unit)), field(K("date"), date), field(K("note"), note)],
    () => ({ action: "save", kind: "lab", ...(row ? { id: row.id } : {}), item: pick.value, value: numVal(value), date: date.value, note: note.value }),
    reload, row ? { action: "close", id: row.id } : null);
}
export function editTarget(l, reload) {
  const value = h("input", { type: "number", inputmode: "decimal", step: "any", value: l.target?.value ?? "", required: true });
  const date = dateInput(l.target?.date ?? todayLocal()), note = h("input", { maxlength: 400, value: l.target?.note ?? "", placeholder: K("withWhom") });
  sheetForm(K("targetTitle", { test: K("test." + l.test) }), [h("p", { class: "small" }, K("targetHelp")),
    field(K(l.better === "lower" ? "atMostLabel" : "atLeastLabel"), h("span", { class: "plan-unit" }, value, h("small", { class: "muted" }, l.unit))), field(K("agreedOn"), date), field(K("note"), note)],
    () => ({ action: "save", kind: "target", item: l.test, value: numVal(value), date: date.value, note: note.value }), reload, l.target ? { action: "close", id: l.target.id } : null);
}
function editCheck(c, reload) {
  const last = dateInput(todayLocal()), next = dateInput("", null), note = h("input", { maxlength: 400 });
  sheetForm(K("check." + c.item), [field(K("lastDate"), last), field(K("nextDate"), next), h("p", { class: "small muted" }, K("nextHelp")), field(K("note"), note)],
    () => ({ action: "save", kind: "check", item: c.item, date: last.value, nextDate: next.value, note: note.value }), reload, c.id ? { action: "close", id: c.id } : null);
}

function labCard(l, labs, reload) {
  const rows = [...l.results].reverse();
  return h("section", { class: "card plan-domain" }, h("div", { class: "plan-head" }, h("h2", {}, K("test." + l.test), " ", info("plan." + l.test)),
    l.withinTarget == null ? null : h("span", { class: "plan-sure " + (l.withinTarget ? "plan-good" : "plan-few") }, K(l.withinTarget ? "within" : "outside"))),
  l.last ? [h("p", { class: "plan-big" }, labValue(l, l.last.value)), h("p", { class: "small muted" }, day(l.last.date), l.previous ? " · " + K("before", { value: labValue(l, l.previous.value) }) : "")]
    : h("p", { class: "muted" }, K("noResult")),
  h("p", { class: "small" }, targetText(l)),
  l.results.length >= 3 ? lineChart({ points: l.results.map(r => ({ label: r.date.slice(0, 7), tipLabel: day(r.date), v: r.value })), unit: l.unit, guides: l.target ? [{ v: l.target.value, label: K("setTarget") }] : [], aria: K("chart", { test: K("test." + l.test) }) }) : null,
  rows.length ? h("details", {}, h("summary", {}, K("history", { count: rows.length })), rows.map(r => h("div", { class: "plan-row" },
    h("div", {}, h("strong", {}, labValue(l, r.value)), h("small", { class: "muted" }, [day(r.date), r.corrected ? K("corrected") : "", r.note].filter(Boolean).join(" · "))),
    r.id ? h("button", { type: "button", class: "btn ghost small", onclick: () => editLab(labs, l.test, r, reload) }, t("common.edit")) : h("a", { class: "btn ghost small", href: "#/coach" }, t("common.edit"))))) : null,
  h("div", { class: "plan-actions" }, h("button", { type: "button", class: "btn secondary small", onclick: () => editLab(labs, l.test, null, reload) }, K("addLab")),
    h("button", { type: "button", class: "btn ghost small", onclick: () => editTarget(l, reload) }, K("setTarget"))));
}

function questionsCard(items, reload) {
  const input = h("input", { maxlength: 400, required: true, placeholder: K("questionHint"), "aria-label": K("question") }), status = h("div", { role: "alert" });
  const run = async body => {
    try { await send("POST", "/api/v1/care", body); reload(); } catch (e) { status.replaceChildren(notice(e.message || K("failed"), "warn")); }
  };
  return h("section", { class: "card plan-card" }, h("h2", {}, K("questions")),
    items.map(q => h("div", { class: "plan-row" }, h("span", {}, q.text), h("button", { type: "button", class: "btn ghost small", onclick: () => run({ action: "close", id: q.id }) }, K("answered")))),
    h("form", { class: "plan-ask", onsubmit: e => { e.preventDefault(); run({ action: "save", kind: "question", note: input.value }); } }, input, h("button", { class: "btn small", type: "submit" }, K("add"))), status);
}

export async function careView(root) {
  const reload = () => careView(root), d = await get("/api/v1/care");
  const filled = l => l.last || l.target, empty = d.labs.filter(l => !filled(l));
  root.replaceChildren(pageHead(K("kicker"), t("nav.route.controles"), K("intro"),
    h("a", { class: "btn", href: "#/rapport?brief=1" }, t("plan.brief.open"))),
  h("section", { class: "card plan-card" }, h("h2", {}, K("checks"), " ", info("plan.checks")), d.checks.map(c => h("div", { class: "plan-row" },
    h("div", {}, h("strong", {}, K("check." + c.item)), h("small", { class: "muted" }, checkText(c))),
    h("div", { class: "plan-actions" }, h("span", { class: "plan-sure " + ({ overdue: "plan-few", soon: "plan-limited", planned: "plan-good" }[c.state] ?? "plan-none") }, K("state." + c.state)),
      c.next && c.state !== "overdue" ? h("a", { class: "btn ghost small", href: "/api/v1/life/calendar?kind=check&id=" + c.item }, t("life.calendar")) : null,
      h("button", { type: "button", class: "btn secondary small", onclick: () => editCheck(c, reload) }, K("record")))))),
  questionsCard(d.questions, reload),
  h("div", { class: "plan-grid" }, d.labs.filter(filled).map(l => labCard(l, d.labs, reload))),
  empty.length ? h("details", { class: "plan-empty", open: empty.length === d.labs.length }, h("summary", {}, K("empty", { count: empty.length })),
    h("div", { class: "plan-grid" }, empty.map(l => labCard(l, d.labs, reload)))) : "",
  h("p", { class: "small muted" }, K("disclaimer")));
}
export const checkText = c => [c.last ? K("lastOn", { date: day(c.last) }) : K("neverChecked"), c.next ? K("nextOn", { date: day(c.next) }) : ""].filter(Boolean).join(" · ");
