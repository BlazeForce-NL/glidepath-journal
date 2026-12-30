// Recovery and stress: the sidebar next to the glucose curve on Vandaag, the sheet behind it and the days in Inzichten.
import { h, n, fmtDate, fmtStamp } from "../lib.js";
import { t } from "../i18n.js";
import { info } from "../help.js";
import { panel } from "../panel.js";
import { STATES, currentRecovery, stateBlocks, stateMinutes, stretches } from "../recovery.js";
import { clockAt } from "./insights.js";

const R = (k, p) => t("recovery." + k, p);
const HOUR = 3600_000;
const label = r => R(r.measure === "bodyBattery" ? "bodyBattery" : "recovery");
const title = r => R("title", { label: label(r) });
const stateName = s => R("state.s" + s);
const length = minutes => R("duration", { h: Math.floor(minutes / 60), m: minutes % 60 });

const KEY = "glidepath.today.recovery";
export function showRecovery() {
  try { return localStorage.getItem(KEY) !== "0"; } catch { return true; }
}
export function recoveryLayer(redraw) {
  return h("label", { class: "check" }, h("input", { type: "checkbox", checked: showRecovery(), onchange: e => {
    try { localStorage.setItem(KEY, e.target.checked ? "1" : "0"); } catch { /* This tab only. */ }
    redraw();
  } }), R("layer"));
}

function openSheet(d) {
  const sheet = panel(title(d.recovery), "rc-sheet");
  sheet.content.append(headline(d), ...overview(d, 340),
    d.recovery.measure === "bodyBattery" ? "" : h("p", { class: "small" }, R("about")),
    h("p", { class: "small muted" }, R("source"), " ", info("recovery.now")),
    h("a", { class: "btn secondary small", href: "#/sport?focus=recovery" }, R("perDay")));
  sheet.open();
}
function buttonText(d) {
  const now = currentRecovery(d.recovery);
  if (!now) return R("openNone", { label: label(d.recovery) });
  const p = { label: label(d.recovery), value: n(now.v, 0), time: clockAt(now.t, d.timeZone) };
  return now.state ? R("openState", { ...p, state: stateName(now.state).toLowerCase() }) : R("open", p);
}

/** A tube on the same scale as the curve next to it: `top` and `bottom` are the edges of the glucose plot. */
export function recoveryTube(d, { width, height, top, bottom }) {
  const now = currentRecovery(d.recovery), middle = width / 2, size = bottom - top;
  const text = (y, value, cls) => h("svg:text", { x: middle, y, "text-anchor": "middle", class: cls }, value);
  const fill = now ? size * now.v / 100 : 0;
  return h("button", { type: "button", class: "rc-tube", style: `flex-grow:${width}`, "aria-haspopup": "dialog", "aria-label": buttonText(d), onclick: () => openSheet(d) },
    h("svg:svg", { viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true" },
      text(top - 9, now ? n(now.v, 0) + "%" : "–", "rc-value"),
      h("svg:rect", { class: "rc-track", x: middle - 8, y: top, width: 16, height: size, rx: 8 }),
      now ? h("svg:rect", { class: "rc-fill", x: middle - 8, y: bottom - Math.max(16, fill), width: 16, height: Math.max(16, fill), rx: 8 }) : null,
      label(d.recovery).split(" ").map((word, i) => text(bottom + 17 + i * 13, word, "rc-label")),
      now ? text(bottom + 45, clockAt(now.t, d.timeZone), "rc-time") : null,
      now?.state ? text(bottom + 59, stateName(now.state), "rc-state rc-t" + now.state) : null));
}
/** Room the tube needs below the plot for its four lines of text. */
export const TUBE_FOOT = 64;

/** On a wide screen there is room for the course itself. */
export function recoveryAside(d) {
  return h("aside", { class: "rc-aside", "aria-label": title(d.recovery) },
    h("div", { class: "rc-aside-head" }, h("h3", {}, title(d.recovery)), info("recovery.now")),
    headline(d), d.recovery.measure === "bodyBattery" ? "" : h("p", { class: "small muted rc-window" }, R("short")), overview(d, 200),
    h("a", { class: "small", href: "#/sport?focus=recovery" }, R("perDay")));
}

function headline(d) {
  const now = currentRecovery(d.recovery);
  return h("div", { class: "rc-head" }, h("strong", {}, now ? n(now.v, 0) + "%" : "–"),
    h("div", {}, now?.state ? h("b", { class: "rc-t" + now.state }, stateName(now.state)) : h("b", {}, label(d.recovery)),
      now ? h("small", { class: "muted" }, R("measured", { time: clockAt(now.t, d.timeZone) })) : null));
}

function overview(d, width) {
  const r = d.recovery;
  if (!r.points.length) return [h("p", { class: "small muted" }, R("none"))];
  const times = stateMinutes(r.points);
  // The sidebar has the same window as the curve next to it, unless that window is short.
  const same = r.from === d.from;
  return [same && width < 300 ? "" : h("p", { class: "small muted rc-window" }, same ? fmtStamp(r.from, "weekday", d.timeZone) + " – " + fmtStamp(r.to, "weekday", d.timeZone) : R("last24")),
    course(r, d.timeZone, width),
    times.length ? h("dl", { class: "rc-times" }, times.map(s => h("div", {},
      h("dt", {}, h("i", { class: "rc-s" + s.state }), stateName(s.state)), h("dd", {}, length(s.minutes)))))
      : h("p", { class: "small muted" }, R("noStates"))];
}

function course(r, timeZone, W) {
  const L = 30, right = W - 6, T = 8, B = 118, strip = 128, H = 162;
  // The tick labels need whole hours; four of them fit on every width.
  const x = tm => L + (Math.max(r.from, Math.min(r.to, tm)) - r.from) / (r.to - r.from) * (right - L), y = v => B - (B - T) * v / 100;
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img",
    "aria-label": R("chartAria", { label: label(r), from: fmtStamp(r.from, "weekday", timeZone), to: fmtStamp(r.to, "weekday", timeZone) }) });
  for (const v of [0, 50, 100]) svg.append(h("svg:line", { class: "grid-line", x1: L, x2: right, y1: y(v), y2: y(v) }),
    h("svg:text", { x: L - 5, y: y(v) + 4, "text-anchor": "end" }, n(v, 0)));
  for (const line of stretches(r.points)) {
    const path = line.map((p, i) => `${i ? "L" : "M"}${x(p.t)} ${y(p.v)}`).join("");
    if (line.length > 1) svg.append(h("svg:path", { class: "rc-area", d: `${path}L${x(line.at(-1).t)} ${B}L${x(line[0].t)} ${B}Z` }), h("svg:path", { class: "rc-line", d: path }));
    else svg.append(h("svg:circle", { class: "rc-fill", cx: x(line[0].t), cy: y(line[0].v), r: 2.5 }));
  }
  for (const b of stateBlocks(r.points)) svg.append(h("svg:rect", { class: "rc-s" + b.state, x: x(b.start), y: strip, width: Math.max(0, x(b.end) - x(b.start)), height: 10 },
    h("svg:title", {}, stateName(b.state) + " · " + clockAt(b.start, timeZone) + "–" + clockAt(b.end, timeZone))));
  const step = [1, 2, 3, 6, 12, 24].find(s => (r.to - r.from) / HOUR / s <= (W < 300 ? 4 : 5)) ?? 24;
  for (let tm = Math.ceil(r.from / HOUR) * HOUR; tm <= r.to; tm += HOUR) {
    const clock = clockAt(tm, timeZone);
    if (Number(clock.slice(0, 2)) % step || x(tm) < L + 8 || x(tm) > right - 10) continue;
    svg.append(h("svg:text", { x: x(tm), y: H - 6, "text-anchor": "middle" }, clock));
  }
  return h("div", { class: "chart rc-chart" }, svg);
}

/** Inzichten: the daily resources and the hours per state, one column per day. Null without a single value. */
export function recoveryDays(days) {
  const has = x => x.wellness?.balanceMin != null && x.wellness?.balanceMax != null;
  if (!days.some(x => has(x) || x.wellness?.stress)) return null;
  const W = matchMedia("(max-width:640px)").matches ? 340 : matchMedia("(min-width:1100px)").matches ? 1000 : 640, L = 30, right = W - 6, T = 8, B = 128, T2 = 156, B2 = 226, H = 250;
  const slot = (right - L) / days.length, bar = Math.max(2, Math.min(26, slot * .62)), cx = i => L + slot * (i + .5);
  const y = v => B - (B - T) * v / 100, y2 = v => B2 - (B2 - T2) * v / 24;
  const hoursOf = x => { const s = x.wellness?.stress; return s ? [s.relaxing, s.active, s.passive, s.stressful].map(c => c / 2) : null; };
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": R("days.aria") });
  const mark = h("svg:rect", { class: "rc-mark", y: T - 4, width: slot, height: B2 - T + 8, visibility: "hidden" });
  svg.append(mark);
  for (const [scale, values] of [[y, [0, 50, 100]], [y2, [0, 12, 24]]]) for (const v of values)
    svg.append(h("svg:line", { class: "grid-line", x1: L, x2: right, y1: scale(v), y2: scale(v) }), h("svg:text", { x: L - 5, y: scale(v) + 4, "text-anchor": "end" }, n(v, 0)));
  const every = Math.ceil(days.length / (W < 400 ? 5 : 12));
  days.forEach((x, i) => {
    if (i % every === 0) svg.append(h("svg:text", { x: cx(i), y: H - 6, "text-anchor": "middle" }, fmtDate(x.date, false)));
    if (has(x)) {
      const w = x.wellness;
      svg.append(h("svg:rect", { class: "rc-range", x: cx(i) - bar / 2, width: bar, y: y(w.balanceMax), height: Math.max(2, y(w.balanceMin) - y(w.balanceMax)), rx: Math.min(4, bar / 2) }));
      if (w.balanceAvg != null) svg.append(h("svg:circle", { class: "rc-mean", cx: cx(i), cy: y(w.balanceAvg), r: Math.min(4, bar / 2 + .5) }));
    }
    let base = 0;
    hoursOf(x)?.forEach((v, k) => {
      if (v) svg.append(h("svg:rect", { class: "rc-s" + STATES[k], x: cx(i) - bar / 2, width: bar, y: y2(base + v), height: y2(base) - y2(base + v) }));
      base += v;
    });
  });
  const readout = h("p", { class: "small rc-readout", "aria-live": "polite" }, R("days.tap"));
  const slider = h("input", { class: "gp-scrub", type: "range", min: 0, max: days.length - 1, value: days.length - 1, step: 1, "aria-label": R("days.title") });
  function pick(i) {
    const x = days[i], w = x.wellness, hours = hoursOf(x);
    mark.setAttribute("x", L + slot * i);
    mark.setAttribute("visibility", "visible");
    slider.value = String(i);
    const text = [has(x) ? R("days.readout", { date: fmtDate(x.date), min: n(w.balanceMin, 0), max: n(w.balanceMax, 0), avg: n(w.balanceAvg, 0) }) : `${fmtDate(x.date)} · –`,
      ...(hours ?? []).flatMap((v, k) => v ? [`${stateName(STATES[k]).toLowerCase()} ${length(v * 60)}`] : [])].join(" · ");
    readout.textContent = text;
    slider.setAttribute("aria-valuetext", text);
  }
  svg.addEventListener("click", e => {
    const box = svg.getBoundingClientRect();
    pick(Math.max(0, Math.min(days.length - 1, Math.floor(((e.clientX - box.left) * W / box.width - L) / slot))));
  });
  slider.addEventListener("input", () => pick(slider.valueAsNumber));
  return h("section", { class: "card rc-days", id: "recovery-days" }, h("h2", {}, R("days.title"), " ", info("recovery.days")),
    h("div", { class: "chart rc-chart" }, svg), slider, readout,
    h("div", { class: "legend" }, h("span", {}, h("i", { class: "rc-range" }), R("days.range")), h("span", {}, h("i", { class: "rc-mean" }), R("days.mean")),
      STATES.map(s => h("span", {}, h("i", { class: "rc-s" + s }), stateName(s)))));
}
