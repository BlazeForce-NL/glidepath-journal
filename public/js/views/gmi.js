// GMI as the headline: a gauge with the target, whether time in range and lows are in order as well, and the
// course. The server judges (src/analytics/gmi.ts); a low GMI with many lows is never shown as a success.
import { h, t, get, n, pct, gl, glu, fmtDate, fmtStamp, notice } from "../lib.js";
import { getUnit } from "../i18n.js";
import { info } from "../help.js";
import { onLive } from "../live.js";
import { insightDays } from "../hub.js";
import { insightHref } from "../navigation.js";
import { editTarget } from "./care.js";
import { measured } from "./glucose-picture.js";

const G = (key, params) => t("dashboard.gmi." + key, params);
const percent = v => 3.31 + 0.02392 * 18.016 * (v - 12.71) / 4.70587;
/** mg/dL users know GMI as a percentage, mmol/L users as mmol/mol (docs/i18n-server.md). */
const asPercent = () => getUnit() === "mgdl";
const short = v => asPercent() ? n(percent(v), 1) : n(v, 0);
const long = v => asPercent() ? n(percent(v), 1) + "%" : n(v, 0) + " mmol/mol";
const other = v => asPercent() ? n(v, 0) + " mmol/mol" : n(percent(v), 1) + "%";
/** The difference between the values as shown, so 55 against 53 is always 2. */
const gap = (a, b) => asPercent() ? G("points", { value: n(Math.abs(+percent(a).toFixed(1) - +percent(b).toFixed(1)), 1) }) : n(Math.abs(Math.round(a) - Math.round(b)), 0) + " mmol/mol";

const CX = 120, CY = 116, R = 92;
function gauge(d) {
  const target = d.target.value, now = d.current?.mmolMol ?? null, from = Math.min(35, target - 8), to = Math.max(75, target + 12);
  const part = v => Math.max(0, Math.min(1, (v - from) / (to - from)));
  const at = (v, r = R) => { const a = Math.PI * (1 - part(v)); return [CX + r * Math.cos(a), CY - r * Math.sin(a)].map(x => x.toFixed(1)).join(" "); };
  const arc = (a, b, cls) => h("svg:path", { d: `M${at(a)}A${R} ${R} 0 0 1 ${at(b)}`, class: cls });
  const words = G("target." + (d.target.own ? "own" : "general"), { value: long(target) });
  const [x, y] = now === null ? [] : at(now).split(" ");
  const label = at(target, R + 18).split(" ");
  return h("div", { class: "gmi-gauge" }, h("svg:svg", { viewBox: "0 0 240 158", role: "img", "aria-label": G("aria", { value: now === null ? "–" : long(now), target: words, from: long(from), to: long(to) }) },
    arc(from, target, "gmi-low"), arc(target, Math.min(to, target + 10), "gmi-mid"), arc(Math.min(to, target + 10), to, "gmi-high"),
    h("svg:path", { d: `M${at(target, R - 11)}L${at(target, R + 11)}`, class: "gmi-tick" }), h("svg:text", { x: label[0], y: label[1] }, short(target)),
    now === null ? null : h("svg:g", { class: "gmi-turn", style: `--gmi-from:${(-180 * part(now)).toFixed(0)}deg` }, h("svg:circle", { cx: x, cy: y, r: 9, class: "gmi-needle" })),
    h("svg:text", { x: CX, y: CY - 8, class: "gmi-value" }, now === null ? "–" : short(now)),
    now === null ? null : h("svg:text", { x: CX, y: CY + 12, class: "gmi-unit" }, `${asPercent() ? "%" : "mmol/mol"} · ${other(now)}`),
    h("svg:text", { x: CX, y: CY + 36 }, words)));
}

function words(d) {
  const c = d.current, target = G("targetName." + (d.target.own ? "own" : "general"));
  if (!c) return [G("head.wait"), G("text.wait", { have: n(d.measured.days, 0), need: n(d.measured.need, 0) })];
  const p = { target, tir: pct(c.tir), below: pct(c.below, 1), low: glu(3.9), diff: gap(c.mmolMol, d.target.value) };
  const key = d.state === "lows" ? c.gmiOk ? "lowsReached" : "lowsAbove" : d.state === "above" && c.mmolMol - d.target.value < 3.5 ? "aboveClose" : d.state;
  return [G("head." + d.state, p), G("text." + key, p)];
}

function checks(d) {
  const c = d.current, row = (key, value, goal, ok) => h("li", { class: ok ? "gmi-ok" : "gmi-not" }, h("span", {}, G("checks." + key)), h("b", {}, value), h("small", {}, goal),
    h("span", { class: "gmi-mark" }, h("span", { "aria-hidden": "true" }, ok ? "✓ " : "○ "), G(ok ? "checks.ok" : "checks.not")));
  return h("ul", { class: "gmi-checks", "aria-label": G("checks.label") },
    row("gmi", short(c.mmolMol) + (asPercent() ? "%" : ""), G("checks.gmiGoal", { value: short(d.target.value) }), c.gmiOk),
    row("tir", pct(c.tir), G("checks.tirGoal"), c.tirOk), row("low", pct(c.below, 1), G("checks.lowGoal"), c.lowOk));
}

function changed(d) {
  const c = d.change, last = d.trend.at(-1);
  if (!c) return null;
  // One step on the scale is within the noise of two weeks.
  const base = last.mmolMol - c.mmolMol, same = Math.abs(c.mmolMol) < 1.5;
  return G("change." + (same ? "same" : c.mmolMol < 0 ? "down" : "up"), { diff: gap(last.mmolMol, base), date: fmtDate(c.since, false) });
}

function course(d) {
  const points = d.trend;
  if (points.length < 3) return h("div", { class: "gmi-course" }, h("h3", {}, G("trend.title")), h("p", { class: "small muted" }, G("trend.few")));
  const first = points[0], last = points.at(-1), day = p => Date.parse(p.date + "T00:00:00Z") / 864e5, T = 14, H = 116, L = 32, RIGHT = 44;
  const values = [...points.map(p => p.mmolMol), d.target.value], lo = Math.floor(Math.min(...values) - 2), hi = Math.ceil(Math.max(...values) + 2);
  const plot = h("div", { class: "gmi-plot", role: "img", "aria-label": G("trend.aria", { from: fmtDate(first.date, false), first: long(first.mmolMol), to: fmtDate(last.date, false), last: long(last.mmolMol) }) });
  measured(plot, width => {
    const x = p => L + (day(p) - day(first)) / Math.max(1, day(last) - day(first)) * (width - L - RIGHT), y = v => T + (hi - v) / (hi - lo) * H;
    // A gap in the measurements is a gap in the line.
    const line = points.map((p, i) => `${i && day(p) - day(points[i - 1]) === 1 ? "L" : "M"}${x(p).toFixed(1)} ${y(p.mmolMol).toFixed(1)}`).join("");
    plot.replaceChildren(h("svg:svg", { viewBox: `0 0 ${width} ${T + H + 22}`, width, height: T + H + 22, "aria-hidden": "true" },
      h("svg:rect", { x: L, y: y(d.target.value), width: width - L - RIGHT, height: T + H - y(d.target.value), class: "gmi-zone" }),
      h("svg:line", { x1: L, x2: width - RIGHT, y1: y(d.target.value), y2: y(d.target.value), class: "gmi-limit" }),
      h("svg:text", { x: L - 5, y: y(d.target.value) + 4, "text-anchor": "end" }, short(d.target.value)),
      h("svg:path", { d: line, class: "gmi-line" }), h("svg:circle", { cx: x(last), cy: y(last.mmolMol), r: 4.5 }),
      h("svg:text", { x: x(last) + 9, y: y(last.mmolMol) + 4, class: "gmi-end" }, short(last.mmolMol)),
      h("svg:text", { x: L, y: T + H + 17 }, fmtDate(first.date, false)), h("svg:text", { x: width - RIGHT, y: T + H + 17, "text-anchor": "end" }, fmtDate(last.date, false))));
  });
  return h("div", { class: "gmi-course" }, h("h3", {}, G("trend.title")), plot, h("p", { class: "small muted" }, G("trend.note")));
}

export function gmiCard(d, { full = false, reload } = {}) {
  const c = d.current, [head, text] = words(d), problem = h("div", { role: "alert" });
  const target = h("button", { type: "button", onclick: async () => {
    problem.replaceChildren();
    try { editTarget((await get("/api/v1/care")).labs.find(l => l.test === "hba1c"), reload); } catch (e) { problem.replaceChildren(notice(e.message, "warn")); }
  } }, G(d.target.own ? "changeTarget" : "setTarget"));
  const extra = [d.state === "all" && d.streak >= 3 ? G("streak", { n: n(d.streak, 0) }) : null, changed(d)].filter(Boolean).join(" ");
  return h("section", { class: `card gmi gmi-${d.state}${full ? " gmi-full" : ""}`, "aria-label": G("title") },
    gauge(d),
    h("div", { class: "gmi-top" }, h("h2", { class: "gmi-title" }, G("title"), " ", info("dashboard.gmi", "GMI")),
      c ? h("p", { class:"small muted" }, G("span", { days:n(c.days,0), from:fmtDate(c.from,false), to:fmtDate(c.to,false) }), " · ", G("standardRange",{low:gl(3.9),high:glu(10)}), c.whole?"":" · "+G("why")) : null,
      h("p", { class: "gmi-head" }, head),
      c && !full ? h("p", { class: "small muted gmi-sub" }, `${long(c.mmolMol)} · ${other(c.mmolMol)}`) : null),
    h("div", { class: "gmi-body" }, h("p", {}, text), c ? checks(d) : null, full && extra ? h("p", {}, extra) : null,
      c ? h("p", { class: "small muted" }, G(full ? "note" : "noteShort")) : null,
      full && d.lab ? h("p", { class: "small muted" }, G("lab", { value: long(d.lab.value), date: fmtStamp(Date.parse(d.lab.date + "T12:00:00Z"), "dateLong", "UTC") })) : null,
      h("div", { class: "gmi-links" }, full ? null : h("a", { href: insightHref("overview", { days: insightDays() }) }, G("more")), target), problem),
    full ? course(d) : null);
}

/** One line for Today; the gauge, the checks and the course are one tap away in Inzichten. */
function gmiLine(d) {
  const c = d.current;
  return h("a", { class: `life-row gmi-line gmi-${d.state}`, href: insightHref("overview", { days: insightDays() }) },
    h("strong", { class: "gmi-dot" }, c ? short(c.mmolMol) : "–"),
    h("span", {}, h("strong", {}, "GMI · " + words(d)[0]), c ? h("small", { class: "muted" }, `${fmtDate(c.from,false)} – ${fmtDate(c.to,false)} · ${pct(c.tir)} ${G("checks.tir").toLowerCase()} · ${pct(c.below, 1)} ${G("checks.low").toLowerCase()}`) : null),
    h("span", { "aria-hidden": "true" }, "›"));
}

/** Loads by itself, so it never holds up or blocks the screen around it. */
export function gmiSection({ full = false, line = false, query }) {
  const host = h("div", { class: "gmi-host" });
  let stamp = "";
  const load = async () => {
    try {
      const d = await get("/api/v1/gmi" + query), next = JSON.stringify(d);
      if (next === stamp) return;
      stamp = next;
      host.replaceChildren(line ? gmiLine(d) : gmiCard(d, { full, reload: load }));
    } catch { /* Keep what is there. */ }
  };
  onLive(host, load);
  return { host, load };
}
