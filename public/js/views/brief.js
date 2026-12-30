// The appointment on one page: the same compass, results and questions, without charts or advice.
import { h, t, get, pageHead, fmtStamp } from "../lib.js";
import { metricRows } from "./compass.js";
import { labValue, targetText, checkText } from "./care.js";
import { verdictText } from "./trials.js";

const B = (key, params) => t("plan.brief." + key, params);

export async function briefView(root) {
  const [d, care, trials] = await Promise.all([get("/api/v1/compass"), get("/api/v1/care"), get("/api/v1/trials")]);
  const labs = care.labs.filter(l => l.last), tested = trials.trials.filter(x => x.ready), box = (title, ...body) => h("section", { class: "card plan-brief" }, h("h2", {}, title), body);
  root.replaceChildren(pageHead(B("kicker"), B("title"), B("intro", { days: d.days, date: fmtStamp(Date.now(), "dateLong") }),
    h("a", { class: "btn secondary", href: "#/controles" }, B("edit")), h("a", { class: "btn secondary", href: "#/rapport?period=last14" }, B("full")), h("button", { type: "button", class: "btn", onclick: () => print() }, t("report.print"))),
  box(B("questions"), care.questions.length ? h("ol", {}, care.questions.map(q => h("li", {}, q.text))) : h("p", { class: "muted" }, B("noQuestions"))),
  h("div", { class: "plan-grid" }, d.domains.map(x => box(t("plan.compass.domain." + x.key), metricRows(x), h("p", { class: "small muted" }, t("plan.compass.certainty." + x.certainty))))),
  h("div", { class: "plan-grid" },
    box(B("labs"), labs.length ? labs.map(l => h("div", { class: "plan-metric" }, h("span", {}, t("plan.care.test." + l.test)), h("strong", {}, labValue(l, l.last.value)),
      h("small", { class: "muted" }, fmtStamp(Date.parse(l.last.date + "T12:00:00Z"), "dateLong", "UTC") + " · " + targetText(l)))) : h("p", { class: "muted" }, B("none"))),
    box(B("checks"), care.checks.map(c => h("div", { class: "plan-metric" }, h("span", {}, t("plan.care.check." + c.item)), h("small", { class: "muted" }, checkText(c))))),
    box(B("medication"), care.medication.length ? care.medication.map(m => h("div", { class: "plan-metric" }, h("span", {}, m.name), h("small", { class: "muted" }, B("lastLogged", { date: fmtStamp(m.at, "dateLong") }) + " · " + t("personal." + m.state)))) : h("p", { class: "muted" }, B("none")),
      h("p", { class: "small muted" }, B("medicationNote"))),
    tested.length ? box(B("trials"), tested.map(x => h("p", {}, h("strong", {}, x.title), ". ", verdictText(x)))) : null),
  h("p", { class: "small muted" }, B("footer")));
}
