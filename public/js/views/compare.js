import { h, t, get, send, select, field, kindLabel, fmtDate, fmtStamp, addDays, notice } from "../lib.js";
import { comparisonFacts, I, clockAt } from "./insights.js";
import { comparisonHref, momentLink } from "./moment-chart.js";
import { detailChart, loadChart, momentArrows } from "./detail-chart.js";
import { onLive } from "../live.js";

export async function compareView(root, params) {
  const box = h("div", {class:"compare-picker"});
  const status = h("div", {role:"status"});
  const detail = h("div");
  const chart = detailChart(I("chart"), () => catalogue(until.value, current));
  chart.host.hidden = true;
  const kind = select([["",I("allMoments")],["meal",kindLabel("meal")],["exercise",I("activity")]],"");
  const until = h("input", {type:"date",min:"2000-04-01",max:"2100-12-31"});
  const filters = h("details", {class:"gp-extras"},h("summary",{},I("momentFilters")),
    h("div",{class:"gp-combine"},field(I("eventType"),kind),field(I("endingOn"),until)));
  const top = h("section", {class:"card compare-controls"},
    h("div",{class:"card-head"},h("h1",{},t("nav.route.vergelijken")),filters),box,status);
  root.replaceChildren(h("div",{class:"stack"},top,chart.host));
  chart.host.append(detail);
  let events = [], current, zone, revision = 0, busy = false;
  function clear() {
    chart.host.hidden = true;
    detail.replaceChildren();
    chart.tools.replaceChildren();
  }
  function failed(retry, missing = false) {
    status.replaceChildren(notice(I(missing ? "momentMissing" : "failed"), "warn"),
      h("button",{type:"button",class:"btn secondary small",onclick:retry},I(missing ? "openLatest" : "retry")));
  }
  function picker(target) {
    const rows = events.filter(e=>!kind.value || kind.value === e.kind);
    const selected = target ? rows.find(e=>e.key === target.key && e.t === target.t) : rows.at(-1);
    if (!selected) {
      ++revision;
      clear();
      current = null;
      busy = false;
      box.replaceChildren();
      if (target) failed(()=>catalogue(),true);
      else {
        status.replaceChildren(notice(I("noMoments")));
        history.replaceState(history.state,"","#/vergelijken");
      }
      return;
    }
    const pick = select(rows.map(e=>[e.key, fmtStamp(e.t,"weekday",zone) + " · " +
      (e.description || kindLabel(e.kind))]), selected.key, {"aria-label":I("pickMoment"), "data-wrap-selection":""});
    const nav = momentArrows(pick,()=>open(rows[pick.selectedIndex]));
    box.replaceChildren(nav, h("span",{class:"small muted"},I("browseDays",{from:fmtDate(addDays(until.value,-89)),to:fmtDate(until.value)})));
    return open(selected);
  }
  async function catalogue(endDay, target) {
    const id = ++revision;
    busy = true;
    clear();
    box.replaceChildren();
    status.textContent = I("loading");
    try {
      const query = endDay ? "?to=" + addDays(endDay,1) : target ? "?at=" + target.t : "";
      const list = await get("/api/v1/comparison-moments" + query);
      if (id !== revision || !root.isConnected) return;
      events = list.events;
      zone = list.timeZone;
      until.max = list.today;
      until.value = addDays(list.to,-1);
      return picker(target);
    } catch {
      if (id !== revision || !root.isConnected) return;
      busy = false;
      failed(()=>catalogue(endDay,target));
    }
  }
  function jump(e) {
    top.scrollIntoView({block:"start"});
    const target = {key:e.key,t:e.at};
    if (events.some(x=>x.key===e.key && x.t===e.at)) picker(target);
    else void catalogue(e.date,target);
  }
  async function open(event, live = false) {
    const id = ++revision;
    current = event;
    busy = true;
    if (!live) {
      clear();
      status.textContent = I("loading");
      history.replaceState(history.state,"",comparisonHref(event));
    }
    try {
      const [data, comparison] = await Promise.all([
        loadChart(event,30,120),
        send("POST","/api/v1/glucose/compare",{key:event.key,at:event.t})
      ]);
      if (id !== revision || !root.isConnected || (live && chart.state.dragging)) return;
      status.replaceChildren();
      chart.tools.replaceChildren();
      if (event.activityId) chart.tools.append(momentLink(event));
      if (comparison.related.length) {
        const list = h("div", {class:"past-links"},comparison.related.map(e =>
          h("button",{type:"button",class:"btn secondary small",onclick:()=>jump(e)},
            fmtDate(e.date) + " · " + clockAt(e.at,zone))));
        chart.tools.append(h("details",{class:"gp-extras"},h("summary",{},I("earlier",{n:comparison.related.length})),list));
      }
      chart.show({...data,comparison});
      detail.replaceChildren(comparisonFacts(comparison,chart.state));
    } catch (err) {
      if (id !== revision || !root.isConnected) return;
      const missing = err.status === 404;
      if (missing || !live) clear();
      failed(missing ? ()=>catalogue() : ()=>open(event), missing);
    } finally { if (id === revision) busy = false; }
  }
  kind.addEventListener("change",()=>{ if (until.value) void catalogue(until.value); });
  // iOS updates the date while its picker is open and may defer change to blur.
  until.addEventListener("input",()=>{ if (until.value && until.validity.valid) void catalogue(until.value); });
  onLive(chart.host,()=>{
    if (!busy && current && !chart.state.dragging && !chart.host.querySelector(":focus, details[open]") &&
        Date.now() - current.t < 3*3600000) return open(current,true);
  });
  const key = params.get("key"), at = Number(params.get("at"));
  if (!params.has("key") && !params.has("at")) return catalogue();
  if (!key || !Number.isSafeInteger(at) || at < Date.UTC(2000,0,1) || at > Date.now()+60000) {
    return failed(()=>catalogue(),true);
  }
  return catalogue(null,{key,t:at});
}
