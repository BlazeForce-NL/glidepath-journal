import { insightDays, customRange } from "../hub.js";
import {lang} from "../food-purpose.js"
import { copyViewState } from "../live.js";
import { bolusText, nextDaySummary, phaseFood } from "../workout-labels.js";
import { timelineCard } from "./suunto-timeline.js";
import { compactRows, searchable, sortableTable, dataRow, localTimeKey } from "../sorting.js";
// Sport & glucose: what a training session does to sensor glucose, per session and as patterns over time.
// Descriptive only: every statement carries n, a spread and a confidence label; no advice (hard rule).
// Data: GET /api/v1/sport-glucose (src/analytics/sport-glucose.ts).
import {
  h, get, t, n, pct, gl, glu, gdelta, gdiff, unitLabel, fmtDate, fmtMinute, fmtStamp, pageHead, field, addDays, gClass, chosenDate,
  rememberDate,
} from "../lib.js";
import { glucoseDelta, glucoseValue } from "../i18n.js";
import { info, screenIntro } from "../help.js";

const W = 640;
const INT_COLOR = { low: "var(--teal)", moderate: "var(--carbs)", high: "var(--hr)" };
const CONF_CLASS = { insufficient: "c-none", indication: "c-ind", pattern: "c-pat" };
const STORE = "glidepath.sg.pro";

const h2 = (key) => h("h2", {}, t(`sportglucose.chart.${key}`), " ", info(`sportglucose.${key}`));
const th = (key, cls = "") => h("th", { class: cls }, t(`sportglucose.col.${key}`), " ", info(`sportglucose.${key}`));
const confPill = (c) => h("span", { class: `pill conf ${CONF_CLASS[c]}` }, t(`sportglucose.conf.${c}`));
/** Fall rate in the chosen unit per hour ("2,4 mmol/L/u"). */
const fallText = (v) => (v === null || v === undefined ? "–" : t("sportglucose.perHour", { v: gdiff(v), unit: unitLabel() }));
const minutes = (v) => (v === null || v === undefined ? "–" : t("sportglucose.min", { n: n(v, 0) }));

function tile(key, value, unit, sub) {
  return h("div", { class: "tile" },
    h("div", { class: "label" }, t(`sportglucose.tile.${key}`), " ", info(`sportglucose.${key}`)),
    h("div", { class: "value" }, value, unit ? h("small", {}, unit) : null),
    sub ? h("div", { class: "sub" }, sub) : null);
}

function median(xs) {
  const s = xs.filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = (s.length - 1) / 2;
  return (s[Math.floor(m)] + s[Math.ceil(m)]) / 2;
}

/**
 * Curve chart: every session of the chosen group as a thin line (change from its start value), the
 * median as a thick line and the middle half as a band. x = minutes from the start.
 */
function curveChart(data, set, sessions, align = "start") {
  const pickC = (x) => (align === "end" ? x.curveEnd : x.curve);
  const zeroLabel = t(`sportglucose.chart.${align === "end" ? "end" : "start"}`);
  const H = 280, L = 44, R = 12, T = 14, B = 30;
  const offs = data.offsets;
  const x0 = offs[0], x1 = offs[offs.length - 1];
  const x = (m) => L + ((m - x0) / (x1 - x0)) * (W - L - R);
  const vals = sessions.flatMap(pickC).concat(set.p25, set.p75).filter((v) => v !== null && v !== undefined).map(glucoseDelta);
  const step = glucoseDelta(1) > 5 ? 36 : 2;
  const lo = Math.min(-step, Math.floor(Math.min(0, ...vals) / step) * step);
  const hi = Math.max(step, Math.ceil(Math.max(0, ...vals) / step) * step);
  const y = (v) => T + (H - T - B) * (1 - (glucoseDelta(v) - lo) / (hi - lo));
  const yRaw = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": t("sportglucose.chart.curveAria", { n: set.n, label: set.label }) });
  const add = (tag, attrs, text) => { const el = h(`svg:${tag}`, attrs, text ?? null); svg.append(el); return el; };

  for (let v = lo; v <= hi + 1e-9; v += step) {
    add("line", { class: v === 0 ? "zero-line" : "grid-line", x1: L, x2: W - R, y1: yRaw(v), y2: yRaw(v) });
    add("text", { x: L - 6, y: yRaw(v) + 4, "text-anchor": "end" }, `${v > 0 ? "+" : v < 0 ? "−" : ""}${n(Math.abs(v), 0)}`);
  }
  for (let m = x0; m <= x1; m += 60) {
    add("line", { class: "grid-line", x1: x(m), x2: x(m), y1: T, y2: H - B });
    add("text", { x: x(m), y: H - 10, "text-anchor": "middle" }, m === 0 ? zeroLabel : `${m > 0 ? "+" : "−"}${Math.abs(m) / 60}${t("sportglucose.chart.hourShort")}`);
  }
  add("text", { x: 4, y: 10 }, `Δ ${unitLabel()}`);
  add("line", { class: "start-line", x1: x(0), x2: x(0), y1: T, y2: H - B });

  // Band (middle half) where at least 3 sessions have a value.
  const band = [];
  offs.forEach((m, i) => { if (set.p25[i] !== null && set.p75[i] !== null) band.push([m, set.p25[i], set.p75[i]]); });
  if (band.length > 1) {
    const d = band.map(([m, , p75], i) => `${i ? "L" : "M"}${x(m).toFixed(1)},${y(p75).toFixed(1)}`).join("")
      + band.slice().reverse().map(([m, p25]) => `L${x(m).toFixed(1)},${y(p25).toFixed(1)}`).join("") + "Z";
    add("path", { class: "iqr-band", d });
  }
  const path = (curve) => {
    let d = "", prev = false;
    curve.forEach((v, i) => {
      if (v === null || v === undefined) { prev = false; return; }
      d += `${prev ? "L" : "M"}${x(offs[i]).toFixed(1)},${y(v).toFixed(1)}`;
      prev = true;
    });
    return d;
  };
  for (const s of sessions) {
    const p = add("path", { class: "session-line", d: path(pickC(s)), stroke: INT_COLOR[s.intensity] ?? "var(--muted)" });
    p.append(h("svg:title", {}, `${fmtDate(s.localDate)} ${fmtMinute(s.localMinute)} · ${s.label}`));
  }
  // The newest session of this group stands out, so you can see where it sits in your history.
  const newest = sessions[0];
  if (newest) {
    const p = add("path", { class: "session-latest", d: path(pickC(newest)) });
    p.append(h("svg:title", {}, `${t("sportglucose.legend.latest")}: ${fmtDate(newest.localDate)} · ${newest.label}`));
  }
  add("path", { class: "median-line", d: path(set.median) });

  const cursor = add("line", { class: "cursor", y1: T, y2: H - B, visibility: "hidden" });
  const readout = h("div", { class: "readout", "aria-live": "polite" }, t("sportglucose.chart.readoutHint"));
  const move = (clientX) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    const m = x0 + ((px - L) / (W - L - R)) * (x1 - x0);
    const i = Math.max(0, Math.min(offs.length - 1, Math.round((m - x0) / 15)));
    cursor.setAttribute("x1", x(offs[i]));
    cursor.setAttribute("x2", x(offs[i]));
    cursor.setAttribute("visibility", "visible");
    const off = offs[i];
    readout.textContent = t("sportglucose.chart.readout", {
      at: off === 0 ? zeroLabel : t("sportglucose.chart.offset", { m: `${off > 0 ? "+" : "−"}${Math.abs(off)}` }),
      median: set.median[i] === null ? "–" : `${gdelta(set.median[i])} ${unitLabel()}`,
      range: set.p25[i] === null ? "–" : `${gdelta(set.p25[i])} … ${gdelta(set.p75[i])}`,
      n: set.count[i],
    });
  };
  svg.addEventListener("pointermove", (e) => move(e.clientX));
  svg.addEventListener("pointerdown", (e) => move(e.clientX));
  return h("figure", { class: "chart-wrap sg-chart" }, h("div", { class: "chart" }, svg), readout,
    h("figcaption", { class: "legend" },
      h("span", {}, h("i", { class: "sw sw-median" }), t("sportglucose.legend.median")),
      h("span", {}, h("i", { class: "sw sw-band" }), t("sportglucose.legend.band")),
      h("span", {}, h("i", { class: "sw sw-latest" }), t("sportglucose.legend.latest")),
      ...["low", "moderate", "high"].map((k) => h("span", {}, h("i", { class: `sw sw-${k}` }), t(`sportglucose.intensity.${k}`)))));
}

/** Starting value (x) against the change to the lowest point (y), one dot per session; tap opens the session. */
function scatterChart(data, sessions) {
  const H = 260, L = 44, R = 12, T = 14, B = 34;
  const pts = sessions.filter((s) => s.glucose.start !== null && s.glucose.drop !== null);
  const xs = pts.map((s) => glucoseValue(s.glucose.start));
  const ys = pts.map((s) => glucoseDelta(s.glucose.drop));
  const xStep = glucoseValue(1) > 5 ? 36 : 2;
  const yStep = glucoseDelta(1) > 5 ? 36 : 2;
  const xLo = Math.floor(Math.min(glucoseValue(4), ...xs) / xStep) * xStep;
  const xHi = Math.ceil(Math.max(glucoseValue(12), ...xs) / xStep) * xStep;
  const yLo = Math.min(-yStep, Math.floor(Math.min(...ys, 0) / yStep) * yStep);
  const yHi = Math.max(yStep, Math.ceil(Math.max(...ys, 0) / yStep) * yStep);
  const x = (v) => L + ((v - xLo) / (xHi - xLo)) * (W - L - R);
  const y = (v) => T + (H - T - B) * (1 - (v - yLo) / (yHi - yLo));
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "group", "aria-label": t("sportglucose.chart.scatterAria", { n: pts.length }) });
  const add = (tag, attrs, text) => { const el = h(`svg:${tag}`, attrs, text ?? null); svg.append(el); return el; };
  add("rect", { class: "target-band", x: x(glucoseValue(data.low)), width: Math.max(0, x(glucoseValue(data.high)) - x(glucoseValue(data.low))), y: T, height: H - T - B });
  for (let v = yLo; v <= yHi + 1e-9; v += yStep) {
    add("line", { class: v === 0 ? "zero-line" : "grid-line", x1: L, x2: W - R, y1: y(v), y2: y(v) });
    add("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, `${v > 0 ? "+" : v < 0 ? "−" : ""}${n(Math.abs(v), 0)}`);
  }
  for (let v = xLo; v <= xHi + 1e-9; v += xStep) add("text", { x: x(v), y: H - 16, "text-anchor": "middle" }, n(v, 0));
  add("text", { x: W - R, y: H - 2, "text-anchor": "end" }, t("sportglucose.chart.scatterX", { unit: unitLabel() }));
  add("text", { x: 4, y: 10 }, t("sportglucose.chart.scatterY"));
  pts.forEach((s, i) => {
    const a = h("svg:a", { href: `#/trainingen?id=${s.id}` },
      h("svg:circle", { class: "dot", cx: x(xs[i]), cy: y(ys[i]), r: 6, fill: INT_COLOR[s.intensity] ?? "var(--muted)" },
        h("svg:title", {}, `${fmtDate(s.localDate)} · ${s.label} · ${glu(s.glucose.start)} → ${gdelta(s.glucose.drop)}`)));
    svg.append(a);
  });
  return h("figure", { class: "chart-wrap" }, h("div", { class: "chart" }, svg),
    h("figcaption", { class: "legend" }, ...["low", "moderate", "high"].map((k) => h("span", {}, h("i", { class: `sw sw-${k}` }), t(`sportglucose.intensity.${k}`))),
      h("span", {}, h("i", { class: "sw sw-target" }), t("sportglucose.legend.target"))));
}

/** Small single-session curve (change from the start), for the "latest session" card. */
function sparkline(data, curve) {
  const W2 = 320, H = 90, L = 4, R = 4, T = 8, B = 8;
  const offs = data.offsets;
  const vals = curve.filter((v) => v !== null);
  const lo = Math.min(-1, ...vals), hi = Math.max(1, ...vals);
  const x = (m) => L + ((m - offs[0]) / (offs[offs.length - 1] - offs[0])) * (W2 - L - R);
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  let d = "", prev = false;
  curve.forEach((v, i) => { if (v === null) { prev = false; return; } d += `${prev ? "L" : "M"}${x(offs[i]).toFixed(1)},${y(v).toFixed(1)}`; prev = true; });
  return h("div", { class: "chart spark" }, h("svg:svg", { viewBox: `0 0 ${W2} ${H}`, "aria-hidden": "true" },
    h("svg:line", { class: "zero-line", x1: L, x2: W2 - R, y1: y(0), y2: y(0) }),
    h("svg:line", { class: "start-line", x1: x(0), x2: x(0), y1: T, y2: H - B }),
    h("svg:path", { class: "median-line", d })));
}

/** The newest session with glucose, next to what is usual for that sport. */
function latestCard(data, usable) {
  const s = usable[0];
  if (!s) return null;
  const same = usable.filter((x) => x.sportKey === s.sportKey && x !== s).map((x) => x.glucose.drop);
  const usual = same.length >= 2 ? median(same) : null;
  const g = s.glucose;
  return h("section", { class: "card sg-latest" },
    h("div", { class: "card-head" },
      h("h2", {}, t("sportglucose.latest.title"), " ", info("sportglucose.latest")),
      h("a", { class: "btn ghost small", href: `#/trainingen?id=${s.id}` }, t("sportglucose.chartLink"))),
    h("p", { class: "muted small" }, `${fmtDate(s.localDate)} ${fmtMinute(s.localMinute)} · ${s.label} · ${minutes(s.durationMin)}`,
      s.intensity ? [" · ", h("span", { class: `pill int-${s.intensity}` }, t(`sportglucose.intensity.${s.intensity}`))] : null),
    h("div", { class: "sg-latest-body" },
      sparkline(data, s.curve),
      h("dl", { class: "sg-facts" },
        h("dt", {}, t("sportglucose.col.start")), h("dd", {}, glu(g.start)),
        h("dt", {}, t("sportglucose.col.nadir")), h("dd", {}, glu(g.nadir), g.nadirMin !== null ? h("span", { class: "muted small" }, ` ${t("sportglucose.afterStart", { m: g.nadirMin })}`) : null),
        h("dt", {}, t("sportglucose.col.drop")), h("dd", {}, g.drop === null ? "–" : `${gdelta(g.drop)} ${unitLabel()}`),
        h("dt", {}, t("sportglucose.col.fall")), h("dd", {}, fallText(g.fastestFall)),
        h("dt", {}, t("sportglucose.col.night")), h("dd", {}, glu(g.nightLowest)))),
    h("p", { class: "small" }, usual === null
      ? t("sportglucose.latest.noCompare")
      : t("sportglucose.latest.compare", { label: s.label, usual: `${gdelta(usual)} ${unitLabel()}`, n: same.length })));
}

/** Stacked bar of time per heart-rate zone 1-5. */
function zoneBar(z) {
  if (!z) return "–";
  const total = z.reduce((a, b) => a + b, 0);
  return h("span", { class: "zones", title: z.map((s, i) => `Z${i + 1} ${Math.round(s / 60)} min`).join(" · "), role: "img",
    "aria-label": t("sportglucose.zonesAria", { z: z.map((s, i) => `Z${i + 1} ${Math.round((s / total) * 100)}%`).join(", ") }) },
  z.map((s, i) => h("i", { class: `z z${i + 1}`, style: `flex-grow:${s}` })));
}

function intakeSummary({ intake, bolusBefore }) {
  const heading = (key) => {
    const label = t(`sportglucose.intake.${key}`);
    return h("h3", {}, label, info("sportglucose.before", label));
  };
  const item = (key, value) => h("div", {},
    h("dt", {}, t(`sportglucose.intake.${key}`)), h("dd", {}, value));
  return h("div", { class: "sg-intake" },
    h("section", {}, heading("carbs"),
      h("dl", {}, ...["before", "during", "after"].map(key => item(key, phaseFood(intake[key]))))),
    h("section", {}, heading("insulin"),
      h("dl", {}, item("bolus", bolusText(bolusBefore)))));
}

function dayDetails(day) {
  return [day.date, day.range, day.note].filter(Boolean).map(line => h("div", {}, line));
}

function sessionTable(data, settings, onlyGlucose, search) {
  const cols = ["when", "sport", "duration", "intensity", "zones", "start", "nadir", "drop", "fall", "recover", "below", "night", "nextDay", "before", "quality", "chart"];
  const rows = data.sessions.filter((s) => !onlyGlucose || s.inComparison).map((s) => {
    const g = s.glucose;
    const c = s.context;
    const day = nextDaySummary(s.nextDay, data);
    const trend = g.trendBefore === null ? "" : g.trendBefore <= -0.3 ? " ↘" : g.trendBefore >= 0.3 ? " ↗" : " →";
    const row = dataRow([localTimeKey(s), s.label, s.durationMin, { low: 1, moderate: 2, high: 3 }[s.intensity],
      null, g.start, g.nadir, g.drop, g.fastestFall, g.recovered ? g.recoverMin : null, g.lowReadings, g.nightLowest,
      s.nextDay.inRange, c.known ? c.carbsBefore : null, t(`sportglucose.quality.${g.quality}`)],
      h("td", { class: "num" }, h("a", { href: `#/logboek?date=${s.localDate}` }, `${fmtDate(s.localDate)} ${fmtMinute(s.localMinute)}`)),
      h("td", {}, s.label),
      h("td", { class: "n" }, minutes(s.durationMin)),
      h("td", {}, s.intensity ? h("span", { class: `pill int-${s.intensity}` }, t(`sportglucose.intensity.${s.intensity}`)) : "–",
        s.pte !== null ? h("div", { class: "muted small" }, `TE ${n(s.pte, 1)}`) : null),
      h("td", {}, zoneBar(s.zones)),
      h("td", { class: `n ${gClass(g.start, settings)}` }, gl(g.start), trend),
      h("td", { class: `n ${gClass(g.nadir, settings)}` }, gl(g.nadir), g.nadirMin !== null ? h("div", { class: "muted small" }, t("sportglucose.afterStart", { m: g.nadirMin })) : null),
      h("td", { class: "n", "data-delta": g.drop === null ? "–" : gdelta(g.drop) + " " + unitLabel() }, g.drop === null ? "–" : gdelta(g.drop)),
      h("td", { class: "n" }, fallText(g.fastestFall)),
      h("td", { class: "n" }, g.recovered === null ? "–" : g.recovered ? minutes(g.recoverMin) : t("sportglucose.notBack")),
      h("td", { class: `n ${g.lowReadings ? "lo" : ""}` }, String(g.lowReadings)),
      h("td", { class: `n ${gClass(g.nightLowest, settings)}` }, gl(g.nightLowest)),
      h("td", { class: "n" }, day.value, h("div", { class: "muted small" }, dayDetails(day))),
      h("td", {},
        h("div", {}, t("sportglucose.intake.carbsTotal", { value: phaseFood(c.intake.before) })),
        h("div", {}, t("sportglucose.intake.bolusTotal", { value: bolusText(c.bolusBefore) }))),
      h("td", {}, h("span", { class: `pill q-${g.quality}` }, lang("Hele tijdvak · ","Overall · "),t(`sportglucose.quality.${g.quality}`)),
        h("div",{class:"small"},lang("Tijdens · ","During · "),String(g.duringN)," · ",Math.round(g.duringCoverage*100)+"%",g.duringQuality==="sufficient"?"":lang(" · onvoldoende"," · insufficient")),
        s.classificationReview?h("a",{href:"#/coach?workout="+s.id},lang("Controleer sport","Review sport")):null),
      h("td", {}, h("a", { href: `#/trainingen?id=${s.id}`, "aria-label": t("sportglucose.chartLinkAria", { label: s.label, when: fmtDate(s.localDate) }) }, t("sportglucose.chartLink"))));
    row.dataset.record = s.id;
    return row;
  });
  const wrap = h("div", { class: "table-wrap" }, sortableTable({ class: "data m-sg" },
    h("thead", {}, h("tr", {}, cols.map((c, i) => (c === "chart" ? h("th", {}, h("span", { class: "visually-hidden" }, t("sportglucose.col.chart"))) : th(c, [2, 5, 6, 7, 8, 9, 10, 11, 12].includes(i) ? "n" : ""))))),
    h("tbody", {}, rows), null, [4, 15]));
  return compactRows(searchable(wrap, 1, search), [1, 2, 5, 6, 7, 14], 15, "sessions");
}

function catalogList(data) {
  return h("ul", { class: "catalog" }, data.catalog.map((c) => h("li", {},
    h("div", { class: "cat-head" }, h("span", {}, c.text), h("span", { class: `pill st-${c.status}` }, t(`sportglucose.status.${c.status}`))),
    h("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(c.need), "aria-valuenow": String(Math.min(c.have, c.need)), "aria-label": c.text },
      h("i", { style: `width:${Math.min(100, Math.round((c.have / Math.max(1, c.need)) * 100))}%` })),
    h("div", { class: "muted small" }, t("sportglucose.catProgress", { have: c.have, need: c.need })))));
}

/**
 * Compact card for other screens (Sport & herstel, Dashboard): the strongest statements of the period and a
 * link. Loads by itself so the host screen is not slowed down; stays empty when there is nothing to show.
 */
export function sportGlucoseTeaser(from, to) {
  const box = h("div", { class: "sg-teaser-host" });
  get(`/api/v1/sport-glucose?from=${from}&to=${to}`).then((d) => {
    if (!box.isConnected && !box.parentNode) return;
    const usable = d.sessions.filter((x) => x.inComparison);
    if (!d.sessions.length) return;
    const RANK = { pattern: 1, indication: 2, insufficient: 3 };
    const top = [...d.patterns].filter((p) => p.confidence !== "insufficient").sort((a, b) => RANK[a.confidence] - RANK[b.confidence]).slice(0, 3);
    const link = `#/sport-glucose?${new URLSearchParams({ from, to })}`;
    box.replaceChildren(h("section", { class: "card sg-teaser" },
      h("div", { class: "card-head" }, h("h2", {}, t("sportglucose.teaser.title"), " ", info("sportglucose.teaser")), h("a", { class: "btn ghost small", href: link }, t("sportglucose.teaser.open"))),
      h("p", { class: "muted small" }, t("sportglucose.teaser.sub", { sessions: d.sessions.length, withGlucose: usable.length })),
      top.length
        ? h("ul", { class: "insights sg-insights" }, top.map((p) => h("li", {}, confPill(p.confidence), " ", p.text)))
        : h("p", { class: "muted" }, t("sportglucose.teaser.tooFew"))));
  }).catch(() => box.replaceChildren());
  return box;
}

/** Card for one workout's session on the training detail screen (#/trainingen). */
export function sessionCard(data, workoutId) {
  const s = data.sessions.find((x) => x.workoutIds.includes(workoutId));
  const more = h("p", {}, h("a", { href: "#/sport-glucose" }, t("sportglucose.detail.more")));
  if (!s || s.glucose.quality === "insufficient") return h("section", { class: "card" }, h("h2", {}, t("sportglucose.detail.title")), h("p", { class: "muted" }, t("sportglucose.detail.none")), more);
  const g = s.glucose;
  const day = nextDaySummary(s.nextDay, data);
  const trend = g.trendBefore === null ? null : t(`sportglucose.detail.trend.${g.trendBefore <= -0.3 ? "down" : g.trendBefore >= 0.3 ? "up" : "flat"}`);
  const sm = (key, value, sub, label = t(`sportglucose.col.${key}`)) => h("div", { class: "tile" },
    h("div", { class: "label" }, label, " ", info(`sportglucose.${key}`)), h("div", { class: "value" }, value), sub ? h("div", { class: "sub" }, sub) : null);
  return h("section", { class: "card" },
    h("h2", {}, t("sportglucose.detail.title")),
    s.workoutIds.length > 1 ? h("p", { class: "muted small" }, t("sportglucose.detail.partOf", { label: s.label })) : null,
    h("div", { class: "tiles" },
      sm("start", glu(g.start), trend),
      sm("nadir", glu(g.nadir), g.nadirMin !== null ? t("sportglucose.afterStart", { m: g.nadirMin }) : null),
      sm("drop", g.drop === null ? "–" : `${gdelta(g.drop)} ${unitLabel()}`, h("span", { class: `pill q-${g.quality}` }, t(`sportglucose.quality.${g.quality}`))),
      sm("recover", g.recovered === null ? "–" : g.recovered ? minutes(g.recoverMin) : t("sportglucose.notBack")),
      sm("below", String(g.lowReadings), glu(data.low)),
      sm("night", glu(g.nightLowest), t("sportglucose.clockNight")),
      sm("nextDay", day.value, dayDetails(day), t("sportglucose.nextDayLabel")),
      sm("intensity", s.intensity ? t(`sportglucose.intensity.${s.intensity}`) : "–", h("span", {}, s.pte !== null ? `TE ${n(s.pte, 1)} ` : "", zoneBar(s.zones)))),
    intakeSummary(s.context),
    h("p", { class: "muted small" }, t("sportglucose.observed", { pct: n(g.coverage * 100, 0), gap: g.maxGapMin })),
    h("p", { class: "muted small" }, t("sportglucose.noAdvice")),
    more);
}

export async function sportGlucoseView(root, params, previous = null) {
  let to = params.get("to");
  let from = params.get("from");
  if (!to) to = addDays(chosenDate(), 1);
  rememberDate(addDays(to, -1));
  if (!from) from = addDays(to, -insightDays());
  const [d, s] = await Promise.all([get(`/api/v1/sport-glucose?from=${from}&to=${to}`), get("/api/v1/settings")]);

  const f = h("input", { type: "date", value: from });
  const u = h("input", { type: "date", value: addDays(to, -1) });
  const apply = () => f.value && u.value && (location.hash = `#/sport-glucose?${new URLSearchParams({ from: f.value, to: addDays(u.value, 1) })}`);
  f.addEventListener("change", apply);
  u.addEventListener("change", apply);
  const head = pageHead(t("sportglucose.kicker"), t("sportglucose.title"), t("sportglucose.intro"), customRange("sport-glucose", field(t("sportglucose.range.from"), f), field(t("sportglucose.range.to"), u)));

  head.classList.add("sport-range");
  const q = d.dataQuality;
  const usable = d.sessions.filter((x) => x.inComparison);
  const overall = d.patterns.find((p) => p.id === "overall");
  const lowSessions = usable.filter((x) => x.glucose.lowReadings > 0).length;
  const tiles = h("div", { class: "tiles" },
    tile("sessions", String(q.sessions), null, t("sportglucose.tile.sessionsSub", { workouts: q.workouts })),
    tile("withGlucose", String(q.withGlucose), null, t("sportglucose.tile.withGlucoseSub", { complete: q.complete, since: q.firstGlucoseDate ? fmtStamp(Date.parse(`${q.firstGlucoseDate}T12:00:00Z`), "dateLong") : "–" })),
    tile("medianDrop", overall?.groups[0]?.median === null || !overall ? "–" : gdelta(overall.groups[0].median), unitLabel(), overall ? t("sportglucose.tile.medianDropSub", { n: overall.groups[0].n }) : null),
    tile("nadirTime", minutes(median(usable.map((x) => x.glucose.nadirMin))), null, t("sportglucose.tile.nadirTimeSub")),
    tile("belowLow", String(lowSessions), null, t("sportglucose.tile.belowLowSub", { n: usable.length, low: glu(d.low) })),
    tile("recover", minutes(median(usable.filter((x) => x.glucose.recovered).map((x) => x.glucose.recoverMin))), null,
      t("sportglucose.tile.recoverSub", { a: usable.filter((x) => x.glucose.recovered).length, b: usable.filter((x) => x.glucose.recovered !== null).length, v: `${gdiff(1)} ${unitLabel()}` })),
  );

  // Insights with confidence label; the method per insight is shown in "for professionals" mode.
  let pro = localStorage.getItem(STORE) === "1";
  const list = h("ul", { class: "insights sg-insights" });
  const RANK = { pattern: 1, indication: 2, insufficient: 3 };
  const item = (p) => h("li", { class: `conf-${p.confidence}` },
    h("div", {}, confPill(p.confidence), " ", p.text),
    p.needed > 0 && p.confidence !== "insufficient" ? h("div", { class: "muted small" }, t("sportglucose.needMore", { n: p.needed })) : null,
    pro && p.groups.length ? h("div", { class: "muted small" }, p.groups.filter(g => g.n >= 3 && g.p25 != null && g.p75 != null).map(g => {
      const fmt = x => p.metric === "nextDayTir" ? pct(x) : p.metric === "drop" ? gdelta(x) : gl(x);
      return h("div", {}, g.label, " · n=", g.n, " · ", t("sport.iqrRange", { a: fmt(g.p25), b: fmt(g.p75) }));
    })) : null,
    pro || ["carbsBefore", "bolusBefore"].includes(p.id) ? h("div", { class: "muted small method" }, p.detail) : null);
  // Strongest statements first; what cannot be said yet is folded away (still one tap away).
  const renderInsights = () => {
    const sorted = [...d.patterns].sort((a, b) => RANK[a.confidence] - RANK[b.confidence]);
    const shown = sorted.filter((p) => p.confidence !== "insufficient");
    const later = sorted.filter((p) => p.confidence === "insufficient");
    list.replaceChildren(...shown.map(item),
      later.length ? h("li", { class: "later" }, h("details", {}, h("summary", {}, t("sportglucose.notYet", { n: later.length })), h("ul", { class: "insights sg-insights" }, later.map(item)))) : "");
  };
  renderInsights();
  const proBtn = h("button", { class: "btn ghost small", type: "button", "aria-pressed": String(pro) }, t("sportglucose.proToggle"));
  proBtn.addEventListener("click", () => {
    pro = !pro;
    try { localStorage.setItem(STORE, pro ? "1" : "0"); } catch { /* optional */ }
    proBtn.setAttribute("aria-pressed", String(pro));
    renderInsights();
  });
  const insights = h("section", { class: "card" },
    h("div", { class: "card-head" }, h2("insights"), proBtn),
    list,
    h("p", { class: "muted small" }, t("sportglucose.noAdvice")));

  // Curve chart with group and alignment choice (from the start or from the end of the session).
  let align = previous?.querySelector("[data-align][aria-pressed=true]")?.dataset.align ?? "start";
  let current = null;
  const groupsFor = (c) => [c.all, ...c.bySport, ...c.byIntensity].filter(Boolean);
  const groups = groupsFor(d.curves);
  const curveHost = h("div");
  const seg = h("div", { class: "seg", role: "group", "aria-label": t("sportglucose.chart.groupChoice") });
  const alignSeg = h("div", { class: "seg", role: "group", "aria-label": t("sportglucose.chart.alignChoice") });
  const pick = (key) => {
    current = key;
    for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.key === key));
    for (const b of alignSeg.children) b.setAttribute("aria-pressed", String(b.dataset.align === align));
    const set = groupsFor(align === "end" ? d.curvesEnd : d.curves).find((g) => g.key === key);
    if (!set) return;
    const members = key === "all" ? usable
      : ["low", "moderate", "high"].includes(key) ? usable.filter((x) => x.intensity === key) : usable.filter((x) => x.sportKey === key);
    curveHost.replaceChildren(curveChart(d, set, members, align), h("p", { class: "muted small" }, t(align === "end" ? "sportglucose.chart.curveNoteEnd" : "sportglucose.chart.curveNote", { n: set.n })));
  };
  for (const set of groups) {
    const b = h("button", { type: "button", "data-key": set.key, "aria-pressed": "false" }, `${set.label} (${set.n})`);
    b.addEventListener("click", () => pick(set.key));
    seg.append(b);
  }
  for (const a of ["start", "end"]) {
    const b = h("button", { type: "button", "data-align": a, "aria-pressed": "false" }, t(`sportglucose.chart.align.${a}`));
    b.addEventListener("click", () => { align = a; pick(current); });
    alignSeg.append(b);
  }
  const curveCard = h("section", { class: "card" }, h2("curve"),
    groups.length ? [h("div", { class: "seg-row" }, seg, alignSeg), curveHost] : h("p", { class: "muted" }, t("sportglucose.noSessions")));
  const selected = previous?.querySelector(".seg [data-key][aria-pressed=true]")?.dataset.key;
  if (groups.length) pick(groups.find(group => group.key === selected)?.key ?? groups[0].key);

  const scatterCard = h("section", { class: "card" }, h2("scatter"),
    usable.length ? [scatterChart(d, usable), h("p", { class: "muted small" }, t("sportglucose.chart.scatterNote"))] : h("p", { class: "muted" }, t("sportglucose.noSessions")));

  const catalogCard = h("section", { class: "card" }, h2("catalog"), h("p", { class: "muted small" }, t("sportglucose.catalogIntro")), catalogList(d));
  let onlyGlucose = !!previous?.querySelector(".session-filter[aria-pressed=true]");
  const sessionSearch = {};
  const tableHost = h("div");
  const filterBtn = h("button", { class: "btn ghost small session-filter", type: "button", "aria-pressed": "true" });
  const renderTable = () => {
    filterBtn.setAttribute("aria-pressed", String(onlyGlucose));
    filterBtn.textContent = onlyGlucose ? t("sportglucose.filter.showAll", { n: d.sessions.length }) : t("sportglucose.filter.onlyGlucose", { n: usable.length });
    const content = d.sessions.length ? sessionTable(d, s, onlyGlucose, sessionSearch) : h("p", { class:"muted" }, t("sportglucose.noSessions"));
    if (tableHost.firstChild) copyViewState(tableHost, content);
    tableHost.replaceChildren(content);
  };
  filterBtn.addEventListener("click", () => { onlyGlucose = !onlyGlucose; renderTable(); });
  renderTable();
  const sessionsCard = h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, t("sportglucose.sessionsTitle", { n: d.sessions.length }), " ", info("sportglucose.sessionsTable")),
      d.sessions.length > usable.length ? filterBtn : null),
    tableHost,
    h("p", { class: "muted small" }, t("sportglucose.sessionsNote", { unit: unitLabel() })));
  const about = h("section", { class: "card" }, h2("about"), h("p", { class: "muted small" }, t("sportglucose.about")));

  const timeline = timelineCard(d, s, previous, {scope:"training", id:Number(params.get("session"))});
  root.replaceChildren(head, timeline ?? "", tiles, sessionsCard, screenIntro("sportglucose") ?? "",
    h("p", { class: "muted small" }, t("sportglucose.selection", { used: usable.length, excluded: q.sessions - q.complete, repeated: q.complete - usable.length })) , latestCard(d, usable) ?? "",
    h("div", { class: "stack" },
      h("div", { class: "grid grid-2" }, insights, curveCard),
      h("div", { class: "grid grid-2" }, scatterCard, catalogCard),
      about));
}
