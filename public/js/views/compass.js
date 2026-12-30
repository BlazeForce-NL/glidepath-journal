// The week's one thing to work on, and six domains side by side. Shown inside the overview. No total score, so a good number in
// one place never hides a gap in another.
import { h, t, get, send, n, pct, glu, gl, unitLabel, notice, field, fmtDate, addDays } from "../lib.js";
import { info } from "../help.js";
import { panel } from "../panel.js";
import { strengthCard } from "./quick-care.js";

const C = (key, params) => t("plan.compass." + key, params);
const LINKS = { glucose: "dashboard", heart: "controles", fitness: "trainingen", strength: "coach", body: "lichaam", sleep: "inzichten?tab=trend" };
const FORMATS = {
  tir: v => pct(v), mean: glu, low: v => pct(v, 1), systolic: v => n(v, 0), diastolic: v => n(v, 0), ldl: v => n(v, 1) + " mmol/L",
  minutes: v => C("unit.minutes", { value: n(v, 0) }), hard: v => pct(v), days: v => C("unit.days", { value: n(v, 1) }), sets: v => n(v, 0),
  weight: v => n(v, 1) + " kg", waist: v => n(v, 1) + " cm", hours: v => C("unit.hours", { value: n(v, 1) }), bedtime: v => C("unit.spread", { value: n(v, 0) }),
};
const show = (key, v) => (v == null ? "–" : FORMATS[key](v));

export function metricRows(d) {
  const rows = d.metrics.filter(m => m.key !== "diastolic");
  return rows.map(m => {
    const pair = m.key === "systolic" ? d.metrics.find(x => x.key === "diastolic") : null;
    const text = which => (pair && m[which] != null ? show("systolic", m[which]) + "/" + show("diastolic", pair[which]) : show(m.key, m[which]));
    return h("div", { class: "plan-metric" }, h("span", {}, C("metric." + (pair ? "pressure" : m.key))), h("strong", {}, text("value")),
      h("small", { class: "muted" }, m.previous == null ? C("noPrevious") : C("previous", { value: text("previous") })));
  });
}

export function actionText(a) {
  const params = Object.fromEntries(Object.entries(a.params).map(([k, v]) => [k, k === "count" ? v : k === "share" ? pct(v) : n(v, k === "hours" || (k === "days" && a.key === "strength") ? 1 : 0)]));
  return { title: C("action." + a.key + ".title", params), why: C("action." + a.key + ".why", params) };
}
const STEP = { checkup: "#/controles", trial: "#/proeven", waist: "#/lichaam", keep: null };

function saveGoal(a, d, reload) {
  const { title } = actionText(a);
  const sheet = panel(C("makeGoal"), "", () => busy);
  let busy = false;
  const name = h("input", { value: title, maxlength: 90, required: true });
  const agreement = h("textarea", { rows: 2, maxlength: 360, required: true, value: C("action." + a.key + ".plan") });
  const fallback = h("input", { maxlength: 360, placeholder: C("fallbackHint") });
  const weeks = h("select", {}, [1, 2, 4].map(w => h("option", { value: w, selected: w === 2 }, C("weeks", { count: w }))));
  const status = h("div", { role: "alert" }), save = h("button", { class: "btn", type: "submit" }, t("common.save"));
  sheet.content.append(h("form", { class: "editor", onsubmit: async event => {
    event.preventDefault();
    if (busy) return;
    busy = save.disabled = true;
    const until = addDays(d.today, Number(weeks.value) * 7 - 1);
    try {
      await send("POST", "/api/v1/coach", { action: "goal", title: name.value, metric: a.goal.metric, target: a.goal.target, priority: 1,
        start: d.today, until, review: until, agreement: agreement.value, fallback: fallback.value });
      busy = false;
      sheet.close();
      reload();
    } catch {
      busy = save.disabled = false;
      status.replaceChildren(notice(C("goalFailed"), "warn"));
    }
  } }, field(C("goalTitle"), name), h("p", { class: "small muted" }, C("target." + a.goal.metric, { value: a.goal.target })),
    field(C("goalPlan"), agreement), field(C("goalFallback"), fallback), field(C("goalLength"), weeks), status, h("div", { class: "actions" }, save)));
  sheet.open(save);
}

function actionCard(d, reload) {
  if (d.paused) return h("section", { class: "card plan-action" }, h("h2", {}, C("pausedTitle")), h("p", {}, C("paused")));
  const button = a => a.goal ? h("button", { type: "button", class: "btn small", onclick: () => saveGoal(a, d, reload) }, C("makeGoal"))
    : STEP[a.key] ? h("a", { class: "btn small", href: STEP[a.key] }, C("open")) : null;
  const main = actionText(d.action);
  return h("section", { class: "card plan-action" }, h("p", { class: "kicker" }, C("thisWeek")),
    d.goals.length ? [h("h2", {}, d.goals[0].title), h("p", {}, C("running", { date: fmtDate(d.goals[0].until) })),
      h("p", {}, h("a", { class: "btn small", href: "#/coach" }, C("goalOpen"))),
      h("details", {}, h("summary", {}, C("alternatives")), [d.action, ...d.others].map(a => option(a, button)))]
      : [h("h2", {}, main.title), h("p", {}, main.why), h("p", {}, button(d.action)),
        d.others.length ? h("details", {}, h("summary", {}, C("alternatives")), d.others.map(a => option(a, button))) : null],
    d.injured ? h("p", { class: "small muted" }, C("injured")) : null,
    h("p", { class: "small muted" }, C("noTreatment")));
}
function option(a, button) {
  const { title, why } = actionText(a);
  return h("div", { class: "plan-row" }, h("div", {}, h("strong", {}, title), h("small", { class: "muted" }, why)), h("div", { class: "plan-actions" }, button(a)));
}

function freshness(d){
  const f=d.freshness;
  if(!f?.latestAvailable||(f.latestAvailable===f.includedThrough&&!f.excluded.length))return h("p", { class: "small muted" }, d.lastDate ? C(d.ageDays <= 0 ? "freshToday" : "fresh", { count: d.ageDays, date: fmtDate(d.lastDate) }) : C("never." + d.key));
  return h("div",{class:"small muted"},
    h("div",{},C("availableThrough",{date:fmtDate(f.latestAvailable)})),
    h("div",{},f.includedThrough?C("includedThrough",{date:fmtDate(f.includedThrough)}):C("noEligible")),
    f.excluded.length?h("details",{},h("summary",{},C("whyExcluded")),
      h("ul",{},f.excluded.map(x=>h("li",{},fmtDate(x.date)+" · "+C("excluded."+x.reason))))):null);
}
const domainCard = d => h("section", { class: "card plan-domain" },
  h("div", { class: "plan-head" }, h("h2", {}, C("domain." + d.key), " ", info("plan." + d.key)), h("span", { class: "plan-sure plan-" + d.certainty }, C("certainty." + d.certainty))),
  metricRows(d),freshness(d),
  h("a", { class: "btn ghost small", href: "#/" + LINKS[d.key] }, C("details")));

/** For the overview: the action for this week, with the six domains folded under it. Loads after the page. */
export function compassSection() {
  const host = h("div", { class: "plan-section" });
  let previous="",latest=0;
  async function load() {
    const turn=++latest;
    const [d, care] = await Promise.all([get("/api/v1/compass"), get("/api/v1/care")]);
    if(latest!==turn)return;
    const change=JSON.stringify([{...d,calculatedAt:null},care.strength]);
    if(change===previous)return;
    previous=change;
    const open = host.querySelector(".plan-all")?.open;
    host.replaceChildren(...[actionCard(d, load),
      h("details", { class: "more plan-all", open }, h("summary", {}, C("allDomains", { days: d.days })),
        d.illnessDays ? h("p", { class: "small muted" }, C("illness", { count: d.illnessDays })) : null,
        h("div", { class: "plan-grid" }, d.domains.map(domainCard), strengthCard(care.strength, load)),
        h("p", { class: "small muted" }, C("method", { days: d.days, unit: unitLabel(), step: gl(1) })))].filter(Boolean));
  }
  host.reload=load;
  load().catch(() => host.replaceChildren());
  return host;
}
