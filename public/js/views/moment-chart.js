import { h, n, grams, glu, fmtMinute, fmtStamp, fmtDate, kindPill, kindLabel } from "../lib.js";
import { t, glucoseValue, glucoseDecimals, locale } from "../i18n.js";
import { I, minutesAt, clockAt } from "./insights.js";
import { displayCurve, gapAt, GRAPH_GAP } from "../sensor-curve.js";
import { guideLines } from "../change-context.js";
import { drawGaps } from "./signal-gaps.js";
import { drawFactors, factorKeys } from "./factor-layer.js";
import { activityBand, curveKey, drawSensor, glucoseGuide, quarters, trackCurve } from "./glucose-plot.js";
import { drawHeart } from "./heart-plot.js";
import { intervalPicker } from "./selection.js";
import { heartAt, lineAt, nearest } from "../suunto-cursor.js";
import { icon } from "../panel.js";
import { momentActions } from "./moment-actions.js";
import { TUBE_FOOT, recoveryAside, recoveryTube } from "./recovery.js";
import { recoveryAt } from "../recovery.js";
import { drawPrior, priorReading, priorValues } from "./comparison-plot.js";

const HR = k => t("sportglucose.timeline." + k);
export const hasPulse = d => !!(d?.watch.length || d?.training.length || d?.hours.length);

export function comparisonHref(e) {
  return "#/vergelijken?" + new URLSearchParams({ key:e.key, at:e.t });
}

export function intervalLink(interval, data, state) {
  if (!interval?.editable?.id) return null;
  const label = I("selection.zoomLabel");
  if (interval.start < data.from || interval.end > data.to)
    return h("a", {class:"btn secondary small", href:"#/vandaag?interval=" + interval.editable.id}, label);
  return h("button", {type:"button", class:"btn secondary small", "data-control":"ti-open-" + interval.editable.id, onclick:()=>{
    state.interval = {active:true,namedKey:interval.key};
    state.zoomInterval();
  }}, label);
}

export function momentLink(e) {
  if (e.activityId) return h("a", {class:"btn secondary small", href:"#/trainingen?id=" + e.activityId}, I("training"));
  return e.observed ? h("a", {class:"btn secondary small", "data-key":e.key, href:comparisonHref(e)}, I("compare")) : null;
}

const LANES = ["meal", "insulin", "exercise", "note"];
// Quiet reading aids on Today, in mmol/L. Not limits: no colour, zone or figure depends on them.
const REFERENCES = [6, 9];


/**
 * Plot real readings and events on one shared time axis. Tapping or focusing a
 * marker selects its event. Tapping the plot inspects the closest actual sample.
 */
export function curveChart(g, s, state, browsing, refresh, viewport = null) {
  const series = displayCurve(g.readings, g.curveMinutes, s, g.interruptions, quarters(g));
  const readings = series.samples;
  const glucoseAt = tm => lineAt(series, tm, GRAPH_GAP / 2);
  const pulse = state.heart && hasPulse(g.heart) ? g.heart : null;
  // Today draws little by default. What is not drawn stays in the details, the records and a selection.
  const calm = !!state.quiet, shown = k => state.layers.has(k), known = k => calm || shown(k);
  const peaks = !calm || shown("peaks");
  const activities = known("exercise") ? g.activities ?? [] : [];
  const intervals = (g.intervals ?? []).filter(p => known("note") || p.key === state.interval.namedKey);
  const byKey = new Map(intervals.map(p => [p.key,p]));
  const nowT = g.now ?? Date.now();
  const allEvents = g.events.map(e => e.exerciseEstimated && e.kind === "note" ? { ...e, kind: "exercise" } : e);
  const events = allEvents
    .filter(e => state.layers.has(e.kind) ||
      state.layers.has("insulin") && (e.bolus || e.basal || e.otherInsulin))
    .map(e => state.layers.has(e.kind) ? e : { ...e, kind: "insulin" });
  const selectedKey = state.key;
  const time = t => clockAt(t, g.timeZone);
  const lanes = LANES.filter((k) => events.some((e) => e.kind === k));
  // Recovery stands beside the plot, never in it. The drawing gets narrower instead of smaller, so its text keeps its size.
  const phone = matchMedia("(max-width:640px)").matches;
  const side = !state.recovery || !g.recovery ? null : !viewport && matchMedia("(min-width:1200px)").matches ? "aside" : "tube";
  const TUBE = phone ? 48 : 60;
  const W = viewport ? (viewport.width - (side ? TUBE : 0)) * viewport.zoom
    : phone ? (side ? 340 - TUBE : 340) : side === "aside" ? 520 : side ? 700 - TUBE : 700;
  const L = 34, R = pulse ? 33 : side ? 12 : 19, T = 35, GAP = viewport ? 7 : 13;
  const LANE = viewport?.height < 350 ? 22 : W < 400 ? 29 : 23;
  const foot = Math.max(GAP + lanes.length * LANE + 27, side === "tube" ? TUBE_FOOT : 0);
  const CH = viewport ? Math.max(114, viewport.height - T - foot)
    : W < 400 ? (calm ? 236 : 194) : calm ? 230 : 193;
  const iw = W - L - R;
  const cBottom = T + CH;
  const lTop = cBottom + GAP;
  const lBottom = lTop + lanes.length * LANE;
  const H = Math.max(lBottom + 27, side === "tube" ? cBottom + TUBE_FOOT : 0);
  const focus = viewport?.focus;
  const {from:t0, to:t1} = focus || g;
  const inView = tm => !focus || (tm >= t0 && tm <= t1);
  const vals = readings.map((r) => Math.max(r.v, r.mean ?? r.v));
  const past = state.prior && g.comparison?.matches.count ? g.comparison : null;
  const scans = state.scans ? g.scans ?? [] : [];
  for (const p of scans) vals.push(p.v);
  if (past) vals.push(...priorValues(past, nowT));
  const lines = guideLines(s);
  const yMax = Math.max(12, Math.ceil(Math.max(s.high + 1, lines.high + 1, ...vals) + 1));
  // Keep the original curve beyond the visible window. Clamping samples to
  // the zoom boundaries would draw false vertical lines at the edges.
  const x = (tm) => L + ((Math.min(Math.max(tm, g.from), g.to) - t0) / (t1 - t0)) * iw;
  const y = (v) => T + CH - (v / yMax) * CH;
  const interval = p => time(p.start) + "–" + time(p.end);
  const activityText = p => [p.label || kindLabel("exercise"), interval(p), p.estimated && I("estimate")].filter(Boolean).join(" · ");
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "group", class: calm ? "calm" : "",
    "aria-label": t("today.curve.aria") + (pulse ? " · " + HR("hr") + " (bpm)" : "") });
  svg.append(h("svg:rect", { class: "band", x: L, width: iw, y: y(s.high), height: y(s.low) - y(s.high) }));
  if (shown("exercise")) for (const p of activities) activityBand(svg, p, x, T, cBottom, nowT, activityText(p));
  if (shown("note")) for (const p of intervals) activityBand(svg, p, x, T, cBottom, nowT, p.label + " · " + interval(p), "ti-band");
  const levels = [lines.low, lines.high, yMax];
  const room = (v, space) => levels.every(l => Math.abs(l - v) * CH / yMax > space);
  const references = calm ? REFERENCES.filter(v => v !== lines.low && v !== lines.high) : [];
  for (const v of references) svg.append(h("svg:line", { class: "reference", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
  // The references and the edges of the green band come first, then round numbers where there is room.
  for (const v of [...references, s.low, s.high]) if (room(v, references.length ? 12 : 17)) levels.push(v);
  for (let v = 3; v < yMax; v += 3) if (room(v, 17)) levels.push(v);
  for (const v of levels) {
    if (!references.includes(v)) svg.append(h("svg:line", { class: v === lines.low ? "limit limit-low" : v === lines.high ? "limit limit-high" : "grid-line", x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    svg.append(h("svg:text", { x: L - 6, y: y(v) + 4, "text-anchor": "end" }, n(glucoseValue(v), glucoseDecimals())));
  }
  if (state.layers.has("sleep")) for (const p of g.sleep) {
    svg.append(h("svg:rect", { class: "gp-asleep", x: x(p.from), y: T, width: x(p.to) - x(p.from), height: CH },
      h("svg:title", {}, I("sleep") + " · " + time(p.from) + "–" + time(p.to))));
  }
  const span = (t1 - t0) / 60_000;
  const ticks = viewport ? Math.max(2, Math.floor(iw / 64)) : W < 400 ? 4 : 7;
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440, 2880].find(v => v >= (span - .001) / ticks) ?? 4320;
  const unit = step * 60_000;
  for (let tm = t0 + ((step - minutesAt(t0, g.timeZone) % step) % step) * 60_000 - (t0 % 60_000); tm <= t1; tm += unit) {
    if (tm < t0) continue;
    const midnight = minutesAt(tm, g.timeZone) === 0;
    svg.append(h("svg:line", { class: midnight ? "midnight" : "hour-line", x1: x(tm), x2: x(tm), y1: T, y2: lBottom }));
    const stamp = new Date(tm).toLocaleDateString(locale(), { timeZone: g.timeZone, weekday: "short", day: "numeric" });
    svg.append(h("svg:text", { x: x(tm), y: H - 8, "text-anchor": x(tm) > W - 23 ? "end" : "middle", class: midnight ? "tl-tick strong" : "tl-tick" },
      midnight && tm > t0 && tm < t1 ? stamp : time(tm)));
  }
  // In "only today" the rest of the day is still to come: shade it, so empty is not read as "no data".
  if (nowT < t1) svg.append(h("svg:rect", { class: "future", x: x(nowT), width: x(t1) - x(nowT), y: T, height: lBottom - T }));
  const key = curveKey(series, state.raw, peaks) ?? h("div", { class: "gp-curve-key small" });
  const positions = new Set((series.quarter ?? readings).map(r => r.t));
  if (g.focusAt != null) {
    const start = x(g.focusAt);
    svg.append(h("svg:line", { class:"moment-start", x1:start, x2:start, y1:T, y2:cBottom }));
    key.append(h("span", { class:"moment-start-label" }, I("start") + " " + time(g.focusAt)));
  }
  if (past) drawPrior(svg, key, past, x, y, nowT, state.spread);
  if (scans.length) {
    key.append(h("span", {class:"moment-scan-label"}, t("training.legend.scan")));
    for (const p of scans) {
      positions.add(p.t);
      svg.append(h("svg:circle",{class:"moment-scan",cx:x(p.t),cy:y(p.v),r:3.3},
        h("svg:title",{},time(p.t) + " · " + glu(p.v))));
    }
  }
  let yH;
  // On Today the heart rate line is an average, like the glucose line. The measured line layer shows the readings.
  const heartMeans = calm && !state.raw ? new Map() : null;
  if (pulse) {
    const points = [...pulse.watch, ...pulse.training.flatMap(w => w.points)];
    const values = [...points, ...pulse.hours].map(p => p.v);
    const low = Math.max(0, Math.floor((Math.min(55, ...values) - 5) / 10) * 10);
    const high = Math.ceil((Math.max(95, ...values) + 5) / 10) * 10;
    yH = v => cBottom - CH * (v - low) / (high - low);
    for (const v of [low, (low + high) / 2, high]) {
      svg.append(h("svg:text", { x: W - R + 5, y: yH(v) + 4, class: "sg-heart-text" }, n(v, 0)));
    }
    drawHeart(svg, { ...pulse, now: nowT }, x, yH, interval, heartMeans);
    if (points.length) key.append(h("span", { class: "sg-pulse-key" }, HR("hr") + (heartMeans ? " · " + I("heartMean") : "") + " · bpm"));
    if (pulse.hours.length) key.append(h("span", { class: "gp-hour-key" }, HR("hr") + " · " + HR("hour") + " · bpm"));
    for (const p of points) positions.add(p.t);
    for (const p of pulse.hours) positions.add(Math.max(t0, p.start));
  }
  const times = [...positions].filter(inView).sort((a, b) => a - b);
  drawFactors(svg, g.factors, x, T, cBottom, nowT, calm ? shown("factor") : undefined);
  drawGaps(svg, g.interruptions, x, T, cBottom, g.timeZone);
  drawSensor(svg, series, x, y, s, g.timeZone, state.raw, false, peaks);

  const guide = glucoseGuide(svg, { width: W, top: T, axis: lBottom, x, y, yH, time });

  const detail = h("p", { class: "tl-detail small", "aria-live": "polite" }, events.length ? t("today.curve.tapHint") : t("today.curve.noEvents"));
  // Today leaves out the instruction; the help of the chart explains the gestures.
  const idle = !times.length ? I("noSample") : state.quiet ? "" : I("drag");
  const nearby = h("div", { class: "tl-choices", role: "group", "aria-label": t("today.curve.nearby"), hidden: true });
  const stamp = (e) => `${e.localDate === g.today ? "" : fmtDate(e.localDate) + " "}${fmtMinute(e.localMinute)}`;
  const describe = (e) => [stamp(e), kindLabel(e.kind), e.description].filter(Boolean).join(" · ");
  const marks = new Map();
  // Directly below the plot, and on a phone pinned above the tab bar while something is selected, so an answer
  // to a tap is never below the fold.
  const info = h("div", { class: "tl-info" });
  const showInfo = on => info.classList.toggle("on", on);
  const scrub = h("input", {
    class: "gp-scrub", type: "range", min: 0, max: Math.max(0, times.length - 1),
    value: Math.max(0, times.length - 1), step: 1, "aria-label": I("inspect")
  });
  // An hourly aggregate is an interval and never gets a dot.
  function showPoint(tm) {
    const r = glucoseAt(tm);
    const { hr, source, highResolution } = pulse ? heartAt(pulse, tm) : {};
    guide.select(tm, r, source === "hour" ? null : hr);
    const stamp = fmtStamp(tm, "weekday", g.timeZone);
    const glucose = !r ? I("noSample") : r.t === tm ? glu(r.v) :
      t("today.curve.readingAt", { value: glu(r.v), time: time(r.t) });
    const activity = activities.find(p => p.start <= tm && tm < p.end);
    const annotations = intervals.filter(p => p.start <= tm && tm <= p.end).map(p => p.label);
    const title = [stamp, glucose, activity && activityText(activity), ...annotations].filter(Boolean).join(" · ");
    const mean = r?.mean == null ? "" : " · " + I("meanFive") + " " + glu(r.mean);
    const heart = !pulse ? "" : HR("hr") + " · " + (hr ?
      [n(hr.v, 0) + " bpm", highResolution ? I("hrSeconds") : HR(source),
        source === "hour" ? interval(hr) : time(hr.t) + (highResolution ? ":" + String(new Date(hr.t).getUTCSeconds()).padStart(2,"0") : "")].join(" · ") : HR("noReading")) +
      (hr && heartMeans?.has(hr.t) ? " · " + I("heartMean") + " " + n(heartMeans.get(hr.t), 0) : "");
    const rest = side ? recoveryAt(g.recovery, tm) : null;
    const recovery = !rest || rest.v === null ? "" : [t("recovery." + (g.recovery.measure === "bodyBattery" ? "bodyBattery" : "recovery")) + " " + n(rest.v, 0) + "%",
      rest.state && t("recovery.state.s" + rest.state).toLowerCase()].filter(Boolean).join(" · ");
    const index = times.indexOf(tm);
    const scan = nearest(scans, tm, 0);
    const extra = [scan ? t("training.legend.scan") + " · " + glu(scan.v) : "", past ? priorReading(past, tm, nowT) : ""].filter(Boolean).join(" · ");
    if (index >= 0) scrub.value = String(index);
    // An extreme is no stop on the quarter-hour line: leave the slider at the closest one.
    else if (r || hr) scrub.value = String(times.indexOf(nearest(times.map(t => ({ t })), r?.t ?? hr.t ?? Math.max(t0, hr.start), Infinity)?.t));
    scrub.setAttribute("aria-valuetext", [title + mean, heart, recovery, extra].filter(Boolean).join(" · "));
    return { title, mean, r, heart: [heart ? h("span", { class: "gp-pulse-detail" }, heart) : "", recovery ? h("span", { class: "rc-detail" }, recovery) : "", extra ? h("span", {class:"moment-prior-detail"}, extra) : ""] };
  }
  const more = h("div", { class: "gp-inspect-links" });
  let chosen = null;
  const choose = (e, keepChoices = false) => {
    showInfo(true);
    if (chosen) marks.get(chosen.key)?.classList.remove("on");
    state.key = e.key; state.cursor = null; browsing();
    chosen = e;
    more.replaceChildren();
    const zoom = e.key !== state.interval.namedKey && intervalLink(byKey.get(e.key),g,state);
    if (zoom) more.append(zoom);
    const link = e.key !== g.focusKey && momentLink(e);
    if (link) more.append(link);
    const actions = momentActions(e, refresh);
    if (actions) more.append(actions);
    marks.get(e.key)?.classList.add("on");
    const { r, heart } = showPoint(e.t);
    const activity = activities.find(p => p.key === e.key);
    detail.replaceChildren(
      h("span", { class: "num" }, stamp(e)), " ", kindPill(e.kind), " ", e.description || "",
      byKey.has(e.key) ? " · " + interval(byKey.get(e.key)) : "",
      activity ? " · " + interval(activity) + (activity.estimated ? " · " + I("estimate") : "") : "",
      ...eventFacts(e).map((f) => h("span", { class: "muted" }, ` · ${f}`)),
      r ? h("span", { class: "muted" }, ` · ${t("today.curve.readingAt", { value: glu(r.v), time: time(r.t) })}`) : "", ...heart);

    // On touch screens the larger hit areas of adjacent events overlap. Offer every candidate as a button.
    if (!keepChoices) {
      const px = svg.getBoundingClientRect().width || W;
      const radius = Math.max(24, 24 * W / px);
      const start = x(e.t), end = x(endOf(e) ?? e.t);
      const group = events.filter(other => other.kind === e.kind && x(other.t) <= end + radius &&
        x(endOf(other) ?? other.t) >= start - radius);
      nearby.hidden = group.length < 2;
      nearby.replaceChildren();
      if (!nearby.hidden) {
        nearby.append(h("span", { class: "small muted" }, t("today.curve.nearby")));
        for (const item of group) nearby.append(h("button", {
          type: "button", class: "btn secondary small", "data-key": item.key, onclick: () => choose(item, true),
        }, describe(item)));
      }
    }
    for (const button of nearby.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.key === e.key));
    }
  };

  const endOf = (e) => e.kind === "exercise" ? (e.endUtc ?? (e.exerciseMin ? e.t + e.exerciseMin * 60_000 : null)) : byKey.get(e.key)?.end;
  lanes.forEach((k, i) => {
    const cy = lTop + i * LANE + LANE / 2;
    svg.append(h("svg:line", { class: "tl-lane", x1: L, x2: W - R, y1: cy, y2: cy }));
    for (const e of events.filter((ev) => ev.kind === k)) {
      const end = endOf(e);
      if (focus && ((end ?? e.t) < t0 || e.t > t1)) continue;
      const label = describe(e);
      const mark = h("svg:g", {
        class: `tl-mark k-${k}`, "data-key": e.key, tabindex: 0, role: "button", "aria-label": label,
        onclick: (ev) => { ev.stopPropagation(); choose(e); }, onfocus: () => choose(e),
        onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); choose(e); } }
      },
        h("svg:title", {}, label),
        end && x(end) - x(e.t) > 6
          ? h("svg:rect", { x: x(e.t), y: cy - 5, width: x(end) - x(e.t), height: 10, rx: 5 })
          : h("svg:circle", { cx: x(e.t), cy, r: calm ? 5 : 6 }),
        // A wider invisible target, so a finger on a phone hits the moment.
        h("svg:rect", { class: "hit", x: x(e.t) - 12, y: cy - LANE / 2, width: Math.max(24, (end ? x(end) - x(e.t) : 0) + 24), height: LANE }));
      marks.set(e.key, mark);
      svg.append(mark);
    }
  });

  function inspect(tm, manual = true) {
    if (tm == null) return;
    showInfo(true);
    chosen = null;
    for (const mark of marks.values()) mark.classList.remove("on");
    state.cursor = tm; state.key = null; browsing();
    const { r, title, mean, heart } = showPoint(tm);
    more.replaceChildren();
    nearby.hidden = true;
    detail.replaceChildren(h("strong", {}, title),
      r ? h("span", { class: "muted" }, " · " + I(series.quarter?.includes(r) ? "line.quarterKey" : "sample") + mean) : "", ...heart);
    const near = events.filter(e => Math.abs(e.t - tm) <= 10 * 60_000 || e.t <= tm && (endOf(e) ?? 0) > tm);
    for (const e of near) more.append(h("button", { type: "button", class: "btn secondary small", onclick: () => choose(e) }, describe(e)));
    if (manual) detail.setAttribute("aria-live", "off");
  }
  function inspectPointer(pos, marked, preview) {
    const tm = marked ?? t0 + (pos - L) / iw * (t1 - t0);
    const outside = tm > nowT || tm < t0 || tm > t1;
    const closest = glucoseAt(tm);
    const { hr, source, highResolution } = pulse ? heartAt(pulse, tm) : {};
    if (preview) {
      if (outside) guide.preview(null);
      else guide.preview(tm, closest, source === "hour" ? null : hr);
      return;
    }
    const scan = nearest(scans, tm, Math.min(120000, (t1 - t0) * 5 / iw));
    if (!outside && !closest && !scan && gapAt(g.interruptions, tm)) return inspect(tm);
    if ((!closest && !hr && !scan) || outside) {
      showInfo(true);
      state.key = null; state.cursor = null; guide.select(outside ? null : tm);
      if (chosen) marks.get(chosen.key)?.classList.remove("on");
      nearby.hidden = true; more.replaceChildren();
      detail.textContent = I("noSample") + (pulse ? " · " + HR("hr") + " · " + HR("noReading") : "");
      return;
    }
    const pick = highResolution && (!closest || Math.abs(hr.t - tm) < Math.abs(closest.t - tm)) ? hr : closest;
    inspect(scan?.t ?? pick?.t ?? hr?.t ?? tm);
  }
  trackCurve(svg, {
    width: W, height: H, top: T, bottom: cBottom, dragging: on => { state.dragging = on; },
    pick: inspectPointer, restore: guide.restore,
  });
  scrub.addEventListener("input", () => inspect(times[scrub.valueAsNumber]));
  scrub.addEventListener("pointerdown", () => { state.dragging = true; });
  for (const name of ["pointerup", "pointercancel", "change", "blur", "lostpointercapture"]) scrub.addEventListener(name, () => { state.dragging = false; });
  const selected = selectedKey && events.find(e => e.key === selectedKey);
  if (selected && inView(selected.t)) choose(selected);
  else if (state.cursor !== null && inView(state.cursor)) {
    if (positions.has(state.cursor) || (state.cursor >= t0 && state.cursor < Math.min(t1, nowT) &&
      (gapAt(g.interruptions, state.cursor) || (pulse && heartAt(pulse, state.cursor).hr)))) inspect(state.cursor, false);
    else {
      // After a change of line, or when a live value became history, stay at the closest point of the line.
      const r = state.cursor >= t0 && state.cursor <= t1 ? glucoseAt(state.cursor) : null;
      if (r) inspect(r.t, false);
      else { state.cursor = null; detail.textContent = I("noSample"); }
    }
  } else detail.textContent = idle;
  const close = h("button", { type: "button", class: "gp-icon-btn tl-close", "data-control": "tl-close", "aria-label": t("common.close"), onclick: () => {
    if (chosen) marks.get(chosen.key)?.classList.remove("on");
    chosen = null; state.key = null; state.cursor = null;
    guide.select(null);
    nearby.hidden = true; more.replaceChildren();
    detail.textContent = idle;
    showInfo(false);
  } }, icon("close"));
  info.append(detail, close, nearby, more);
  const legend = h("div", { class: "tl-legend small" }, lanes.map(k => kindPill(k)),
    shown("exercise") && activities.length && !lanes.includes("exercise") ? kindPill("exercise") : null,
    state.layers.has("sleep") && g.sleep.length ? h("span", { class: "pill gp-sleep-tag" }, I("sleep")) : null);
  const extremes = !focus && readings.length > 1 && series.low.v !== series.high.v ?
    h("div", { class: "gp-extremes" }, ["low", "high"].map(key => {
      const r = series[key];
      return h("button", {
        type: "button", class: "gp-extreme", "data-extreme": key, onclick: () => inspect(r.t, false),
        "aria-label": I(key) + " " + glu(r.v) + " · " + fmtStamp(r.t, "weekday", g.timeZone)
      }, h("span", {}, I(key)), h("strong", {}, glu(r.v)), h("span", {}, time(r.t)));
    })) : null;
  const blocks = new Set(activities.map(p => p.key));
  const picker = intervalPicker(svg, {
    state: state.interval, width: W, height: H, top: T, axis: lBottom, x,
    from:g.from, until:Math.min(nowT,g.to), timeZone:g.timeZone, samples:readings, interruptions:g.interruptions,
    zoomInterval:state.zoomInterval, focused:!!focus,
    pulse: pulse ? [...pulse.watch, ...pulse.training.flatMap(w => w.points)] : [],
    periods: [
      ...activities.map(p => ({ ...p, kind: "exercise",
        label: (p.label || kindLabel("exercise")) + (p.estimated ? " · " + I("estimate") : "") })),
      ...(known("sleep") ? g.sleep.map(p => ({ start: p.from, end: p.to, kind: "sleep", label: I("sleep") })) : []),
    ],
    intervals, dayEntries:known("note") ? g.dayEntries : [], refresh, recognise:known("note"), onSelection:state.showLogged,
    live:state.ideas && !g.pinned && !g.offline && !g.live?.failed && g.latest && nowT-g.latest.t<=5*60000 ? g : null,
    moments: (calm ? allEvents : events).filter(e => !byKey.has(e.key) && (e.kind !== "exercise" || !blocks.has(e.key)))
      .map(e => ({ t: e.t, label: [kindLabel(e.kind), e.description].filter(Boolean).join(" · ") })),
    dragging: on => { state.dragging = on; },
  });
  // A note that already has its own button here is not listed a second time as a factor.
  const listed = new Set([...intervals, ...(known("note") ? g.dayEntries ?? [] : [])].map(p => p.key));
  const factors = factorKeys(g.factors?.filter(f => !listed.has(f.key)), g.timeZone, nowT, calm || undefined);
  const plot = !side ? svg : h("div", { class: "rc-beside rc-with-" + side }, svg,
    side === "aside" ? recoveryAside(g) : recoveryTube(g, { width: TUBE, height: H, top: T, bottom: cBottom }));
  if (side === "tube") svg.style.flexGrow = String(W);
  const chart = h("div", { class: "chart today-chart" },
    h("div", { class: "ti-tools" }, key.childElementCount ? key : null, picker.toggle),
    state.quiet ? null : [picker.days, factors], plot, info, picker.panel, picker.recent, state.quiet ? null : picker.labels,
    h("div", { class: "ti-single" }, times.length > 1 ? scrub : null, extremes, legend));
  return { chart, gapList:picker.gapList, records:state.quiet ? [picker.days, picker.labels, factors].filter(Boolean) : [] };
}

function eventFacts(e) {
  const facts = [];
  if (e.carbs) facts.push(`${grams(e.carbs)} ${t("common.unit.carbs")} ${t("today.curve.carbs")}`);
  if (e.bolus) facts.push(`${n(e.bolus, 1)} ${t("common.unit.insulin")} ${t("today.curve.bolus")}`);
  if (e.basal) facts.push(`${n(e.basal, 1)} ${t("common.unit.insulin")} ${t("today.curve.basal")}`);
  if (e.otherInsulin) facts.push(`${n(e.otherInsulin, 1)} ${t("common.unit.insulin")}`);
  if (e.exerciseMin) facts.push(`${e.exerciseMin} ${t("common.unit.minutes")}`);
  return facts;
}
