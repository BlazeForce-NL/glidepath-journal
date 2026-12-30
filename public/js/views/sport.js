import { insightDays, customRange } from "../hub.js";
import { compactRows, searchable, sortableTable, dataRow, localTimeKey } from "../sorting.js";
// Sport & herstel: four tabs over one period. Training next to glucose, progress in fitness, recovery, and daily health.
import {
  h, get, t, n, pct, select, gl, glu, gdelta, unitLabel, fmtDate, fmtMinute, fmtStamp, pageHead, field, addDays, gClass, chosenDate,
  rememberDate, ago, notice,
} from "../lib.js";
import { info, screenIntro } from "../help.js";
import { nutritionView } from "./nutrition.js";
import { comboChart } from "../charts.js";
import { sportGlucoseTeaser } from "./sport-glucose.js";
import { recoveryDays } from "./recovery.js";
import { progressTab, recoveryTab, dailyTab, trendFrom } from "./fitness.js";
import { SPORT_TABS } from "../navigation.js";
import { ownMetrics } from "./watches.js";
import { watchLabel, watchPill } from "../watch-brand.js";

const hours = (s) => (s === null || s === undefined ? null : s / 3600);
const hm = (s) => {
  if (s === null || s === undefined) return "–";
  const m = Math.round(s / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
};

function tile(key, value, unit, sub) {
  return h("div", { class: "tile" },
    h("div", { class: "label" }, t(`sport.tile.${key}`), " ", info(`sport.${key}`)),
    h("div", { class: "value" }, value, unit ? h("small", {}, unit) : null),
    sub ? h("div", { class: "sub" }, sub) : null);
}

/** Card heading with its (i) button. */
const h2 = (key, text) => h("h2", {}, text ?? t(`sport.chart.${key}`), " ", info(`sport.${key}`));
const th = (key, cls = "") => h("th", { class: cls }, t(`sport.col.${key}`), " ", info(`sport.${key}`));

export async function sportView(root, params) {
  let to = params.get("to");
  let from = params.get("from");
  // Local date, shared with the other screens (GP-022); never the UTC date.
  if (!to) to = addDays(chosenDate(), 1);
  rememberDate(addDays(to, -1));
  if (!from) from = addDays(to, -insightDays());
  // The sidebar on Today links straight to the resources per day.
  const focused = params.get("focus") === "recovery";
  const tab = SPORT_TABS.includes(params.get("tab")) ? params.get("tab") : focused ? "recovery" : SPORT_TABS[0];
  const trend = tab === "progress" || tab === "recovery", since = trend ? trendFrom(from, to) : from;
  const [d, fit, s, sync, watches] = await Promise.all([
    tab === "progress" ? null : get(`/api/v1/sport?from=${since}&to=${to}`),
    tab === "training" ? null : get(`/api/v1/fitness?from=${since}&to=${to}`),
    get("/api/v1/settings"), get("/api/v1/sync"), get("/api/v1/wearables").catch(() => null)]);
  // The newest arrival of either watch: with only a Garmin there is no Suunto sync to wait for.
  const lastSync = Math.max(sync.lastImportAt ?? 0, ...(watches?.sources ?? []).map((x) => x.lastReceivedAt ?? 0)) || null;
  const f = h("input", { type: "date", value: from });
  const u = h("input", { type: "date", value: addDays(to, -1) });
  const apply = () => f.value && u.value && (location.hash = `#/sport?${new URLSearchParams({ from: f.value, to: addDays(u.value, 1), ...(tab === SPORT_TABS[0] ? {} : { tab }) })}`);
  f.addEventListener("change", apply);
  u.addEventListener("change", apply);
  const head = pageHead(t("sport.kicker"), t("sport.title"),
    `${t("sport.intro")} ${lastSync ? t("sport.lastSync", { when: fmtStamp(lastSync) }) : t("sport.noSync")}`,
    tab !== "recovery" ? null : h("a", { class: "btn secondary small", href: `#/inzichten?tab=timeline&mode=night&date=${addDays(to, -1)}` },
      t("sportglucose.timeline.open")),
    customRange("sport", field(t("sport.range.from"), f), field(t("sport.range.to"), u)));

  head.classList.add("sport-range");
  const stale = !lastSync || Date.now() - lastSync > 36 * 3_600_000;
  const staleNote = stale
    ? notice(t("sport.stale", { status: lastSync ? t("sport.staleLast", { ago: ago(lastSync) }) : t("sport.staleNone") }), "warn")
    : null;
  const tabs = h("nav", { class: "fx-tabs", "aria-label": t("sport.title") }, SPORT_TABS.map((id) =>
    h("a", { href: `#/sport?${new URLSearchParams({ from, to, ...(id === SPORT_TABS[0] ? {} : { tab: id }) })}`, "aria-current": id === tab ? "page" : null }, t(`sport.tab.${id}`))));
  const recent=d?.workouts.filter(w=>w.localDate>=from && w.localDate<to)
    .sort((a,b)=>b.localDate.localeCompare(a.localDate)||b.localMinute-a.localMinute)[0];
  const period=Math.round((Date.parse(to)-Date.parse(from))/86400000);
  const same=recent?h("a",{class:"btn secondary small",href:"#/trainingen?id="+recent.id+"&view="+(tab==="recovery"?"recovery":"during")+"&days="+([7,28,90].includes(period)?period:28)},
    t("sport.chartLink")+" · "+fmtDate(recent.localDate)+" · "+recent.label):"";
  const top = [head, tabs, same, screenIntro("sport") ?? "", staleNote ?? ""];
  const widened = since !== from ? h("p", { class: "small muted fx-note" }, t("fitness.widened")) : "";
  if (tab === "progress") {
    root.replaceChildren(...top, widened, progressTab(fit));
    return;
  }
  const { days } = d, empty = !d.workouts.length && !days.some((x) => x.wellness || x.sleep) ? notice(t("sport.emptyData")) : "";
  const sm = d.summary;
  if (tab === "recovery") {
    const resources = recoveryDays(days);
    const mixed = sm.otherWatchNights ? h("p", { class: "muted small" }, t("watch.mixed", { count: sm.otherWatchNights })) : "";
    root.replaceChildren(...top, empty, widened, mixed, recoveryTab(fit, { resources, sleepLow: sleepLow(days) }));
    if (focused) requestAnimationFrame(() => resources?.scrollIntoView({ block: "start" }));
    return;
  }
  if (tab === "daily") {
    root.replaceChildren(...top, empty, dailyTab(fit), ownMetrics(from, to), dayTable(days, s));
    return;
  }
  root.replaceChildren(...top, empty, ...training(d, s, from, to));
}

function training(d, s, from, to) {
  const { days, summary: sm } = d, unit = unitLabel();
  const brands = new Set(d.workouts.map((w) => w.provider)).size > 1;
  const tiles = h("div", { class: "tiles" },
    tile("workouts", String(sm.workouts), null, t("sport.tile.workoutsSub", { days: sm.trainingDays, total: sm.days })),
    tile("time", n(sm.minutes / 60, 1), t("sport.tile.hoursUnit"), sm.trainingDays ? t("sport.tile.timeSub", { n: n(sm.minutes / sm.trainingDays, 0) }) : null),
    tile("distance", n(sm.distanceKm, 1), "km", null),
    tile("energy", n(sm.kcal, 0), t("common.unit.kcal"), null));
  const insights = h("section", { class: "card" }, h2("insights", t("sport.insightsTitle")), h("ul", { class: "insights" }, d.insights.map((x) => h("li", {}, x))));

  const charts = h("div", { class: "grid grid-2" },
    h("section", { class: "card" }, h2("trainingTir"),
      comboChart({
        ...labelsOf(days), aria: t("sport.chart.trainingTirAria"),
        bars: [{ label: t("sport.chart.training"), color: "var(--teal)", values: days.map((x) => x.workouts.minutes || null), fmt: (v) => t("sport.minutes", { n: n(v, 0) }) }],
        line: { label: t("sport.chart.tir"), color: "var(--bolus)", values: days.map((x) => (x.glucose.inRange === null ? null : x.glucose.inRange * 100)), max: 100, fmt: (v) => (v === null ? "–" : `${n(v, 0)}%`) },
      })),
    h("section", { class: "card" }, h2("bySport"),
      d.bySport.length ? h("div", { class: "table-wrap" }, sortableTable({ class: "data" },
        h("thead", {}, h("tr", {}, ["sportName", "count", "hours", "changeMedian", "iqr", "complete"].map((c, i) => th(c, i ? "n" : "")))),
        h("tbody", {}, d.bySport.map((b) => dataRow(
          [b.label, b.n, b.minutes, b.glucoseChangeMedian, b.withGlucose >= 3 ? b.glucoseChangeP25 : null, b.withGlucose],
          h("td", {}, b.label), h("td", { class: "n" }, String(b.n)), h("td", { class: "n" }, n(b.minutes / 60, 1)),
          h("td", { class: "n" }, b.glucoseChangeMedian === null ? "–" : `${gdelta(b.glucoseChangeMedian)} ${unit}`),
          h("td", { class: "n" }, b.withGlucose >= 3 ? t("sport.iqrRange", { a: gdelta(b.glucoseChangeP25), b: gdelta(b.glucoseChangeP75) }) : "–"),
          h("td", { class: "n" }, t("sport.ofN", { a: b.withGlucose, b: b.n })))))))
        : h("p", { class: "muted" }, t("sport.noWorkouts"))),
  );

  const watchFilter = brands ? select([["", t("watch.filter.all")], ...[...new Set(d.workouts.map((w) => w.provider))].map((p) => [p, watchLabel(p)])], "") : null;
  const wCols = ["when", "sportName", "duration", "distance", "hr", "kcal", "pte", "feeling", "gStart", "gEnd", "gChange", "gLowDuring", "gLowAfter", "gAfter2h", "chartLink"];
  const workouts = h("section", { class: "card" }, h("h2", {}, t("sport.workoutsTitle", { n: d.workouts.length }), " ", info("sport.workoutsTable")),
    watchFilter ? h("div", { class: "toolbar" }, field(t("watch.filter.label"), watchFilter)) : null,
    d.workouts.length ? withToggle(h("div", { class: "table-wrap" }, sortableTable({ class: "data m-trainingen" },
      h("thead", {}, h("tr", {}, wCols.map((c, i) => (c === "chartLink" ? h("th", {}, h("span", { class: "visually-hidden" }, t("sport.col.chartLink"))) : th(c, i >= 2 && i <= 13 ? "n" : ""))))),
      h("tbody", {}, d.workouts.map((w) => watchRow(w.provider,
        [localTimeKey(w), w.label, w.durationMin, w.distanceKm || null, w.avgHr || null, w.energyKcal || null, w.pte, w.feeling || null,
          w.glucose.start, w.glucose.end, w.glucose.change, w.glucose.lowestDuring, w.glucose.lowestAfter6h, w.glucose.after2h],
        h("td", { class: "num" }, h("a", { href: `#/logboek?date=${w.localDate}` }, `${fmtDate(w.localDate)} ${fmtMinute(w.localMinute)}`)),
        h("td", {}, w.label, brands ? [" ", watchPill(w.provider)] : null, w.title ? h("div", { class: "muted small" }, w.title) : null),
        h("td", { class: "n" }, t("sport.minutes", { n: n(w.durationMin, 0) })),
        h("td", { class: "n" }, w.distanceKm ? `${n(w.distanceKm, 2)} km` : ""),
        h("td", { class: "n" }, w.avgHr ? `${n(w.avgHr, 0)} / ${n(w.maxHr, 0)}` : ""),
        h("td", { class: "n" }, w.energyKcal ? n(w.energyKcal, 0) : ""),
        h("td", { class: "n" }, w.pte !== null ? n(w.pte, 1) : ""),
        h("td", { class: "n" }, w.feeling ? t(`sport.feeling.f${w.feeling}`) : ""),
        h("td", { class: `n ${gClass(w.glucose.start, s)}` }, gl(w.glucose.start)),
        h("td", { class: `n ${gClass(w.glucose.end, s)}` }, gl(w.glucose.end)),
        h("td", { class: "n", "data-quality": w.glucose.incomplete ?? t("sport.measured"), "data-delta": w.glucose.change == null ? "–" : gdelta(w.glucose.change) + " " + unit }, gdelta(w.glucose.change), w.glucose.incomplete ? h("div", { class: "muted small" }, w.glucose.incomplete) : null),
        h("td", { class: `n ${gClass(w.glucose.lowestDuring, s)}` }, gl(w.glucose.lowestDuring)),
        h("td", { class: `n ${gClass(w.glucose.lowestAfter6h, s)}` }, gl(w.glucose.lowestAfter6h)),
        h("td", { class: `n ${gClass(w.glucose.after2h, s)}` }, gl(w.glucose.after2h)),
        h("td", {}, h("a", { href: `#/trainingen?id=${w.id}`, "aria-label": t("sport.chartLinkAria", { label: w.label, when: `${fmtDate(w.localDate)} ${fmtMinute(w.localMinute)}` }) }, t("sport.chartLink")))))))))
      : h("p", { class: "muted" }, t("sport.noWorkouts")),
    h("p", { class: "muted small" }, t("sport.splitRule")),
    h("p", { class: "muted small" }, t("sport.workoutsNote", { unit })));

  // The search box of the table decides what is visible; this only marks the rows of the other watch.
  watchFilter?.addEventListener("change", () => {
    for (const r of workouts.querySelectorAll("[data-watch]")) r.toggleAttribute("data-off", !!watchFilter.value && r.dataset.watch !== watchFilter.value);
    workouts.querySelector(".table-search input").dispatchEvent(new Event("input"));
  });
  const about = h("section", { class: "card" }, h2("about", t("sport.aboutTitle")), h("p", { class: "muted small" }, t("sport.about")));
  return [tiles, workouts, h("div", { class: "stack" }, charts, sportGlucoseTeaser(from, to), nutritionView(d), h("div", { class: "grid grid-2" }, insights, about))];
}

const labelsOf = (days) => ({ labels: days.map((x) => fmtDate(x.date, false)), tipLabels: days.map((x) => fmtDate(x.date)) });

function sleepLow(days) {
  if (!days.some((x) => x.sleep?.glucoseMin != null)) return null;
  return h("section", { class: "card" }, h2("sleepLow"),
    comboChart({
      ...labelsOf(days), aria: t("sport.chart.sleepLowAria"),
      bars: [{ label: t("sport.chart.sleep"), color: "var(--curve-range)", values: days.map((x) => (x.sleep?.periods ? hours(x.sleep.durationS) : null)), fmt: (v) => t("sport.hours", { n: n(v, 1) }) }],
      line: {
        label: t("sport.chart.sleepLowLine"), color: "var(--r-low)",
        glucose: "level", values: days.map((x) => x.sleep?.glucoseMin ?? null), max: 15,
        fmt: (v) => (v === null || v === undefined ? "–" : glu(v)),
      },
    }));
}

function dayTable(days, s) {
  const unit = unitLabel();
  const dCols = ["date", "steps", "dayKcal", "training", "sleep", "deep", "sleepHr", "hrv", "quality", "sleepGlucoseMean", "sleepGlucoseMin", "recoveryAvg", "recoveryMin", "stressed", "restHr", "glucoseMean", "inRange"];
  const table = h("section", { class: "card" }, h("h2", {}, t("sport.daysTitle"), " ", info("sport.daysTable")),
    h("div", { class: "table-wrap" }, sortableTable({ class: "data" },
      h("thead", {}, h("tr", {}, dCols.map((c, i) => th(`d_${c}`, i ? "n" : "")))),
      h("tbody", {}, [...days].reverse().map((x) => {
        const sl = x.sleep?.periods ? x.sleep : null;
        const st = x.wellness?.stress;
        const stTotal = st ? st.relaxing + st.active + st.passive + st.stressful : 0;
        return dataRow([x.date, x.wellness?.steps, x.wellness?.energyKcal, x.workouts.n ? x.workouts.minutes : null,
          sl?.durationS, sl?.deepS, sl?.hrAvg, sl?.hrvAvg, sl?.quality, sl?.glucoseMean, sl?.glucoseMin,
          x.wellness?.balanceAvg, x.wellness?.balanceMin, stTotal ? st.stressful / stTotal : null,
          x.wellness?.hrMin, x.glucose.mean, x.glucose.inRange],
          h("td", { class: "num" }, h("a", { href: `#/logboek?date=${x.date}` }, fmtDate(x.date))),
          h("td", { class: "n" }, n(x.wellness?.steps, 0)),
          h("td", { class: "n" }, n(x.wellness?.energyKcal, 0)),
          h("td", { class: "n" }, x.workouts.n ? t("sport.minutes", { n: x.workouts.minutes }) : "", x.workouts.n ? h("div", { class: "muted small" }, x.workouts.labels.join(", ")) : h("span", { class: "muted small" }, t(`sport.day_${x.dayType}`))),
          h("td", { class: "n" }, sl ? hm(sl.durationS) : "–", sl && sl.periods > 1 ? h("div", { class: "muted small" }, t("sport.parts", { count: sl.periods })) : null,
            sl?.manualS ? h("div", { class: "muted small" }, t("insights.sleepManual", { time: hm(sl.manualS) })) : null),
          h("td", { class: "n" }, sl ? hm(sl.deepS) : "–"),
          h("td", { class: "n" }, sl?.hrAvg ? `${n(sl.hrAvg, 0)} (${n(sl.hrMin, 0)})` : "–"),
          h("td", { class: "n" }, n(sl?.hrvAvg, 0)),
          h("td", { class: "n" }, n(sl?.quality, 0)),
          h("td", { class: `n ${gClass(sl?.glucoseMean, s)}` }, gl(sl?.glucoseMean)),
          h("td", { class: `n ${gClass(sl?.glucoseMin, s)}` }, gl(sl?.glucoseMin)),
          h("td", { class: "n" }, x.wellness?.balanceAvg !== null && x.wellness?.balanceAvg !== undefined ? `${n(x.wellness.balanceAvg, 0)}%` : "–"),
          h("td", { class: "n" }, x.wellness?.balanceMin !== null && x.wellness?.balanceMin !== undefined ? `${n(x.wellness.balanceMin, 0)}%` : "–"),
          h("td", { class: "n" }, stTotal ? pct(st.stressful / stTotal) : "–"),
          h("td", { class: "n" }, n(x.wellness?.hrMin, 0)),
          h("td", { class: `n ${gClass(x.glucose.mean, s)}` }, gl(x.glucose.mean)),
          h("td", { class: "n" }, pct(x.glucose.inRange)));
      })))),
    h("p", { class: "muted small" }, t("sport.daysNote", { unit })));

  const dayWrap = table.querySelector(".table-wrap");
  const placeholder = document.createComment("days");
  dayWrap.before(placeholder);
  for (const row of dayWrap.querySelectorAll("tbody tr")) row.dataset.record = row.querySelector("a").hash;
  placeholder.replaceWith(compactRows(dayWrap, [1, 3, 4, 16], null, "recovery"));
  return table;
}

function watchRow(provider, ...args) {
  const row = dataRow(...args);
  row.dataset.watch = provider;
  return row;
}

function withToggle(wrap) {
  for (const row of wrap.querySelectorAll("tbody tr")) row.dataset.record = row.cells[14].querySelector("a").hash;
  return compactRows(searchable(wrap, 1, {}, [0, 1]), [1, 2, 10, "quality"], 14, "workouts");
}
