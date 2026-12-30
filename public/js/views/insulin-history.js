import { h, t, get, send, field, select, n, glu, pct, fmtMinute, fmtStamp, addDays, notice } from "../lib.js";
import { locale } from "../i18n.js";
import { ref, invalidateRef } from "../ref.js";
import { panel } from "../panel.js";

const H = (key, args) => t("library.history." + key, args);
const endpoint = "/api/v1/insulin-history";
const rows = async params => (await get("/api/v1/meal-baseline?" + new URLSearchParams(params))).data;
const day = d => new Intl.DateTimeFormat(locale(), {dateStyle:"long", timeZone:"UTC"}).format(Date.parse(d+"T12:00Z"));
const text = s => h("p", {class:"muted small"}, s);
const button = (label, onclick, style="secondary") => h("button",{type:"button",class:"btn "+style,onclick},label);
const grid = (...children) => h("div",{class:"gp-insulin-history-grid"},children);
const check = (input,label) => h("label",{class:"check"},input,label);
const dateInput = (value,max) => h("input",{type:"date",min:"1900-01-01",max,value:value??""});
const picker = (r,id,optional=false) => select([
  ...(optional ? [["",H("choose")]] : []), ...r.insulins.map(i=>[i.id,i.name])
],id,{"aria-label":H("product")});
const reasons = keys => keys.map(k=>H(k)).join(" · ");
const error = err => notice(H(["history_overlap","history_possession","history_date","history_future","history_stale","history_zone"].includes(err.message)
  ? err.message : "failed"),"warn");
function counts(s) {
  return h("div",{class:"stack"}, h("strong",{},H("counts",s)),
    text(H("countsDetail",s)),s.excludedByReason.length ? h("details",{},h("summary",{},H("why")),
      s.excludedByReason.map(r=>h("div",{class:"small"},H(r.reason)+" ("+r.n+")"))) : null);
}
function warnings(p) {
  if(!p.conflicts.length) return null;
  return h("div",{},notice(H(p.suspended?"suspended":"conflict")+" ("+p.conflicts.length+")","warn"),
    p.conflicts.map(c=>h("div",{class:"small"},fmtStamp(Date.parse(c.at),"medium",p.timeZone),
      " · ",H(c.reason)," · ",c.ref,c.mealRef?" · "+c.mealRef:"")));
}
function boundary(p) {
  return h("div",{},h("strong",{},(p.start ? H("since",{date:day(p.start)})+" · " : "")+H("through",{date:day(p.through)})),
    text(H("exclusive",{date:day(p.endExclusive),zone:p.timeZone})));
}
export function historyButton(r,i) {
  if(!r.historyAvailable || !r.insulins.length) return null;
  return button(H("title"),()=>openHistory(r,i?.id),"secondary small gp-insulin-history-link");
}
function openHistory(r,initial) {
  let busy=false;
  const pane=panel(H("title"),"gp-insulin",()=>busy);
  const choice=picker(r,initial ?? r.historyProducts?.[0]?.id ?? "",true);
  const body=h("div",{class:"stack"}), message=h("div",{role:"status"});
  pane.content.append(h("div",{class:"gp-insulin-history stack"},field(H("product"),choice),body,message));
  const run=async fn=>{
    if(busy)return;
    busy=true;
    choice.disabled=true;
    body.inert=true;
    message.replaceChildren();
    try { await fn(); }
    catch(e){ message.replaceChildren(error(e));message.scrollIntoView({block:"nearest"}); }
    finally {busy=false; choice.disabled=false;body.inert=false;}
  };
  async function load(saved=false) {
    body.replaceChildren();
    if(!choice.value)return;
    const d=await get(endpoint+"?productId="+choice.value);
    const {id:productId,name}=d.product;
    const active=d.declarations.filter(p=>p.state!=="revoked");
    const save=async data=>{
      await send("POST",endpoint,data);
      invalidateRef();
      await load(true);
    };
    function overview(){
      message.replaceChildren();
      body.replaceChildren(h("h3",{},name),text(H("first",{time:d.firstRecorded?fmtStamp(Date.parse(d.firstRecorded.at),"medium",d.timeZone):H("unrecorded")})),
        text(H("independent")));
      for(const p of active){
        const revokeKey=crypto.randomUUID();
        body.append(h("section",{class:"gp-review stack"},
          p.possessionDate?h("strong",{},H("possession")+" · "+day(p.possessionDate)):null,
          p.state==="confirmed"?boundary(p):text(H("onlyDate")),
          p.confirmedAt?text(H("source",{v:p.revision,time:fmtStamp(Date.parse(p.confirmedAt),"medium",p.timeZone)})):null,
          p.privateNote?text(p.privateNote):null,warnings(p),
          h("div",{class:"toolbar"},p.state==="possession"?button(H("record"),()=>editor(p,true)):null,
            button(H("correct"),()=>editor(p)),
            button(H("revoke"),()=>{
              if(confirm(H("revokeAsk",{name})))void run(()=>save({action:"revoke",productId,id:p.id,revision:p.revision,key:revokeKey}));
            },"ghost"))));
      }
      if(!active.length)editor();
      else if(!active.some(p=>p.state==="possession"))body.append(button(H("add"),()=>editor()));
      if(active.some(p=>p.state==="confirmed"))
        body.append(h("a",{href:"#/inzichten?tab=meals&productId="+productId,onclick:pane.close},H("compare")));
      pane.content.scrollTop=0;
    }
    function editor(p,record=false){
      const base={productId,revision:p?.revision??0,...(p?{id:p.id}:{}),timeZone:d.timeZone};
      const possession=dateInput(p?.possessionDate,d.today),start=dateInput(p?.start,d.today),end=dateInput(p?.endExclusive,d.today);
      const note=h("textarea",{rows:2,maxlength:500,value:p?.privateNote??""});
      const preview=h("div",{class:"stack","aria-live":"polite"});
      const form=h("div",{class:"stack"});
      const dates=h("div",{class:"stack"});
      let key=crypto.randomUUID();
      const clear=()=>{preview.replaceChildren();message.replaceChildren();key=crypto.randomUUID();};
      for(const field of [possession,start,end,note])field.addEventListener("input",clear);
      const cancel=button(t("common.cancel"),()=>active.length?overview():pane.close());
      const common=()=>({...base,possessionDate:possession.value||null,privateNote:note.value.trim()||null});
      const proposed=()=>({...common(),start:start.value||null,end:end.value});
      const review=()=>run(async()=>{
        clear();
        const values=proposed();
        const result=await send("POST",endpoint,{action:"preview",...values});
        const agreement=h("input",{type:"checkbox",autocomplete:"off"});
        const submit=button(H("save"),()=>run(async()=>{
          if(agreement.checked && JSON.stringify(values)===JSON.stringify(proposed()))
            await save({...values,action:"confirm",confirmed:true,key});
        }),"");
        submit.disabled=true;
        agreement.onchange=()=>{submit.disabled=!agreement.checked;};
        preview.replaceChildren(h("div",{class:"gp-review stack"},
          boundary(result),counts(result),warnings(result),text(H("preserve")),
          check(agreement,H(values.start?"confirmRange":"confirm",{name,date:day(values.end),
            start:values.start?day(values.start):"",zone:d.timeZone})),submit));
        preview.scrollIntoView({block:"nearest"});
      });
      const expand=()=>{
        clear();
        if(!end.value)end.value=possession.value;
        dates.replaceChildren(grid(field(H("start"),start),field(H("end"),end)),
          text(H("periodHelp",{zone:d.timeZone})),button(H("preview"),review),preview);
      };
      const owner=active.find(item=>item.possessionDate && item.id!==p?.id);
      if(!owner)form.append(field(H("possession"),possession),text(H("onlyDate")));
      else form.append(text(H("possession")+" · "+day(owner.possessionDate)));
      form.append(field(H("private"),note),dates,cancel);
      if(p?.state==="confirmed" || record || owner)expand();
      else {
        const dateOnly=button(H("dateOnly"),()=>run(()=>save({...common(),key,action:"possession"})));
        dateOnly.disabled=!possession.value;
        possession.oninput=()=>{dateOnly.disabled=!possession.value;};
        dates.append(button(H("record"),expand,""),dateOnly);
      }
      if(active.length)body.replaceChildren(h("h3",{},name));
      body.append(form);
      pane.content.scrollTop=0;
    }
    overview();
    if(saved)body.prepend(notice(H("saved"),"ok"));
  }
  choice.onchange=()=>run(()=>load());
  pane.open();
  void run(()=>load());
}

// The badge describes the evidence, even when the response window is unusable.
function badge(r,name){
  if(!r)return null;
  const x=r.productExposure;
  const note=[...r.exclusionReasons,...r.flags];
  return h("details",{class:"gp-insulin-history-badge small","data-cohort":x.cohort},
    h("summary",{},(x.needsReview?H("review")+" · ":"")+H(x.cohort==="unknown"?"unknownName":x.cohort,{name})+(r.eligible?"":" · "+H("excluded"))),
    text(H(x.evidence==="unknown"?"noEvidence":x.evidence,{name})),
    note.length?text(reasons(note)):null,r.missing.length?text(H("missing",{what:reasons(r.missing)})):null);
}
export function logExposure(r,range,filters,changed){
  const disabled={controls:null,reset(){},refresh(){},matches:()=>true,badge:()=>null};
  if(!r.historyAvailable || !r.insulins.length)return disabled;
  const pick=picker(r,filters.historyProduct??r.historyProducts[0]?.id??"",true);
  const only=h("input",{type:"checkbox",checked:filters.baselineOnly});
  const label=h("span",{}),toggle=check(only,label),status=h("div",{role:"status"});
  const name=()=>pick.selectedOptions[0]?.textContent;
  let index=new Map(),seq=0;
  async function refresh(){
    const ticket=++seq;
    if(!pick.value && filters.historyProduct===undefined){
      const current=await ref().catch(()=>null);
      if(ticket!==seq)return;
      if(current?.historyProducts?.length){
        pick.value=String(current.historyProducts[0].id);
        pick.dispatchEvent(new Event("selectionrefresh"));
      }
    }
    toggle.hidden=!pick.value;
    label.textContent=H("historical_baseline",{name:name()});
    if(!pick.value){index.clear();only.checked=false;filters.baselineOnly=false;return;}
    try{
      const data=await rows({...Object.fromEntries(range),productId:pick.value,hours:2});
      if(ticket!==seq)return;
      index=new Map(data.map(r=>[r.ref,r]));
      status.replaceChildren();
    }catch(e){
      if(ticket!==seq)return;
      index.clear();status.replaceChildren(error(e));
    }
  }
  pick.onchange=async()=>{filters.historyProduct=pick.value;index.clear();status.replaceChildren();changed();await refresh();changed();};
  only.onchange=()=>{filters.baselineOnly=only.checked;changed();};
  const find=item=>item.entry?.deletedAt?null:index.get(item.row?.key??("journal:"+item.entry?.id));
  return {
    controls:h("div",{class:"gp-insulin-history"},grid(field(H("compare"),pick),toggle),status),
    reset(){only.checked=false;filters.baselineOnly=false;},refresh,
    matches:item=>!only.checked || find(item)?.productExposure.cohort==="historical_baseline",
    badge:item=>badge(find(item),name()),
  };
}
function stats(label,s){
  const metric=(key,d,format)=>[h("dt",{},key),h("dd",{},format(d.median)+" (n="+d.n+")")];
  const mins=v=>v==null?"–":n(v,0)+" min";
  return h("section",{},h("strong",{},label+" ("+s.n+")"),
    h("dl",{class:"gp-stats small"},metric(H("coverage"),s.coverage,pct),metric(H("glucose"),s.startMmolL,glu),
      metric(H("rise"),s.riseMmolL,glu),metric(H("peak"),s.peakMinutes,mins),
      s.hourly.map(d=>metric(H("hour",{h:d.hour}),d,glu)),h("dt",{},H("lows")),
      h("dd",{},(s.lowEpisodes.total??"–")+" (n="+s.lowEpisodes.n+")")));
}
function results(data,name,only){
  const [s]=data,groups=data.filter(r=>r.kind==="group"),meals=data.filter(r=>r.kind==="meal");
  const content=h("div",{class:"stack"});
  const list=h("div",{}),filter=h("input",{type:"checkbox",checked:only.value});
  const render=()=>{
    only.value=filter.checked;
    const visible=meals.filter(r=>!only.value || r.productExposure.cohort==="historical_baseline");
    list.replaceChildren(...visible.map(r=>h("div",{class:"gp-insulin-history-row"},
      h("strong",{},r.name??H("meal"))," · ",day(r.date)," ",fmtMinute(r.minute),badge(r,name),
      text([H(r.matchStatus),r.matchRef,r.context,r.place,H("coverage")+" "+pct(r.sensorCoverage),
        H("glucose")+" "+glu(r.startMmolL),H("rise")+" "+glu(r.riseMmolL)].filter(Boolean).join(" · ")))));
    if(!visible.length)list.append(text(H("empty")));
  };
  filter.onchange=render;
  render();
  content.append(counts(s),text(H("available",s)),notice(H(s.state,{name,n:s.pairs}),s.state==="no_baseline"?"":"ok"),
    text(H("rules",{low:glu(s.lowThreshold)})));
  const grouped=groups.length>3 ? h("details",{},h("summary",{},H("groups",{n:groups.length}))) : content;
  if(grouped!==content)content.append(grouped);
  for(const g of groups){
    grouped.append(h("details",{class:"gp-insulin-history-row"},h("summary",{},
      [g.name??H("meal"),g.context,g.place,H("pairs",{n:g.pairs})].filter(Boolean).join(" · ")),
      grid(g.baseline.n?stats(H("baseline"),g.baseline):null,g.exposed.n?stats(H("with",{name}),g.exposed):null),
      g.pairedRiseDifference?.n?text(H("difference",{delta:glu(g.pairedRiseDifference.median),n:g.pairedRiseDifference.n})):null));
  }
  content.append(h("details",{},h("summary",{},H("details")+" ("+meals.length+")"),
    check(filter,H("historical_baseline",{name})),list));
  return content;
}
export function baselineCard(d,state){
  const root=h("section",{class:"card gp-insulin-history stack",hidden:true});
  const values=state.productReport??={hours:2,filter:{value:false}};
  async function init(){
    const r=await ref(true);
    if(!r.historyAvailable || !r.insulins.length)return;
    const requested=r.insulins.find(i=>i.id===state.historyProduct);
    const pick=picker(r,values.productId??requested?.id??r.historyProducts[0]?.id??"",true);
    const from=dateInput(values.start),through=dateInput(values.through);
    const window=select([1,2,3,4,6].map(k=>[k,H("hour",{h:k})]),values.hours);
    const output=h("div",{"aria-live":"polite"});
    const dates=h("div",{class:"stack"},grid(field(H("from"),from),field(H("throughLabel"),through),field(H("window"),window)),
      text(H("reporting",{from:day(d.from),to:day(addDays(d.to,-1)),zone:d.zone})),button(H("update"),()=>load()),output);
    let seq=0;
    async function load(){
      const ticket=++seq;
      const productId=pick.value;
      dates.hidden=!productId;
      if(!productId){values.productId="";return;}
      if(values.productId!==productId){
        const period=r.historyProducts.find(p=>p.id===Number(productId));
        const end=period?.end??d.from,previous=addDays(end,-90);
        from.value=period?.start>previous?period.start:previous;
        through.value=addDays(end,-1);
      }
      Object.assign(values,{productId,start:from.value,through:through.value,hours:window.value});
      if(!from.value || !through.value || from.value>through.value || through.value>addDays(from.value,399)){
        output.replaceChildren(notice(H("range"),"warn"));return;
      }
      output.replaceChildren(text(H("loading")));
      try {
        const data=await rows({productId,from:d.from,to:d.to,hours:window.value,baselineStart:from.value,baselineEnd:addDays(through.value,1)});
        if(ticket===seq)output.replaceChildren(results(data,pick.selectedOptions[0].textContent,values.filter));
      }catch(e){if(ticket===seq)output.replaceChildren(error(e));}
    }
    pick.onchange=()=>load();
    for(const input of [from,through,window])input.onchange=()=>{
      ++seq;output.replaceChildren();
      Object.assign(values,{start:from.value,through:through.value,hours:window.value});
    };
    root.hidden=false;
    const manage=button(H("title"),()=>openHistory(r,Number(pick.value)||undefined),"secondary small");
    root.append(h("h2",{},H("compare")),text(H("help")),grid(field(H("product"),pick),manage),dates);
    await load();
  }
  void init().catch(e=>{root.hidden=false;root.replaceChildren(error(e));});
  return root;
}
