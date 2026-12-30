// Two screens next to Leven: supplies at home (when to order) and Terugblik (what went well).
import { h, t, get, n, grams, pct, numVal, notice, field, fmtDate, fmtStamp } from "../lib.js";
import { info } from "../help.js";
import { icon } from "../panel.js";
import { L, act, calendarLink, post, sheetForm } from "./life.js";

const S = (key, params) => L("supply." + key, params);
const num = (value, attrs = {}) => h("input", { type: "text", inputmode: "decimal", required: true, value: value == null ? "" : String(value).replace(".", t("life.decimal")), ...attrs });

function editSupply(done, s = null, name = "", lasts = null) {
  const label = h("input", { maxlength: 60, required: true, value: s?.name ?? name }), count = num(s ? Math.round(s.left * 10) / 10 : null);
  const days = num(s?.lastsDays ?? lasts), order = num(s?.orderDays ?? 14);
  sheetForm(S(s ? "edit" : "add"), [field(S("name"), label), field(S("count"), count), h("p", { class: "small muted" }, S("countHelp")), field(S("lasts"), days), h("p", { class: "small muted" }, S("lastsHelp")), field(S("order"), order)],
    () => ({ action: "supply", ...(s ? { id: s.id } : {}), name: label.value, count: numVal(count), lastsDays: numVal(days), orderDays: numVal(order) }), done);
}
function receive(s, done) {
  const count = num(null);
  sheetForm(S("receivedTitle", { name: s.name }), [field(S("receivedCount"), count)], () => ({ action: "received", id: s.id, count: numVal(count) }), done);
}

export async function suppliesView(root) {
  const reload = () => suppliesView(root), { supplies } = await get("/api/v1/life");
  const presets = [["sensor", 14], ["insulin", null], ["needles", null], ["strips", null], ["sugar", null]].map(([k, days]) => [S("preset." + k), days])
    .filter(([name]) => !supplies.some(s => s.name.toLowerCase() === name.toLowerCase()));
  root.replaceChildren(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, t("nav.route.voorraad")), h("p", {}, S("intro"))), act(S("add"), async () => editSupply(reload), "btn")),
    supplies.length ? h("div", { class: "life-grid" }, supplies.map(s => h("article", { class: "card life-supply life-is-" + s.state },
      h("div", { class: "life-sub" }, h("h2", {}, s.name), h("span", { class: "plan-sure " + (s.state === "ok" ? "plan-good" : "plan-few") }, S("state." + s.state))),
      h("p", { class: "life-big" }, n(s.daysLeft, 0), " ", h("small", {}, S("days", { count: s.daysLeft }))),
      h("p", { class: "small muted" }, S("until", { date: fmtDate(s.runsOut), left: grams(s.left) }), " ", s.state === "ok" ? S("orderFrom", { date: fmtDate(s.orderBy) }) : ""),
      h("p", { class: "small muted" }, S("counted", { date: fmtDate(s.countedOn) })),
      h("div", { class: "plan-actions" }, act(S("received"), async () => receive(s, reload)), act(S("edit"), async () => editSupply(reload, s)), calendarLink("supply", s.id),
        act(L("remove"), async () => { if (confirm(S("confirmRemove", { name: s.name }))) { await post({ action: "removeSupply", id: s.id }); reload(); } }, "btn ghost small"))))) : "",
    presets.length ? h("section", { class: "card life-presets" }, h("h2", {}, S(supplies.length ? "more" : "start")), h("div", { class: "chips" }, presets.map(([name, days]) =>
      h("button", { type: "button", class: "chip", onclick: () => editSupply(reload, null, name, days) }, "+ " + name)))) : "",
    h("p", { class: "small muted" }, S("disclaimer"), " ", info("life.supply")));
}

// ---------- Terugblik ----------

const H = (key, params) => L("best." + key, params);
let period = "month";

export async function highlightsView(root) {
  const d = await get("/api/v1/life/highlights?period=" + period), reload = () => highlightsView(root);
  const card = (cls, symbol, big, text, sub, key) => h("article", { class: "life-best " + cls }, icon(symbol, 28), h("p", { class: "life-big" }, big), h("p", {}, text, " ", key ? info("life." + key) : null), sub ? h("p", { class: "small" }, sub) : null);
  const cards = [
    d.moments.length ? card("wide life-warm", "life", H("momentsBig", { count: d.moments.length }), H("moments"), d.moments.slice(0, 6).map(m => m.title + " (" + fmtDate(m.date, false) + ")").join(", ")) : null,
    d.longest ? card("life-deep", "star", H("hours", { value: n(d.longest.hours, 0) }), H("longest"), fmtStamp(d.longest.from, "weekday") + " – " + fmtStamp(d.longest.to, "weekday"), "longest") : null,
    d.goalDays ? card("", "today", H("of", { count: d.goalDays, total: d.measuredDays }), H("goalDays"), null, "goalDays") : null,
    d.best ? card("", "trend", pct(d.best.tir), H("best"), fmtDate(d.best.date)) : null,
    d.calmNights ? card("life-deep", "feeling", H("of", { count: d.calmNights, total: d.nights }), H("nights"), null, "nights") : null,
    d.noLowDays ? card("", "shield", H("of", { count: d.noLowDays, total: d.measuredDays }), H("noLow")) : null,
    d.sport ? card("wide life-deep", "sport", H("workouts", { count: d.sport.count }), H("sport", { hours: n(d.sport.hours, 1), km: n(d.sport.km, 0) }),
      H("longestSport", { label: d.sport.longest.label, minutes: n(d.sport.longest.minutes, 0), date: fmtDate(d.sport.longest.date) })) : null,
    d.felt?.good ? card("life-warm", "feeling", H("of", { count: d.felt.good, total: d.felt.days }), H("felt")) : null,
  ].filter(Boolean);
  root.replaceChildren(h("div", { class: "page-head" }, h("div", {}, h("h1", {}, t("nav.route.terugblik")), h("p", {}, H("intro")))),
    h("div", { class: "chips", role: "group", "aria-label": H("period") }, ["week", "month", "year"].map(p => h("button", { type: "button", class: "chip", "aria-pressed": String(p === period),
      onclick: () => { period = p; void reload(); } }, H("period_" + p)))),
    cards.length ? h("div", { class: "life-bests" }, cards) : notice(H("empty")),
    h("p", { class: "small muted" }, H("honest", { from: fmtDate(d.from), to: fmtDate(d.to), count: d.measuredDays }), " ", h("a", { href: "#/inzichten" }, H("whole"))));
}
