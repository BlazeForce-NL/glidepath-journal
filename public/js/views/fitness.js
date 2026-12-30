// The Progress, Recovery and Daily tabs of Sport & recovery: fitness, form, sleep, HRV, heart rate, steps and energy
// over time. Data: /api/v1/fitness (src/analytics/fitness.ts). Descriptive only, no advice.
import { h, n, signed, fmtDate, addDays } from "../lib.js";
import { t } from "../i18n.js";
import { info } from "../help.js";

const F = (key, params) => t("fitness." + key, params);
const known = (xs) => xs.filter((x) => x !== null && x !== undefined);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const heading = (key) => h("h2", {}, F(key + ".title"), " ", info("fitness." + key));
/** Above this many days a chart shows the mean per week. */
const DAILY_MAX = 100;

/** One row per day, or per seven days for a long period. An unfinished day stays out of a weekly mean. `running`: the values of today still grow. */
function rowsOf(days, running = false) {
  const size = days.length > DAILY_MAX ? 7 : 1, rows = [];
  for (let i = days.length; i > 0; i -= size) {
    const part = days.slice(Math.max(0, i - size), i), first = part[0].date, last = part.at(-1).date;
    const whole = size > 1 ? part.filter((x) => !x.partial) : part;
    rows.unshift({
      days: part, label: fmtDate(first, false),
      tip: size > 1 ? F("weekOf", { from: fmtDate(first, false), to: fmtDate(last, false) }) : fmtDate(last) + (running && part[0].partial ? " · " + F("soFar") : ""),
      v: (key) => mean(known(whole.map((x) => x[key]))),
    });
  }
  return rows;
}

function scale(values, { min, max }) {
  let lo = min ?? Math.min(...values), hi = max ?? Math.max(...values);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) [lo, hi] = [0, 1];
  if (hi - lo < 1) hi = lo + 1;
  const raw = (hi - lo) / 4, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((k) => k >= raw - 1e-9);
  if (min === undefined) lo = Math.floor(lo / step) * step;
  if (max === undefined) hi = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) ticks.push(Math.abs(v) < 1e-9 ? 0 : v);
  return { lo, hi, ticks, digits: Number.isInteger(step) ? 0 : 1 };
}

/**
 * One chart for all of these: bars (stacked), ranges, lines and dots on one axis. Tap the chart or use the slider
 * for the values of a day. `c` is the colour class (fx-1 and on), and a missing value stays a gap.
 */
function chart({ rows, series, band = null, guides = [], min, max, aria, wide = false }) {
  const W = matchMedia("(max-width:640px)").matches ? 340 : wide && matchMedia("(min-width:1100px)").matches ? 1000 : 640, H = 210, L = 38, right = W - 8, T = 12, B = H - 28;
  const stacks = rows.map((_, i) => series.filter((s) => s.kind === "bar").reduce((a, s) => a + (s.values[i] ?? 0), 0));
  const all = known([...series.flatMap((s) => (s.kind === "bar" ? [] : s.kind === "range" ? s.values.flatMap((x) => x ?? []) : s.values)),
    ...(series.some((s) => s.kind === "bar") ? [0, ...stacks, ...series.flatMap((s) => (s.kind === "bar" ? known(s.values).filter((x) => x < 0) : []))] : []),
    ...(band ? [...band.low, ...band.high] : []), ...guides.map((g) => g.v)]);
  const { lo, hi, ticks, digits } = scale(all, { min, max });
  const slot = (right - L) / rows.length, bar = Math.max(1.5, Math.min(26, slot * .66)), cx = (i) => L + slot * (i + .5);
  const y = (v) => B - (B - T) * (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo);
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": aria });
  const mark = h("svg:rect", { class: "rc-mark", y: T - 4, width: slot, height: B - T + 8 });
  svg.append(mark);
  for (const v of ticks) svg.append(h("svg:line", { class: "grid-line", x1: L, x2: right, y1: y(v), y2: y(v) }), h("svg:text", { x: L - 5, y: y(v) + 4, "text-anchor": "end" }, n(v, digits)));
  const segments = (ok) => rows.reduce((out, _, i) => {
    if (!ok(i)) out.push([]); else out.at(-1).push(i);
    return out;
  }, [[]]).filter((x) => x.length);
  if (band) for (const s of segments((i) => band.low[i] !== null && band.high[i] !== null)) {
    const edge = (list, vs) => list.map((i) => `${cx(i)},${y(vs[i])}`);
    svg.append(h("svg:path", { class: "fx-band", d: s.length > 1 ? `M${edge(s, band.high).join("L")}L${edge([...s].reverse(), band.low).join("L")}Z` : `M${cx(s[0]) - bar / 2},${y(band.high[s[0]])}h${bar}V${y(band.low[s[0]])}h${-bar}Z` }));
  }
  const every = Math.ceil(rows.length / (W < 400 ? 5 : 9));
  rows.forEach((r, i) => {
    if (i % every === 0) svg.append(h("svg:text", { x: cx(i), y: H - 8, "text-anchor": "middle" }, r.label));
    let base = 0;
    for (const s of series) {
      const v = s.values[i];
      if (v === null || v === undefined) continue;
      if (s.kind === "bar" && v) {
        const top = y(Math.max(base, base + v)), foot = y(Math.min(base, base + v));
        svg.append(h("svg:rect", { class: "fx-fill " + (s.tone?.(v) ?? s.c), x: cx(i) - bar / 2, width: bar, y: top, height: Math.max(1, foot - top) }));
        base += v;
      }
      if (s.kind === "range") svg.append(h("svg:rect", { class: "fx-soft " + s.c, x: cx(i) - bar / 2, width: bar, y: y(v[1]), height: Math.max(2, y(v[0]) - y(v[1])), rx: Math.min(4, bar / 2) }));
    }
  });
  for (const g of guides) svg.append(h("svg:line", { class: "fx-guide", x1: L, x2: right, y1: y(g.v), y2: y(g.v) }), g.label ? h("svg:text", { class: "fx-guide-label", x: right, y: y(g.v) - 5, "text-anchor": "end" }, g.label) : "");
  for (const s of series) {
    const has = (i) => s.values[i] !== null && s.values[i] !== undefined;
    if (s.kind === "line") for (const part of segments(has)) svg.append(part.length > 1
      ? h("svg:path", { class: "fx-line " + s.c, d: "M" + part.map((i) => `${cx(i)},${y(s.values[i])}`).join("L") })
      : h("svg:circle", { class: "fx-fill " + s.c, cx: cx(part[0]), cy: y(s.values[part[0]]), r: 3 }));
    if (s.kind === "dot") rows.forEach((_, i) => { if (has(i)) svg.append(h("svg:circle", { class: (s.open?.(i) ? "fx-open " : "fx-fill ") + s.c, cx: cx(i), cy: y(s.values[i]), r: Math.max(2, Math.min(4, slot / 2.4)) })); });
  }
  const readout = h("p", { class: "small rc-readout", "aria-live": "polite" });
  const slider = h("input", { class: "gp-scrub", type: "range", min: 0, max: rows.length - 1, step: 1, "aria-label": aria });
  function pick(i) {
    mark.setAttribute("x", L + slot * i);
    slider.value = String(i);
    const text = [rows[i].tip, ...series.map((s) => (s.values[i] === null || s.values[i] === undefined ? `${s.label} –` : `${s.label} ${s.fmt(s.values[i], i)}`))].join(" · ");
    readout.textContent = text;
    slider.setAttribute("aria-valuetext", text);
  }
  const lastKnown = rows.findLastIndex((_, i) => series.some((s) => s.values[i] !== null && s.values[i] !== undefined));
  pick(lastKnown < 0 ? rows.length - 1 : lastKnown);
  svg.addEventListener("click", (e) => {
    const box = svg.getBoundingClientRect();
    pick(Math.max(0, Math.min(rows.length - 1, Math.floor(((e.clientX - box.left) * W / box.width - L) / slot))));
  });
  slider.addEventListener("input", () => pick(slider.valueAsNumber));
  return [h("div", { class: "chart rc-chart fx-chart" }, svg), slider, readout,
    series.length < 2 && !band ? null : h("div", { class: "legend" }, series.map((s) => h("span", {}, h("i", { class: (s.kind === "range" ? "fx-soft " : "") + s.c }), s.label)), band ? h("span", {}, h("i", { class: "fx-band" }), band.label) : null)];
}

function card(key, lead, draw, empty, note) {
  return h("section", { class: "card fx-card" }, heading(key), lead ? h("p", { class: "small fx-lead" }, lead) : null,
    draw ?? h("p", { class: "muted" }, empty ?? F("tooFew")), note ? h("p", { class: "small muted" }, note) : null);
}
function tile(key, value, unit, sub) {
  return h("div", { class: "tile" }, h("div", { class: "label" }, F(key + ".short"), " ", info("fitness." + key)),
    h("div", { class: "value" }, value, unit ? h("small", {}, unit) : null), sub ? h("div", { class: "sub" }, sub) : null);
}
const some = (rows, ...keys) => rows.some((r) => keys.some((k) => r.v(k) !== null));
const column = (rows, key) => rows.map((r) => r.v(key));
const last = (days, key) => days.findLast((d) => d[key] !== null) ?? null;
const hours = (v) => F("hoursMin", { h: Math.floor(Math.round(v * 60) / 60), m: String(Math.round(v * 60) % 60).padStart(2, "0") });

/** Form as a share of the own fitness level, in plain words. Only "far above" is a common boundary. */
function formWord(pct) {
  return F("form.is." + (pct < -30 ? "far" : pct < -10 ? "above" : pct <= 5 ? "even" : pct <= 20 ? "fresh" : "rest"));
}

export function progressTab(d) {
  const { days } = d, rows = rowsOf(days);
  const fit = last(days, "fitness"), form = last(days, "formPct"), change = last(days, "change7"), vo2 = d.vo2max;
  const vo = new Map();
  for (const x of vo2) vo.set(x.date, x.value);
  const vRows = rowsOf(days.map((x) => ({ ...x, vo2: vo.get(x.date) ?? null })));
  return h("div", { class: "stack" },
    h("div", { class: "tiles" },
      tile("level", fit ? n(fit.fitness, 0) : "–", null, fit ? fmtDate(fit.date) : F("tooFewShort")),
      tile("form", form ? `${signed(form.formPct, 0)}%` : "–", null, form ? formWord(form.formPct) : F("tooFewShort")),
      tile("change", change ? signed(change.change7, 1) : "–", null, change ? F("change.sub") : F("tooFewShort")),
      tile("vo2max", vo2.length ? n(vo2.at(-1).value, 0) : "–", null, vo2.length ? fmtDate(vo2.at(-1).date) : F("vo2max.none"))),
    d.build.building ? h("p", { class: "small muted fx-note" }, F("building", { days: d.build.days })) : null,
    h("div", { class: "grid grid-2" },
      card("level", null, some(rows, "fitness", "fatigue") ? chart({ rows, min: 0, aria: F("level.title"), series: [
        { kind: "line", c: "fx-2", label: F("fatigue.short"), values: column(rows, "fatigue"), fmt: (v) => n(v, 0) },
        { kind: "line", c: "fx-1", label: F("level.short"), values: column(rows, "fitness"), fmt: (v) => n(v, 0) }] }) : null),
      card("form", form ? F("form.lead", { pct: signed(form.formPct, 0), word: formWord(form.formPct) }) : null, some(rows, "formPct") ? chart({ rows, aria: F("form.title"), guides: [{ v: 0 }, { v: -30, label: F("form.far") }], series: [
        { kind: "bar", c: "fx-1", tone: (v) => (v < -30 ? "fx-warn" : v < 0 ? "fx-2" : "fx-1"), label: F("form.short"), values: column(rows, "formPct"), fmt: (v) => `${signed(v, 0)}%, ${formWord(v)}` }] }) : null),
      card("change", null, some(rows, "change7") ? chart({ rows, aria: F("change.title"), guides: [{ v: 0 }], series: [
        { kind: "bar", c: "fx-1", tone: (v) => (v < 0 ? "fx-2" : "fx-1"), label: F("change.short"), values: column(rows, "change7"), fmt: (v) => signed(v, 1) }] }) : null),
      card("vo2max", null, vo2.length ? chart({ rows: vRows, aria: "VO2max", min: Math.min(...vo2.map((x) => x.value)) - 3, max: Math.max(...vo2.map((x) => x.value)) + 3, series: [
        { kind: "dot", c: "fx-1", label: "VO2max", values: column(vRows, "vo2"), fmt: (v) => n(v, 1) }] }) : null, F("vo2max.none"))));
}

const level = (v) => (v >= 70 ? "high" : v >= 40 ? "middle" : "low");

function statusCard(days) {
  const now = days.at(-1), v = now?.status ?? null;
  const part = (key, value) => h("div", { class: "fx-part" }, h("div", { class: "fx-part-head" }, h("span", {}, F("status.part." + key)), h("b", {}, now?.parts[key] == null ? "–" : `${n(now.parts[key], 0)}%`)),
    h("progress", { max: 100, value: now?.parts[key] ?? 0, "aria-label": F("status.part." + key) }), h("div", { class: "small muted" }, now?.parts[key] == null ? F("tooFewShort") : value()));
  return h("section", { class: "card fx-status" }, heading("status"),
    h("div", { class: "fx-now" }, h("strong", {}, v === null ? "–" : `${n(v, 0)}%`),
      h("div", {}, h("b", {}, v === null ? F("tooFewShort") : F("status.is." + level(v))), h("div", { class: "small muted" }, now ? fmtDate(now.date) : ""))),
    h("div", { class: "fx-parts" },
      part("hrv", () => F("status.hrv", { avg: n(now.hrv7, 0), low: n(now.hrvLow, 0), high: n(now.hrvHigh, 0) })),
      part("sleep", () => F("status.sleep", { avg: hours(now.sleep7) })),
      part("form", () => F("status.form", { pct: signed(now.formPct, 0), word: formWord(now.formPct) }))),
    h("p", { class: "small muted" }, F("status.own")));
}

export function recoveryTab(d, extra = {}) {
  const { days } = d, rows = rowsOf(days), slept = known(days.map((x) => x.sleepH)), fat = last(days, "fatigue"), now = days.at(-1);
  const feeling = (v) => `${n(v, Number.isInteger(v) ? 0 : 1)}/5`;
  return h("div", { class: "stack" }, statusCard(days),
    h("div", { class: "grid grid-2" },
      card("trend", null, some(rows, "status") ? chart({ rows, min: 0, max: 100, aria: F("trend.title"), series: [
        { kind: "line", c: "fx-1", label: F("status.short"), values: column(rows, "status"), fmt: (v) => `${n(v, 0)}%, ${F("status.is." + level(v)).toLowerCase()}` }] }) : null),
      card("sleep", slept.length ? F("sleep.lead", { avg: hours(mean(slept)), n: slept.length }) : null, slept.length ? chart({ rows, min: 0, aria: F("sleep.title"), guides: [{ v: 7, label: F("sleep.guide") }], series: [
        { kind: "bar", c: "fx-3", label: F("sleep.short"), values: column(rows, "sleepH"), fmt: hours },
        { kind: "line", c: "fx-1", label: F("week"), values: column(rows, "sleep7"), fmt: hours }] }) : null),
      card("hrv", now?.hrvLow != null ? F("hrv.lead", { avg: n(now.hrv7, 0), low: n(now.hrvLow, 0), high: n(now.hrvHigh, 0) }) : null, some(rows, "hrv") ? chart({ rows, aria: F("hrv.title"),
        band: { low: column(rows, "hrvLow"), high: column(rows, "hrvHigh"), label: F("hrv.band") }, series: [
          { kind: "dot", c: "fx-3", label: F("hrv.night"), values: column(rows, "hrv"), fmt: (v) => `${n(v, 0)} ms` },
          { kind: "line", c: "fx-1", label: F("week"), values: column(rows, "hrv7"), fmt: (v) => `${n(v, 0)} ms` }] }) : null),
      card("fatigue", fat ? F("fatigue.lead", { fatigue: n(fat.fatigue, 0), fitness: fat.fitness === null ? "–" : n(fat.fitness, 0) }) : null, some(rows, "fatigue", "load") ? chart({ rows, min: 0, aria: F("fatigue.title"), series: [
        { kind: "bar", c: "fx-3", label: F("fatigue.load"), values: column(rows, "load"), fmt: (v) => n(v, 0) },
        { kind: "line", c: "fx-2", label: F("fatigue.short"), values: column(rows, "fatigue"), fmt: (v) => n(v, 0) }] }) : null),
      h("section", { class: "card fx-card" }, heading("feeling"),
        some(rows, "feelTraining", "feelDay") ? chart({ rows, min: 1, max: 5, aria: F("feeling.title"), series: [
          { kind: "dot", c: "fx-1", label: F("feeling.training"), values: column(rows, "feelTraining"), fmt: feeling },
          { kind: "dot", c: "fx-2", label: F("feeling.day"), values: column(rows, "feelDay"), fmt: feeling }] }) : h("p", { class: "muted" }, F("feeling.none")),
        d.withoutFeeling.length ? h("p", { class: "small" }, F("feeling.missing"), " ", d.withoutFeeling.slice(0, 3).flatMap((w, i) => [i ? " · " : "", h("a", { href: `#/coach?workout=${w.id}&date=${w.date}` }, `${w.label} ${fmtDate(w.date, false)}`)])) : null),
      extra.sleepLow ?? null),
    extra.resources ?? null);
}

export function dailyTab(d) {
  const { days } = d, single = d.hours !== null, whole = days.length > 1 ? days.filter((x) => !x.partial) : days, rows = rowsOf(days, true);
  const avg = (key) => mean(known(whole.map((x) => x[key]))), at = (key, digits = 0) => (avg(key) === null ? "–" : n(avg(key), digits));
  const hr = known(whole.map((x) => x.hrAvg)).length, eaten = whole.filter((x) => x.eaten !== null), partial = eaten.filter((x) => x.eatenPartial).length;
  const kcal = (v) => `${n(v, 0)} kcal`;
  const per = single ? (days[0]?.partial ? F("soFar") : F("thisDay")) : F("perDay");
  const lows = known(whole.map((x) => x.hrMin)), highs = known(whole.map((x) => x.hrMax));
  const hourRows = single ? Array.from({ length: 24 }, (_, hour) => {
    const at = d.hours.filter((x) => x.hour === hour);
    return { label: String(hour).padStart(2, "0"), tip: `${String(hour).padStart(2, "0")}:00`, v: (key) => mean(known(at.map((x) => x[key]))) };
  }) : rows;
  const range = (r) => { const a = r.v("hrMin"), b = r.v("hrMax"); return a === null || b === null ? null : [a, b]; };
  const bpm = (v) => n(v, 0);
  const energyNote = [partial ? F("energy.partial", { n: partial, total: eaten.length }) + " " : "", F("energy.note"), " ",
    d.rest ? F("energy.rest_" + d.rest.source, { kcal: n(d.rest.kcal, 0) }) : [F("energy.noRest"), " ", h("a", { href: "#/lichaam" }, F("energy.addBody"))]];
  return h("div", { class: "stack" },
    h("div", { class: "tiles" },
      tile("heart", at("hrAvg"), hr ? F("bpm") : null, lows.length && highs.length ? F("heart.sub", { low: n(Math.min(...lows), 0), high: n(Math.max(...highs), 0) }) : null),
      tile("steps", at("steps"), null, per),
      tile("burned", at("kcalTotal"), "kcal", avg("kcalTotal") === null ? (d.rest ? F("tooFewShort") : F("burned.active", { n: at("kcalActive") })) : F("burned.sub", { n: at("kcalActive") })),
      tile("eaten", (single && partial ? "≥ " : "") + (eaten.length ? n(mean(eaten.map((x) => x.eaten)), 0) : "–"), "kcal", eaten.length ? single ? F("eaten.meals", { count: days[0].meals }) : F("eaten.sub", { n: eaten.length, total: whole.length }) : F("eaten.none"))),
    h("div", { class: "grid grid-2" },
      card("heart", null, some(hourRows, "hrAvg") ? chart({ rows: hourRows, aria: F("heart.title"), series: [
        { kind: "range", c: "fx-warn", label: F("heart.range"), values: hourRows.map(range), fmt: ([a, b]) => `${bpm(a)}–${bpm(b)}` },
        { kind: "line", c: "fx-warn", label: F("heart.mean"), values: column(hourRows, "hrAvg"), fmt: (v) => `${bpm(v)} ${F("bpm")}` }] }) : null, F("noWatch")),
      card("steps", null, some(hourRows, "steps") ? chart({ rows: hourRows, min: 0, aria: F("steps.title"), guides: !single && avg("steps") !== null ? [{ v: avg("steps"), label: F("mean", { v: at("steps") }) }] : [], series: [
        { kind: "bar", c: "fx-1", label: F("steps.short"), values: column(hourRows, "steps"), fmt: (v) => n(v, 0) }] }) : null, F("noWatch"))),
    single ? null : card("energy", null, some(rows, "kcalActive", "kcalTotal", "eaten") ? chart({ rows, min: 0, wide: true, aria: F("energy.title"), series: [
      { kind: "bar", c: "fx-3", label: F("energy.rest"), values: column(rows, "kcalRest"), fmt: kcal },
      { kind: "bar", c: "fx-1", label: F("energy.active"), values: rows.map((r) => r.v("kcalActive") ?? (r.v("kcalRest") === null ? r.v("kcalTotal") : null)), fmt: kcal },
      { kind: "dot", c: "fx-2", label: F("energy.eaten"), values: column(rows, "eaten"), open: (i) => rows[i].days.some((x) => x.eatenPartial), fmt: (v, i) => (rows[i].days.some((x) => x.eatenPartial) ? "≥ " : "") + kcal(v) }] }) : null, F("noWatch"), energyNote));
}

/** Days to load: progress and recovery say little about one day, so they show two weeks up to that day. */
export const trendFrom = (from, to) => (Date.parse(to) - Date.parse(from) < 2 * 864e5 ? addDays(to, -14) : from);
