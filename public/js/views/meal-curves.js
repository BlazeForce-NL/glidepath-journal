// "Around your meals": every counted meal as a thin line per part of the day, with the median from three meals.
import { h, t, n, gl, gdelta, unitLabel, dayPartLabel } from "../lib.js";
import { info } from "../help.js";
import { measured } from "./glucose-picture.js";
import { curvePath } from "./mini-curve.js";

const M = (key, params) => t("dashboard.chart.mealCurves." + key, params);
const L = 28, R = 4, T = 6, PLOT = 104, B = 18;

export function mealCurvesCard(d) {
  if (!d.meals.n) return null;
  const { minutes, parts } = d.mealCurves, s = d.settings, m = d.meals;
  const all = parts.flatMap(p => p.curves.flat()).filter(v => v !== null);
  const top = Math.max(14, ...all), bottom = Math.min(3, ...all);
  const compared = parts.filter(p => p.n >= 5), most = compared.length > 1 ? compared.reduce((a, b) => b.rise > a.rise ? b : a) : null;
  const from = minutes[0], span = minutes.at(-1) - from;

  const plot = p => {
    const host = h("div");
    return measured(host, width => {
      const x = min => L + (min - from) / span * (width - L - R), y = v => T + (top - v) / (top - bottom) * PLOT, at = i => x(minutes[i]);
      const hours = Array.from({ length: Math.floor(minutes.at(-1) / 60) }, (_, i) => i + 1), every = Math.ceil(hours.length / 3);
      host.replaceChildren(h("svg:svg", { viewBox: `0 0 ${width} ${T + PLOT + B}`, width, height: T + PLOT + B, role: "img",
        "aria-label": p.middle ? M("aria", { part: dayPartLabel(p.part), n: n(p.n, 0), start: gl(p.start), peak: gl(p.peak) }) : M("ariaFew", { part: dayPartLabel(p.part), n: n(p.n, 0) }) },
        h("svg:rect", { x: L, width: width - L - R, y: y(s.high), height: y(s.low) - y(s.high), class: "mini-band" }),
        [s.low, s.high].map(v => h("svg:text", { x: L - 4, y: y(v) + 4, "text-anchor": "end" }, gl(v))),
        h("svg:line", { x1: x(0), x2: x(0), y1: T, y2: T + PLOT, class: "food" }),
        p.curves.map(c => h("svg:path", { d: curvePath(c, at, y), class: "one" })),
        p.middle ? h("svg:path", { d: curvePath(p.middle, at, y), class: "mini-line" }) : null,
        h("svg:text", { x: x(0), y: T + PLOT + 14, "text-anchor": "middle" }, M("food")),
        hours.filter(k => k % every === 0).map(k => h("svg:text", { x: x(k * 60), y: T + PLOT + 14, "text-anchor": k * 60 > minutes.at(-1) - 20 ? "end" : "middle" }, M("hours", { n: k })))));
    });
  };

  return h("section", { class: "card mcard" }, h("h2", {}, M("title"), " ", info("dashboard.mealCurves", M("title"))),
    most && most.rise > 0 ? h("p", { class: "gpic-lead" }, M("lead", { part: M("parts." + most.part), rise: `${gdelta(most.rise)} ${unitLabel()}` })) : null,
    m.assessed ? [h("p", { class: "small muted" }, M("intro", { unit: unitLabel() })),
      h("div", { class: "mcurves" }, parts.map(p => h("div", { class: p.middle ? "" : "few" },
        h("h3", {}, dayPartLabel(p.part), " ", h("small", {}, M("count", { n: n(p.n, 0) }))),
        h("p", {}, p.middle ? h("strong", {}, `${gl(p.start)} → ${gl(p.peak)}`) : h("span", { class: "small muted" }, p.n ? M("few") : M("none"))),
        p.n ? plot(p) : null,
        p.n ? h("a", { href: `#/momenten?from=${d.period.start}&to=${d.period.end}&kind=meal&part=${p.part}` }, M("open"), h("span", { class: "visually-hidden" }, " · " + dayPartLabel(p.part))) : null)))]
      : h("p", { class: "muted" }, M("none")),
    h("p", { class: "muted small mnote" }, M("note", { assessed: n(m.assessed, 0), total: n(m.n, 0), overlapping: n(m.overlapping, 0), insufficient: n(m.insufficient, 0) })));
}
