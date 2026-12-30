import { h, t, get, send, n, share, gl, glu, fmtDate, fmtStamp, addDays } from "../lib.js";
import { getLang, glucoseDelta, glucoseDecimals, unitLabel, locale } from "../i18n.js";
import { onLive } from "../live.js";
import { sensorPath, splitNearReadings } from "../sensor-curve.js";

const F = (key, args) => t("forecast." + key, args);
const path = "/api/v1/forecast";
const diff = v => n(glucoseDelta(v), glucoseDecimals() ? 2 : 0);
const amount = v => diff(v) + " " + unitLabel();
const note = text => h("p", { class: "small muted" }, text);
const head = (tag, text) => h(tag, {}, text);

function prediction(chart, tz) {
  const last = chart.points.at(-1), end = chart.future.at(-1).target;
  const time = ms => new Intl.DateTimeFormat(locale(), { timeZone: tz, timeStyle: "short" }).format(ms);
  const max = Math.ceil(Math.max(...chart.points.map(p => p.v), ...chart.future.map(p => p.estimate + p.radius))) + 1;
  const min = Math.max(0, Math.floor(Math.min(...chart.points.map(p => p.v), ...chart.future.map(p => p.estimate - p.radius))) - 1);
  const start = last.t - 3600000;
  const x = ms => 36 + 290 * (ms - start) / (end - start), y = v => 128 - 116 * (v - min) / (max - min);
  const svg = h("svg:svg", { viewBox: "0 0 344 156", role: "img", "aria-label": F("curve") });
  for (const v of [min, (min + max) / 2, max]) {
    svg.append(h("svg:line", { class: "grid-line", x1: 36, x2: 326, y1: y(v), y2: y(v) }),
      h("svg:text", { x: 30, y: y(v) + 4, "text-anchor": "end" }, gl(v)));
  }
  svg.append(h("svg:line", { class: "tl-guide", x1: x(last.t), x2: x(last.t), y1: 10, y2: 130 }),
    h("svg:text", { x: 36, y: 148 }, time(start)), h("svg:text", { x: x(last.t), y: 148, "text-anchor": "middle" }, F("now")),
    h("svg:text", { x: 335, y: 148, "text-anchor": "end" }, time(end)));
  const xy = (tm, v) => x(tm) + "," + y(Math.max(0, v));
  const edge = (p, side) => xy(p.target, p.estimate + p.radius * side);
  const origin = xy(last.t, last.v);
  const boundary = [origin, ...chart.future.map(p => edge(p, 1)), ...chart.future.slice().reverse().map(p => edge(p, -1))];
  svg.append(h("svg:polygon", { points: boundary.join(" "), class: "fc-band" }),
    h("svg:path", { d: sensorPath(splitNearReadings(chart.points).line, x, y), class: "curve-line" }),
    h("svg:polyline", { points: [origin, ...chart.future.map(p => edge(p, 0))].join(" "), class: "fc-dash" }),
    h("svg:circle", { cx: x(last.t), cy: y(last.v), r: 4, class: "curve-dot" }));
  const cards = chart.future.map(p => {
    svg.append(h("svg:circle", { cx: x(p.target), cy: y(p.estimate), r: 3, class: "fc-pred" }));
    return h("div", {}, head("strong", "+" + p.horizon + " min · " + glu(p.estimate)), note(time(p.target) + " · " +
      F("range", { low: gl(Math.max(0, p.estimate - p.radius)), high: glu(p.estimate + p.radius) })));
  });
  return h("section", { class: "card fc-plot" }, head("h2", F("chart")),
    h("div", { class: "chart today-chart" }, svg), note(F("curve")), h("div", { class: "fc-row" }, cards));
}

function comparison(item, live, active, limit, choose) {
  const m = live ? item.live.score : item.score;
  const ok = live ? item.live.ready : item.passed;
  const state = ok ? "pass" : live ? (item.live.total ? m?.n >= 300 && m.days >= 5 ? "fail" : "wait" : "notStarted") : m ? "fail" : "none";
  const parts = [h("span", { class: "fc-flex" }, head("strong", "+" + item.horizon + " min"),
    h("span", { class: "fc-status" + (ok ? " fc-pass" : "") }, F(state)))];
  if (m) {
    for (const [key, val] of [["model", m.mae], ["reference", m.reference]]) {
      parts.push(h("span", { class: "fc-bar" }, head("span", F(key)), h("span", { class: "fc-track" },
        h("span", { class: "fc-" + key, style: `width:${val * 100 / limit}%` })), head("b", diff(val))));
    }
    const result = !m.reference && m.mae ? F("noGain") : m.gain === 0 ? F("same") : F(m.gain > 0 ? "gain" : "loss", { v: share(Math.abs(m.gain)) });
    parts.push(h("span", { class: "fc-gain" }, result), h("span", { class: "small muted" }, F(live && !ok ? "progress" : "count", m)));
  } else parts.push(head("span", F("none")));
  if (live) parts.push(h("span", { class: "small muted" }, F("pending", item.live)));
  return h("button", {
    type: "button", class: "fc-card", "aria-pressed": String(active), "data-horizon": item.horizon,
    onclick: () => choose(item.horizon)
  }, parts);
}

function table(labels, rows) {
  return h("div", { class: "fc-scroll" }, h("table", {}, h("thead", {}, h("tr", {}, labels.map(v => h("th", { scope: "col" }, v)))),
    h("tbody", {}, rows.map(row => h("tr", {}, row.map(v => h("td", {}, v)))))));
}

function details(item, live, tz, learnMin) {
  const m = live ? item.live.score : item.score;
  const section = h("section", { class: "card fc-detail" }, head("h2", F("detail", { minutes: item.horizon })));
  if (live && !item.passed) section.append(note(F("hold")));
  if (live && item.live.recent.length) {
    section.append(head("h3", F("latest") + " · " + unitLabel()), table(["time", "predicted", "measured", "diff"].map(k => F(k)),
      item.live.recent.map(p => [fmtStamp(p.measured, "short", tz), diff(p.estimate), diff(p.actual), diff(Math.abs(p.estimate - p.actual))])));
  }
  const research=h("details",{class:"pi-detail"},h("summary",{},F("factorTitle")),note(F("factorRule")));
  if(!item.factors?.length)research.append(note(F("factorEmpty")));
  for(const f of item.factors??[]){
    const name=["illness","stress","alcohol"].filter((_,i)=>f.mask&(1<<i)).map(k=>t("personal."+k)).join(" + ");
    const s=live?f.live:f.history;
    research.append(head("h3",name+" · "+F(f.enabled?"factorActive":"factorOff")),note(
      s.n?F("factorResult",{n:s.n,days:s.days,base:amount(s.base),trial:amount(s.trial)}):F("factorEmpty")));
  }
  section.append(research);
  if (!m) {
    section.append(note(F(live ? "empty" : "noHist")));
    return section;
  }
  const metrics = [[F("within", { v: glu(1) }), share(m.within)], [F("coverage"), share(m.coverage)],
  [F("p90"), amount(m.p90)], [F("p90ref"), amount(m.reference90)]];
  section.append(h("dl", {}, metrics.map(([k, v]) => h("div", {}, head("dt", k), head("dd", v)))),
    note(m.low ? F("low", { v: glu(3.9), n: m.low.n, mae: amount(m.low.mae) }) : F("noLow", { v: glu(3.9) })));
  if (live) section.append(note(item.live.adjusted ? F("learn", { n: item.live.adjusted, mae: amount(item.live.rawMae) }) : F("learning", { min: learnMin })));
  section.append(h("details", { class: "fc-days" }, head("summary", F("dates") + " · " + unitLabel()),
    table([F("date"), "n", F("model"), F("reference")], m.daily.map(d => [fmtDate(d.day), d.n, diff(d.mae), diff(d.reference)]))));
  return section;
}

// Same resolved comparisons as the coach, plus the number of missing outcomes.
// Load only on request. The trial's enable switch and release gates are independent.
function contextChecks(expanded){
  const L=(nl,en)=>getLang()==="nl"?nl:en;
  const labels={running:L("Hardlopen","Running"),walking:L("Wandelen","Walking"),cycling:L("Fietsen","Cycling"),
    mtb:"MTB",strength:L("Krachttraining","Strength"),swimming:L("Zwemmen","Swimming"),crossfit:"CrossFit",
    rest:L("Rustdag","Rest day"),post_meal:L("Na eten","After food"),illness:L("Ziekte","Illness")};
  const output=h("div",{role:"status"}),views=h("div",{class:"review-actions"});
  const period=h("div",{class:"fc-switch"}),status=h("div");
  const amountOrDash=v=>v==null?"–":amount(v);
  const item=(text,value)=>h("div",{},head("dt",text),head("dd",value));
  const section=h("details",{class:"card gp-validation",open:expanded},
    head("summary",L("Nauwkeurigheid per sport en situatie","Accuracy by sport and context")),
    note(L("De controles van 15, 30 en 60 minuten blijven 42 dagen bewaard. De persoonlijke proef per training kan verder terugkijken. Situaties kunnen overlappen.",
      "Checks at 15, 30 and 60 minutes are retained for 42 days. The personal workout trial can look further back. Contexts may overlap.")),
    period,status,views,output);
  let span=90,context,seq=0,current;
  const button=(label,action)=>h("button",{type:"button",class:"btn secondary small",onclick:action},label);
  const periods=[28,90,180];
  period.append(...periods.map(days=>button(days+L(" dagen"," days"),()=>{span=days;void load();})));
  function draw(){
    const data=current.rows.filter(d=>d.context===context);
    for(const b of views.children)b.setAttribute("aria-pressed",String(b.dataset.context===context));
    const cards=data.map(r=>{
      const q=r.quality;
      const verdict=!r.n?L("Nog geen controles","No results yet"):r.n<r.criteria.test||q.eligibleDays<r.criteria.days?
        L("Nog onvoldoende bewijs","Insufficient evidence"):r.passed&&q.matchedFraction>=.9?
        L("Onderzoekscriteria gehaald","Study criteria met"):L("Criteria niet gehaald","Criteria not met");
      return h("section",{class:"gp-study-result"},head("h3","+"+r.horizonMin+" min"),head("strong",verdict),
        h("dl",{class:"review-list"},
          item(L("Gecontroleerd","Checked"),r.n+" / "+q.due),
          item(L("Uitkomst ontbreekt","Missing outcome"),q.missing),
          item(L("Meetdagen","Days"),r.days),
          item(L("Beter op toetsbare dagen","Wins on eligible days"),q.winningDays+" / "+q.eligibleDays),
          item(L("Gemiddelde fout","Mean absolute error"),amountOrDash(r.mae)),
          item(L("Laatste waarde aanhouden","Unchanged value"),amountOrDash(r.baselineMae)),
          item(L("90% van de fouten t/m","90% of errors up to"),amountOrDash(q.p90)),
          item(L("Binnen onzekerheidsband","Within uncertainty band"),r.intervalCoverage==null?"–":share(r.intervalCoverage))));
    });
    const trial=data[0].personalSessionModel,live=data[0].prospectiveStudy;
    output.replaceChildren(h("div",{class:"gp-study-grid"},cards),
      note(L("Een kleinere fout is beter. De vergelijking gebruikt dezelfde meetmomenten en houdt de startwaarde constant. Een ontbrekende uitkomst telt niet als nul.",
        "Lower error is better. The comparison holds the starting value constant at the same times. Missing outcomes are excluded.")),
      h("details",{},head("summary",L("Welke controles tellen mee?","Which checks count?")),
        note(L("Beide tijdstippen vallen binnen dezelfde training. Na eten betekent binnen twee uur na een registratie. Rust vereist een geregistreerde rustdag. Een dag met ziekte telt op basis van het logboek.",
          "Both endpoints must fall in the same workout. After food means within two hours of a logged meal. Rest and illness require a recorded day.")),
        note(L("Minimaal 300 controles, minimaal 10% minder gemiddelde fout, beter op vijf dagen met minstens 40 controles, geen slechtere 90e percentielfout, 80% binnen de band en 90% gecontroleerd. De sportproef blijft apart.",
          "At least 300 checks, 10% lower mean error, better on five days with 40 checks each, no worse 90th percentile error, 80% within the band and 90% checked. The workout trial is separate."))),
      ...(trial&&live?[h("details",{},head("summary",L("Persoonlijke proef per training","Personal workout trial")),
        note(L("Vergelijking met eerdere dagen","Comparison with earlier days")+" · "+trial.heldOut+" / "+trial.observed+" · "+amountOrDash(trial.mae)),
        note(L("Vooraf vastgelegde proeven","Prospective trials")+" · "+live.scored+" / "+live.attempts+" · "+amountOrDash(live.mae)),
        note(L("Minstens acht vergelijkbare starts op eerdere dagen per test. De proef vereist twintig testdagen. Je ziet hier alleen resultaten achteraf.",
          "At least eight similar starts on earlier dates per test. The trial requires twenty test days. Only past results are shown here.")))]:[]));
  }
  async function load(){
    const id=++seq;
    current=null;
    [...period.children].forEach((el,i)=>el.setAttribute("aria-pressed",String(periods[i]===span)));
    status.replaceChildren(note(t("common.loading")));
    views.replaceChildren();output.replaceChildren();
    try{
      const data=await get("/api/v1/sport-validation?days="+span);
      if(seq!==id||!section.isConnected)return;
      current=data;
      const counts=key=>data.rows.filter(r=>r.context===key).reduce((sum,r)=>sum+r.quality.due,0);
      const keys=Object.keys(labels);
      context??=keys.slice(0,7).find(k=>counts(k))??keys.find(k=>counts(k))??keys[0];
      status.replaceChildren(note(fmtDate(data.from,false)+" – "+fmtDate(addDays(data.to,-1),false)));
      views.replaceChildren(...keys.map(k=>{
        const el=button(labels[k],()=>{context=k;draw();});
        el.dataset.context=k;
        return el;
      }));
      draw();
    }catch{if(seq===id)status.replaceChildren(button(L("Opnieuw laden","Reload"),load));}
  }
  section.ontoggle=()=>{if(section.open)void load();else seq++;};
  return section;
}

export async function forecastView(root,params=new URLSearchParams()) {
  const host = h("div", { class: "fc-lab" });
  let data, live = false, horizon = 15, seq = 0, timer, pending = false;
  const toggle = h("button", { class: "btn secondary", type: "button", onclick: () => refresh(true) });
  const status = h("div", { role: "status", class: "fc-state" });
  const plot = h("div", {}), intro = h("div", {}), summary = h("div", { class: "fc-row", role: "group", "aria-label": F("byTime") });
  const detail = h("div", {}), method = h("div", {});
  const views = ["hist", "live"].map((key, i) => h("button", { type: "button", onclick: () => { live = !!i; draw(); } }, F(key)));
  const context=contextChecks(params.get("sport")==="1");
  host.append(h("section", { class: "card fc-intro" },
    h("div", { class: "fc-flex" }, h("div", {}, h("div", { class: "kicker" }, F("kicker")), head("h1", F("title"))), toggle),
    status, note(F("safety"))), context,plot, h("section", { class: "fc-results" }, h("div", { class: "fc-flex" },
      head("h2", F("accuracy")), h("div", { class: "fc-switch" }, views)), intro, summary), detail,
    h("details", { class: "card fc-method" }, head("summary", F("how")), method));
  root.replaceChildren(host);
  function draw() {
    if (!data) return;
    const c = data.calendar;
    const focused = summary.contains(document.activeElement) ? document.activeElement.dataset.horizon : null;
    const open = detail.querySelector("details")?.open;
    const dayFocus = document.activeElement === detail.querySelector("summary");
    views.forEach((v, i) => v.setAttribute("aria-pressed", String(live === !!i)));
    intro.replaceChildren(note(live ? F("liveSpan") : F("histSpan", { from: fmtDate(c.test, false), to: fmtDate(addDays(c.end, -1), false) })),
      note(F("compare", { unit: unitLabel() })));
    const limit = Math.max(.01, ...data.series.flatMap(s => {
      const m = live ? s.live.score : s.score;
      return m ? [m.mae, m.reference] : [];
    }));
    summary.replaceChildren(...data.series.map(item => comparison(item, live, item.horizon === horizon, limit, value => { horizon = value; draw(); })));
    if (focused) summary.querySelector(`[data-horizon="${focused}"]`)?.focus({ preventScroll: true });
    detail.replaceChildren(details(data.series.find(s => s.horizon === horizon), live, data.timeZone, data.learningMinimum));
    if (open && detail.querySelector("details")) detail.querySelector("details").open = true;
    if (dayFocus) detail.querySelector("summary")?.focus({ preventScroll: true });
  }
  function hide() {
    plot.replaceChildren();
    status.textContent = F("unavailable");
  }
  function checkVisibility() {
    if (!host.isConnected) {
      observer.disconnect();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkVisibility);
      window.removeEventListener("offline", checkVisibility);
      window.removeEventListener("pagehide", checkVisibility);
    } else if (!navigator.onLine || document.hidden) hide();
  }
  async function refresh(write = false) {
    if (pending) return;
    const id = ++seq, started = Date.now();
    if (write) { pending = true; toggle.disabled = true; plot.replaceChildren(); }
    try {
      const response = write ? await send("POST", path, { enabled: !data.enabled }) : await get(path);
      if (id !== seq || !host.isConnected) return;
      data = response;
      clearTimeout(timer);
      toggle.textContent = F(data.enabled ? "stop" : "start");
      if (write) live = data.enabled;
      status.textContent = F("state." + data.state);
      plot.replaceChildren();
      if (data.chart) {
        const ttl = data.chart.expires - data.now - (Date.now() - started);
        if (ttl > 0 && !document.hidden && navigator.onLine) {
          plot.append(prediction(data.chart, data.timeZone));
          timer = setTimeout(hide, ttl);
        } else hide();
      }
      const c = data.calendar;
      method.replaceChildren(...[F("rules"), F("rules2"), c.start ? F("training", {
        start: fmtDate(c.start, false),
        calibration: fmtDate(c.calibration, false)
      }) : F("noHist"), F("sources", c.source), F("context"), F("privacy")].map(note));
      draw();
    } catch { if (id === seq) hide(); }
    finally { if (write) pending = false; toggle.disabled = pending || !data; }
  }
  toggle.disabled = true;
  if (!host.isConnected) return;
  const observer = new MutationObserver(checkVisibility);
  observer.observe(root.parentNode ?? root, { childList: true });
  document.addEventListener("visibilitychange", checkVisibility);
  window.addEventListener("offline", checkVisibility);
  window.addEventListener("pagehide", checkVisibility);
  onLive(host, () => refresh());
  await refresh();
}
