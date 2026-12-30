import { h, t, n, glu, gl, gdelta, unitLabel, gdiff, fmtStamp, fmtDate, notice, send, grams, ago, gClass } from "../lib.js";
import { getLang, locale } from "../i18n.js";
import { onLive } from "../live.js";
import { liveCurve, connectionPanel, signalState } from "./sport-screen.js";
import { changeContext } from "../change-context.js";
import { watchLabel } from "../watch-brand.js";

export const I = (k, params) => t("insights." + k, params);
const clockCache = new Map();
export function clockAt(t, zone) {
  const key = locale() + zone;
  if (!clockCache.has(key)) clockCache.set(key, new Intl.DateTimeFormat(locale(), { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  return clockCache.get(key).format(new Date(t));
}
export function minutesAt(t, zone) {
  const [h, m] = clockAt(t, zone).split(":").map(Number);
  return h * 60 + m;
}
const small = (...text) => h("p", { class: "muted small" }, ...text);
const btn = (label, action, attrs = {}) => h("button", { type: "button", class: "btn secondary small", onclick: action, ...attrs }, label);
// DOM replaceChildren stringifies null. Keep optional content out of the text.
const fill = (node, ...items) => node.replaceChildren(...items.filter(x => x != null));
const fact = (label, value) => h("div", {}, h("span", { class: "muted small" }, label), h("strong", {}, value));
const ANGLE = { rising_fast: -90, rising: -45, stable: 0, falling: 45, falling_fast: 90 };
export const hasTrend = trend => Object.hasOwn(ANGLE, trend);
export function trendArrow(trend, className) {
  return h("svg:svg", { class: className, viewBox: "0 0 48 48", "aria-hidden": "true" },
    h("svg:path", { d: "M5 24H43 M27 8L43 24L27 40", transform: `rotate(${ANGLE[trend]} 24 24)`,
      fill: "none", stroke: "currentColor", "stroke-width": 4, "stroke-linecap": "round", "stroke-linejoin": "round" }));
}

export function trendCaption(g) {
  const trend = t("today.trend." + g.trend);
  return g.trendMinutes ? I("trendWindow", { trend, minutes: g.trendMinutes }) : trend;
}

// Shared appearance, separate freshness decisions. Exercise mode never
// renders the panel at all when the live connection or reading is stale.
export function glucosePanel(g, level, titleId, help, { note, aside } = {}) {
  const latest = g.latest;
  const current = level !== "unknown";
  const trend = current && hasTrend(g.trend) ? g.trend : null;
  return h("div", { class: "now-panel" },
    h("div", { class: "now-head" },
      h("h2", { id: titleId }, latest && !current ? I("lastReading") : t("today.now.glucose"), help),
      h("div", { class: "now-status" },
        current ? h("div", {}, h("span", { class: "now-range" }, t(`today.now.${level}`)), note ? h("span", { class: "now-since" }, note) : null) : null,
        aside)),
    latest ? [
      h("div", { class: "now-row" },
        h("strong", { class: "now-value" }, unitLabel()==="mg/dL" && latest.mg!=null ? n(latest.mg,0) : gl(latest.v)),
        h("div", { class: "now-unit" },
          trend ? trendArrow(trend, "now-arrow") : null,
          h("span", {}, unitLabel()))),
      h("div", { class: "now-caption" },
        trend ? h("span", { class: "now-trend" }, trendCaption(g)) : null,
        h("span", { class: "now-age" }, current && Date.now() - latest.t < 60_000
          ? t("today.now.justNow", { time: clockAt(latest.t, g.timeZone) })
          : t("today.now.measured", { ago: ago(latest.t), time: clockAt(latest.t, g.timeZone) }))),
    ] : h("p", {}, t("today.now.none")));
}

export function latestPulse(g) {
  const p = g.heart?.latest;
  const date = ms => fmtStamp(ms, "date", g.timeZone);
  const when = p && (date(p.t) === date(g.now) ? clockAt(p.t, g.timeZone) : fmtStamp(p.t, "weekday", g.timeZone));
  return h("div", { class: "gp-latest-pulse small" },
    h("strong", {}, I("heartLatest")),
    p ? h("strong", { class: "gp-pulse-value" }, n(p.v, 0) + " bpm") : null,
    h("span", { class: "muted" }, p
      ? [when, ago(p.t), watchLabel(p.provider), t("sportglucose.timeline." + p.source)].join(" · ")
      : I("heartMissing")));
}

export function changesBox(g, fresh, previous) {
  if (!fresh || g.live?.failed || g.offline || !g.changes?.length) return null;
  const heading = I("change", { unit: unitLabel() });
  const strip = h("div", { class: "gp-facts", role: "group", "aria-label": heading });
  const detail = h("div", { class: "gp-change-detail" });
  const selected = previous?.querySelector(".gp-change[aria-pressed=true]")?.dataset.minutes;
  const focused = previous?.querySelector(".gp-change:focus")?.dataset.minutes;
  if (previous?.querySelector(".gp-change-detail[data-asked]")) detail.dataset.asked = "";
  let initial;
  for (const change of g.changes) {
    const { minutes, delta, trend } = change;
    const ctx = hasTrend(trend) && changeContext(g.latest?.v, change, g.settings);
    const interval = minutes + " min";
    if (!ctx) {
      strip.append(h("div", { class: "gp-change unknown" },
        h("span", { class: "gp-change-time" }, interval), h("strong", {}, "–"),
        h("span", { class: "visually-hidden" }, I("noComparison"))));
      continue;
    }
    const path = gl(ctx.start) + " → " + gl(g.latest.v);
    const reason = I("context." + ctx.reason);
    // A flat arrow can still cover a noticeable change over a long period.
    let pace = trend;
    if (trend === "stable" && delta !== 0) pace = delta < 0 ? "slowDown" : "slowUp";
    const speed = I("pace." + pace);
    const label = [path, reason, speed].join(" · ");
    const arrow = pace.endsWith("_fast") ? "gp-change-arrow fast" : "gp-change-arrow";
    const tile = h("button", { type: "button", class: "gp-change " + ctx.tone,
      "data-minutes": minutes, title: label, "aria-label": [interval, gdelta(delta), unitLabel(), label].join(" "), onclick: select },
      h("span", { class: "gp-change-time" }, interval, trendArrow(trend, arrow)),
      h("strong", {}, gdelta(delta)));
    function select(event) {
      if (event) detail.dataset.asked = "";
      for (const b of strip.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === tile));
      fill(detail, h("span", { class: "gp-change-path" }, path), h("strong", {}, reason), h("span", {}, speed));
    }
    strip.append(tile);
    if (!initial || String(minutes) === selected) initial = select;
    if (String(minutes) === focused) queueMicrotask(() => tile.focus({ preventScroll: true }));
  }
  if (!initial) return h("div", { class: "gp-movement small muted" }, I("noComparison"));
  initial();
  return h("div", { class: "gp-movement" },
    h("div", { class: "gp-change-head small muted" }, heading,
      h("a", { href: "#/instellingen?section=glucose" }, I("limits"))), strip, detail);
}

export function comparisonFacts(data, state) {
  const body = h("div", { class:"gp-compare" });
  const a = data.actual, m = data.matches;
  const context = [data.kind === "exercise" ? I("trainingContext") : data.features.walk ? I("walk") : data.features.exercise ? I("movement") : I("noMove"),
  data.features.insulin ? I("insulin") : null, data.estimated ? I("estimate") : null].filter(Boolean).join(" · ");
  const groups = Object.entries(data.groups ?? {}).filter(([k, v]) => v.curve && (k === "smaller" || k === "larger" || data.groups.walk.curve && data.groups.rest.curve));
  const details = h("details", { open: state.criteria, ontoggle: ev => { state.criteria = ev.target.open; } },
    h("summary", {}, I("criteria")),
    small(I(data.kind === "meal" ? "mealRule" : "sportRule")), small(I("rule", { delta: gdiff(2) + " " + unitLabel() })),
    m.curve ? small(I("medianExplanation")) : null,
    data.reason ? null : small(I("excluded", data.excluded)),
    m.curve ? small(I("other", { exercise: data.withExercise, insulin: data.withInsulin }), " ", m.dates.map(x => fmtDate(x, false)).join(" · ")) : null);
  fill(body, small(fmtStamp(data.at, "weekday", data.zone), " · ", context),
    h("div", { class: "gp-facts" }, fact(I("high"), a.peak ? gl(a.peak.v) + " · " + clockAt(a.peak.t, data.zone) : "–"),
      fact(I("low"), a.low ? gl(a.low.v) + " · " + clockAt(a.low.t, data.zone) : "–"),
      data.returnAt ? fact(I("return", { delta: gdiff(0.5), unit: unitLabel() }), Math.round((data.returnAt - data.at) / 60000) + " min") : null),
    small(I("observed", { n: a.count, unit: unitLabel() }), data.ongoing ? " · " + I("soFar") : "", a.gap ? " · " + I("gap") : ""),
    data.reason ? notice(I("reason_" + data.reason)) : m.curve ? null :
      small(I(m.count === 0 ? "need" : "examples", { n: m.count })),
    groups.length ? h("div", { class: "gp-groups" }, h("h3", {}, I("groups")), groups.map(([k, v]) => small(I(k), " · ", I("prior", { n: v.count }), " · ", glu(v.curve[4].median)))) : null,
    details, small(I("caution")));
  return body;
}

// A display timer only. The watch remains the workout source, so finishing a
// display session cannot double-log a training. Nothing is persisted on disk.
let session = null;
export function sportDisplay(latest, showPulse, focus=false) {
  const L=(nl,en)=>getLang()==="nl"?nl:en;
  let signal=null,seq=0,windowMinutes=60,busy=false;
  const graph=h("div",{class:"gp-sport-graph"});
  const windows=[30,60,180].map(min=>btn(min===30?"30 min":min/60+L(" u"," h"),()=>{
    windowMinutes=min; previous="";draw();
  }));
  const chart=h("div",{class:"gp-sport-curve"},
    h("div",{class:"fc-flex"},h("strong",{},L("Minuutmetingen","Minute readings")),
      h("div",{class:"fc-switch"},windows)),graph);
  const connection=connectionPanel(()=>refresh());
  const focusButton=btn("",()=>{focus=!focus;setFocus();previous="";draw();});
  function setFocus(){
    modal.classList.toggle("gp-focus",focus);
    focusButton.textContent=focus?L("Details","Details"):L("Focus","Focus");
    focusButton.setAttribute("aria-pressed",String(focus));
    modal.scrollTop=0;
  }
  async function refresh(){
    if(busy||!modal.open||document.hidden||!navigator.onLine)return;
    const request=++seq;busy=true;
    try{
      const response=await fetch("/api/v1/sport-signal",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(9000)});
      const body=await response.json();
      if(request!==seq||!modal.open)return;
      signal=response.ok && body.state?body:{state:[401,403].includes(response.status)?"login":"unreachable"};
    }catch{if(request===seq)signal={state:"unreachable"};}
    finally{if(request===seq){busy=false;if(modal.open)draw();}}
  }
  const time = h("time", { class: "gp-elapsed" });
  const value = h("div", { class: "gp-sport-data" });
  const since = h("div", { class: "gp-since small" });
  const pulse = h("div");
  const lastFood = h("div", { class: "gp-sport-food" });
  const toggle = btn("", () => {
    const r = signalState(signal,latest().offline,Date.now())==="current" ? signal.latest : null;
    session = session ? null : { at: Date.now(), base: r, last: r?.t };
    if (!phaseSet) {
      phase.value = session ? "during" : "after";
      // Keep the searchable label in sync without claiming a manual selection.
      phase.dispatchEvent(new Event("change"));
    }
    clearInterval(timer);
    timer = setInterval(draw, 1000);
    draw();
  });
  const amount=h("input",{inputmode:"decimal",required:true,maxlength:6,autocomplete:"off","aria-label":t("personal.fuelGrams")});
  const phase=h("select",{"aria-label":t("personal.phase")},["before","during","after"].map(k=>
    h("option",{value:k},t("logbook.sportPhase."+k))));
  phase.value=session?"during":"before";
  let phaseSet=false;
  phase.oninput=()=>{phaseSet=true;};
  const save=h("button",{type:"submit",class:"btn"},t("common.save"));
  const msg=h("div",{role:"status",class:"small"});
  const form=h("form",{class:"pi-actions"},h("label",{},t("personal.fuelGrams"),amount),phase,save,msg);
  form.onsubmit=async ev=>{
    ev.preventDefault();
    if(save.disabled)return;
    const raw=amount.value.trim(),carbsExtra=Number(raw.replace(",","."));
    if(!/^\d{1,3}([.,]\d)?$/.test(raw)||carbsExtra<=0||carbsExtra>500){
      msg.textContent=t("personal.invalid");return;
    }
    const at=Date.now(),zone=latest().timeZone,time=clockAt(at,zone);
    const parts=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date(at));
    const date=["year","month","day"].map(k=>parts.find(p=>p.type===k).value).join("-");
    save.disabled=true;
    try {
      await send("POST","/api/v1/logbook",{date,time,carbsExtra,sportPhase:phase.value,note:t("personal.sportsFood")});
      msg.textContent=t("personal.savedFood",{time});amount.value="";
    }catch(err){msg.textContent=err.message;}finally{save.disabled=false;}
  };
  const modal = h("dialog", { class: "gp-sport", "aria-label": I("sport") },
    h("div", { class: "card-head" }, h("h2", {}, I("sport")), h("div",{class:"gp-screen-tools"},focusButton,btn(t("common.close"), () => modal.close()))),
    value,connection.box,
    h("div", { class: "gp-session" }, h("div", {}, time, since), toggle),
    chart,pulse,
    h("div", { class: "gp-sport-nutrition" }, lastFood,
      h("details", {}, h("summary", {}, t("personal.foodNow")), form)),
    small(t("today.now.notAlarm")),
    h("details",{class:"gp-sport-more"},h("summary",{},L("Schermen en analyse","Displays and analysis")),
      small(I("timerHelp")),small(L("Start je training op je horloge. Hartslag verschijnt na synchronisatie.","Start the workout on your watch. Heart rate appears after sync.")),
      h("div",{class:"review-actions"},
        h("a",{href:"#/instellingen?section=screen"},L("Tweede scherm","Second screen")),
        h("a",{href:"#/experiment?sport=1"},L("Nauwkeurigheid per sport","Accuracy by sport")),
        h("a",{href:"#/trainingen"},L("Trainingen","Workouts")))));
  let previous = "", wake = null;
  function draw() {
    const d = {...latest(),...signal}, state=signalState(signal,d.offline,Date.now()),live=state==="current", food = d.lastFood;
    const heart = showPulse() && d.heart?.latest;
    const seconds = session ? Math.max(0, Math.floor((Date.now() - session.at) / 1000)) : 0;
    time.textContent = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(s => String(s).padStart(2, "0")).join(":");
    const stamp = [state,signal?.now,session?.at, d.latest?.t, d.latest?.v, d.trend, d.trendMinutes, d.settings.low, d.settings.high,
      d.settings.changeLowMargin, d.settings.changeHighMargin, JSON.stringify(d.changes), live, d.offline,
      d.ratePerMin, heart?.t, heart?.v, heart?.source, heart && ago(heart.t),
      food?.at, food?.description, food?.carbs, food?.quality, Math.floor((Date.now() - (d.latest?.t ?? 0)) / 60000)].join("/");
    if (stamp === previous) return;
    previous = stamp;
    connection.update(signal,state,d.timeZone);
    chart.hidden=!live;
    graph.replaceChildren(...(live?[liveCurve(signal.points,signal.now,windowMinutes,d.timeZone,d.settings,session?.at)??""]:[]));
    windows.forEach((b,i)=>b.setAttribute("aria-pressed",String(windowMinutes===[30,60,180][i])));
    toggle.textContent = I(session ? "finish" : "begin");
    if (session) {
      if (state!=="loading"&&(!live || (session.last && (d.latest.t<session.last||signal.connectedSince>session.last&&d.latest.t-session.last>3*60000)))) session.base = null;
      if (live) session.last = d.latest.t;
    }
    const level = live ? gClass(d.latest.v, d.settings) || "within" : "unknown";
    value.className = "gp-sport-data now " + level;
    fill(value, live ? glucosePanel(d, level) : state==="loading"?null:notice(I("outdated"), "warn"),
      changesBox(d, live, value),
      live && d.ratePerMin != null ? h("div", { class: "gp-sport-rate small" },
        h("span", { class: "muted" }, t("personal.changeRate")),
        h("strong", {}, n(d.ratePerMin * (unitLabel() === "mg/dL" ? 18 : 1), 2), " ", unitLabel(), "/min")) : null);
    fill(since, session ? I("since") + " · " : null,
      session ? h("strong", {}, live && session.base ? gdelta(d.latest.v - session.base.v) + " " + unitLabel() : "–") : null);
    fill(pulse, heart && heart.t<=Date.now() && Date.now()-heart.t<(focus?5*60000:3*3600000) ? latestPulse(d) :
      heart?small(L("Laatste hartslagmeting","Last heart rate reading")," · ",fmtStamp(heart.t,"short",d.timeZone)):null);
    fill(lastFood, h("h3", {}, I("food")),
      food ? small(clockAt(food.at, d.timeZone), " · ", food.description,
        food.carbs != null ? " · " + (food.quality === "lower_bound" ? "≥ " : "") + grams(food.carbs) + " " + t("common.unit.carbs") : "",
        food.quality === "estimated" ? " · " + I("estimate") : "") : small(I("noFood")));
  }
  const lock = async () => {
    if (!modal.open || document.hidden || !navigator.wakeLock || (wake && !wake.released)) return;
    try {
      const handle = await navigator.wakeLock.request("screen");
      if (!modal.open || document.hidden) await handle.release(); else wake = handle;
    } catch { /* Optional on supported phones. */ }
  };
  const visible = () => {
    seq++;busy=false;
    signal=null;previous="";
    draw();void refresh();void lock();
  };
  document.body.append(modal);
  modal.showModal();
  setFocus();onLive(modal,refresh);
  draw(); void lock();void refresh();
  let timer = setInterval(draw, 1000);
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("online",visible);
  window.addEventListener("offline",visible);
  window.addEventListener("hashchange", leave);
  function leave() { modal.close(); }
  modal.addEventListener("close", () => {
    seq++;window.removeEventListener("online",visible);window.removeEventListener("offline",visible);
    clearInterval(timer); window.removeEventListener("hashchange", leave); document.removeEventListener("visibilitychange", visible);
    void wake?.release().catch(() => { });
    modal.remove();
  }, { once: true });
}
