// Overzicht: every source on one screen. Key figures, what stands out (ranked by the server, with its
// evidence), and one picture in which each column is a day. Every part links to the screen with the details.
import { h, t, get, n, pct, gl, glu, gdiff, unitLabel, fmtDate, signed, notice, dayPartLabel, todayLocal } from "../lib.js";
import { info } from "../help.js";
import { insightHref } from "../navigation.js";
import { insightDays } from "../hub.js";
import { onLive } from "../live.js";
import { compassSection } from "./compass.js";
import { dayGrid, factorName } from "./day-grid.js";
import { gmiSection } from "./gmi.js";

const O = (key, params) => t("overview." + key, params);
const SHOWN = 4;

/** A change, or null when it is too small to show at this precision. */
const step = (v, text, digits) => Number(v.toFixed(digits)) === 0 ? null : text;
/** How a figure is written: value with unit, the change against the period before, and its screen. */
const FIGURES = {
  tir: { view: "dashboard", show: v => pct(v), diff: d => step(d * 100, O("points", { value: signed(d * 100, 0) }), 0), spark: d => d.tir, max: 1 },
  below: { view: "dashboard", show: v => pct(v, 1), diff: d => step(d * 100, O("points", { value: signed(d * 100, 1) }), 1), spark: d => d.below },
  mean: { view: "timeline", show: v => gl(v), unit: unitLabel, diff: d => step(d, `${d > 0 ? "+" : "−"}${gdiff(Math.abs(d))}`, 1), spark: d => d.mean },
  sleep: { view: "trend", show: v => n(v, 1), unit: () => O("unit.hours"), diff: d => step(d, signed(d, 1), 1), spark: d => d.sleep },
  hrv: { view: "trend", show: v => n(v, 0), unit: () => "ms", diff: d => step(d, signed(d, 0), 0), spark: d => d.hrv },
  training: { view: "sport", show: v => n(v, 0), unit: () => O("unit.week"), diff: d => step(d, signed(d, 0), 0), spark: d => d.training ?? 0 },
};
/** The screen with the details behind a finding. */
const VIEW = { lows: "timeline", highs: "timeline", changeTir: "dashboard", changeSleep: "trend", changeHrv: "trend", changeHr: "trend", weekend: "dagen",
  mealMove: "meals", mealPart: "meals", mealRank: "proeven", shortNight: "trend", lateMeal: "meals", morningRise: "morning", earlyRise: "morning",
  sportDrop: "sport-glucose", sportHard: "sport-glucose", hardNight: "sport", factor: "context", trial: "proeven" };

const amount = (unit, v) => unit === "tir" ? n(v, 0) + "%" : unit === "glucose" ? glu(v) : unit === "delta" ? `${gdiff(Math.abs(v))} ${unitLabel()}`
  : unit === "hours" ? `${n(v, 1)} ${O("unit.hours")}` : unit === "hrv" ? `${n(v, 0)} ms` : unit === "hr" ? `${n(v, 0)} ${O("unit.bpm")}` : n(v, 0);
/** A difference; shares differ in points, not in per cent. */
const gap = (unit, v) => unit === "tir" ? O("points", { value: n(Math.abs(v), 0) }) : amount(unit, Math.abs(v));
const hours = (from, to) => `${String(from).padStart(2, "0")}:00–${String(to % 24).padStart(2, "0")}:00`;

export function findingText(f, settings) {
  const p = { ...f.params, lowLimit: glu(settings.low), highLimit: glu(settings.high) };
  if (p.from !== undefined) p.block = hours(p.from, p.to);
  if (p.median !== undefined) p.median = amount("delta", p.median);
  if (p.part) p.part = dayPartLabel(p.part).toLowerCase();
  if (f.id === "factor") p.name = factorName(p.code, p.name);
  if (f.bars.length === 2 && f.unit) Object.assign(p, { a: amount(f.unit, f.bars[0].value), b: amount(f.unit, f.bars[1].value), na: f.bars[0].n, nb: f.bars[1].n });
  if (f.diff) p.diff = gap(f.unit, f.diff.value);
  return { title: O(`finding.${f.text}.title`, p), body: O(`finding.${f.text}.body`, p) };
}

function barName(f, b) {
  return b.label ?? (["breakfast", "lunch", "dinner", "snack"].includes(b.key) ? dayPartLabel(b.key) : O("bar." + b.key));
}
/** Two or more groups next to each other, from zero, with the number of observations. */
function bars(f) {
  if (f.bars.length < 2) return null;
  const max = f.unit === "tir" ? 100 : Math.max(...f.bars.map(b => Math.abs(b.value)));
  return h("dl", { class: "ov-bars" }, f.bars.map(b => [h("dt", {}, barName(f, b), h("small", {}, O("times", { count: b.n }))),
    h("dd", {}, h("span", { class: "ov-track" }, h("i", { style: `width:${Math.max(2, Math.abs(b.value) / max * 100)}%` })), h("b", {}, amount(f.unit, b.value)))]));
}

function findingCard(f, d, ctx, mark) {
  const { title, body } = findingText(f, d.settings);
  const inGrid = f.dates.filter(x => x >= d.from).length;
  return h("li", { class: `ov-finding ov-${f.tone}` },
    h("div", { class: "ov-tags" }, h("span", { class: "ov-theme" }, O("hub.theme." + f.theme)),
      f.tone === "neutral" ? null : h("span", { class: "ov-tone" }, O("tone." + f.tone)),
      h("span", { class: `ov-sure ov-sure-${f.certainty}` }, O("certainty." + f.certainty))),
    h("h3", {}, title), h("p", {}, body), bars(f),
    f.diff ? h("p", { class: "small muted" }, O(f.certainty === "clear" ? "intervalClear" : "interval", { low: signedGap(f.unit, f.diff.low), high: signedGap(f.unit, f.diff.high) })) : null,
    f.params.dose ? h("p", { class: "small muted" }, O("dose")) : null,
    h("div", { class: "ov-actions" }, h("a", { class: "btn secondary small", href: insightHref(VIEW[f.id], ctx) }, O("open")),
      inGrid ? h("button", { type: "button", class: "btn ghost small", onclick: () => mark(f, title) }, O("showDays", { count: inGrid })) : null));
}
const signedGap = (unit, v) => (v > 0 ? "+" : v < 0 ? "−" : "") + (unit === "tir" ? n(Math.abs(v), 0) : gap(unit, v));

function compared(f, def) {
  if (f.value === null) return O("tooFew");
  if (f.previous === null) return O("noPrevious");
  const value = def.diff(f.value - f.previous);
  return value ? O("change", { value }) : O("noChange");
}
function figure(f, d, ctx) {
  const def = FIGURES[f.key], values = d.grid.map(def.spark);
  return h("a", { class: "ov-figure", href: insightHref(def.view, ctx) },
    h("span", { class: "ov-label" }, O("figure." + f.key)),
    h("strong", {}, def.show(f.value), f.value !== null && def.unit ? h("small", {}, " " + def.unit()) : null),
    spark(values, def.max),
    h("small", { class: "muted" }, compared(f, def)));
}
/** One thin bar per day. Purely a shape: the numbers are in the day picture and behind the link. */
function spark(values, max) {
  const top = max ?? Math.max(...values.filter(v => v !== null), 0);
  const width = 100 / values.length;
  return h("svg:svg", { class: "ov-spark", viewBox: "0 0 100 24", preserveAspectRatio: "none", "aria-hidden": "true" },
    values.map((v, i) => v === null || !top ? null : h("svg:rect", { x: i * width + width * .12, width: width * .76, y: 24 - Math.max(1, v / top * 24), height: Math.max(1, v / top * 24) })));
}

/** One sentence that answers "how did it go", before any chart. */
function summary(d) {
  const tir = d.figures[0], total = d.findings.filter(f => f.tone === "attention").length;
  if (tir.value === null) return O("summary.none");
  if (!d.representative) return O("summary.partial", { value:pct(d.coverage), days:d.days });
  const parts = [O(tir.previous === null || !d.representative ? "summary.tir" : Math.abs(tir.value - tir.previous) < 0.02 ? "summary.same" : tir.value > tir.previous ? "summary.better" : "summary.worse",
    { days: d.days, value: pct(tir.value), diff: tir.previous === null ? "" : n(Math.abs(tir.value - tir.previous) * 100, 0) })];
  parts.push(total ? O("summary.attention", { count: total }) : O("summary.calm",{count:d.checked.filter(c=>c.status!=="few").length,total:d.checked.length}));
  return parts.join(" ");
}

function checkedList(d) {
  const row = c => h("li", {}, h("span", {}, O("check." + (c.id === "factor" ? "factor" : c.id), { name: factorName(c.label, d.labels[c.label]) })),
    h("small", {}, c.status === "few" ? O("checked.few", { have: c.have, need: c.need }) : O("checked." + c.status)));
  const order = { found: 0, none: 1, few: 2 };
  return h("details", { class: "more ov-checked" }, h("summary", {}, O("checked.title", { count: d.checked.length, found: d.checked.filter(c => c.status === "found").length })),
    h("p", { class: "small muted" }, O("checked.intro", { min: d.rules.minN, clear: d.rules.clearN })),
    h("ul", {}, [...d.checked].sort((a, b) => order[a.status] - order[b.status]).map(row)));
}

const GAP_LINK = { glucose: "#/gegevens", sleep: "#/gegevens", meals: "#/logboek", carbs: "#/momenten?kind=meal" };
function gaps(d) {
  if (!d.gaps.length) return null;
  return h("section", { class: "card ov-gaps" }, h("h2", {}, O("gaps.title")), h("p", { class: "small muted" }, O("gaps.intro")),
    h("ul", {}, d.gaps.map(g => h("li", {}, h("a", { href: GAP_LINK[g.key] }, O("gaps." + g.key, { count: g.missing, total: g.total }))))));
}

export async function overviewView(root, params) {
  const asked = Number(params.get("days")), days = [7, 28, 90].includes(asked) ? asked : insightDays(), date = params.get("date");
  const query = new URLSearchParams({ days, ...(date ? { date } : {}) });
  const body = h("div", { class: "ov-body" }), status = h("div", { role: "status" });
  const state = { selected: null, marked: null, all: false };
  let stamp = "";

  async function load() {
    const d = await get("/api/v1/overview?" + query);
    // A refresh without news leaves the page, the selected day and the scroll position alone.
    const next = JSON.stringify({ ...d, now: 0 });
    status.replaceChildren();
    if (next === stamp) return;
    stamp = next;
    paint(d);
  }
  function paint(d) {
    const ctx = { days, date: d.anchor, today: todayLocal() };
    const measured = d.grid.some(x => /[lihv]/.test(x.hours) || x.sleep !== null || x.training);
    const head = h("header", { class: "ov-head" }, h("h1", {}, O("title")), h("p", { class: "ov-summary" }, summary(d)),
      h("p", { class: "small muted" }, fmtDate(d.from), " – ", fmtDate(d.anchor), " · ", O("coverage", { value: pct(d.coverage) }), " · ", O("personal",{low:gl(d.settings.low),high:glu(d.settings.high)}),
        d.illDays ? " · " + O("ill", { count: d.illDays }) : "", " ", info("overview.period")));
    if (!measured) {
      body.replaceChildren(head, h("section", { class: "card empty" }, h("p", {}, O("empty")), h("a", { class: "btn small", href: "#/gegevens" }, O("emptyLink"))), compass);
      return;
    }
    const grid = dayGrid(d, state, ctx);
    const mark = (f, title) => {
      state.marked = { id: f.id + f.text + (f.params.code ?? ""), title, dates: f.dates };
      grid.redraw();
      grid.el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      grid.focus();
    };
    const list = h("ul", { class: "ov-findings" });
    const more = h("button", { type: "button", class: "btn secondary small", onclick: () => { state.all = !state.all; draw(); } });
    const draw = () => {
      list.replaceChildren(...(state.all ? d.findings : d.findings.slice(0, SHOWN)).map(f => findingCard(f, d, ctx, mark)));
      more.hidden = d.findings.length <= SHOWN;
      more.setAttribute("aria-expanded", String(state.all));
      more.textContent = state.all ? O("less") : O("more", { count: d.findings.length - SHOWN });
    };
    draw();
    body.replaceChildren(...[head,
      h("nav", { class: "ov-figures", "aria-label": O("figuresTitle") }, d.figures.map(f => figure(f, d, ctx))),
      h("section", { class: "ov-section" }, h("h2", {}, O("findings"), " ", info("overview.findings")),
        d.findings.length ? [list, more] : h("p", { class: "card muted" }, O("noFindings")), checkedList(d)),
      gmi.host, grid.el, gaps(d), compass,
      h("p", { class: "small muted" }, O("method"))].filter(Boolean));
  }
  const compass = compassSection(), gmi = gmiSection({ full: true, query: "?" + query });
  const wrap = h("div", { class: "overview" }, status, body);
  await load();
  void gmi.load();
  root.replaceChildren(wrap);
  onLive(wrap, async () => {
    if (wrap.contains(document.activeElement) && document.activeElement.matches("input, select, textarea")) return;
    try { await Promise.all([load(),compass.reload()]); } catch { status.replaceChildren(notice(t("personal.stale"), "warn")); }
  });
}
