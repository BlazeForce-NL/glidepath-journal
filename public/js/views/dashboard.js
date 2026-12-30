import { carbDisplay } from "../lib.js";
import { sortableTable, dataRow, localTimeKey } from "../sorting.js";
import { insightDays } from "../hub.js";
import {
  h, get, n, share, grams, fmtDate, fmtStamp, fmtMinute, pageHead, assessmentPill, kindPill, dayPartLabel, chosenDate, rememberDate, ago, notice,
  t, gl, gdelta, gdiff, unitLabel,
} from "../lib.js";
import { info, screenIntro } from "../help.js";
import { comboChart } from "../charts.js";
import { glucosePicture } from "./glucose-picture.js";
import { gmiCard } from "./gmi.js";
import { mealCurvesCard } from "./meal-curves.js";

const COMPARE_KEY = "glidepath.dashboard.compare";

/** One tile. `key` names its help entry (dashboard.help.<key>); `compare` adds the previous period next to it. */
function tile(key, label, value, unit, sub, state, compare) {
  const now = h("div", { class: "value" }, value, unit ? h("small", {}, unit) : null);
  return h("div", { class: `tile ${state ?? ""}` },
    h("div", { class: "label" }, label, " ", info(`dashboard.${key}`, label)),
    compare
      ? h("div", { class: "tile-compare" },
        h("div", {}, h("div", { class: "sub" }, t("dashboard.compare.now")), now),
        h("div", { class: "prev" }, h("div", { class: "sub" }, t("dashboard.compare.previous")),
          h("div", { class: "value" }, compare.value, compare.value !== "–" && unit ? h("small", {}, unit) : null)))
      : now,
    sub ? h("div", { class: "sub" }, sub) : null,
    compare?.note ? h("div", { class: "sub" }, compare.note) : null);
}

/** Section heading with its help button. */
const heading = (key, text) => h("h2", {}, text, " ", info(`dashboard.${key}`, text));

export async function dashboardView(root, params, previous = null) {
  const period = params.get("period") || "last" + insightDays();
  // Same date as the other screens; by default today in local time (review GP-022).
  const date = params.get("date") || chosenDate();
  const d = await get(`/api/v1/dashboard?period=${encodeURIComponent(period)}&date=${encodeURIComponent(date)}`);
  if (!previous) rememberDate(d.period.anchor);
  const s = d.settings;
  const st = d.stats;
  const p = d.period;
  const unit = unitLabel();
  const lastDate = d.dataUntilUtc ? localDate(new Date(d.dataUntilUtc)) : null;
  const lastDay = addDaysLocal(p.end, -1);
  const title = p.days === 1 ? fmtDate(p.start) : `${fmtDate(p.start, false)} – ${fmtDate(lastDay, false)}`;
  const head = pageHead(
    t("dashboard.kicker"),
    title,
    d.source === "sensor"
      ? t("dashboard.source.sensor", { count: st.n, n: n(st.n, 0), until: d.dataUntilUtc ? fmtStamp(d.dataUntilUtc) : "–" })
      : d.source === "logboek" ? t("dashboard.source.logbook", { count: st.n, n: n(st.n, 0) }) : t("dashboard.source.none"));

  const prev = d.previous;
  const q = d.quality;
  const sensor = d.source === "sensor" && st.n > 0;
  // Verdicts (good/bad colours) only with representative sensor data (review GP-007/GP-010).
  const judge = (ok) => (q.standardBands && q.representative ? (ok ? "good" : "bad") : "");
  const noSensor = t("dashboard.tile.sensorOnly");
  const below = st.low + st.veryLow;
  const above = st.high + st.veryHigh;
  const tot = d.totals;
  const intake = carbDisplay(tot);

  // Previous period (desktop analysis): the API carries only mean and time in range of the previous period.
  const comparable = !(q.open && p.days < 7) && prev.n > 0 && prev.source === d.source && (d.source !== "sensor" || (q.representative && prev.representative));
  const cmpNote = (diff) => (prev.n === 0 ? t("dashboard.compare.noData") : !comparable ? t("dashboard.compare.notComparable") : diff);
  const cmpMean = () => ({
    value: !comparable || prev.mean === null ? "–" : gl(prev.mean),
    note: cmpNote(st.mean !== null && prev.mean !== null ? t("dashboard.compare.diff", { diff: gdelta(st.mean - prev.mean), unit }) : null),
  });
  const cmpTir = () => ({
    value: !comparable || prev.inRange === null ? "–" : share(prev.inRange),
    note: cmpNote(sensor && prev.inRange !== null ? t("dashboard.compare.diffPoints", { diff: signedPoints(st.inRange - prev.inRange) }) : null),
  });

  const buildTiles = (compare) => h("div", { class: `tiles${compare ? " compare" : ""}` },
    tile("coverage", t("dashboard.tile.coverage"), sensor ? share(d.coverage) : "–", null,
      sensor
        ? [t("dashboard.tile.coverageSub", { measured: n(q.measuredSlots, 0), elapsed: n(q.elapsedSlots, 0) }),
          q.open ? t("dashboard.tile.periodOpen") : "",
          q.conflicts ? t("dashboard.tile.conflicts", { count: q.conflicts, n: n(q.conflicts, 0) }) : ""].join("")
        : t("dashboard.tile.noSensor"),
      q.representative ? "good" : ""),
    // The mean gets no colour: a "good" mean can hide lows and highs.
    tile("mean", t("dashboard.tile.mean"), gl(st.mean), unit,
      d.source === "logboek" ? t("dashboard.tile.meanFinger", { count: st.n, n: n(st.n, 0) })
        : compare || !comparable ? null : t("dashboard.tile.meanPrev", { prev: gl(prev.mean) }),
      "", compare ? cmpMean() : null),
    tile("tir", t("dashboard.tile.tir"), sensor ? share(st.inRange) : "–", null,
      sensor
        ? !q.standardBands ? t("report.personal") : !q.representative ? t("dashboard.observations") : compare || !comparable ? t("dashboard.tile.tirTarget") : t("dashboard.tile.tirSub", { prev: share(prev.inRange) })
        : noSensor,
      sensor ? judge(st.inRange > 0.7) : "", compare ? cmpTir() : null),
    tile("tbr", t("dashboard.tile.tbr"), sensor ? share(below) : "–", null,
      sensor ? t("dashboard.tile.tbrSub", { veryLow: gl(s.veryLow), unit, pct: share(st.veryLow) }) : noSensor, sensor ? judge(below < 0.04) : ""),
    tile("tar", t("dashboard.tile.tar"), sensor ? share(above) : "–", null,
      sensor ? t("dashboard.tile.tarSub", { veryHigh: gl(s.veryHigh), unit, pct: share(st.veryHigh) }) : noSensor, sensor ? judge(above < 0.25) : ""),
    tile("cv", t("dashboard.tile.cv"), sensor ? share(st.cv) : "–", null, sensor ? t("dashboard.tile.cvSub", { sd: gdiff(st.sd), unit }) : noSensor),
    tile("carbs", t("dashboard.tile.carbs"), intake.value, intake.hasValue ? t("common.unit.carbs") : null, intake.detail),
    tile("insulin", t("dashboard.tile.insulin"), n(tot.insulin, 2), t("common.unit.insulin"),
      t("dashboard.tile.insulinSub", { bolus: n(tot.bolus, 2), basal: n(tot.basal, 2), perDay: n(tot.insulin / p.days, 2) })+(tot.insulinUncertain?" · "+t("library.personalInsulin.partial"):"")),
    tile("morning", t("dashboard.tile.morning"), gl(d.fasting.mean), unit,
      t("dashboard.tile.morningSub", { from: s.fastingFrom, to: s.fastingTo, count: d.fasting.days, n: n(d.fasting.days, 0) })),
    tile("titr", t("dashboard.tile.titr"), sensor ? share(st.tight) : "–", null, t("dashboard.tile.titrSub", { low: gl(s.low), high: gl(s.tightHigh), unit })),
    tile("bigPeaks", t("dashboard.tile.bigPeaks"), d.meals.assessed ? n(d.meals.bigPeaks, 0) : "–", null,
      t("dashboard.tile.bigPeaksSub", { assessed: n(d.meals.assessed, 0), count: d.meals.n, n: n(d.meals.n, 0), rise: gdiff(s.bigRise), unit })),
    tot.estimatedExerciseMin ? tile("exercise", t("dashboard.tile.exercise"), n(tot.exerciseMin, 0), t("common.unit.minutes"),
      t("dashboard.tile.exerciseEstimated", { minutes: n(tot.estimatedExerciseMin, 0) })) : null,
  );

  // "Compare with previous period": analysis view for wide screens only (plan: tablet/desktop = analysis).
  const wideQuery = matchMedia("(min-width: 900px)");
  let compareOn = wideQuery.matches && localStorage.getItem(COMPARE_KEY) === "1";
  let tiles = buildTiles(compareOn);
  const compareBtn = h("button", { class: "btn secondary small compare-toggle", type: "button", "aria-pressed": String(compareOn) }, t("dashboard.compare.toggle"));
  compareBtn.addEventListener("click", () => {
    compareOn = !compareOn;
    localStorage.setItem(COMPARE_KEY, compareOn ? "1" : "0");
    compareBtn.setAttribute("aria-pressed", String(compareOn));
    const next = buildTiles(compareOn);
    tiles.replaceWith(next);
    tiles = next;
  });
  const compareBar = wideQuery.matches
    ? h("div", { class: "toolbar compare-bar" }, compareBtn, info("dashboard.compare", t("dashboard.compare.toggle")),
      h("span", { class: "muted small" }, t("dashboard.compare.period", { from: fmtDate(p.prevStart, false), to: fmtDate(addDaysLocal(p.start, -1), false) })))
    : null;

  const days = d.days;
  const labels = days.map((x) => t("dashboard.chart.dayMonth", { day: Number(x.date.slice(8)), month: Number(x.date.slice(5, 7)) }));
  const tipLabels = days.map((x) => fmtDate(x.date));
  const rangeColor = (v) => (v < s.low ? "var(--r-low)" : v > s.high ? "var(--r-high)" : "var(--r-in)");
  const glu = (v) => (v === null || v === undefined ? "–" : `${gl(v)} ${unit}`);
  const multi = p.days > 1;

  const charts = h("div", { class: "grid grid-2" },
    multi ? h("section", { class: "card" }, heading("perDay", t("dashboard.chart.perDay.title")),
      comboChart({
        labels, tipLabels, aria: t("dashboard.chart.perDay.aria"), glucose: "level",
        bars: [{ label: t("dashboard.chart.perDay.mean", { unit }), color: q.representative && q.standardBands ? rangeColor : "var(--teal)", legendColor: "var(--r-in)", values: days.map((x) => x.sensor.mean), fmt: glu }],
        line: { label: t("dashboard.chart.perDay.tir"), color: "var(--bolus)", values: days.map((x) => (x.sensor.inRange === null ? null : x.sensor.inRange * 100)), max: 100, fmt: (v) => (v === null ? "–" : `${n(v, 0)}%`) },
        band: [s.low, s.high],
      })) : null,
    multi ? h("section", { class: "card" }, heading("carbsInsulin", t("dashboard.chart.carbsInsulin.title")),
      comboChart({
        labels, tipLabels, aria: t("dashboard.chart.carbsInsulin.aria"),
        bars: [{ label: t("dashboard.chart.carbsInsulin.carbs"), color: "var(--carbs)", values: days.map(x => x.carbsKnownCount || x.carbsEstimateCount ? x.carbs : null), fmt: (v) => `${n(v, 0)} ${t("common.unit.carbs")}` }],
        line: { label: t("dashboard.chart.carbsInsulin.insulin"), color: "var(--bolus)", values: days.map((x) => x.insulinTotal), fmt: (v) => `${n(v, 1)} ${t("common.unit.insulin")}` },
      })) : null,
    multi ? h("section", { class: "card" }, heading("basalFasting", t("dashboard.chart.basalFasting.title")),
      comboChart({
        labels, tipLabels, aria: t("dashboard.chart.basalFasting.aria"),
        bars: [{ label: t("dashboard.chart.basalFasting.basal"), color: "var(--basal)", values: days.map((x) => x.basal), fmt: (v) => `${n(v, 1)} ${t("common.unit.insulin")}` }],
        line: { label: t("dashboard.chart.basalFasting.morning", { unit }), color: "var(--teal-dark)", values: days.map((x) => x.fasting), fmt: glu, glucose: "level" },
      })) : null,
  );

  const insights = h("section", { class: "card" }, heading("insights", t("dashboard.insights.title")), h("ul", { class: "insights" }, d.insights.map((x) => h("li", {}, x))));

  const evRow = (e) => dataRow([localTimeKey(e), t(`common.kind.${e.kind}`), e.description, e.start, e.peak,
    e.rise, e.kind === "exercise" ? e.drop : null, e.assessment ? t(`common.assessment.${e.assessment}`) : null],
    h("td", { class: "num" }, `${fmtDate(e.localDate)} ${fmtMinute(e.localMinute)}`),
    h("td", {}, kindPill(e.kind)),
    h("td", {}, e.description, e.suggested && e.logEntryId === null ? h("div", { class: "muted small" }, t("dashboard.events.suggestion", { name: e.suggested.name })) : null),
    h("td", { class: "n" }, gl(e.start)),
    h("td", { class: "n" }, gl(e.peak)),
    h("td", { class: "n" }, e.rise === null ? "–" : gdelta(e.rise)),
    h("td", { class: "n" }, e.kind === "exercise" ? gdiff(e.drop) : ""),
    h("td", {}, assessmentPill(e.assessment), e.exclusion ? h("div", { class: "muted small" }, t("dashboard.events.excluded", { reason: e.exclusionText ?? "" })) : null));
  const COLS = [["time"], ["kind"], ["what"], ["start", true], ["peak", true], ["rise", true], ["drop", true], ["assessment"]];
  const evHead = () => h("thead", {}, h("tr", {}, COLS.map(([k, num]) => {
    const label = num ? t(`dashboard.events.col.${k}Unit`, { unit }) : t(`dashboard.events.col.${k}`);
    return h("th", { class: num ? "n" : "" }, label, ["start", "peak", "rise", "drop", "assessment"].includes(k) ? [" ", info(`dashboard.col${k[0].toUpperCase()}${k.slice(1)}`, t(`dashboard.events.col.${k}`))] : null);
  })));

  const top = h("section", { class: "card" }, heading("topRises", t("dashboard.topRises.title")),
    d.topRises.length ? h("div", { class: "table-wrap" }, sortableTable({ class: "data" }, evHead(), h("tbody", {}, d.topRises.map(evRow)))) : h("p", { class: "muted" }, t("dashboard.topRises.none")));

  // What is current and what is missing comes first (review GP-023).
  const staleH = d.dataUntilUtc ? (Date.now() - d.dataUntilUtc) / 3_600_000 : null;
  const status = h("section", { class: "card status-strip", "aria-label": t("dashboard.status.aria") },
    h("div", {}, h("b", {}, t("dashboard.status.sensor")), " ",
      d.dataUntilUtc ? t("dashboard.status.last", { stamp: fmtStamp(d.dataUntilUtc), ago: ago(d.dataUntilUtc) }) : t("dashboard.status.noSensor")),
    h("div", {}, h("b", {}, t("dashboard.status.period")), " ",
      d.source === "sensor" ? `${t("dashboard.status.measured", { pct: share(d.coverage) })}${q.open ? t("dashboard.status.open") : ""}`
        : d.source === "logboek" ? t("dashboard.status.fingerOnly") : t("dashboard.status.noGlucose"),
      " ", info("dashboard.status", t("dashboard.status.aria"))));
  const staleNote = staleH !== null && staleH > 3 ? notice([t("dashboard.status.stale", { ago: ago(d.dataUntilUtc) }), " ",
    lastDate && lastDate < p.anchor ? h("a", { href: `#/dashboard?period=${p.kind}&date=${lastDate}` }, t("dashboard.toolbar.lastDay")) : null], "warn") : null;
  const wide = wideQuery.matches;
  const more = !multi ? "" : h("details", { class: "more", open: wide }, h("summary", {}, t("dashboard.charts")), charts);
  const extras = wide ? null : h("details", { class: "more" }, h("summary", {}, t("common.extraFigures")),
    h("div", { class: "tiles" }, [...tiles.children].slice(4)));
  root.replaceChildren(head, status, staleNote ?? "", sensor ? gmiCard(d.picture.gmi, { full: true, reload: () => dashboardView(root, params, previous) }) : "", sensor ? glucosePicture(d) : "", sensor ? mealCurvesCard(d) ?? "" : "", compareBar ?? "", tiles, extras ?? "",
    wide ? screenIntro("dashboard") ?? "" : "",
    h("div", { class: "grid grid-2" }, insights, top), wide ? "" : screenIntro("dashboard") ?? "", h("div", { style: "height:16px" }), more,
    h("p", {}, h("a", { class: "btn secondary small", href: `#/momenten?from=${p.start}&to=${p.end}` }, t("dashboard.events.allKinds"))),
    h("p", { class: "muted small" }, t("dashboard.footer")));
}

/** Change in percentage points, signed: "+3,2 pp". */
function signedPoints(x) {
  const v = Math.round(x * 1000) / 10;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${n(Math.abs(v), 1)}`;
}

function localDate(dt) {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

function addDaysLocal(date, k) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}
