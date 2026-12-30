import { h, send, t, fmtStamp } from "../lib.js";
import { I } from "./insights.js";
import { quarterLayer, showMeasured } from "./glucose-plot.js";
import { curveChart, hasPulse } from "./moment-chart.js";
import { chartViewer } from "./chart-viewer.js";
import { chartLayers, initialMomentLayers, momentLayers } from "./chart-layers.js";

export function loadChart(event, before, after, workout = false) {
  return send("POST","/api/v1/glucose/moment-chart", {key:event.key, at:event.t, before, after, workout});
}

// Use the dashboard's chart, keeping the detail view's layer preferences while
// switching events. Inspecting a workout must not change the Today preferences.
let remembered;
export function detailChart(title, refresh) {
  const state = { raw:showMeasured(), heart:true, prior:true, spread:true, scans:true,
    ...(remembered||{}),layers:remembered?new Set(remembered.layers):initialMomentLayers(), interval:{}, key:null, cursor:null };
  const host = h("section", {class:"card gp-history moment-history"});
  const plot = h("div", {class:"gp-plot"});
  const tools = h("div", {class:"moment-tools"});
  const caption = h("div", {class:"muted small moment-period"});
  let data;
  function draw() {
    const {raw,heart,prior,spread,scans,layers}=state;
    remembered={raw,heart,prior,spread,scans,layers:[...layers]};
    if (!data) return;
    const active = plot.querySelector(":focus");
    const control = active?.dataset.control;
    const { chart, gapList } = curveChart(data, data.settings, state, () => {}, refresh, viewer.size(data,state.interval));
    plot.replaceChildren(chart);
    if (state.heart && !hasPulse(data.heart)) plot.append(h("p",{class:"muted small"},I("heartEmpty")));
    if (gapList) plot.append(gapList);
    viewer.update(data);
    if (active?.classList.contains("gp-scrub")) chart.querySelector(".gp-scrub")?.focus({preventScroll:true});
    else if (control) [...plot.querySelectorAll("[data-control]")].find(el => el.dataset.control === control)?.focus({preventScroll:true});
  }
  function toggle(key, label, cls = "") {
    return h("label", {class:"check " + cls}, h("input", {type:"checkbox", checked:state[key], onchange:e=>{
      state[key] = e.target.checked;
      if (key === "prior") spread.querySelector("input").disabled = !state.prior;
      draw();
    }}), label);
  }
  const prior = toggle("prior", I("showPrior"), "past-toggle");
  const spread = toggle("spread", I("showSpread"));
  const scans = toggle("scans", t("training.legend.scan"));
  const picks = [toggle("raw", I("measuredLine"), "gp-raw-layer"), toggle("heart", I("heart"), "gp-heart-layer"), prior, spread, scans];
  picks.push(...momentLayers(state.layers, () => { state.key = null; draw(); }));
  const layers = chartLayers(draw, quarterLayer(draw), picks);
  host.append(h("div", {class:"card-head"}, h("h2", {}, title), layers), tools, caption, plot);
  const viewer = chartViewer({host,plot,options:[layers.querySelector(".gp-layer-picks")],draw,busy:()=>state.dragging});
  state.zoomInterval = viewer.zoomInterval;
  const mobile = matchMedia("(max-width:640px)");
  let small = mobile.matches;
  const observer = new ResizeObserver(()=>{
    if (!host.isConnected) { observer.disconnect(); return; }
    // Redrawing changes the observed height. Finish the current layout pass
    // first, as on Today, and recheck the breakpoint after a quick rotation.
    if (small !== mobile.matches) requestAnimationFrame(() => {
      if (!host.isConnected || small === mobile.matches || state.dragging) return;
      small = mobile.matches;
      draw();
    });
  });
  observer.observe(host);
  function show(next) {
    if (next.focusKey !== data?.focusKey || next.from !== data?.from || next.to !== data?.to) {
      Object.assign(state,{interval:{},key:null,cursor:null,dragging:false});
    }
    data = next;
    host.hidden = false;
    caption.textContent = fmtStamp(data.from,"weekday",data.timeZone) + " – " + fmtStamp(data.to,"weekday",data.timeZone);
    prior.hidden = !data.comparison?.matches.count;
    spread.hidden = !data.comparison?.matches.curve;
    scans.hidden = !data.scans?.length;
    draw();
  }
  return {host, tools, show, state};
}

export function momentArrows(select, onChange, descending = false) {
  function arrow(label, symbol, direction) {
    return h("button",{type:"button",class:"btn secondary moment-arrow",title:label,"aria-label":label,onclick:()=>{
      const index = select.selectedIndex + (descending ? -direction : direction);
      if (index < 0 || index >= select.options.length) return;
      select.selectedIndex = index;
      select.dispatchEvent(new Event("change",{bubbles:true}));
    }},symbol);
  }
  const previous = arrow(I("previousMoment"), "‹", -1);
  const next = arrow(I("nextMoment"), "›", 1);
  function update() {
    const first = select.selectedIndex <= 0, last = select.selectedIndex >= select.options.length-1;
    previous.disabled = descending ? last : first;
    next.disabled = descending ? first : last;
  }
  select.addEventListener("change",()=>{update(); onChange();});
  update();
  return h("div",{class:"moment-arrows"},previous,select,next);
}
