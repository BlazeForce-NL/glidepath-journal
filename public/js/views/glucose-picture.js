// The pictures at the top of the glucose figures: time in range (whole period and stacked per day), the average
// day and lows by hour of the day. Charts are drawn at their real width, so the text stays
// readable on a phone, and every column can be chosen by tap or arrow keys.
import { h, t, n, share, glu, gl, fmtDate, fmtMinute, unitLabel } from "../lib.js";
import { info } from "../help.js";
import { insightHref } from "../navigation.js";
import { profileChart, tirBar } from "../charts.js";

const P = (key, params) => t("dashboard.picture." + key, params);
const LEFT = 34, RIGHT = 6, TOP = 14, PLOT = 150, BOTTOM = 22;
/** From the bottom up, so lows always stand on the baseline. */
const ZONES = [["veryLow", "var(--r-vlow)"], ["low", "var(--r-low)"], ["inRange", "var(--r-in)"], ["high", "var(--r-high)"], ["veryHigh", "var(--r-vhigh)"]];

export function glucosePicture(d) {
  const card = (help, title, ...body) => h("section", { class: "card" }, h("h3", {}, title, " ", info("dashboard." + help, title)), ...body);
  const { stats, settings: s, quality: q, period } = d;
  return h("section", { class: "gpic", "aria-label": P("title") },
    card("tirBar", P("tir.title"), tirBar(stats, s, q.standardBands && q.representative), period.days > 1 ? perDay(d) : null),
    card("profile", period.kind === "day" ? P("profile.titleDay") : P("profile.title"), ...averageDay(d)),
    card("lowHours", P("lows.title"), ...lows(d)));
}

/** Redraws at the width the chart really gets. */
export function measured(el, draw) {
  let width = 0;
  const resize=new ResizeObserver(()=>{
    if(!el.isConnected){if(width)resize.disconnect();return;}
    if(el.clientWidth && el.clientWidth!==width)requestAnimationFrame(()=>{
      if(el.isConnected && el.clientWidth && el.clientWidth!==width)draw(width=el.clientWidth);
    });
  });
  resize.observe(el);
  return el;
}

/** Columns that can be chosen by click, tap or arrow keys. `column` draws one, `words` describes it, `detail` shows it. */
function columns({ count, start, aria, scale, column, label, words, detail, extra }) {
  let index = start, slot = 1, width = 0;
  const last = count - 1, plot = h("div", { class: "gpic-plot", role: "slider", tabindex: "0", "aria-label": aria, "aria-valuemin": 1, "aria-valuemax": count });
  const out = h("div", { class: "gpic-detail" });
  const y = share => TOP + PLOT * (1 - share);
  const draw = () => {
    slot = (width - LEFT - RIGHT) / count;
    const x = i => LEFT + i * slot, inner = Math.max(1, slot - (slot > 6 ? 2 : slot > 3 ? .5 : 0));
    plot.replaceChildren(h("svg:svg", { viewBox: `0 0 ${width} ${TOP + PLOT + BOTTOM}`, width, height: TOP + PLOT + BOTTOM, "aria-hidden": "true" },
      scale.map(([share, text]) => [h("svg:line", { x1: LEFT, x2: width - RIGHT, y1: y(share), y2: y(share), class: "gpic-grid" }),
        h("svg:text", { x: LEFT - 5, y: y(share) + 4, "text-anchor": "end" }, text)]),
      Array.from({ length: count }, (_, i) => column(i, x(i), inner, y)),
      Array.from({ length: count }, (_, i) => label(i, width)).map((z, i) => z && h("svg:text", { x: z.anchor === "start" ? x(i) : z.anchor === "end" ? x(i) + inner : x(i) + inner / 2, y: TOP + PLOT + 16, "text-anchor": z.anchor ?? "middle" }, z.text)),
      extra?.(y, width),
      h("svg:rect", { x: x(index) - 1.5, y: TOP - 2, width: inner + 3, height: PLOT + 4, rx: 2, class: "gpic-cursor" })));
    plot.setAttribute("aria-valuenow", index + 1);
    plot.setAttribute("aria-valuetext", words(index));
    out.replaceChildren(...detail(index).filter(Boolean));
  };
  const pick = i => { index = Math.max(0, Math.min(last, i)); draw(); };
  const at = e => pick(Math.floor((e.clientX - plot.getBoundingClientRect().left - LEFT) / slot));
  plot.addEventListener("click", at);
  plot.addEventListener("pointermove", e => { if (e.pointerType === "mouse" && e.buttons) at(e); });
  plot.addEventListener("keydown", e => {
    const move = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[e.key];
    const next = e.key === "Home" ? 0 : e.key === "End" ? last : move ? index + move : null;
    if (next === null) return;
    e.preventDefault();
    pick(next);
  });
  measured(plot, w => { width = w; draw(); });
  return [plot, out];
}

function perDay(d) {
  const days = d.picture.days, last = days.length - 1, pale = z => z.measured < .7;
  const below = z => z.shares.low + z.shares.veryLow, above = z => z.shares.high + z.shares.veryHigh;
  const words = z => z.shares ? `${share(z.shares.inRange)} ${P("tir.in")}, ${share(below(z))} ${P("tir.below")}, ${share(above(z))} ${P("tir.above")}` : P("tir.none");
  const start = days.findLastIndex(z => z.shares && !z.open);
  return h("div", { class: "gpic-days" }, h("h4", {}, P("tir.perDay")), h("p", { class: "small muted" }, P("tir.pick"), days.some(z => z.shares && pale(z)) ? " " + P("tir.faded") : ""),
    ...columns({
      count: days.length, start: start < 0 ? last : start, aria: P("tir.aria"), scale: [0, .5, 1].map(v => [v, `${n(v * 100, 0)}%`]),
      column: (i, x, width, y) => {
        const z = days[i];
        if (!z.shares) return null;
        let base = 0;
        return h("svg:g", { opacity: pale(z) ? .45 : 1 }, ZONES.map(([key, fill]) => {
          const from = base, v = z.shares[key];
          base += v;
          return v > 0 ? h("svg:rect", { x, width, y: y(base), height: Math.max(1, y(from) - y(base)), fill }) : null;
        }));
      },
      label: i => {
        if (days.length <= 7) return { text: fmtDate(days[i].date, false) };
        return i === 0 ? { text: fmtDate(days[i].date, false), anchor: "start" } : i === last ? { text: fmtDate(days[i].date, false), anchor: "end" }
          : i === Math.floor(last / 2) ? { text: fmtDate(days[i].date, false) } : null;
      },
      extra: (y, width) => d.quality.standardBands ? h("svg:line", { x1: LEFT, x2: width - RIGHT, y1: y(.7), y2: y(.7), class: "gpic-target" }) : null,
      words: i => `${fmtDate(days[i].date)}: ${words(days[i])}`,
      detail: i => {
        const z = days[i];
        return [h("span", {}, h("b", {}, fmtDate(z.date)), " ", words(z), z.shares && pale(z) ? ` (${P("tir.partial", { pct: share(z.measured) })})` : ""),
          h("a", { href: insightHref("timeline", { days: 7, date: z.date }) + "&mode=day" }, P("tir.timeline"))];
      },
    }),
    d.quality.standardBands ? h("div", { class: "legend" }, h("span", {}, h("i", { class: "gpic-target-key" }), P("tir.target"))) : null);
}

function averageDay(d) {
  const box = h("div", { class: "gpic-profile" });
  measured(box, width => box.replaceChildren(profileChart(d.profile, d.settings, { width, line: "mean", blocks: true })));
  const known = d.profile.filter(b => b.mean !== null && b.n >= 4);
  const note = h("p", { class: "small muted" }, P("profile.blocks", { unit: unitLabel() }));
  if (d.period.days === 1 || known.length < 24) return [note, box];
  const hi = known.reduce((a, b) => b.mean > a.mean ? b : a), lo = known.reduce((a, b) => b.mean < a.mean ? b : a);
  return [h("p", { class: "gpic-lead" }, P("profile.extremes", { hiTime: hi.time, hi: glu(hi.mean), loTime: lo.time, lo: glu(lo.mean) })), note, box];
}

function lows(d) {
  const { lows: z } = d.picture, s = d.settings, limit = glu(s.low), days = P("lows.noneDays", { count: z.measuredDays, n: n(z.measuredDays, 0) });
  if (!z.total) return [h("p", { class: "gpic-lead" }, P("lows.none", { limit }), " ", days),
    z.lowest ? h("p", { class: "muted" }, P("lows.lowest", { value: glu(z.lowest.value), date: fmtDate(z.lowest.date), time: fmtMinute(z.lowest.minute) })) : null];
  const top = Math.max(2, ...z.hours.map(x => x.low + x.veryLow)), hour = x => P("lows.hour", { from: fmtMinute(x * 60), to: fmtMinute((x + 1) % 24 * 60) });
  const total = x => P("lows.total", { count: x, n: n(x, 0) });
  const busiest = z.hours.reduce((a, b) => b.low + b.veryLow > a.low + a.veryLow ? b : a).hour;
  const words = x => x.low + x.veryLow ? total(x.low + x.veryLow) : P("lows.hourNone");
  return [
    h("p", { class: "gpic-lead" }, h("b", {}, total(z.total)), " ", P("lows.days", { count: z.days, n: n(z.days, 0) }), ". ", P("lows.night", { n: n(z.night, 0), limit: glu(s.veryLow), veryLow: n(z.veryLow, 0) })),
    h("p", { class: "small muted" }, P("lows.pick")),
    ...columns({
      count: 24, start: busiest, aria: P("lows.aria"), scale: [...new Set([0, Math.round(top / 2), top])].map(v => [v / top, n(v, 0)]),
      column: (i, x, width, y) => {
        const { low, veryLow } = z.hours[i], bar = (from, v, fill) => v ? h("svg:rect", { x, width, y: y((from + v) / top), height: y(from / top) - y((from + v) / top), fill }) : null;
        return [bar(0, veryLow, "var(--r-vlow)"), bar(veryLow, low, "var(--r-low)")];
      },
      label: i => i % 6 === 0 ? { text: String(i).padStart(2, "0"), anchor: "start" } : null,
      words: i => `${hour(i)}: ${words(z.hours[i])}`,
      detail: i => {
        const x = z.hours[i];
        return [h("span", {}, h("b", {}, hour(i)), " ", words(x)), x.dates.length ? h("span", { class: "gpic-dates" }, x.dates.slice(-8).reverse().map(date =>
          h("a", { href: insightHref("timeline", { days: 7, date }) + "&mode=day" }, fmtDate(date, false)))) : null];
      },
    }),
    h("div", { class: "legend" }, h("span", {}, h("i", { style: "background:var(--r-low)" }), P("lows.low", { from: gl(s.veryLow), to: limit })),
      h("span", {}, h("i", { style: "background:var(--r-vlow)" }), P("lows.veryLow", { limit: glu(s.veryLow) })))];
}
