import { fmtStamp, gdelta, h, send, t, unitLabel } from "../lib.js";
import { duration, intervalCaption } from "./interval-note.js";
import { clockAt } from "./insights.js";

const L = (k,params) => t("insights.selection." + k,params);
const delta = v => gdelta(Number(v.toFixed(5))) + "\u00a0" + unitLabel();
const request = body => send("POST","/api/v1/glucose/interval-match",body).catch(()=>null);
const recentRequests = new WeakMap();
const pauseKey = "glidepath.intervalPauseUntil";
const button = (label, action, key, primary = false) => h("button", {
  type:"button", class:"btn small" + (primary ? "" : " secondary"), "data-control":"ti-" + key, onclick:action,
}, label);

function evidence(result, zone) {
  const summary = result.count === 1 ? L("onePrior") : L("priorMedian",{count:result.count});
  const prior = h("div", {class:"ti-prior"}, summary, " · ", duration(result.duration), " · ", delta(result.delta));
  const links = result.examples.map(row =>
    h("a", {href:"#/vandaag?interval=" + row.id},
      fmtStamp(row.start,"weekday",zone), " · ", duration(row.end-row.start), " · ", delta(row.delta)));
  return [prior, h("details", {class:"ti-proof"}, h("summary", {}, L("why")),
    h("p", {}, result.label ? L("whyMatch",{hits:result.count,total:result.eligible}) : L("whyComparison")),
    result.excluded ? h("p", {}, L("skipped",{count:result.excluded})) : null,
    h("p", {}, L("lookback")), ...links)];
}

// Each plot has its own generation. A delayed response may not move the handles,
// overwrite a draft, or attach a name to the next selection.
export function intervalHints({zone, from, until, enabled, live, open, useName, state}) {
  const recent = h("div", {class:"ti-recent",hidden:true});
  const info = h("div", {class:"ti-insight",hidden:true});
  let timer, pending, sequence = 0, selected = null, shown = null;

  function showRecent(version) {
    if (!live || !recent.isConnected || state.pausedUntil > live.now) return;
    try { if (Number(localStorage.getItem(pauseKey)) > live.now) return; } catch { /* browser session only */ }
    if (!recentRequests.has(live)) recentRequests.set(live, request({recent:true}));
    recentRequests.get(live).then(response => {
      const idea = response?.suggestion;
      if (!idea || sequence!==version || !recent.isConnected || idea.start<from || idea.end>until) return;
      if (state.ignored === idea.start + "-" + idea.end) return;
      shown = idea;
      const caption = fmtStamp(idea.start,"date",zone) === fmtStamp(live.now,"date",zone)
        ? clockAt(idea.start,zone) + "–" + clockAt(idea.end,zone) + " · " + duration(idea.end-idea.start)
        : intervalCaption(idea.start,idea.end,zone);
      recent.replaceChildren(
        h("strong", {}, L("again",{label:idea.label})),
        h("div", {class:"ti-recent-time"}, caption, " · ", delta(idea.change)),
        h("div", {}, L("recentReason",{days:idea.days})),
        h("div", {class:"ti-choice"},
          button(L("open"),()=>open(idea),"view-idea",true),
          button(L("skip"),()=>{
            state.pausedUntil = live.now+3600000;
            recent.hidden = true;
            try { localStorage.setItem(pauseKey,String(state.pausedUntil)); } catch { /* browser session only */ }
          },"skip-idea")));
      recent.hidden = false;
    });
  }

  function result() {
    if (!selected) return null;
    return pending ??= request(selected);
  }

  function update(active, start, end, entry, clipped) {
    const version = ++sequence;
    clearTimeout(timer);
    recent.hidden = info.hidden = true;
    selected = pending = null;
    if (!enabled) return;
    if (!active) {
      if (live) timer = setTimeout(()=>showRecent(version),0);
      return;
    }
    if (start==null || end==null || end-start<5*60000 || clipped) return;
    const key = start + "-" + end;
    if (!entry && state.ignored === key) return;
    selected = {start,end,...(entry ? {id:entry.editable.id} : {})};
    if (!entry && shown?.start===start && shown.end===end) pending = Promise.resolve({suggestion:shown});
    timer = setTimeout(async()=>{
      if (!info.isConnected || version!==sequence) return;
      const response = await result();
      if (!info.isConnected || version!==sequence) return;
      const idea = response?.suggestion, comparison = response?.comparison;
      if (idea) {
        info.replaceChildren(
          h("strong", {}, L("looksLike",{label:idea.label})),
          idea.count===1 ? h("div", {}, L("onlyExample")) : "",
          h("div", {}, L("thisTime"), " · ", duration(end-start), " · ", delta(idea.change)),
          ...evidence(idea,zone),
          h("div", {class:"ti-choice"}, button(L("useName"),()=>useName(idea.label),"use-idea",true),
            button(L("ignore"),()=>{
              state.ignored = key;
              info.hidden = true;
              selected = pending = null;
            },"ignore-idea")));
      } else if (comparison) {
        info.replaceChildren(h("strong", {}, L("compareName",{label:entry.label})),
          h("div", {}, L("thisTime"), " · ", duration(end-start), " · ", delta(comparison.change)),
          ...evidence(comparison,zone));
      } else if (response?.sparse && entry) {
        info.replaceChildren(L("tooSparse"));
      } else return;
      info.hidden = false;
      const proof = info.querySelector(".ti-proof");
      if (proof) {
        proof.open = state.proof === key;
        proof.addEventListener("toggle",()=>{
          if (proof.isConnected && sequence === version) state.proof = proof.open ? key : null;
        });
      }
    },pending ? 0 : 220);
  }
  return {recent,info,update,result};
}
