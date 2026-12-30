import { sortableTable, dataRow } from "../sorting.js";
import { h, n, fmtDate, fmtMinute, select, field, gdelta, glu, unitLabel, t } from "../lib.js";

const N = (key, params) => t("library.mealUi.n." + key, params);

const phase = (key) => N(key);
const grams = (metric, unit = "g") => metric.value === null ? "–" :
  `${metric.partial ? "≥ " : ""}${n(metric.value, unit === "kcal" ? 0 : 1)} ${unit}`;
const macro = (label, metric, unit) => h("div", {}, h("span", { class: "muted small" }, label), h("b", {}, grams(metric, unit)));

function phaseCard(title, data) {
  return h("div", { class: "intake-phase" },
    h("h3", {}, title),
    data.count ? [
      h("strong", {}, N("carbsUnit", { value: grams(data.carbs) })),
      h("div", { class: "intake-macros" }, macro(N("protein"), data.protein), macro(N("fat"), data.fat),
        macro(N("fibre"), data.fibre), macro(N("energy"), data.kcal, "kcal")),
      h("div", { class: "muted small" }, N("entries", { count: data.count })),
    ] : h("span", { class: "muted small" }, N("none")));
}

export function nutritionView(d) {
  const data = d.nutrition;
  if (!data) return "";
  const section = h("section", { class: "card sport-food" },
    h("div", { class: "kicker" }, N("kicker")),
    h("h2", {}, N("title")));
  if (!d.workouts.length) {
    section.append(h("p", { class: "muted" }, N("noWorkouts")));
    return section;
  }
  const byId = new Map(data.training.map((session) => [session.id, session]));
  const logged = data.training.filter((t) => t.total.count > 0);
  const options = d.workouts.map((w) => [w.id, `${fmtDate(w.localDate, false)} ${fmtMinute(w.localMinute)} · ${w.label}${byId.get(w.id)?.total.count ? N("withFood") : ""}`]);
  const pick = select(options, logged[0]?.id ?? d.workouts[0].id);
  const holder = h("div", { "aria-live": "polite" });
  const periodLabel = N("hours", { n: n(data.windowMinutes / 60, 0) });
  function show() {
    const w = d.workouts.find((x) => String(x.id) === pick.value);
    const session = byId.get(w.id);
    const { entries, carbsPerHour } = session;
    const g = w.glucose;
    const elapsed = (w.endUtc - w.startUtc) / 60000;
    const stats = h("div", { class: "intake-totals" },
      h("div", {}, N("duration"), h("b", {}, `${n(elapsed, 0)} min`)),
      h("div", {}, N("carbsDuring"), h("b", {}, carbsPerHour == null ? "–" : N("perHour", { value: n(carbsPerHour) }))),
      h("div", {}, N("glucoseChange"), h("b", {}, g.change == null ? "–" : `${gdelta(g.change)} ${unitLabel()}`)),
      h("div", {}, N("glucose2h"), h("b", {}, g.after2h == null ? "–" : glu(g.after2h))));
    holder.replaceChildren(stats,
      h("div", { class: "intake-phases" }, phaseCard(N("phaseBefore", { period: periodLabel }), session.before),
        phaseCard(N("during"), session.during), phaseCard(N("phaseAfter", { period: periodLabel }), session.after)),
      h("p", { class: "muted small" }, N("legend")),
      entries.length ? h("ul", { class: "intake-list" }, entries.map((e) => h("li", {},
        h("a", { href: `#/logboek?date=${e.date}` }, `${fmtDate(e.date)} · ${fmtMinute(e.minute)}`),
        h("span", {}, e.name, h("small", { class: "muted" }, `${phase(e.phase)} · ${e.marked ? N("marked") : N("timed")}`)),
        h("b", {}, N("carbsUnit", { value: grams(e.carbs) }))))) :
        h("p", {}, N("noneFound")),
      h("a", { class: "btn secondary small", href: `#/logboek?date=${w.localDate}&new=1` }, N("logOnDay")));
  }
  pick.addEventListener("change", show);
  show();
  section.append(h("p", { class: "muted" }, N("coverage", { logged: logged.length, count: d.workouts.length })),
    field(N("training"), pick), holder);
  if (logged.length) {
    section.append(h("details", {}, h("summary", {}, N("compare")),
      h("div", { class: "table-wrap" }, sortableTable({ class: "data" },
        h("thead", {}, h("tr", {}, [N("sport"), N("withFoodCol"), N("medianCol"), N("withRate")].map((label) => h("th", {}, label)))),
        h("tbody", {}, data.bySport.map((row) => dataRow([row.label, row.logged, row.medianRate, row.withRate], h("td", {}, row.label),
          h("td", {}, N("ofCount", { logged: row.logged, count: row.count })),
          h("td", {}, row.medianRate == null ? "–" : N("perHour", { value: n(row.medianRate) })),
          h("td", {}, String(row.withRate))))))),
      h("p", { class: "small muted" }, N("medianNote"))));
  }
  if (data.conflicts || data.unverified) {
    section.append(h("p", { class: "small muted" }, N("excluded", { conflicts: data.conflicts, unverified: data.unverified })));
  }
  section.append(h("details", {}, h("summary", {}, N("howTitle")),
    h("p", { class: "small" }, N("how1", { period: periodLabel })),
    h("p", { class: "small" }, N("how2"))));
  return section;
}
