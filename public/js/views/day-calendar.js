// "Your days as a calendar": one small curve per day, weekdays below each other. One tap or arrow keys choose a day.
import { h, t, pct, gl, glu, unitLabel, fmtDate, addDays } from "../lib.js";
import { locale } from "../i18n.js";
import { info } from "../help.js";
import { insightHref } from "../navigation.js";
import { measured } from "./glucose-picture.js";
import { curvePath, outside } from "./mini-curve.js";
import { FULL, noon as utc, weekdayIndex, weekendMeans } from "../curve-math.js";

const C = (key, params) => t("days.calendar." + key, params);
const HEAD = 18, ROW = 84, CURVE = 13, PLOT = 48, WEEKS = 5;
export function dayCalendar(d, s) {
  const curves = new Map(d.curves.map(c => [c.date, c.values])), rows = d.days.filter(x => curves.has(x.date));
  if (!rows.some(x => x.sensor.n)) return null;
  const values = d.curves.flatMap(c => c.values).filter(v => v !== null);
  const top = Math.max(14, ...values), bottom = Math.min(3, ...values);
  const lastWeek = addDays(rows.at(-1).date, -weekdayIndex(rows.at(-1).date)), firstWeek = addDays(rows[0].date, -weekdayIndex(rows[0].date));
  const weeks = Math.round((utc(lastWeek) - utc(firstWeek)) / 6048e5) + 1;
  let all = weeks <= WEEKS, width = 0;
  const shown = () => all ? rows : rows.filter(x => x.date >= addDays(lastWeek, -7 * (WEEKS - 1)));
  const start = rows.findLast(x => x.sensor.n && x.measuredSlots / 96 >= FULL) ?? rows.findLast(x => x.sensor.n);
  let selected = start.date;

  const plot = h("div", { class: "dcal-plot", role: "slider", tabindex: "0", "aria-label": C("aria"), "aria-valuemin": 1 });
  const detail = h("div", { class: "dcal-detail" });
  const words = x => x.sensor.n ? C("range", { pct: pct(x.sensor.inRange), min: gl(x.sensor.min), max: glu(x.sensor.max) }) : C("none");
  const draw = () => {
    const days = shown(), from = addDays(days[0].date, -weekdayIndex(days[0].date)), cell = width / 7, w = cell - 4;
    const row = date => Math.floor((utc(date) - utc(from)) / 6048e5 + 1e-6), height = HEAD + (row(days.at(-1).date) + 1) * ROW;
    const names = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale(), { weekday: "short", timeZone: "UTC" }).format(utc(addDays(from, i))).replace(".", ""));
    plot.replaceChildren(h("svg:svg", { viewBox: `0 0 ${width} ${height}`, width, height, "aria-hidden": "true" },
      names.map((name, i) => h("svg:text", { x: (i + .5) * cell, y: 11, "text-anchor": "middle", class: "dcal-head" }, name)),
      days.map((x, i) => {
        const X = weekdayIndex(x.date) * cell + 2, Y = HEAD + row(x.date) * ROW, line = curves.get(x.date);
        const px = k => X + k / 95 * w, py = v => Y + CURVE + (top - v) / (top - bottom) * PLOT;
        const day = Number(x.date.slice(8)), measured = x.sensor.n > 0;
        return h("svg:g", {},
          h("svg:text", { x: X + 2, y: Y + 10 }, i === 0 || day === 1 ? fmtDate(x.date, false) : String(day)),
          measured ? h("svg:g", { opacity: x.measuredSlots / 96 < FULL ? .5 : 1 },
            h("svg:rect", { x: X, width: w, y: py(s.high), height: py(s.low) - py(s.high), class: "mini-band" }),
            outside(line, s, px, py), h("svg:path", { d: curvePath(line, px, py), class: "mini-line" })) : null,
          x.sensor.min !== null && x.sensor.min < s.low ? h("svg:circle", { cx: X + w - 5, cy: Y + 6, r: 4, class: "mini-low" }) : null,
          h("svg:text", { x: X + w / 2, y: Y + 76, "text-anchor": "middle", class: "dcal-mean" }, measured ? gl(x.sensor.mean) : "–"),
          x.date === selected ? h("svg:rect", { x: X - 1, y: Y - 2, width: w + 2, height: ROW - 2, rx: 6, class: "dcal-cursor" }) : null);
      })));
    const x = days.find(z => z.date === selected);
    plot.setAttribute("aria-valuemax", days.length);
    plot.setAttribute("aria-valuenow", days.indexOf(x) + 1);
    plot.setAttribute("aria-valuetext", `${fmtDate(x.date)}: ${x.sensor.n ? glu(x.sensor.mean) + ", " : ""}${words(x)}`);
    detail.replaceChildren(h("span", {}, h("b", {}, fmtDate(x.date)), " · ", words(x)),
      h("a", { href: insightHref("timeline", { days: 7, date: x.date }) + "&mode=day" }, C("open")));
  };
  const pick = date => { if (shown().some(x => x.date === date)) { selected = date; draw(); } };
  plot.addEventListener("click", e => {
    const box = plot.getBoundingClientRect(), days = shown(), from = addDays(days[0].date, -weekdayIndex(days[0].date));
    const row = Math.floor((e.clientY - box.top - HEAD) / ROW), column = Math.max(0, Math.min(6, Math.floor((e.clientX - box.left) / (box.width / 7))));
    if (row >= 0) pick(addDays(from, row * 7 + column));
  });
  plot.addEventListener("keydown", e => {
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key], days = shown();
    const next = e.key === "Home" ? days[0].date : e.key === "End" ? days.at(-1).date : move ? addDays(selected, move) : null;
    if (!next) return;
    e.preventDefault();
    pick(next);
  });
  measured(plot, w => { width = w; draw(); });

  const more = weeks > WEEKS ? h("button", { type: "button", class: "btn secondary small", "aria-expanded": "false", onclick: () => {
    all = !all;
    if (!shown().some(x => x.date === selected)) selected = start.date;
    more.textContent = label();
    more.setAttribute("aria-expanded", String(all));
    draw();
  } }) : null;
  const label = () => all ? C("less", { n: WEEKS }) : C("more", { n: weeks });
  if (more) more.textContent = label();
  const means = weekendMeans(rows), key = (cls, text) => h("span", {}, h("i", { class: cls }), text);
  return h("section", { class: "card dcal" }, h("h2", {}, C("title"), " ", info("days.calendar", C("title"))),
    means ? h("p", {}, C("compare", { weekday: gl(means[0]), weekend: glu(means[1]) })) : null,
    h("p", { class: "small muted" }, C("intro", { unit: unitLabel() }), rows.some(x => x.sensor.n && x.measuredSlots / 96 < FULL) ? " " + C("partial") : ""),
    plot,
    h("div", { class: "legend" }, h("span", {}, h("i", { style: "background:var(--target)" }), `${gl(s.low)}–${glu(s.high)}`),
      h("span", {}, h("i", { style: "background:var(--r-high)" }), C("high", { high: gl(s.high) })), key("dcal-dot", C("low", { low: gl(s.low) }))),
    detail, more);
}
