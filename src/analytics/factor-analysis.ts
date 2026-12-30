import type { Occurrence } from "../factor-context.ts";
import type { Reading } from "./events.ts";
import type { Ctx } from "./dashboard.ts";
import { glucoseStats, sensorWindow, type EventView } from "./compute.ts";
import { addDays, daysBetween, localStartUtc, weekday, toLocal } from "./time.ts";
import { HOUR, median, mean, sliceAt } from "./reactions.ts";

type Day = {date:string; place:string; movement:string; duration:number|null; hr:number|null; hrv:number|null; basal?:string|null};
const metrics = ["mean","tir","hr","hrv","duration"] as const;
type Values = Record<typeof metrics[number],number|null>;
type Summary = Day & Values & {codes:string[]; coverage:number; complete:boolean};
const intersects = (f:Occurrence,a:number,b:number) => f.start<b && (f.end??f.start+1)>a;

// A different long-acting dose or product on the control day can explain the whole
// difference, so an equal regimen is preferred and an unequal one is reported.
const otherBasal=(a:Summary,b:Summary)=>a.basal!=null&&b.basal!=null&&a.basal!==b.basal;

// One matched control per distinct day. Repeated notes and multi-day episodes
// never count as independent repetitions. An absent log is only a comparator.
function compare(days:Summary[], codes:string[]) {
  const cases=days.filter(d=>codes.every(k=>d.codes.includes(k)));
  const controls=days.filter(d=>d.complete && !codes.some(k=>d.codes.includes(k)) &&
    (!codes.includes("shortSleep") || d.duration!=null) &&
    (!codes.some(k=>["office","home","mixed"].includes(k)) || d.place!=="unknown"));
  const pairs:{day:Summary; control:Summary}[]=[];
  for(const d of cases.filter(d=>d.complete).reverse()){
    const candidates=controls.filter(c=>
      (weekday(c.date)>5)===(weekday(d.date)>5) &&
      Math.abs(daysBetween(c.date,d.date))<=28 &&
      (codes.includes("training") || codes.includes("intense") || d.movement===c.movement) &&
      (codes.some(k=>["office","home","mixed"].includes(k)) || d.place==="unknown" || d.place===c.place)
    ).sort((a,b)=>Number(otherBasal(d,a))-Number(otherBasal(d,b))||Math.abs(daysBetween(d.date,a.date))-Math.abs(daysBetween(d.date,b.date)));
    const control=candidates[0];
    if(!control)continue;
    pairs.push({day:d,control});
    controls.splice(controls.indexOf(control),1);
  }
  const scores=metrics.map(key=>{
    const values=pairs.flatMap(({day,control})=>{
      const a=day[key], b=control[key];
      return a!=null&&b!=null?[{a,b}]:[];
    });
    return {key,n:values.length,with:mean(values.map(p=>p.a)),reference:mean(values.map(p=>p.b)),
      difference:mean(values.map(p=>p.a-p.b))};
  });
  const marked=new Set(cases.map(d=>d.date));
  const runs=new Set(pairs.map(({day})=>{
    let start=day.date;
    while(marked.has(addDays(start,-1)))start=addDays(start,-1);
    return start;
  })).size;
  const basalChanged=pairs.filter(p=>otherBasal(p.day,p.control)).length;
  return {codes,days:cases.length,basalChanged,usable:cases.filter(d=>d.complete).length,runs,n:pairs.length,scores,
    pairs:pairs.map(p=>[p.day.date,p.control.date]),
    confidence:pairs.length<3||runs<2?"few":pairs.length<7||runs<4||basalChanged*3>pairs.length?"limited":"repeated"};
}

export function factorAnalysis(ctx:Ctx, occurrences:Occurrence[], dates:Day[], quarters:Reading[],
  readings:Reading[], events:EventView[], intense:Set<string>, now:number) {
  const {tz,settings}=ctx;
  const from=localStartUtc(dates[0]!.date,tz);
  const earliest=localStartUtc(addDays(dates[0]!.date,-1),tz);
  const end=Math.min(now+1,localStartUtc(addDays(dates.at(-1)!.date,1),tz));
  const present=occurrences.filter(f=>intersects(f,from,end));
  const sleep=dates.slice(0,-1).flatMap(d=>d.duration==null?[]:[d.duration]);
  const usual=sleep.length>=5?median(sleep):null;
  const days:Summary[]=dates.map(({date,place,movement,duration,hr,hrv,basal})=>{
    const a=localStartUtc(date,tz), b=localStartUtc(addDays(date,1),tz);
    const points=sliceAt(quarters,a,b), quality=sensorWindow(points,a,b);
    const complete=b<=now && quality.adequate && points.length>0;
    const g=complete?glucoseStats(points.map(r=>r.v),settings):null;
    const codes=new Set(present.filter(f=>intersects(f,a,b)).map(f=>f.code));
    if(usual!=null && duration!=null && duration<=usual-60) codes.add("shortSleep");
    if(movement==="training") codes.add("training");
    if(intense.has(date)) codes.add("intense");
    return {date,place,movement,duration,hr,hrv,basal:basal??null,mean:g?.mean??null,tir:g?.inRange??null,
      complete,coverage:quality.fraction,codes:[...codes]};
  });
  const stage=(a:number,b:number)=>{
    const points=sliceAt(quarters,a,b), q=sensorWindow(points,a,b);
    const detail=sliceAt(readings,a,b);
    const ok=a>=earliest && b<=end && q.adequate && points.length>0;
    // Do not inflate a short interval into a quarter-hour. Return actual
    // sample count with no interpolation through a gap.
    const short=b-a< HOUR;
    const xs=short?detail:points;
    return {a,b,n:xs.length,mean:short? (b<=end ? mean(detail.map(r=>r.v)) : null) :
      ok ? mean(points.map(r=>r.v)) : null,
      coverage:short?null:q.fraction, pending:b>end};
  };
  const rows=present.slice(-240).reverse().map(f=>{
    const t=f.start, last=f.end??t, date=toLocal(t,tz).date;
    const aroundDay=f.allDay;
    const before=aroundDay?localStartUtc(addDays(date,-1),tz):t-HOUR;
    const after=aroundDay?localStartUtc(addDays(toLocal(last,tz).date,1),tz):last+HOUR;
    const spanEnd=Math.min(after,end);
    const other=new Set(present.filter(z=>z.code!==f.code&&intersects(z,before,spanEnd)).map(z=>z.code));
    for (const e of events) if(e.t<spanEnd && e.t+(e.exerciseMin??0)*60000>=before && !e.sameAs) {
      if(e.kind==="meal" || e.kind==="exercise") other.add(e.kind);
      if(e.bolus!=null || e.basal!=null || e.otherInsulin!=null) other.add("insulin");
    }
    const nearest=f.end?null:sliceAt(readings,t-5*60000,Math.min(end,t+5*60000+1)).sort((a,b)=>Math.abs(a.t-t)-Math.abs(b.t-t))[0];
    return {key:f.key,code:f.code,label:f.label,date,start:t,end:f.end,allDay:f.allDay,ongoing:f.ongoing,source:f.source,
      before:stage(before,t),during:f.end ? stage(t,last):null,point:nearest?{t:nearest.t,v:nearest.v}:null,
      after:f.ongoing?null:stage(last,after),other:[...other]};
  });
  const keys=[...new Set(days.flatMap(d=>d.codes))];
  const groups=keys.map(key=>compare(days,[key])).sort((a,b)=>b.days-a.days);
  const combinations=new Map<string,string[]>();
  for(const d of days) {
    // Limit combinatorics even for large imports. The detail still lists every co-occurrence.
    const codes=d.codes.filter(k=>k!=="training"||!d.codes.includes("intense")).slice(0,12).sort();
    for(let i=0;i<codes.length;i++)for(let j=i+1;j<codes.length;j++){
      const pair=[codes[i]!,codes[j]!];
      combinations.set(JSON.stringify(pair),pair);
      if(codes.length>=3&&codes.length<=5) combinations.set(JSON.stringify(codes),codes);
    }
  }
  const combined=[...combinations.values()].map(ks=>compare(days,ks)).sort((a,b)=>b.days-a.days || b.codes.length-a.codes.length).slice(0,24);
  return {days,groups,combined,rows,total:present.length,usual,labels:Object.fromEntries(present.filter(f=>f.label).map(f=>[f.code,f.label]))};
}
