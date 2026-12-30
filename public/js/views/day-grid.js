// "Your days in one picture": each column is a day, each row an hour, with sleep, training, carbs and logged
// circumstances on the same columns below. Selecting a day shows its numbers in words.
import { h, t, n, pct, glu, gdiff, unitLabel, fmtDate } from "../lib.js";
import { has } from "../i18n.js";
import { info } from "../help.js";
import { insightHref } from "../navigation.js";

const O = (key, params) => t("overview." + key, params);
/** Own factors carry their own name; built-in codes come from the catalogue. */
export const factorName = (code, label) => label || (has("overview.factor." + code) ? O("factor." + code) : has("personal." + code) ? t("personal." + code) : code);

const LEFT = 34, RIGHT = 6, TOP = 14, HOUR = 7, STRIP = 24, GAP = 20;
const LEGEND = [["l", "low"], ["i", "in"], ["h", "high"], ["v", "vhigh"], ["none", "none"]];
const STRIPS = [["sleep", "sleep"], ["training", "training"], ["carbs", "carbs"]];

export function dayGrid(d, state, ctx) {
  const days = d.grid, last = days.length - 1;
  const start = days.findIndex(x => x.date === state.selected);
  // Yesterday says more than a day that has only just begun.
  let index = start >= 0 ? start : last > 0 && days[last].open ? last - 1 : last;
  const plot = h("div", { class: "dg-plot", role: "slider", tabindex: "0", "aria-label": O("grid.pick"), "aria-valuemin": 1, "aria-valuemax": days.length });
  const detail = h("div", { class: "dg-detail", "aria-live": "polite" }), marked = h("p", { class: "dg-marked" });
  const el = h("section", { class: "card day-grid" }, h("h2", {}, O("grid.title"), " ", info("overview.grid")),
    h("p", { class: "small muted" }, O("grid.intro")),
    h("div", { class: "dg-legend" }, LEGEND.map(([code, key]) => h("span", {}, h("i", { class: "dg-" + code }), O("grid." + key)))),
    marked, plot, detail);
  let width = 0, column = 1;

  function draw() {
    const w = Math.max(260, plot.clientWidth || 320), bottom = TOP + 24 * HOUR;
    column = (w - LEFT - RIGHT) / days.length;
    const x = i => LEFT + i * column, inner = Math.max(1, column - (column > 6 ? 1.5 : column > 3 ? .5 : 0));
    const marks = new Set(state.marked?.dates), hasFactors = days.some(z => z.factors.length);
    const height = bottom + STRIPS.length * (STRIP + GAP) + (hasFactors ? GAP + 10 : 0) + 20;
    const svg = h("svg:svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, "aria-hidden": "true" });
    for (const hour of [0, 6, 12, 18, 24]) svg.append(h("svg:text", { x: LEFT - 5, y: TOP + hour * HOUR + 4, "text-anchor": "end" }, String(hour).padStart(2, "0")));
    // Neighbouring hours with the same outcome become one block: fewer nodes and no seams.
    days.forEach((day, i) => {
      for (let a = 0; a < 24;) {
        const code = day.hours[a];
        let b = a + 1;
        while (b < 24 && day.hours[b] === code) b++;
        svg.append(h("svg:rect", { x: x(i), y: TOP + a * HOUR, width: inner, height: (b - a) * HOUR - .5, class: "dg-" + (code === "-" ? "none" : code) }));
        a = b;
      }
      if (marks.has(day.date)) svg.append(h("svg:path", { d: `M${x(i) + inner / 2 - 4} 2h8l-4 7z`, class: "dg-mark" }));
    });
    let y = bottom + GAP;
    for (const [key, cls] of STRIPS) {
      const values = days.map(z => z[key]), top = Math.max(...values.map(v => v ?? 0));
      svg.append(h("svg:text", { x: LEFT, y: y - 5, class: "dg-name" }, O("grid." + key), top ? h("svg:tspan", { class: "dg-top" }, "  " + O("grid.max", { value: show(key, top) })) : null),
        h("svg:line", { x1: LEFT, x2: w - RIGHT, y1: y + STRIP, y2: y + STRIP, class: "dg-base" }));
      values.forEach((v, i) => {
        if (v) { const size = Math.max(1.5, v / top * STRIP); svg.append(h("svg:rect", { x: x(i), y: y + STRIP - size, width: inner, height: size, class: "dg-" + cls })); }
      });
      y += STRIP + GAP;
    }
    if (hasFactors) {
      svg.append(h("svg:text", { x: LEFT, y: y - 5, class: "dg-name" }, O("grid.factors")));
      days.forEach((day, i) => { if (day.factors.length) svg.append(h("svg:circle", { cx: x(i) + inner / 2, cy: y + 5, r: Math.min(4, Math.max(2, column / 2)), class: "dg-factor" })); });
      y += 10 + GAP;
    }
    for (const i of days.length > 7 ? [0, Math.floor(last / 2), last] : days.keys())
      svg.append(h("svg:text", { x: x(i) + inner / 2, y: height - 4, "text-anchor": days.length <= 7 ? "middle" : i === 0 ? "start" : i === last ? "end" : "middle" }, fmtDate(days[i].date, false)));
    svg.append(h("svg:rect", { x: x(index) - 1.5, y: TOP - 2, width: inner + 3, height: height - TOP - 16, rx: 2, class: "dg-cursor" }));
    plot.replaceChildren(svg);
    marked.replaceChildren(...(state.marked ? [h("span", {}, O("grid.marked", { title: state.marked.title })),
      h("button", { type: "button", class: "btn ghost small", onclick: () => { state.marked = null; draw(); } }, O("grid.clear"))] : []));
    marked.hidden = !state.marked;
    describe();
  }

  function describe() {
    const day = days[index], link = (view, label) => h("a", { class: "btn secondary small", href: insightHref(view, { ...ctx, date: day.date }) }, label);
    plot.setAttribute("aria-valuenow", index + 1);
    plot.setAttribute("aria-valuetext", `${fmtDate(day.date)}: ${day.tir === null ? O("grid.none") : O("grid.inRange", { value: pct(day.tir) })}`);
    const row = (label, value, extra) => h("div", {}, h("dt", {}, label), h("dd", {}, value, extra ? h("small", {}, extra) : null));
    const ends = d.ends && (d.ends.best === day.date ? "best" : d.ends.hardest === day.date ? "hardest" : null);
    detail.replaceChildren(
      h("div", { class: "dg-day" }, h("h3", {}, fmtDate(day.date)), ends ? h("span", { class: "ov-theme" }, O("grid." + ends)) : null,
        day.open ? h("small", { class: "muted" }, O("grid.open")) : !day.whole ? h("small", { class: "muted" }, O("grid.partial")) : null),
      h("dl", {},
        row(O("figure.tir"), pct(day.tir), day.below ? O("grid.below", { value: pct(day.below, 1) }) : null),
        row(O("figure.mean"), glu(day.mean), day.min === null ? null : O("grid.range", { min: glu(day.min), max: glu(day.max) })),
        row(O("grid.sleep"), day.sleep === null ? "–" : show("sleep", day.sleep), day.hrv === null ? null : `HRV ${n(day.hrv, 0)} ms`),
        row(O("grid.training"), day.sessions.length ? day.sessions.map(z => `${z.label} ${n(z.minutes, 0)} min`).join(", ") : day.training ? show("training", day.training) : O("grid.noTraining"),
          day.sessions.some(z => z.drop !== null) ? O("grid.drop", { value: `${gdiff(Math.abs(Math.min(...day.sessions.map(z => z.drop ?? 0))))} ${unitLabel()}` }) : null),
        row(O("grid.carbs"), day.carbs === null ? "–" : (day.carbsPartial ? "≥ " : "") + show("carbs", day.carbs), O("grid.meals", { count: day.meals })),
        row(O("grid.factors"), day.factors.length ? day.factors.map(c => factorName(c, d.labels[c])).join(", ") : O("grid.noFactors"))),
      h("div", { class: "ov-actions" }, h("a", { class: "btn secondary small", href: insightHref("timeline", { ...ctx, date: day.date }) + "&mode=day" }, O("hub.view.timeline")),
        link("morning", O("hub.view.morning")), h("a", { class: "btn secondary small", href: "#/logboek?date=" + day.date }, t("nav.route.logboek"))));
  }
  const pick = i => {
    index = Math.max(0, Math.min(last, i));
    state.selected = days[index].date;
    draw();
  };
  const at = e => pick(Math.floor((e.clientX - plot.getBoundingClientRect().left - LEFT) / column));
  // A click, not a press: on a phone the first touch usually starts scrolling.
  plot.addEventListener("click", at);
  plot.addEventListener("pointermove", e => { if (e.pointerType === "mouse" && e.buttons) at(e); });
  plot.addEventListener("keydown", e => {
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[e.key];
    const next = e.key === "Home" ? 0 : e.key === "End" ? last : move ? index + move : null;
    if (next === null) return;
    e.preventDefault();
    pick(next);
  });
  const watch = new ResizeObserver(() => {
    if(!plot.isConnected){watch.disconnect();return;}
    if(plot.clientWidth && plot.clientWidth!==width)requestAnimationFrame(()=>{
      if(plot.isConnected && plot.clientWidth && plot.clientWidth!==width){width=plot.clientWidth;draw();}
    });
  });
  watch.observe(plot);
  draw();
  return { el, redraw: draw, focus: () => plot.focus({ preventScroll: true }) };
}

const show = (key, v) => key === "sleep" ? `${n(v, 1)} ${O("unit.hours")}` : key === "training" ? `${n(v, 0)} min` : `${n(v, 0)} g`;
