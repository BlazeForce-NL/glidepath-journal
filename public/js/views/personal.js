import { sessionHref } from "./workout-review.js";
import { baselineCard } from "./insulin-history.js";
import {h,get,t,fmtDate,fmtStamp,addDays,todayLocal,select,glu,gl,unitLabel,gdelta,gdiff,n,pct,signed,field,notice} from "../lib.js";
import { INSIGHTS } from "../navigation.js";
import { openContextLog } from "../navigation-ui.js";
import {timelineCard} from "./suunto-timeline.js";
import {clockAt} from "./insights.js";
import {onLive} from "../live.js";
import {describe} from "./journal.js";
import { insightDays } from "../hub.js";
import {factorOverview} from "./factor-overview.js";

const P=(k,p)=>t("personal."+k,p);
const num=(v,u,d=0)=>v==null?"–":n(v,d)+" "+u;
const span=(m)=>m==null?"–":Math.floor(m/60)+" "+P("hour")+" "+String(Math.round(m)%60).padStart(2,"0");
const delta=v=>v==null?"–":gdelta(v)+" "+unitLabel();
const dated=(ms,d)=>fmtStamp(ms,"weekday",d.zone);
const card=(...a)=>h("section",{class:"card pi-card"},a);
const hint=(...a)=>h("p",{class:"small muted pi-hint"},a);
const caption=(...a)=>h("h2",{},a);
const row=(label,value,extra)=>h("div",{class:"pi-row"},h("span",{},label),h("strong",{},value),extra?h("small",{class:"muted"},extra):null);
const detail=(title,...body)=>h("details",{class:"pi-detail"},h("summary",{},title),body);
const actions=(...a)=>h("div",{class:"pi-actions"},a);
const link=(text,href,cls="btn secondary small")=>h("a",{href,class:cls},text);
const url=(tab,params={})=>"#/inzichten?"+new URLSearchParams({tab,...params});
const add=(topic,date,refresh)=>h("button",{type:"button",class:"btn secondary small",
  onclick:()=>openContextLog(topic,date,refresh)}, "+ "+P(topic));
const toLine=(date,at=null,mode="night")=>url("timeline",{date,mode,...(at!=null?{at}:{})});
const historyLine=(date,at,label)=>link(label??fmtDate(date),toLine(date,at));
const source=(d)=>hint(P("sources")," · ",fmtDate(d.from)," – ",fmtDate(addDays(d.anchor,-1))," · ",P("excluded",{count:d.daysData.filter(p=>p.status!=="ok").length}));
const count=(rows,fn)=>rows.filter(fn).length;
const profile=(z)=>z.n?P("group",{n:z.n,value:delta(z.median),lo:delta(z.p25),hi:delta(z.p75)}):P("few");
const clock=(p,d)=>p?clockAt(p.t,d.zone):"–";

function morning(d,refresh) {
  const x=d.today, B=d.baseline, a=d.morning.all;
  const reading=(title,p,valid,mode="night")=>p?h("a",{class:"pi-reading",href:toLine(x.date,p.t,mode)},
    h("span",{},P(title),h("small",{},clock(p,d),valid?"":" · "+P("partial"))),h("b",{},glu(p.v)),h("span",{"aria-hidden":"true"},"›")):row(P(title),"–",P("noData"));
  const basal=d.insulin.filter(m=>m.basal!=null&&m.t>=x.clock.from-12*3600000&&m.t<x.clock.from+12*3600000);
  const items=d.context.filter(m=>x.context.includes(m.id)||m.data.ongoing);
  const notes=[...new Set(items.map(z=>z.kind==="note"&&!z.data.topic ? t("journal.kind.note") : P(z.data.condition||z.data.topic||z.kind)))];
  const base=(name,unit)=>{
    const value=x[name],b=B[name];
    const txt=value==null||b.n<5?P("few"):P("baseline",{n:b.n,median:num(b.median,unit,1),delta:signed(value-b.median,1)});
    return row(P(name),num(value,unit),txt);
  };
  return [
    card(h("div",{class:"pi-eyebrow"},P("night")," · ",fmtDate(d.anchor)),
      caption(P("morningTitle")),
      x.blocks.length?hint(x.blocks.map(b=>clockAt(b.from,d.zone)+" – "+clockAt(b.to,d.zone)).join("  ·  ")," · ",span(x.duration),x.manual?" · "+t("insights.sleepManual",{time:span(x.manual)}):""):hint(P("noSleep")),
      reading("clockLow",x.clock.low,x.clock.complete,"day"),reading("sleepLow",x.min,x.status==="ok"),
      reading("morningPeak",x.morning?.high,x.morning?.complete),
      x.blocks.length?base("minHr","bpm"):null,
      detail(P("recovery"),base("hrv","ms"),base("hr","bpm"),row(P("quality"),num(x.quality,"/ 100")),
        row(P("balance"),num(x.balance,"%")),hint(P("baselineHelp"))),
      hint(P("sparse")),actions(link(P("toGraph"),toLine(d.anchor,x.morning?.high?.t),"btn small"),link(P("trend"),url("trend")))),
    card(caption(P("pattern")),
      h("p",{class:"pi-big"},a.n?P("up",{n:a.n,k:a.up}):P("few")),
      a.n?hint(P("pairResult",{delta:delta(a.median),k:d.morning.meal.n})," ",P("association")):null,
      detail(P("why"),source(d),hint(P("pairRules")),row(P("registered"),profile(d.morning.meal)),
        row(P("unrecorded"),profile(d.morning.noMeal)),hint(P("middle")),
        actions(a.dates.map(z=>historyLine(z)))),
      h("h3",{},P("nextQuestion")),hint(P("wakeQuestion")),
      actions(add("waking",d.anchor,refresh),link(P("logFood"),"#/logboek?new=1&date="+d.anchor))),
    card(caption(P("path.title")),x.path?[
        ...["bed","low","rise","wake"].map(k=>x.path[k]?reading("path."+k,x.path[k],true):row(P("path."+k),"–",P(k==="rise"?"path.noRise":"noData"))),
        x.path.bed&&x.path.wake?row(P("path.change"),delta(x.path.wake.v-x.path.bed.v)):null]:hint(P("few")),
      hint(P("path.help",{step:gdiff(1)+" "+unitLabel()}))),
    card(caption(P("early")),row(fmtDate(x.date),delta(x.early)),
      d.overnight.n?row(P("up",{n:d.overnight.n,k:d.overnight.up}),delta(d.overnight.median)):hint(P("few")),
      hint(P("earlyRule")),
      x.interruptions.length?[hint(P("breakRule")),x.interruptions.map(z=>row(
        historyLine(x.date,z.t,clock(z,d)),delta(z.delta),num(z.minutes,"min")))]:null,
      x.sleepMoves.length?detail(P("sleepMoves"),hint(P("rules")),x.sleepMoves.map(z=>row(
        historyLine(x.date,z.end.t,clock(z.start,d)+" – "+clock(z.end,d)),delta(z.end.v-z.start.v)))):null),
    card(caption(P("around")),notes.length?hint(notes.join(" · ")):hint(P("contextMissing")),
      x.blocks.length>1?hint(P("splitSleep",{n:x.blocks.length})):null,
      x.food?row(P("firstMeal"),clockAt(x.food,d.zone)):null,
      x.preMeal?row(P("priorFood"),glu(x.preMeal.v),clock(x.preMeal,d)+" · "+P("fastingUnknown")):null,
      x.lowCount!=null?row(P("lowPeriods"),x.lowCount,num(x.lowMin,"min")+" · "+P("lowerTime")):null,
      row(P("previous"),P(x.previous.movement)),basal.map(q=>row(P("basal"),num(q.basal,P("iu"),1),clock(q,d)+" · "+P(q.status))),
      actions(link(P("context"),url("context",{date:d.anchor})),add("illness",d.anchor,refresh),add("medication",d.anchor,refresh))),
    changes(d),
    detail(P("proof"),hint(P("limits")),hint(P("coverage",{n:x.n,gap:x.gap??"–",fraction:pct(x.coverage)})),
      hint(P("method")+" · "+d.provenance.version+" · "+d.zone+" · "+glu(d.provenance.low)+" – "+glu(d.provenance.high)),
      d.provenance.receipts.map(p=>row(P("arrival")+" · "+({suunto_api:"Suunto",garmin_api:"Garmin",libreview_csv:"LibreView",librelinkup:"LibreLinkUp"}[p.source]),dated(p.received,d))),
      hint(P("sourceTimes",{n:d.conflicts})),hint(P("observed")))];
}

function changes(d){
  const {turns,episodes,coverage}=d.recent;
  const point=(at,txt,side)=>h("a",{class:"pi-reading",href:toLine(d.anchor,at,"day")},h("span",{},txt),h("strong",{},side),h("span",{},"›"));
  return card(caption(P("events")),hint(P("rules")),hint(P("dayCoverage",{fraction:pct(coverage?.fraction),gap:coverage?.maxGapMin??"–"})),
    detail(P("turns",{n:turns.length}),turns.map(o=>point(o.end.t,[P(o.kind),clock(o.start,d)+" – "+clock(o.end,d)].join(" · "),delta(o.end.v-o.start.v)))),
    detail(P("outside",{n:episodes.length}),episodes.map(o=>point(o.extreme.t,P(o.side)+" · "+clockAt(o.first,d.zone)+" – "+clockAt(o.last,d.zone),glu(o.extreme.v)))),
    hint(P("gaps")));
}

const formats={duration:span,hrv:v=>num(v,"ms"),minHr:v=>num(v,"bpm"),hr:v=>num(v,"bpm"),deep:span,
  mean:glu,delta,cv:v=>pct(v,1),tir:pct,above:pct,below:pct,quality:v=>num(v,"/ 100"),balance:v=>num(v,"%"),
  steps:v=>num(v,""),beforeFood:glu,early:delta,dayMean:glu};
const measures=[["duration","deep","quality"],["hrv","hr","minHr","balance","steps"],["mean","tir","below","above","cv","early","delta","beforeFood","dayMean"]];
function medianOf(xs){
  if(!xs.length)return null;
  const sorted=[...xs].sort((a,b)=>a-b),mid=Math.floor(xs.length/2);
  return (sorted[mid]+sorted[xs.length-1-mid])/2;
}
function compareNights(d){
  const groups=["duration","hrv","minHr"].map(key=>{
    const ref=medianOf(d.daysData.map(p=>p[key]).filter(v=>v!=null));
    const days=d.daysData.filter(p=>p[key]!=null&&p.dayMean!=null);
    const sets=[days.filter(p=>p[key]<ref),days.filter(p=>p[key]>ref)];
    const ok=sets.every(s=>s.length>=3);
    return detail(P(key)+" · "+(ref==null?"–":formats[key](ref)),
      sets.map((s,i)=>[row(P(i?"higher":"under")+" · "+s.length,ok?glu(medianOf(s.map(p=>p.dayMean))):"–"),
        actions(s.map(z=>historyLine(z.date)))]),!ok?hint(P("few")):null);
  });
  return detail(P("priorSleep"),hint(P("pairHint")),groups,hint(P("signal")));
}
function trends(d,state) {
  const days=d.daysData;
  let index=Math.min(days.length-1,state.index??days.length-1);
  const title=h("strong",{}), jump=link(P("night"),"");
  const bar=h("input",{type:"range","aria-label":P("inspect"),min:0,max:days.length-1,step:1,value:index});
  const summary=h("div",{class:"pi-summary"});
  const hosts=measures.map((keys,k)=>{
    const picker=select(keys.map(key=>[key,P(key)]),state.metrics[k],{"aria-label":P(["sleep","recovery","glucose"][k])});
    const v=h("strong",{}),g=h("div",{class:"pi-graph"}),meta=hint();
    picker.addEventListener("change",()=>{state.metrics[k]=picker.value;paint();});
    function pick(e){
      const r=g.getBoundingClientRect();
      index=Math.max(0,Math.min(days.length-1,Math.round((e.clientX-r.left-36)/(r.width-46)*(days.length-1))));
      paint();
    }
    g.addEventListener("pointerdown",e=>{g.setPointerCapture(e.pointerId);pick(e);});
    g.addEventListener("pointermove",e=>{if(g.hasPointerCapture(e.pointerId))pick(e);});
    return {v,g,meta,el:h("div",{class:"pi-level pi-c"+k},h("div",{class:"pi-bar"},picker,v),g,meta)};
  });
  const panel=card(h("div",{class:"pi-bar"},title,jump),bar,hosts.map(m=>m.el),
    hint(P("legend")),summary,compareNights(d),detail(P("dataQuality"),source(d),hint(P("limits")),days.map(p=>
      row(historyLine(p.date),P(p.status),P("coverage",{n:p.n,gap:p.gap??"–",fraction:pct(p.coverage)})))));
  function paint(){
    state.index=index;
    const day=days[index];
    title.textContent=fmtDate(day.date);
    bar.value=index;bar.setAttribute("aria-valuetext",fmtDate(day.date));jump.href=toLine(day.date);
    summary.replaceChildren(hint(P(day.status)," · ",P(day.previous.movement)," · ",P(day.place)));
    hosts.forEach(({v,g,meta},k)=>{
      const key=state.metrics[k],fmt=formats[key];
      const values=days.map(z=>z[key]);
      const points=values.filter(x=>x!=null);
      v.textContent=fmt(day[key]);
      if(!points.length){g.replaceChildren(hint(P("few")));meta.textContent="";return;}
      const mean=values.map((value,i)=>{
        const valid=values.slice(Math.max(0,i-6),i+1).filter(u=>u!=null);
        return i>=6&&value!=null&&valid.length>=5?valid.reduce((a,b)=>a+b)/valid.length:null;
      });
      const n7=values.slice(Math.max(0,index-6),index+1).filter(v=>v!=null).length;
      meta.textContent=P("rolling",{v:fmt(mean[index]),n:n7,count:points.length});
      const w=Math.max(235,Math.round(g.getBoundingClientRect().width)),left=36,right=w-10;
      let min=Math.min(...points),max=Math.max(...points);
      const pad=Math.max((max-min)*.12,["tir","cv","above","below"].includes(key)?.015:key==="duration"?20:1);
      min=key==="delta"||key==="early"?min-pad:Math.max(0,min-pad);
      max=max+pad;
      const label=v=>["mean","delta","beforeFood","early","dayMean"].includes(key)?gl(v):["duration","deep"].includes(key)?n(v/60,1)+"h":["cv","above","below","tir"].includes(key)?pct(v):n(v,0);
      const x=i=>left+(right-left)*i/(days.length-1),y=v=>9+(max-v)*58/(max-min);
      const svg=h("svg:svg",{viewBox:"0 0 "+w+" 97",role:"img","aria-label":P(key)+" · "+fmtDate(day.date)+" · "+v.textContent});
      for(const q of [min,max])svg.append(h("svg:line",{x1:left,x2:right,y1:y(q),y2:y(q),class:"pi-grid"}),h("svg:text",{x:left-5,y:y(q)+4,"text-anchor":"end"},label(q)));
      svg.append(h("svg:line",{x1:x(index),x2:x(index),y1:4,y2:73,class:"pi-cursor"}));
      let line="";
      values.forEach((v,i)=>{
        if(v==null)return;
        if(mean[i]!=null)line+=(mean[i-1]!=null?"L":"M")+x(i)+" "+y(mean[i])+" ";
        if(i!==index)svg.append(h("svg:circle",{cx:x(i),cy:y(v),r:days.length>30?1.8:2.6,class:"pi-daily"}));
      });
      if(line)svg.append(h("svg:path",{d:line,class:"pi-seven",fill:"none"}));
      if(day[key]!=null)svg.append(h("svg:circle",{cx:x(index),cy:y(day[key]),r:4.7,class:"pi-current"}));
      for(const i of [0,Math.floor(days.length/2),days.length-1])
        svg.append(h("svg:text",{x:x(i),y:89,"text-anchor":i===0?"start":i===days.length-1?"end":"middle"},fmtDate(days[i].date,false)));
      g.replaceChildren(svg);
    });
  }
  bar.oninput=()=>{index=Number(bar.value);paint();};
  let width=0;
  const observer=new ResizeObserver(()=>{
    if(!panel.isConnected){observer.disconnect();return;}
    if(panel.clientWidth!==width)requestAnimationFrame(()=>{
      if(panel.isConnected && panel.clientWidth!==width){width=panel.clientWidth;paint();}
    });
  });
  observer.observe(panel);
  requestAnimationFrame(paint);
  return panel;
}

function chooser(items,state,key,label,show,empty) {
  if(!items.length)return card(hint(P(empty)));
  const getId=e=>String(e.key??e.id);
  const choice=select(items.map(z=>[getId(z),label(z)]),state[key]??getId(items[0]),{"aria-label":P(key)});
  const host=h("div",{class:"pi-choice"});
  function paint(){
    state[key]=choice.value;
    host.replaceChildren(...show(items.find(e=>getId(e)===choice.value)??items[0]));
  }
  choice.onchange=()=>{
    paint();
    if(key==="session" && location.hash.startsWith("#/inzichten?")){
      const params=new URLSearchParams(location.hash.split("?")[1]);
      params.set("session",choice.value);
      history.replaceState(history.state,"","#/inzichten?"+params);
    }
  };
  paint();
  return h("div",{class:"pi-wrap"},card(field(P(key),choice)),host);
}
function meals(d,state,refresh) {
  const ms=[...d.meals].reverse();
  return [actions(link(P("logFood"),"#/logboek?new=1&date="+d.anchor),add("workplace",d.anchor,refresh)),
    chooser(ms,state,"meal",m=>dated(m.t,d)+" · "+m.name,m=>{
      const compare=ms.filter(z=>m.matched.includes(z.key));
      const night=[...d.daysData,d.today].find(z=>z.date===m.night);
      const time=p=>p?clock(p,d):null;
      const median=rows=>{
        const values=rows.map(z=>z.rise).sort((a,b)=>a-b),mid=Math.floor(values.length/2);
        return (values[mid]+values[values.length-1-mid])/2;
      };
      const split=(field,keys)=>keys.map(key=>{
        const rows=compare.filter(p=>p[field]===key);
        if(!rows.length)return null;
        return detail(P(key)+" · "+rows.length+" · "+(rows.length>=3?delta(median(rows)):P("few")),
          rows.length>=3?hint(P("range")+" · "+delta(Math.min(...rows.map(q=>q.rise)))+" – "+delta(Math.max(...rows.map(q=>q.rise)))):null,
          rows.map(q=>row(link(fmtDate(q.date),toLine(q.date,q.t,"day")),delta(q.rise),q.name)));
      });
      return [card(caption(m.name),
        hint(dated(m.t,d)," · ",P(m.place)," · ",P(m.movement)," · ",num(m.grams,"g",1),m.quality?" · "+t("personal.carb."+m.quality):""),
        m.partial||m.overlap?notice(m.overlap?P("overlap"):P("partial"),"warn"):null,
        row(P("start"),glu(m.pre?.v),time(m.pre)),row(P("peak"),glu(m.peak?.v),time(m.peak)),
        row(P("rise"),delta(m.measuredRise),m.peak?P("timeTo",{n:m.peakMin}):null),
        row(P("over"),num(m.aboveMin,"min"),P("lower")),
        row(P("back"),m.returned?num(Math.round((m.returned-m.t)/60000),"min"):P("noReturn")),
        row(P("second"),glu(m.second?.v),time(m.second)),row(P("late"),glu(m.delayed?.v),time(m.delayed)),
        hint(P("watchUntil",{v:clockAt(m.observedTo,d.zone)})),actions(link(P("toGraph"),toLine(m.date,m.t,"day")),
          m.recipe?link(P("repeat"),"#/logboek?new=1&date="+todayLocal()+"&meal="+m.recipe+"&portion="+(m.portion??1)):null)),
        card(caption(P("around")),row(P("movement"),m.exercise.length?m.exercise.map(p=>clockAt(p.at,d.zone)+(p.min?" · "+(p.estimated?"≈":"")+n(p.min,0)+" min":"")).join(", "):P("unlogged")),
          row(P("insulin"),m.insulin.length?m.insulin.map(v=>clock(v,d)+" · "+P(v.status)).join(", "):P("unlogged")),
          night?[row(historyLine(night.date,null,P("nextNight")),glu(night.mean),P(night.status)),
            row(P("delta"),delta(night.delta),night.earlyMeal?P("earlyMealLabel"):null)]:hint(P("noNight"))),
        card(caption(P("sameMeal")),hint(P("mealCompare")),row(P("past"),compare.length),
          !m.usable?hint(P("notIncluded")):row(P("standardRise"),delta(m.rise)),
          !compare.length?hint(m.recipe?P("few"):P("recipeNeeded")):[
            h("h3",{},P("workplace")),split("place",["office","home","mixed","unknown"]),
            h("h3",{},P("activity")),split("movement",["training","movement","noneLogged","unknown"])],
          hint(P("association")),detail(P("proof"),hint(P("mealRules")),hint(P("mealSources",{p:pct(m.coverage)})),source(d)))];
    },"noMeals")];
}

function beforeSports(d,sessions){
  if(d.anchor!==localDate(d.now,d))return null;
  const last=d.latest;
  const meds=[...d.insulin,...d.context.filter(x=>x.data.topic==="medication")].filter(x=>x.t>=d.now-3*3600000);
  const profiles=[...new Set(sessions.map(s=>s.sportKey))].map(k=>{
    const available=sessions.filter(s=>last&&s.sportKey===k&&s.localDate<d.anchor&&s.inComparison&&
      s.glucose.start!=null&&Math.abs(s.glucose.start-last.v)<=2);
    if(!available.length)return null;
    return row(available[0].label,count(available,s=>s.glucose.lowReadings>0)+" / "+available.length,
      available.length<3?P("few"):P("observedBelow"));
  }).filter(Boolean);
  return card(caption(P("preSport")),
    last?row(P("latest"),glu(last.v),clock(last,d)+" · "+P("trendBefore")+" "+delta(last.change)):hint(P("freshOnly")),
    row(P("sinceMeal"),d.lastMeal?num(Math.floor((d.now-d.lastMeal)/60000),"min"):P("unlogged")),
    row(P("medicationAround"),meds.length?meds.map(m=>clock(m,d)+" · "+(m.data?m.text+" · "+P(m.data.state):P("insulin")+" · "+P(m.status))).join(", "):P("unlogged")),
    row(P("trainLoad"),span(d.trainingMin)),row(P("hrv"),num(d.today.hrv,"ms")),
    detail(P("sportProfile"),hint(P("evidenceOnly")),profiles.length?profiles:hint(P("few"))),hint(P("sportSafety")));
}
function sports(d,state) {
  const sessions=[...d.sports].sort((a,b)=>b.startUtc-a.startUtc);
  return [actions(link(P("sportLive"),"#/vandaag?mode=sport"),link(P("sportsFood"),"#/logboek?new=1&date="+d.anchor),link(P("allSports"),"#/sport-glucose?from="+d.from+"&to="+d.to)),
    ...[beforeSports(d,sessions)].filter(Boolean),
    chooser(sessions,state,"session",s=>dated(s.startUtc,d)+" · "+s.label,s=>{
      const night=[...d.daysData,d.today].find(n=>n.date===s.nextDay.date);
      const g=s.glucose,c=s.context;
      const intake=k=>num(c.intake[k].grams,"g",1)+(c.intake[k].partial?" · "+P("partial"):"");
      const graph=url("timeline",{session:s.id,date:d.anchor,days:d.days});
      return [card(caption(s.label),hint(dated(s.startUtc,d)," · ",num(s.duration,"min")," · ",num(s.avgHr,"bpm")),
        actions(link(P("trainingLine"),sessionHref(s.id,"during",d.days),"btn small"),
          link(P("nextNight"),sessionHref(s.id,"recovery",d.days)),
          link(t("overview.hub.view.sport-glucose"),sessionHref(s.id,"compare",d.days)),
          link(P("timeline"),graph)),
        g.quality!=="complete"?notice(P("partial"),"warn"):null,
        s.nearby?hint(P("nearby")):null,
        row(P("start"),glu(g.start),P("trendBefore")+" "+delta(g.trendBefore)),
        row(P("end"),glu(g.end)),row(P("changeG"),delta(s.change)),row(P("fall"),delta(g.drop),P("after4")),
        row(P("lowest"),glu(g.nadir),num(g.nadirMin,"min")),row(P("back"),num(g.recoverMin,"min")),
        row(P("perSession"),glu(s.during.low?.v),P("lowest")+" · "+clock(s.during.low,d)),
        row(P("afterOnly"),glu(s.post.low?.v),P("lowest")+" · "+clock(s.post.low,d)+(s.post.adequate?"":" · "+P("partial"))),
        row(P("hrv"),num(s.morning,"ms")),night?row(P("nextNight"),glu(night.mean),P(night.status)):null,
        night?detail(P("recoveryDetail"),row(P("duration"),span(night.duration)),row(P("minHr"),num(night.minHr,"bpm")),
          row(P("hrv"),num(night.hrv,"ms"),s.morning!=null&&night.hrv!=null?P("nightDiff")+" · "+signed(night.hrv-s.morning,1)+" ms":null),
          row(P("below"),pct(night.below)),row(P("dayMean"),glu(night.dayMean)),hint(P("association"))):null),
        card(caption(P("fuel")),row(P("sinceMeal"),num(c.lastMealMin,"min")),
          row(P("before"),intake("before")),row(P("during"),intake("during")),row(P("after"),intake("after")),
          row(P("insulin"),s.insulin.length?s.insulin.map(m=>clock(m,d)+" · "+P(m.status)).join(", "):P("unlogged")),
          !c.known?hint(P("fuelMissing")):null),
        card(caption(P("sportProfile")),hint(P("sportRules")),row(P("past"),s.past.n),
          s.past.n?row(P("observedBelow"),s.falls+" / "+s.past.n):null,
          s.past.n>=3?row(P("fall"),profile(s.past)):hint(P("few")),
          actions(s.previousIds.map(id=>{const z=sessions.find(w=>w.id===id);return link(fmtDate(z.localDate),url("timeline",{date:d.anchor,days:d.days,session:id}));})),
          hint(P("sportSafety")),detail(P("proof"),hint(P("middle")),hint(P("coverageSport",{coverage:pct(g.coverage),gap:g.maxGapMin??"–"})),source(d)))];
    },"noSports")];
}

function context(d,refresh) {
  const entries=d.context.map(e=>({t:e.t,allDay:e.data.allDay,body:row(e.text,
    describe({...e,occurredUtc:e.t,timeZone:d.zone}),link(P("edit"),"#/logboek?date="+localDate(e.t,d)+"&journalEdit="+e.id))}));
  for(const z of d.factors.rows.filter(r=>r.source==="log"))entries.push({t:z.start,
    body:row(z.label,"",link(P("edit"),"#/logboek?date="+z.date+"&edit="+z.key.split(":")[1]))});
  for(const z of d.insulin)entries.push({t:z.t,body:row(P("insulin"),[z.basal!=null?P("basal")+" "+num(z.basal,P("iu"),1):"",z.bolus!=null?num(z.bolus,P("iu"),1):"",z.other!=null?num(z.other,P("iu"),1):""].filter(Boolean).join(" · "),P(z.status))});
  const list=entries.sort((a,b)=>b.t-a.t);
  const days=[...d.daysData,d.today];
  const changes=[...d.context.filter(m=>m.data.topic==="medication"&&["stopped","change"].includes(m.data.state)),
    ...d.changes.map(m=>({...m,text:P("loggedChange")+" · "+n(m.previous,1)+" → "+num(m.current,P("iu"),1)}))].sort((a,b)=>b.t-a.t);
  const split=(m)=>{
    const anchor=localDate(m.t,d);
    const before=days.filter(q=>q.date<anchor&&q.date>=addDays(anchor,-7));
    const after=days.filter(q=>q.date>anchor&&q.date<=addDays(anchor,7)&&q.date<d.anchor);
    const duration=Math.min(before.length,after.length);
    const durationReference=d.baseline.duration;
    const marked=q=>q.illness||q.previous.illness||q.change||q.previous.change||q.earlyMeal||q.previous.alcohol||q.movementAtWake||
      q.previous.movement==="training"||q.previous.movement==="movement"||q.previous.stress||
      (q.duration!=null&&durationReference.n>=5&&Math.abs(q.duration-durationReference.median)>=60);
    const period=(name,set,filtered=false)=>{
      const rows=set.filter(q=>q.status==="ok"&&(!filtered||!marked(q)));
      const avg=key=>{const numbers=rows.map(z=>z[key]).filter(x=>x!=null);return numbers.length>=3?numbers.reduce((a,b)=>a+b)/numbers.length:null;};
      return [h("h3",{},P(name)+" · "+rows.length+" / "+duration),rows.length>=3?
        [row(P("mean"),glu(avg("mean"))),row(P("below"),pct(avg("below"))),row(P("delta"),delta(avg("delta"))),
          row(P("basePoint"),glu(avg("beforeFood")),P("fastingUnknown")),
          row(P("lowPeriods"),rows.reduce((n,r)=>n+r.lowCount,0),num(rows.reduce((n,r)=>n+r.lowMin,0),"min")+" · "+P("lowerTime")),
          row(P("illness"),count(rows,r=>r.illness)),row(P("training"),count(rows,r=>r.previous.movement==="training")),
          row(P("alcohol"),count(rows,r=>r.previous.alcohol)),row(P("stress"),count(rows,r=>r.previous.stress)),
          row(P("earlyMealLabel"),count(rows,r=>r.earlyMeal)),actions(rows.map(q=>historyLine(q.date)))]:hint(P("few"))];
    };
    const show=filtered=>[...period("priorDays",duration?before.slice(-duration):[],filtered),...period("laterDays",after.slice(0,duration),filtered)];
    return detail(fmtDate(anchor)+" · "+m.text,m.previous!=null?hint(P("includeExtra")):null,...show(false),
      detail(P("filtered"),hint(P("filterRule")),show(true)),hint(P("association")));
  };
  return [card(caption(P("add")),actions(add("medication",d.anchor,refresh),add("symptom",d.anchor,refresh)),
    detail(t("nav.otherLogs"),actions(["illness","sideEffect","stress","workplace","waking","alcohol"].map(z=>add(z,d.anchor,refresh)))),hint(P("medicineNote")),
    actions(link(P("confirm"),"#/vandaag"),link(P("journal"),"#/logboek?date="+d.anchor))),
    card(caption(P("medication")),hint(P("pendingNote")),
      d.base.filter(z=>["auto","skipped","libre"].includes(z.status)&&!d.insulin.some(m=>m.log!=null&&m.log===z.log)).map(z=>row(fmtDate(z.date),P(z.status))),
      changes.length?changes.map(split):hint(P("noChanges"))),
    card(caption(P("contextList")),!list.length?hint(P("noData")):null,
      list.map(q=>h("div",{class:"pi-context"},link(q.allDay ? fmtDate(localDate(q.t,d))+" · "+t("journal.allDay") : dated(q.t,d),
        toLine(localDate(q.t,d),q.allDay ? null : q.t,"day"),"pi-eyebrow"),q.body)))];
}
function localDate(at,d){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:d.zone,day:"2-digit",month:"2-digit",year:"numeric"}).formatToParts(new Date(at));
  return ["year","month","day"].map(k=>parts.find(p=>p.type===k).value).join("-");
}

export async function personalView(root,params){
  const tabs=INSIGHTS;
  const tab=tabs.includes(params.get("tab"))?params.get("tab"):"morning";
  const days=[7,28,90].includes(+params.get("days"))?+params.get("days"):insightDays();
  const date=params.get("date");
  const query=new URLSearchParams({days,...(date?{date}:{})});
  const state={session:params.get("session"),metrics:["duration","hrv","mean"],focus:params.get("focus"),selected:null,historyProduct:Number(params.get("productId"))};
  const container=h("div",{class:"pi-body"}),status=hint(),refresh=h("div",{role:"status"});
  const header=h("div",{class:"pi-head"},h("h1",{},t("overview.hub.view."+tab)));
  const wrap=h("div",{class:"personal"},header,refresh,container,status);
  let anchor;
  async function load(){
    const [d,s]=await Promise.all([get("/api/v1/insights?"+query+(tab==="context"?"&factors=1":"")),tab==="timeline"?get("/api/v1/settings"):Promise.resolve(null)]);
    const old=anchor;anchor=d.anchor;
    if(old&&old!==anchor)container.replaceChildren();
    const sel={mode:params.get("session")?"training":params.get("mode")==="day"?"day":"night",date:anchor,id:+params.get("session"),at:Number(params.get("at"))||null};
    const report={from:d.from,to:d.to,sessions:d.sports};
    const open=Array.from(container.querySelectorAll("details:not(.gp-insulin-history details)")).map(a=>a.open);
    const afterLog=()=>{
      state.selected=null;
      state.focus=null;
      if (wrap.isConnected) void load().catch(()=>refresh.replaceChildren(notice(P("stale"),"warn")));
    };
    const content=tab==="timeline"?timelineCard(report,s,container,sel):
      tab==="trend"?trends(d,state):tab==="meals"?meals(d,state,afterLog):tab==="sports"?sports(d,state):tab==="context"?[factorOverview(d,state,afterLog),...context(d,afterLog)]:morning(d,afterLog);
    if(content){
      container.replaceChildren(...(Array.isArray(content)?content:[content]));
      container.querySelectorAll("details").forEach((a,i)=>{if(open[i])a.open=true;});
      if(tab==="meals")container.prepend(baselineCard(d,state));
    }
    status.textContent=P("updated",{time:clockAt(d.now,d.zone),glucose:d.lastGlucose?dated(d.lastGlucose,d):"–",hr:d.lastWatch?dated(d.lastWatch,d):"–"});
    status.append(" · ",link(P("syncLink"),"#/instellingen?suunto=settings",""));
    refresh.replaceChildren();
    if(d.missingHours)status.append(hint(P("watchGap",{n:d.missingHours})));
  }
  await load();
  root.replaceChildren(wrap);
  onLive(wrap,async()=>{
    if(tab!=="timeline"&&wrap.contains(document.activeElement)&&document.activeElement.matches("select,input,[role=combobox]"))return;
    try{await load();}catch{refresh.replaceChildren(notice(P("stale"),"warn"));}
  });
}
