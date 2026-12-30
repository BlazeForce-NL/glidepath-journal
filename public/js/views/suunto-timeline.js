import { sessionHref } from "./workout-review.js";
import { h, get, n, glu, gl, unitLabel, fmtStamp, fmtDate, fmtMinute, addDays, todayLocal, t, kindLabel } from "../lib.js";
import { displayCurve } from "../sensor-curve.js";
import { drawGaps } from "./signal-gaps.js";
import { drawFactors, factorKeys } from "./factor-layer.js";
import { guideLines } from "../change-context.js";
import { chartLayers, initialMomentLayers, momentLayers } from "./chart-layers.js";
import { chartViewer } from "./chart-viewer.js";
import { drawHeart } from "./heart-plot.js";
import { intervalPicker } from "./selection.js";
import { timelineAt } from "../suunto-cursor.js";
import { info } from "../help.js";
import { clockAt, I } from "./insights.js";
import { activityBand, drawSensor, glucoseGuide, quarterLayer, quarters, showMeasured, trackCurve } from "./glucose-plot.js";
import { watchLabel } from "../watch-brand.js";

const T = (k, params) => t("sportglucose.timeline." + k, params);
const MIN = 60000, HOUR = 60 * MIN;
const charts = new WeakMap();
const button = (text, action, attrs) => h("button", { class: "btn secondary small", type: "button", onclick: action, ...attrs }, text);

// The report refreshes every minute. Keep this interactive region mounted so
// that reading a past night, a training or a peak is not interrupted.
export function timelineCard(report, settings, previous, pick = {}) {
  const trainingOnly = pick.scope === "training";
  const length=Math.round((Date.parse(report.to)-Date.parse(report.from))/86400000);
  const days=[7,28,90].includes(length)?length:28;
  if (trainingOnly && !report.sessions.length) return null;
  const choices = trainingOnly ? ["training"] : ["night", "day", "training"];
  const existing = previous?.querySelector(".sg-timeline");
  if (existing && charts.has(existing)) {
    charts.get(existing)(report, settings);
    // followAnalysis inserts the refreshed siblings around the active chart.
    return pick.scope ? h("div", { "data-live-plot":true }) : null;
  }
  let mode = choices.includes(pick.mode) ? pick.mode : choices[0], date = pick.date || addDays(report.to, -1), sessions = report.sessions;
  let session = sessions.find(s=>s.id===pick.id)?.id ?? sessions[0]?.id, raw = showMeasured(), cursor = pick.at ?? null;
  if(mode==="training"&&!session) mode="night";
  let together = localStorage.getItem("glidepath.overlay") !== "split";
  const switchPlot=button("",()=>{
    together=!together;
    localStorage.setItem("glidepath.overlay",together?"combined":"split");
    draw();
  });
  let version = 0, data = null, dragging = false, width = 0, interval = {};
  const visible = initialMomentLayers();
  const rawLayer = h("label", { class:"check" },
    h("input", { type:"checkbox", checked:raw, "data-control":"original", onchange:e => {
      raw = e.target.checked;
      draw();
    } }), I("measuredLine"));
  const layers = chartLayers(draw, quarterLayer(draw), rawLayer, momentLayers(visible, draw));
  const status = h("div", { class: "muted small sg-message", role: "status" });
  const plot = h("div", { class: "sg-plot today-chart chart" });
  const selection = h("div", { class: "sg-select" });
  const earlier = button("‹", () => move(-1), { "aria-label": T("prev") });
  const later = button("›", () => move(1), { "aria-label": T("next") });
  const modes = h("div", { class: "gp-ranges sg-modes", role: "group", "aria-label": T("range") },
    choices.map(key => button(T(key), () => {
      if (mode === key) return;
      mode = key;
      change();
    }, { "data-mode": key })));
  const jump=h("div",{class:"review-actions"});
  const following = button(T("following"), () => {
    const next = sessions.find(s => s.id === session)?.nextDay.date;
    if (trainingOnly && next && next <= todayLocal()) {
      location.hash = sessionHref(session,"recovery",days);
      return;
    }
    if (!next || next >= report.to || next < report.from) return;
    date = next;
    mode = "night";
    change();
  }, { class: "btn ghost small sg-following" });
  const pickerNav = h("div", { class: "sg-pick" }, earlier, selection, later);
  const card = h("section", { class: "card sg-timeline" },
    h("div", { class: "card-head" },
      h("h2", {}, T(trainingOnly ? "trainingTitle" : "title"), " ", info("sportglucose.timeline")),
      trainingOnly ? null : modes),
    pickerNav,
    h("div",{class:"sg-tools"},switchPlot,layers),jump,status, plot, following);
  const viewer = chartViewer({host:card, plot, status, draw, busy:()=>dragging,
    options:[modes, pickerNav, switchPlot, layers.querySelector(".gp-layer-picks")]});

  function move(step) {
    if (mode === "training") session = sessions[sessions.findIndex(s => s.id === session) - step]?.id ?? session;
    else date = addDays(date, step);
    change();
  }
  function controls() {
    for (const b of modes.children) {
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
      b.disabled = b.dataset.mode === "training" && !sessions.length;
    }
    const training = mode === "training";
    const index = sessions.findIndex(s => s.id === session);
    const next = sessions[index]?.nextDay.date;
    jump.replaceChildren();
    if(training && sessions[index]){
      for(const id of sessions[index].workoutIds??[session]){
        jump.append(h("a",{class:"btn secondary small",href:sessionHref(id,"during",days)},t("sportglucose.chartLink")));
      }
      jump.append(h("a",{class:"btn secondary small",href:sessionHref(session,"compare",days)},t("overview.hub.view.sport-glucose")));
    }
    following.hidden = !training || !next || (trainingOnly ? next > todayLocal() : next >= report.to || next < report.from);
    earlier.disabled = training ? index >= sessions.length - 1 : date <= report.from;
    later.disabled = training ? index <= 0 : date >= addDays(report.to, -1);
    selection.replaceChildren(training ?
      h("select", { "data-wrap-selection":true, "aria-label": T("choose"), onchange: e => {
        session = Number(e.target.value);
        change();
      } }, sessions.map(s => h("option", { value: s.id, selected: s.id === session },
        fmtDate(s.localDate) + " · " + fmtMinute(s.localMinute) + " · " + s.label))) :
      h("label", {}, h("span", { class: "muted small" }, T(mode === "night" ? "wake" : "date")),
        h("input", { type: "date", min: report.from, max: addDays(report.to, -1), value: date,
          onchange: e => {
            if (!e.target.value || !e.target.validity.valid) { e.target.value = date; return; }
            date = e.target.value;
            change();
          } })));
  }
  function change() {
    if(trainingOnly && session && card.isConnected && location.hash.startsWith("#/sport-glucose")){
      const params=new URLSearchParams(location.hash.split("?")[1]);
      params.set("session",session);
      history.replaceState(history.state,"","#/sport-glucose?"+params);
    }
    cursor = data = null;
    interval = {};
    dragging = false;
    controls();
    plot.replaceChildren();
    void load();
  }
  function draw() {
    if (!data || dragging) return;
    const active = plot.contains(document.activeElement) ? document.activeElement?.dataset.control : null;
    switchPlot.textContent=t("personal."+(together?"split":"combine"));
    card.classList.toggle("sg-overlay",together);
    const viewport = viewer.size(data,interval);
    const body = renderPlot(data, settings, viewport ? viewport.width * viewport.zoom : width || 340, mode, raw, cursor, together, {
      height:viewport?.height,
      focus:viewport?.focus, zoomInterval:viewer.zoomInterval,
      interval,
      refresh: load,
      cursor: value => { cursor = value; },
      dragging: on => { dragging = on; },
      visible,
    });
    if (plot.querySelector("details.pi-detail[open]")) {
      const moments = body.querySelector("details.pi-detail");
      if (moments) moments.open = true;
    }
    plot.replaceChildren(body);
    viewer.update(data);
    if (active) plot.querySelector(`[data-control="${active}"]`)?.focus({ preventScroll: true });
  }
  async function load() {
    const current = ++version;
    if (!data) status.textContent = t("common.loading");
    const query = new URLSearchParams(mode === "training" ? { mode, id: session } : { mode, date });
    try {
      const result = await get("/api/v1/sport-glucose/timeline?" + query);
      if (current !== version) return;
      data = result;
      status.textContent = "";
      draw();
    } catch {
      if (current !== version) return;
      status.replaceChildren(T(data ? "stale" : "failed"), " ", button(T("retry"), load));
    }
  }
  const observer = new ResizeObserver(() => {
    if (!card.isConnected) { observer.disconnect(); return; }
    const next = Math.max(270, Math.min(960, Math.round(plot.getBoundingClientRect().width)));
    if (next !== width) {
      width = next;
      requestAnimationFrame(() => { if (card.isConnected && width === next) draw(); });
    }
  });
  observer.observe(plot);
  charts.set(card, (next, prefs) => {
    settings = prefs;
    if (dragging) return;
    const changed = sessions.length !== next.sessions.length ||
      sessions.some((s, i) => s.id !== next.sessions[i].id || s.startUtc !== next.sessions[i].startUtc);
    if (changed && !selection.contains(document.activeElement)) {
      sessions = next.sessions;
      if (!sessions.some(s => s.id === session)) session = sessions[0]?.id;
      if (mode === "training" && !session) mode = "night";
      controls();
    }
    void load();
  });
  change();
  return card;
}

function renderPlot(d, settings, W, mode, raw, selected, together, actions) {
  const series = displayCurve(d.readings, d.curveMinutes, settings, d.interruptions, quarters(d));
  const { samples } = series;
  const lineName = I(series.quarter ? "line.quarterKey" : series.averaged ? "meanFive" : "measuredLine");
  const { from, to } = actions.focus || d;
  const zone = d.timeZone;
  const time = ms => clockAt(ms, zone);
  const interval = p => time(p.start) + "–" + time(p.end);
  const stamp = ms => fmtStamp(ms, "weekday", zone);
  const sleeps = actions.visible.has("sleep") ? d.sleeps : [];
  const intervals = (d.intervals ?? []).filter(p => actions.visible.has("note") || p.key === actions.interval.namedKey);
  const workouts = (actions.visible.has("exercise") ? d.activities ?? d.workouts : []).map(p => ({
    ...p, label: (p.label || kindLabel("exercise")) + (p.estimated ? " · " + I("estimate") : ""),
    hr: d.workouts.find(w => w.ref === p.key)?.hr ?? p.hr,
  }));
  const timeline = { ...d, workouts, sleeps };
  const heart = [...d.watch, ...d.training.flatMap(w => w.points), ...d.hours].map(p => p.v);
  const L = 35, R = W - (together ? 34 : 17), iw = R - L, top = 36;
  // Keep the time axis and both scales on screen when the phone turns.
  const space = actions.height ? actions.height - top - 69 - 27 : 0;
  const bottom = actions.height
    ? together ? actions.height - 49 : top + Math.max(98, Math.round(space * .6))
    : together ? (W < 500 ? 240 : 285) : W < 500 ? 169 : 202;
  const band = bottom + 12, hrTop = together ? top : band + 57;
  const hrBottom = together ? bottom : hrTop + (actions.height ? Math.max(64,space - (bottom - top)) : W < 500 ? 91 : 118);
  const axis = together ? band+10 : hrBottom;
  const H = axis + 27;
  const x = t => L + iw * (Math.max(d.from, Math.min(d.to, t)) - from) / (to - from);
  const lines = guideLines(settings);
  const maxG = Math.ceil(Math.max(11, settings.high + 1, lines.high + 1, ...samples.map(r => Math.max(r.v, r.mean ?? r.v))) + 1);
  const floorG = together ? Math.max(0,Math.floor(Math.min(3,settings.low-1,...samples.map(p=>p.v)))) : 0;
  const yG = v => bottom - (v-floorG) * (bottom - top) / (maxG-floorG);
  const minH = Math.max(0, Math.floor((Math.min(55, ...heart) - 5) / 10) * 10);
  const maxH = Math.ceil((Math.max(mode==="training"?175:95, ...heart) + 5) / 10) * 10;
  const yH = v => hrBottom - (v - minH) * (hrBottom - hrTop) / (maxH - minH);
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": T("aria") });
  const put = (tag, attrs, ...items) => {
    const el = h("svg:" + tag, attrs, items);
    svg.append(el);
    return el;
  };
  const label = (text, x, y, cls = "", anchor = "start") =>
    put("text", { x, y, class: cls, "text-anchor": anchor }, text);
  const rule = (v, y, cls = "grid-line") => {
    put("line", { class: cls, x1: L, x2: R, y1: y, y2: y });
    label(v, L - 6, y + 4, "", "end");
  };
  const bandRect = (p, cls, y, height, text) => put("rect", {
    class: cls, x: x(p.start), width: Math.max(1, x(Math.min(d.now, p.end)) - x(p.start)), y, height, rx: 2,
  }, h("svg:title", {}, text + " · " + interval(p)));

  label(T("glucose") + " · " + unitLabel(), 0, 15, "sg-caption tl-heading");
  if (together) label(T("hr")+" · bpm", W-1,15,"sg-heart-text tl-heading","end");
  else {
    label(lineName, R + 12, 15, "sg-mean tl-heading", "end");
    label(T("hr") + " · bpm", 0, hrTop - 17, "sg-caption");
    label(d.brands?.length ? d.brands.map(watchLabel).join(" · ") : "", R + 12, hrTop - 17, "sg-heart-text", "end");
  }
  put("rect", { class: "band", x: L, y: yG(settings.high), width: iw, height: yG(settings.low) - yG(settings.high) });
  rule(gl(maxG), top);
  rule(gl(lines.high), yG(lines.high), "limit limit-high");
  rule(gl(lines.low), yG(lines.low), "limit limit-low");
  for (const v of [settings.low, settings.high]) {
    if ([lines.low, lines.high, maxG].every(l => Math.abs(yG(l) - yG(v)) > 17)) rule(gl(v), yG(v));
  }
  if (yG(settings.low) - yG(settings.high) > 40) {
    const mid = Math.round((settings.low + settings.high) / 2);
    rule(gl(mid), yG(mid));
  }
  for (const value of [minH, (minH + maxH) / 2, maxH]) {
    if (together) label(n(value,0),R+5,yH(value)+4,"sg-heart-text");
    else rule(n(value,0),yH(value));
  }

  // One clock axis. Time advances in UTC even on a night when the clocks change.
  const span = to - from;
  const steps = actions.height ? [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720] : [15, 30, 60, 120, 180, 240, 360, 720];
  const step = (steps.find(m => iw * m * MIN / span >= 51) ?? 720) * MIN;
  const start = from - from % MIN;
  const offset = (Number(time(start).slice(0, 2)) * HOUR + Number(time(start).slice(3, 5)) * MIN) % step;
  for (let tm = start + (step - offset) % step; tm <= to; tm += step) {
    if (tm < from) continue;
    put("line", { class: "hour-line", x1: x(tm), x2: x(tm), y1: top, y2: hrBottom });
    label(time(tm), x(tm), axis + 19, "tl-tick", x(tm) > W - 19 ? "end" : "middle");
  }
  if (d.now < to) for (const [y, end] of together ? [[top,bottom]] : [[top, bottom], [hrTop, hrBottom]]) {
    put("rect", { class: "future", x: x(d.now), width: R - x(d.now), y, height: end - y });
  }
  put("rect", { class: "sg-base", x: L, width: iw, y: band, height: 9, rx: 3 });
  for (const s of sleeps) {
    bandRect(s, "sg-sleep", band, 9, T(s.nap ? "nap" : "sleep"));
    bandRect(s, "sg-sleep sg-shade", hrTop, hrBottom - hrTop, T(s.nap ? "nap" : "sleep"));
  }
  for (const w of workouts) {
    bandRect(w, "sg-work", band, 9, w.label);
    activityBand(svg, w, x, top, bottom, d.now, w.label + " · " + interval(w));
    if (!together) bandRect(w, "sg-work sg-shade", hrTop, hrBottom - hrTop, w.label);
  }
  if (actions.visible.has("note")) for (const p of intervals) {
    activityBand(svg, p, x, top, bottom, d.now, p.label + " · " + interval(p), "ti-band");
    if (!together) bandRect(p, "ti-pulse-shade", hrTop, hrBottom - hrTop, p.label);
  }
  drawFactors(svg,d.factors,x,top,bottom,d.now);
  drawGaps(svg, d.interruptions, x, top, bottom, zone);
  drawSensor(svg, series, x, yG, settings, zone, raw);
  if (!samples.length) label(T("noGlucose"), L + iw / 2, bottom - 6, "sg-empty", "middle");

  const detailed = drawHeart(svg, d, x, yH, interval);
  if (!heart.length) label(T("noHr"), L + iw / 2, hrTop + 29, "sg-empty", "middle");

  const moments = (d.moments ?? []).filter(p => actions.visible.has(p.kind));
  for(const p of moments)put("circle",{"data-sample":p.t,cx:x(p.t),cy:band+4.5,r:4.5,class:"sg-event sg-event-"+p.kind},
    h("svg:title",{},time(p.t)+" · "+p.label));
  const guide = glucoseGuide(svg, { width: W, top, axis, x, y: yG, yH, time });
  const latest = Math.max(from, Math.min(to - 1, d.now));
  const scrub = h("input", { type: "range", class: "gp-scrub", min: 0, max: Math.floor((latest - from) / MIN),
    step: 1, "data-control": "cursor", "aria-label": T("inspect") });
  // Match the travel of the thumb to the available portion of the plot.
  scrub.style.marginLeft = `calc(${L / W * 100}% - 8px)`;
  scrub.style.width = `calc(${(x(latest) - L) / W * 100}% + 16px)`;
  const readout = h("div", { class: "sg-readout", "aria-live": "polite" });
  function inspect(value, manual = true) {
    const tm = Math.max(from, Math.min(latest, value));
    if (manual) actions.cursor(tm);
    const { glucose, hr, source, sleep, workout } = timelineAt(timeline, series, tm);
    const context = workout?.label ?? (sleep ? T(sleep.nap ? "nap" : "sleep") : "");
    const when = stamp(tm) + (context ? " · " + context : "");
    const hrLabel = !hr ? T("noReading") : source === "hour" ?
      T("hour") + " · " + interval(hr) : T(source) + " · " + time(hr.t);
    const actual = glucose ? T("measured") + " · " + time(glucose.t) : T("noReading");
    const mean = glucose?.mean != null ? I("meanFive") + " " + glu(glucose.mean).replace(" ", "\u00a0") : "";
    const hrValue = hr ? n(hr.v, 0) + " bpm" : "–";
    scrub.value = String(Math.round((tm - from) / MIN));
    scrub.setAttribute("aria-valuetext", [when, glu(glucose?.v), actual, mean, hrValue, hrLabel].filter(Boolean).join(" · "));
    guide.select(tm, glucose, source === "hour" ? null : hr, manual || selected != null);
    const fact = (name, value, desc, extra) => h("div", {},
      h("span", { class: "muted small" }, name),
      h("strong", {}, value), h("span", { class: "small" }, desc),
      extra ? h("span", { class: "muted small" }, extra) : null);
    readout.replaceChildren(h("div", { class: "sg-time" }, when),
      fact(T("glucose"), glu(glucose?.v), actual, mean),
      fact(T("hr"), hrValue, hrLabel, null));
  }
  scrub.addEventListener("input", () => inspect(from + Number(scrub.value) * MIN));
  scrub.addEventListener("pointerdown", e => {
    scrub.setPointerCapture(e.pointerId);
    actions.dragging(true);
  });
  trackCurve(svg, {
    width: W, height: H, top, bottom: axis, dragging: actions.dragging, restore: guide.restore,
    pick(pos, marked, preview) {
      const tm = marked ?? from + (pos - L) / iw * span;
      if (!preview) return inspect(tm);
      if (tm < from || tm > latest) return guide.preview(null);
      const { glucose, hr, source } = timelineAt(timeline, series, tm);
      guide.preview(tm, glucose, source === "hour" ? null : hr);
    },
  });
  for (const ev of ["pointerup", "pointercancel", "lostpointercapture"])
    scrub.addEventListener(ev, () => actions.dragging(false));
  // Night opens on a watch sample within a recorded sleep, when available.
  // Leave the actual observation times in the readout, even when they differ.
  const primary = mode === "training" ? d.workouts.at(-1)?.start : mode === "night"
    ? d.watch.findLast(p => d.sleeps.some(s => s.start <= p.t && p.t < s.end))?.t : null;
  const last = samples.at(-1)?.t ?? d.watch.at(-1)?.t ?? detailed.at(-1)?.t ?? d.hours.at(-1)?.start ?? latest;
  const inside = selected != null && selected >= from && selected <= to;
  inspect(actions.focus && !inside ? actions.focus.start : selected ?? primary ?? last, false);
  const marker = (name, p) => button(I(name) + " " + glu(p.v), () => inspect(p.t), { "data-control": name });
  const legend = (cls, text) => h("span", { class: cls }, text);
  const records = [
    ...sleeps.map(p => ({ ...p, kind: "sg-sleep-key", text: T(p.nap ? "nap" : "sleep") })),
    ...workouts.map(w => ({ ...w, kind: "sg-work-key", text: w.label })),
  ].sort((a,b) => a.start - b.start);
  const goTo = p => button([
    legend(p.kind, p.text), h("strong", {}, interval(p)),
    h("span", { class: "muted" }, [
      p.hr != null ? "Ø " + n(p.hr, 0) + " bpm" : "",
      p.hrv != null ? "HRV " + n(p.hrv, 0) + " ms" : "",
    ].filter(Boolean).join(" · ")),
  ], () => inspect(Math.max(p.start, from)), {
    "data-control": "period-" + p.start, class: "sg-record",
    "aria-label": p.text + " · " + stamp(p.start) + " – " + stamp(p.end),
  });
  const picker = intervalPicker(svg, {
    state: actions.interval, width: W, height: H, top, axis, x, from:d.from, until:Math.min(d.now,d.to),
    zoomInterval:actions.zoomInterval, focused:!!actions.focus,
    timeZone: zone, samples, interruptions:d.interruptions, pulse: [...d.watch, ...d.training.flatMap(w => w.points)],
    periods: records.map(p => ({ ...p, label: p.text, kind: p.kind === "sg-sleep-key" ? "sleep" : "exercise" })),
    moments: moments.filter(p => !workouts.some(w => w.start === p.t && (p.kind === "exercise" || w.estimated && p.kind === "note"))),
    dragging: actions.dragging,
    intervals, dayEntries:actions.visible.has("note") ? d.dayEntries : [],
    recognise:actions.visible.has("note"), refresh:actions.refresh,
  });
  return h("div", { class: "ti-timeline" },
    h("div", { class: "ti-tools" }, h("div", { class: "sg-legend small" },
      together ? legend("sg-sugar-key",lineName) : null,
      together ? legend("sg-pulse-key",T("hr")) : null,
      sleeps.length ? legend("sg-sleep-key", T("sleep")) : null,
      workouts.length ? legend("sg-work-key", T("training")) : null,
      d.hours.length ? legend("sg-hour-key", T("hour")) : null), picker.toggle),
    picker.days, factorKeys(d.factors,zone,d.now), together ? readout : null, svg, picker.panel, picker.labels, scrub, together ? null : readout,
    series.low && series.low.v !== series.high.v ?
      h("div", { class: "sg-jump" }, marker("low", series.low), marker("high", series.high)) : null,
    h("div", { class: "sg-records" }, records.map(goTo)),
    moments.length?h("details",{class:"pi-detail"},h("summary",{},t("personal.chartMoments")+" · "+moments.length),
      h("div",{class:"sg-records"},moments.map(p=>button([h("strong",{},time(p.t)),
        h("span",{},p.label,p.pending?" · "+t("personal.auto"):"")],()=>inspect(p.t),{class:"sg-record","data-control":"moment-"+p.t})))):null,
    !d.sleeps.length && mode === "night" ? h("p", { class: "small muted" }, T("noSleep")) : null,
    h("div", { class: "sg-note muted small" },
      d.synced ? T("sync", { time: stamp(d.synced) }) : T("noSync"),
      " · ", T("disclaimer")), picker.gapList);
}
