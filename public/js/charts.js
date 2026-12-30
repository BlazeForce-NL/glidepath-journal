// Hand-drawn SVG charts (no library; CSP allows only own scripts). Responsive via viewBox.
import { h, n, t, gl, glu, gdelta, unitLabel } from "./lib.js";
import { threeHourMeans } from "./curve-math.js";
import { glucoseValue, glucoseDelta, glucoseDecimals } from "./i18n.js";

const W = 640;

/**
 * Glucose in charts (plan 2026-12-18): values from the API are mmol/L; series marked `glucose: "level"`
 * or `"delta"` are drawn and labelled in the chosen unit. Formatters and colour functions given by the
 * caller still receive the original mmol/L value, so existing callers keep working.
 */
const conv = (kind) => (kind === "level" ? glucoseValue : kind === "delta" ? glucoseDelta : (v) => v);
/** Axis tick for a value already in the display unit: whole numbers without decimals. */
const tick = (v) => n(v, v % 1 ? 1 : 0);
/** Axis tick for a glucose level given in mmol/L, shown in the chosen unit. */
const gTick = (mmol) => (glucoseDecimals() ? tick(mmol) : gl(mmol));
const defaultFmt = (kind) => (kind === "level" ? glu : kind === "delta" ? (v) => (v === null || v === undefined ? "–" : `${gdelta(v)} ${unitLabel()}`) : (v) => n(v));

let tipEl = null;
function tip(e, html) {
  if (!tipEl) {
    tipEl = h("div", { class: "tip", role: "tooltip" });
    document.body.append(tipEl);
  }
  if (html === null) {
    tipEl.style.display = "none";
    return;
  }
  tipEl.replaceChildren(...html);
  tipEl.style.display = "block";
  const x = Math.min(window.innerWidth - tipEl.offsetWidth - 8, e.clientX + 12);
  const y = Math.max(8, e.clientY - tipEl.offsetHeight - 10);
  tipEl.style.left = `${x}px`;
  tipEl.style.top = `${y}px`;
}

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function ticks(max, count = 4) {
  const step = max / count;
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

/**
 * Ambulatory glucose profile per half hour: 10-90 and 25-75 percentile bands,
 * median line, target range band.
 */
/** `width` draws at that many pixels, so text keeps its size on a phone; `line` is "p50" (median) or "mean".
 * `blocks` adds a row with the mean per three hours above the plot and colours the spread above the upper limit. */
let clipId = 0;
export function profileChart(profile, s, { width: W = 640, line = "p50", blocks = false } = {}) {
  const T = blocks ? 46 : 10, H = 250 + T, L = 34, R = 10, B = 26;
  const iw = W - L - R, ih = H - T - B;
  const vals = profile.flatMap((b) => [b.p90, b.p10]).filter((v) => v !== null);
  const yMax = Math.max(14, Math.ceil(Math.max(...vals, s.veryHigh) + 1));
  const x = (i) => L + (i / 47) * iw;
  const y = (v) => T + ih - (v / yMax) * ih;
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": t("dashboard.chart.profile.aria", { unit: unitLabel() }) });
  svg.append(h("svg:rect", { class: "band", x: L, width: iw, y: y(s.high), height: y(s.low) - y(s.high) }));
  for (const v of [0, s.low, s.high, s.veryHigh, yMax].filter((v, i, a) => a.indexOf(v) === i)) {
    svg.append(h("svg:line", { class: "grid-line", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    svg.append(h("svg:text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, gTick(v)));
  }
  for (let hr = 0; hr <= 24; hr += W < 480 ? 6 : 3) {
    const xi = L + (hr / 24) * iw;
    svg.append(h("svg:text", { x: xi, y: H - 8, "text-anchor": "middle" }, `${String(hr).padStart(2, "0")}:00`));
  }
  const pts = profile.map((b, i) => ({ ...b, i })).filter((b) => b.n > 0);
  const area = (lo, hi) =>
    pts.length ? `M${pts.map((b) => `${x(b.i)},${y(b[hi])}`).join("L")}L${[...pts].reverse().map((b) => `${x(b.i)},${y(b[lo])}`).join("L")}Z` : "";
  svg.append(h("svg:path", { d: area("p10", "p90"), fill: "var(--curve-range)", opacity: 0.14 }));
  svg.append(h("svg:path", { d: area("p25", "p75"), fill: "var(--curve-range)", opacity: 0.28 }));
  if (blocks) {
    const id = `profile-above-${++clipId}`, means = threeHourMeans(profile), known = means.filter((v) => v !== null);
    const top = known.length > 1 ? means.indexOf(Math.max(...known)) : -1, w = iw / means.length;
    svg.append(h("svg:clipPath", { id }, h("svg:rect", { x: L, y: T, width: iw, height: Math.max(0, y(s.high) - T) })),
      h("svg:path", { d: area("p10", "p90"), fill: "var(--r-high)", opacity: 0.75, "clip-path": `url(#${id})` }));
    means.forEach((v, i) => {
      if (i === top) svg.append(h("svg:rect", { x: L + i * w + 1, y: 4, width: w - 2, height: 28, rx: 7, fill: "var(--curve)" }));
      svg.append(h("svg:text", { x: L + (i + 0.5) * w, y: 23, "text-anchor": "middle", class: i === top ? "profile-block top" : "profile-block" }, gl(v)));
    });
  }
  if (pts.length) svg.append(h("svg:path", { d: `M${pts.map((b) => `${x(b.i)},${y(b[line])}`).join("L")}`, fill: "none", stroke: "var(--curve)", "stroke-width": 3, "stroke-linejoin": "round" }));
  for (const v of [s.low, s.high]) svg.append(h("svg:line", { class: v === s.low ? "limit limit-low" : "limit limit-high", x1: L, x2: W - R, y1: y(v), y2: y(v) }));

  const cursor = h("svg:line", { y1: T, y2: T + ih, stroke: "var(--muted)", "stroke-width": 1, visibility: "hidden" });
  svg.append(cursor);
  const hit = h("svg:rect", { x: L, y: T, width: iw, height: ih, fill: "transparent" });
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(47, Math.round((((e.clientX - r.left) / r.width) * W - L) / iw * 47)));
    const b = profile[i];
    cursor.setAttribute("x1", x(i));
    cursor.setAttribute("x2", x(i));
    cursor.setAttribute("visibility", "visible");
    tip(e, b.n
      ? [h("b", {}, b.time), h("br"), t("dashboard.chart.profile.tipMedian", { median: gl(b.p50), mean: gl(b.mean), unit: unitLabel() }),
        h("br"), t("dashboard.chart.profile.tipIqr", { lo: gl(b.p25), hi: gl(b.p75) }),
        h("br"), t("dashboard.chart.profile.tipOuter", { lo: gl(b.p10), hi: gl(b.p90) }),
        h("br"), b.low ? t("dashboard.chart.profile.tipReadingsLow", { count: b.n, n: n(b.n, 0), low: n(b.low, 0) }) : t("dashboard.chart.profile.tipReadings", { count: b.n, n: n(b.n, 0) })]
      : [h("b", {}, b.time), h("br"), t("dashboard.chart.profile.tipNone")]);
  });
  hit.addEventListener("pointerleave", (e) => { cursor.setAttribute("visibility", "hidden"); tip(e, null); });
  svg.append(hit);

  return h("div", {},
    h("div", { class: "chart" }, svg),
    h("div", { class: "legend" },
      h("span", {}, h("i", { style: "background:var(--curve)" }), t(line === "mean" ? "dashboard.chart.profile.mean" : "dashboard.chart.profile.median")),
      h("span", {}, h("i", { style: "background:var(--curve-range);opacity:.45" }), t("dashboard.chart.profile.iqr")),
      h("span", {}, h("i", { style: "background:var(--curve-range);opacity:.2" }), t("dashboard.chart.profile.outer")),
      blocks && pts.some((b) => b.p90 > s.high) ? h("span", {}, h("i", { style: "background:var(--r-high)" }), t("dashboard.chart.profile.above", { high: glu(s.high) })) : null,
      h("span", {}, h("i", { style: "background:var(--target)" }), t("dashboard.chart.targetRangeValues", { low: gl(s.low), high: gl(s.high), unit: unitLabel() }))),
  );
}

/**
 * Bars per category (stacked when several series), optional line on a right axis.
 * opts: { labels, bars: [{ label, color, values }], line?: { label, color, values, max?, fmt?, glucose? }, yFmt?, band?: [lo, hi], yMin?, glucose? }
 * glucose ("level" | "delta") on opts (left axis: bars and band) or on opts.line (right axis): values, band
 * and max are in mmol/L and are drawn in the chosen unit; fmt and colour functions get the mmol/L value.
 */
export function comboChart(opts) {
  const H = 240, L = 40, R = opts.line ? 40 : 10, T = 12, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const k = opts.labels.length;
  const cv = conv(opts.glucose);
  const shown = (v) => (v === null || v === undefined ? v : cv(v));
  const stackTotals = opts.labels.map((_, i) => opts.bars.reduce((a, s) => a + (shown(s.values[i]) ?? 0), 0));
  const yMax = opts.yMax ?? niceMax(Math.max(...stackTotals, opts.band ? shown(opts.band[1]) : 0) * 1.08);
  const y = (v) => T + ih - (Math.max(0, v) / yMax) * ih;
  const slot = iw / Math.max(1, k);
  const bw = Math.max(3, Math.min(38, slot * 0.62));
  const cx = (i) => L + slot * i + slot / 2;
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.aria ?? t("dashboard.chart.chart") });
  if (opts.band) svg.append(h("svg:rect", { class: "band", x: L, width: iw, y: y(shown(opts.band[1])), height: y(shown(opts.band[0])) - y(shown(opts.band[1])) }));
  for (const v of ticks(yMax)) {
    svg.append(h("svg:line", { class: "grid-line", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    svg.append(h("svg:text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, (opts.yFmt ?? tick)(v)));
  }
  const every = Math.ceil(k / 16);
  opts.labels.forEach((lab, i) => {
    if (i % every === 0) svg.append(h("svg:text", { x: cx(i), y: H - 9, "text-anchor": "middle" }, lab));
    let base = 0;
    for (const s of opts.bars) {
      const raw = s.values[i];
      if (raw === null || raw === undefined || raw === 0) continue;
      const v = cv(raw);
      svg.append(h("svg:rect", { x: cx(i) - bw / 2, width: bw, y: y(base + v), height: Math.max(0.5, y(base) - y(base + v)), rx: 2, fill: typeof s.color === "function" ? s.color(raw, i) : s.color }));
      base += v;
    }
  });
  let ly = null;
  if (opts.line) {
    const lg = opts.line.glucose;
    const lcv = conv(lg);
    const lvals = opts.line.values.map((v) => (v === null || v === undefined ? null : lcv(v)));
    const lm = opts.line.max !== undefined ? lcv(opts.line.max) : niceMax(Math.max(...lvals.filter((v) => v !== null), 0.0001) * 1.1);
    ly = (v) => T + ih - (v / lm) * ih;
    // A glucose axis shows plain numbers in the chosen unit (the unit is in the legend); other lines keep their fmt.
    const lfmt = lg ? tick : opts.line.fmt ?? ((x) => n(x, 0));
    for (const v of ticks(lm)) svg.append(h("svg:text", { x: W - R + 6, y: ly(v) + 4 }, lfmt(v)));
    let d = "";
    let pen = false;
    lvals.forEach((v, i) => {
      if (v === null || v === undefined) { pen = false; return; }
      d += `${pen ? "L" : "M"}${cx(i)},${ly(v)}`;
      pen = true;
    });
    svg.append(h("svg:path", { d, fill: "none", stroke: opts.line.color, "stroke-width": 2.25, "stroke-linejoin": "round" }));
    lvals.forEach((v, i) => { if (v !== null && v !== undefined) svg.append(h("svg:circle", { cx: cx(i), cy: ly(v), r: 3, fill: opts.line.color })); });
  }
  const hit = h("svg:rect", { x: L, y: T, width: iw, height: ih, fill: "transparent" });
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(k - 1, Math.floor((((e.clientX - r.left) / r.width) * W - L) / slot)));
    const lines = [h("b", {}, opts.tipLabels?.[i] ?? opts.labels[i])];
    for (const s of opts.bars) lines.push(h("br"), `${s.label}: ${(s.fmt ?? defaultFmt(opts.glucose))(s.values[i])}`);
    if (opts.line) lines.push(h("br"), `${opts.line.label}: ${(opts.line.fmt ?? defaultFmt(opts.line.glucose))(opts.line.values[i])}`);
    tip(e, lines);
  });
  hit.addEventListener("pointerleave", (e) => tip(e, null));
  svg.append(hit);
  const legend = h("div", { class: "legend" },
    opts.bars.map((s) => h("span", {}, h("i", { style: `background:${typeof s.color === "function" ? s.legendColor : s.color}` }), s.label)),
    opts.line ? h("span", {}, h("i", { style: `background:${opts.line.color};height:3px` }), t("dashboard.chart.rightAxis", { label: opts.line.label })) : null,
    opts.band ? h("span", {}, h("i", { style: "background:var(--target)" }), t("dashboard.chart.targetRange")) : null);
  return h("div", {}, h("div", { class: "chart" }, svg), legend);
}

/** Time-in-range bar with legend (5 categories). */
export function tirBar(st, s, showTargets = false) {
  const c = (key, range, v, color) => [t(`dashboard.chart.tir.${key}`), range, v, color, t(`dashboard.chart.tir.${key}Target`)];
  const cats = [
    c("veryHigh", `> ${gl(s.veryHigh)}`, st.veryHigh, "var(--r-vhigh)"),
    c("high", `${gl(s.high)}–${gl(s.veryHigh)}`, st.high, "var(--r-high)"),
    c("inRange", `${gl(s.low)}–${gl(s.high)}`, st.inRange, "var(--r-in)"),
    c("low", `${gl(s.veryLow)}–${gl(s.low)}`, st.low, "var(--r-low)"),
    c("veryLow", `< ${gl(s.veryLow)}`, st.veryLow, "var(--r-vlow)"),
  ];
  return h("div", {},
    h("div", { class: "tir", role: "img", "aria-label": cats.map((c) => `${c[0]} ${c[1]} ${unitLabel()} · ${n(c[2] * 100, 1)}%`).join(", ") },
      [...cats].reverse().map((c) => (c[2] > 0 ? h("span", { style: `width:${c[2] * 100}%;background:${c[3]}`, title: `${c[0]}: ${n(c[2] * 100, 1)}%` }) : null))),
    h("div", { class: "tir-legend" },
      cats.map((c) => [
        h("i", { style: `background:${c[3]}` }),
        h("span", {}, h("b", {}, c[0]), " ", h("span", { class: "muted small" }, showTargets ? t("dashboard.chart.tir.rangeTarget", { range: c[1], unit: unitLabel(), target: c[4] }) : `${c[1]} ${unitLabel()}`)),
        h("span", { class: "num" }, `${n(c[2] * 100, 1)}%`),
      ])));
}

/**
 * Simple line over days, y-axis fitted to the data (for weight: a 0-based axis hides every change).
 * points: [{ label, tipLabel, v }] in time order; gaps (missing days) are not drawn as values.
 */
export function lineChart({ points, unit, color = "#174d79", aria, digits = 1, guides = [], format = null }) {
  // format: writes a value itself, such as seconds as 1:30.
  // Not used for glucose; for a glucose line use comboChart with glucose: "level".
  // guides: [{ v, label }] dashed reference lines (e.g. a target weight); they widen the axis to stay visible.
  const H = 200, L = 44, R = 12, T = 12, B = 28;
  const iw = W - L - R, ih = H - T - B;
  const vals = [...points.map((p) => p.v), ...guides.map((g) => g.v)];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(0.3, (hi - lo) * 0.15);
  const span = hi - lo + 2 * pad;
  const step = span > 40 ? [10, 20, 30, 60, 120, 300, 600].find((s) => span / s <= 6) ?? 1200 : format ? (span > 20 ? 10 : 5) : span <= 3 ? 0.5 : span <= 6 ? 1 : span <= 12 ? 2 : 5;
  lo = Math.floor((lo - pad) / step) * step;
  hi = Math.ceil((hi + pad) / step) * step;
  const k = points.length;
  const x = (i) => L + (k === 1 ? iw / 2 : (iw * i) / (k - 1));
  const y = (v) => T + ih - ((v - lo) / (hi - lo)) * ih;
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": aria ?? t("dashboard.chart.chart") });
  for (let v = lo; v <= hi + 1e-9; v += step) {
    svg.append(h("svg:line", { class: "grid-line", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    svg.append(h("svg:text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, format ? format(v) : n(v, step < 1 ? 1 : 0)));
  }
  for (const g of guides) {
    svg.append(h("svg:line", { class: "guide-line", x1: L, x2: W - R, y1: y(g.v), y2: y(g.v), stroke: "#0a7468", "stroke-dasharray": "5 4", "stroke-width": 1.5 }));
    svg.append(h("svg:text", { x: W - R - 4, y: y(g.v) - 5, "text-anchor": "end", class: "guide-label" }, g.label));
  }
  const every = Math.ceil(k / 10);
  points.forEach((p, i) => { if (i % every === 0 || i === k - 1) svg.append(h("svg:text", { x: x(i), y: H - 9, "text-anchor": "middle" }, p.label)); });
  svg.append(h("svg:path", { d: points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.v)}`).join(""), fill: "none", stroke: color, "stroke-width": 2.25, "stroke-linejoin": "round" }));
  points.forEach((p, i) => svg.append(h("svg:circle", { cx: x(i), cy: y(p.v), r: 3.5, fill: color })));
  const hit = h("svg:rect", { x: L, y: T, width: iw, height: ih, fill: "transparent" });
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    points.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    tip(e, [h("b", {}, points[best].tipLabel ?? points[best].label), h("br"), format ? format(points[best].v) : `${n(points[best].v, digits)} ${unit}`]);
  });
  hit.addEventListener("pointerleave", (e) => tip(e, null));
  svg.append(hit);
  return h("div", { class: "chart" }, svg);
}
