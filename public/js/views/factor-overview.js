import {h,t,fmtDate,fmtStamp,select,field,gl,glu,gdelta,unitLabel,n,pct,signed} from "../lib.js";
import {F,factorName} from "./factor-layer.js";
import {openQuickLog} from "./quicklog.js";

const hint=(...body)=>h("p",{class:"small muted pi-hint"},body);
const detail=(title,...body)=>h("details",{class:"pi-detail"},h("summary",{},title),body);
const line=(date,at)=>h("a",{href:"#/inzichten?tab=timeline&mode=day&date="+date+(at?"&at="+at:"")},fmtDate(date));
const action=(text,href)=>h("a",{class:"btn secondary small",href},text);
const id=group=>JSON.stringify(group.codes);
const name=(data,key)=>factorName(key,data.labels[key]);

const MIN_DAYS=3;

export function factorNav(library=false) {
  return h("div",{class:"pi-actions fp-nav"},
    library?action("← "+F("layer"),"#/inzichten?tab=context"):action(F("library"),"#/factoren"),
    library?null:action(F("experiment"),"#/experiment"));
}

function readings(r,d,data){
  const stamp=ms=>fmtStamp(ms,"weekday",d.zone);
  const single=r.allDay&&fmtStamp(r.start,"date",d.zone)===fmtStamp(r.end-1,"date",d.zone);
  const title=r.allDay ? fmtDate(r.date)+(r.ongoing?" · "+F("ongoing"):single?" · "+t("journal.allDay"):" – "+fmtStamp(r.end-1,"dateLong",d.zone)):
    stamp(r.start)+(r.end?" – "+(r.ongoing?F("ongoing"):stamp(r.end)):"");
  const phase=(k,v,point)=>h("div",{},h("small",{},F(k)),
    h("strong",{},point?gl(point.v):v?.mean!=null?gl(v.mean):"–"),
    h("small",{},point?stamp(point.t):!v?F("unknown"):v.pending?F("pending"):
      v.coverage==null?F("samples",{count:v.n}):F("coverage",{p:pct(v.coverage)})));
  return h("article",{class:"fp-episode"},
    h("h3",{},r.label||name(data,r.code)),hint(title," · ",unitLabel()),
    h("div",{class:"fp-phases"},phase("before",r.before),r.end?phase("during",r.during):phase("point",null,r.point),phase("after",r.after)),
    hint(F(r.allDay?"calendar":"hours"),r.end?"":" "+F("nearest")),
    r.other.length?hint(F("also")," ",r.other.map(k=>name(data,k)).join(" · ")):null,
    h("div",{class:"pi-actions"},line(r.date,r.start),
      h("a",{href:"#/logboek?date="+r.date+(r.source==="log"?"":"&journalEdit="+r.key.split(":")[1])},F("entry"))));
}

function comparison(d,g){
  const a=d.factors, labels=g.codes.map(k=>name(a,k)).join(" + ");
  const display=(key,v,delta=false)=>{
    if(v==null)return "–";
    if(key==="mean")return delta?gdelta(v):gl(v);
    if(key==="tir")return delta?signed(v*100,1)+" pp":pct(v,1);
    return (delta?signed:n)(v,key==="duration"?0:1);
  };
  const cell=(title,v)=>h("div",{},h("small",{},F(title)),h("b",{},v));
  const history=a.days.filter(x=>g.codes.every(k=>x.codes.includes(k))).reverse();
  return h("div",{class:"fp-report"},
    h("h3",{},labels),
    hint([F("observed",{count:g.days}),F("usable",{count:g.usable}),F("matched",{count:g.n}),
      ...(g.n?[F("periods",{count:g.runs})]:[])].join(" · ")),
    h("strong",{class:"fp-state"},F(g.confidence)),
    g.n ? h("div",{class:"fp-table"},g.scores.map(s=>h("div",{class:"fp-metric"},
      h("div",{},h("b",{},F("metric."+s.key,{unit:unitLabel()})),h("small",{},F("pairsN",{count:s.n}))),
      cell("marked",display(s.key,s.with)),cell("control",display(s.key,s.reference)),cell("diff",display(s.key,s.difference,true))))) :
      hint(F("noMatch")),
    g.basalChanged?hint(F("basalChanged",{count:g.basalChanged,total:g.n})):null,
    hint(F(g.n?"caveat":"absent")),
    detail(F("dates"),history.map(x=>{
      const control=g.pairs.find(([day])=>day===x.date)?.[1];
      const other=x.codes.filter(k=>!g.codes.includes(k));
      return h("div",{class:"pi-row"},line(x.date),h("strong",{},x.complete?glu(x.mean)+" · "+pct(x.tir):F("partial")),
        h("small",{},F("coverage",{p:pct(x.coverage)}),control?[" · "+F("paired")+" ",line(control)]:null,
          other.length?" · "+other.map(k=>name(a,k)).join(" · "):""));
    })),
    detail(F("how"),hint(F("rule",{low:gl(d.provenance.low),high:glu(d.provenance.high)})),hint(F("thresholds")),
      hint(a.usual==null?F("sleepMissing"):F("sleepRule",{min:n(a.usual,0)})),hint(F("source"))));
}

export function factorOverview(d,state,refresh) {
  const data=d.factors, all=[...data.groups,...data.combined];
  const focus=data.rows.find(r=>r.key===state.focus);
  // One or two days say nothing about a factor. Those stay reachable from their own moment
  // on the timeline, but are not offered here as if there were something to compare.
  const asked=all.find(g=>id(g)===state.selected) ?? (focus?data.groups.find(g=>g.codes[0]===focus.code):null);
  const groups=all.filter(g=>g.days>=MIN_DAYS||g===asked);
  const rare=data.groups.filter(g=>!groups.includes(g)).length;
  const start=asked??groups[0];
  const head=h("div",{class:"fp-top"},h("h2",{},F("layer")),
    h("button",{class:"btn small",type:"button",onclick:()=>openQuickLog(refresh,"factor",{date:d.anchor})},F("log")));
  if(!start)return h("section",{class:"card pi-card"},head,hint(rare?F("tooFew",{min:MIN_DAYS}):F("empty")),factorNav());
  const output=h("div",{class:"fp-report"});
  function paint(g) {
    state.selected=id(g);
    const matches=data.rows.filter(r=>g.codes.includes(r.code) && (g.codes.length===1 ||
      data.days.some(day=>day.date===r.date&&g.codes.every(k=>day.codes.includes(k)))));
    const main=matches.find(r=>r.key===state.focus)??matches[0];
    const rest=matches.filter(r=>r!==main);
    output.replaceChildren(...[
      main?readings(main,d,data):null,
      rest.length?detail(F("more",{n:rest.length}),rest.map(r=>readings(r,d,data))):null,
      data.total>data.rows.length?hint(F("limitedRows",{n:data.rows.length})):null,
      comparison(d,g)].filter(Boolean));
  }
  const pick=select(groups.map((g,i)=>[i,g.codes.map(k=>name(data,k)).join(" + ")+" ("+g.days+")"]),
    groups.indexOf(start),{onchange:e=>{state.focus=null;paint(groups[Number(e.target.value)]);}});
  paint(start);
  return h("section",{class:"card pi-card fp-overview"},head,field(F("pick"),pick),rare?hint(F("rare",{count:rare,min:MIN_DAYS})):null,output,factorNav());
}
