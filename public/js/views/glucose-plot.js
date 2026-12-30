import { h, glu, gl, gClass, unitLabel } from "../lib.js";
import { GRAPH_GAP, breaksCurve, sensorPath } from "../sensor-curve.js";
import { clockAt, I } from "./insights.js";

export const RAW_KEY = "glidepath.today.showMeasured";
export function showMeasured() {
  try { return localStorage.getItem(RAW_KEY) === "1"; } catch { return false; }
}

const LINE_KEY = "glidepath.chart.line";
let quarterLine = false;
try { quarterLine = localStorage.getItem(LINE_KEY) === "15"; } catch { /* Optional display preference. */ }
/** The quarter-hour values when that line is chosen, for displayCurve. */
export const quarters = d => quarterLine ? d.curveQuarters : null;
function setLine(on, redraw) {
  quarterLine = on;
  try { localStorage.setItem(LINE_KEY, on ? "15" : "5"); } catch { /* This tab only. */ }
  redraw();
}
export function quarterLayer(redraw) {
  return h("label", { class: "check" }, h("input", { type: "checkbox", checked: quarterLine, onchange: e => setLine(e.target.checked, redraw) }), I("line.quarterLayer"));
}
function lastPointClass(value, settings) {
  return "curve-dot curve-last" + (value < settings.low ? " below" : value > settings.high ? " above" : "");
}

// The large and compact charts share a display layer. Extrema and the final dot
// always come from individual sensor samples, and so does the cursor unless the quarter-hour line is chosen.
export function drawSensor(svg, series, x, y, settings, tz, raw, compact = false, peaks = true) {
  const { line, trend, quarter, extra, averaged, samples, interruptions } = series;
  const markers = peaks ? series.markers : new Set();
  if (line.length > 1) {
    const path = points => sensorPath(points, x, y, GRAPH_GAP, interruptions);
    if ((averaged || quarter) && raw) svg.append(h("svg:path", { class: "curve-original", d: path(line) }));
    // Quarters also bridge minutes that were missed live; only a hole in the history itself breaks that line.
    if (quarter) svg.append(h("svg:path", { class: "curve-line curve-quarter", d: sensorPath(quarter, x, y) }));
    else svg.append(h("svg:path", { class: averaged ? "curve-line curve-mean" : "curve-line", d: path(trend) }));
  }
  const last = samples.at(-1);
  function point(r, cls, size) {
    svg.append(h("svg:circle", {
      class: cls, cx: x(r.t), cy: y(r.v), r: size, "data-sample": r.t
    }, h("svg:title", {}, clockAt(r.t, tz) + " · " + glu(r.v))));
  }
  if (peaks) for (const r of extra) if (!markers.has(r)) point(r, "curve-dot", 1.65);
  // A move without a line is invisible. Keep isolated readings on both sides of gaps.
  line.slice(0, -1).forEach((r, i) => {
    if (!markers.has(r) && (!i || breaksCurve(line[i - 1], r, interruptions)) && breaksCurve(r, line[i + 1], interruptions))
      point(r, "curve-dot", compact ? 2 : 3);
  });
  for (const r of markers) {
    if (r !== last) point(r, "curve-extreme " + gClass(r.v, settings), compact ? 2.7 : 3.6);
  }
  if (last) point(last, lastPointClass(last.v, settings), compact ? 4 : 5);
}

export function curveKey(series, raw, dots = true) {
  if (!series.samples.length) return null;
  return h("div", { class: "gp-curve-key small" },
    series.quarter ? h("span", { class: "gp-quarter-key" }, I("line.quarterKey")) : series.averaged ? h("span", { class: "gp-mean-key" }, I("meanFive")) : null,
    (!series.averaged && !series.quarter) || raw ? h("span", { class: "gp-measured-key" }, I("measuredLine")) : null,
    dots ? h("span", { class: "gp-dots-key" }, I("actualDots")) : null);
}

// Keep the full interval for the caption, but only shade the elapsed part
// inside this viewport. An activity may start before the first visible sample.
export function activityBand(svg, p, x, top, bottom, now, label, cls = "gp-activity") {
  const left = x(p.start), right = x(Math.min(p.end, now));
  if (right <= left) return;
  svg.append(h("svg:g", { class: cls + (p.estimated ? " estimated" : "") },
    h("svg:title", {}, label),
    h("svg:rect", { x: left, y: top, width: right - left, height: bottom - top }),
    h("svg:path", { d: `M${left} ${top}V${bottom}H${right}V${top}` })));
}

// The badges stay inside the visible part of a horizontally magnified chart.
export function visibleAxis(svg, width) {
  const track = svg.parentElement;
  const zoomed = track?.classList.contains("gp-chart-track") && track.scrollWidth > track.clientWidth;
  const from = zoomed ? track.scrollLeft : 0;
  const to = zoomed ? from + track.clientWidth : width;
  return { from, to, center: (pos, margin) => Math.max(from+margin, Math.min(to-margin, pos)) };
}

// The two labels and dot always describe the SAME original observation.
// The selected event or watch time remains separate in the detailed readout.
export function glucoseGuide(svg, { width, top, axis, x, y, yH, time }) {
  const line = h("svg:line", { class: "tl-guide", y1: top - 4, y2: axis + 3 });
  const glucose = h("svg:circle", { class: "tl-guide-dot", r: 5 });
  const pulse = h("svg:circle", { class: "sg-pulse-dot", r: 4 });
  const value = h("svg:tspan", { class: "tl-number" });
  const units = h("svg:tspan", { class: "tl-unit", dx: 4 }, unitLabel());
  const clock = h("svg:tspan", {});
  const badge = (w, height, ...text) => h("svg:g", {},
    h("svg:rect", { x: -w / 2, y: -height / 2, width: w, height, rx: 6 }),
    h("svg:text", { "text-anchor": "middle", y: 5 }, ...text));
  const reading = badge(110, 28, value, units), stamp = badge(58, 22, clock);
  const labels = h("svg:g", { class: "tl-badges" }, reading, stamp);
  const group = h("svg:g", { class: "tl-probe", "aria-hidden": "true", visibility: "hidden" },
    line, pulse, glucose, labels);
  svg.append(group);
  const ticks = [...svg.querySelectorAll(".tl-tick")].map(el => [el, Number(el.getAttribute("x"))]);
  function dot(el, point, scale) {
    el.setAttribute("visibility", point ? "visible" : "hidden");
    if (!point) return;
    el.setAttribute("cx", x(point.t));
    el.setAttribute("cy", scale(point.v));
  }
  function display(tm, r, hr, show = true) {
    const at = r?.t ?? tm;
    const pos = tm != null ? x(at) : 0;
    const window = visibleAxis(svg,width);
    const active = tm != null && pos >= window.from && pos <= window.to;
    const clockX = window.center(pos,30);
    group.setAttribute("visibility", active ? "visible" : "hidden");
    svg.classList.toggle("tl-inspecting", active && show);
    for (const [el, tick] of ticks) {
      el.setAttribute("visibility", active && show && Math.abs(tick - clockX) < 56 ? "hidden" : "visible");
    }
    dot(glucose, active && r, y);
    dot(pulse, active && hr, yH);
    if (tm == null) return;
    line.setAttribute("x1", pos);
    line.setAttribute("x2", pos);
    if (!active) return;
    labels.setAttribute("visibility", show ? "inherit" : "hidden");
    if (!show) return;
    value.textContent = r ? gl(r.v) : "–";
    clock.textContent = time(at);
    reading.setAttribute("transform", `translate(${window.center(pos,56)} ${top - 19})`);
    stamp.setAttribute("transform", `translate(${clockX} ${axis + 14})`);
  }
  let pinned = [];
  svg.addEventListener("gp-pan", () => display(...pinned));
  return {
    select(...args) { pinned = args; display(...args); },
    preview: display,
    restore() { display(...pinned); },
  };
}

// Hover is a preview only. A tap, drag or keyboard selection stays in place
// when the mouse leaves, without interrupting vertical scrolling on a phone.
export function trackCurve(svg, { width, height, top, bottom, dragging, pick, restore }) {
  let hovering = false;
  const leave = () => {
    if (hovering) restore();
    hovering = false;
  };
  function move(ev, preview, start) {
    if (svg.classList.contains("ti-selecting")) return;
    const box = svg.getBoundingClientRect();
    const ordinate = (ev.clientY - box.top) * height / box.height;
    if ((preview || start) && (ordinate < top || ordinate > bottom || ev.target.closest(".tl-mark"))) {
      leave();
      return;
    }
    hovering = preview;
    if (start) {
      dragging(true);
      svg.setPointerCapture(ev.pointerId);
    }
    const sample = ev.target.dataset.sample;
    pick((ev.clientX - box.left) * width / box.width, sample ? Number(sample) : null, preview);
  }
  svg.addEventListener("pointerdown", ev => {
    if (ev.isPrimary && ev.button === 0) move(ev, false, true);
  });
  svg.addEventListener("pointermove", ev => {
    if (svg.hasPointerCapture(ev.pointerId)) move(ev, false, false);
    else if (ev.pointerType === "mouse" && !ev.buttons && matchMedia("(any-hover: hover)").matches) {
      // WebKit can send mouse moves after a tap or after the chart moves
      // under a stationary cursor. Keep the pinned reading until actual hover.
      if (!hovering && svg.classList.contains("tl-inspecting") && ev.movementX === 0 && ev.movementY === 0) return;
      move(ev, true, false);
    }
  });
  svg.addEventListener("pointerleave", leave);
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    svg.addEventListener(name, () => dragging(false));
}
