import type { Reading } from "./events.ts";
import type { EventView } from "./compute.ts";
import { percentile, sensorWindow } from "./compute.ts";

export const MIN = 60_000, HOUR = 60 * MIN;
export const median = (a: number[]) => percentile([...a].sort((a,b) => a-b), .5);
export const mean = (a: number[]) => a.length ? a.reduce((s,n) => s+n,0)/a.length : null;

/** Separate missing minute readings without mistaking regular LibreView quarters for outages. */
export function runs(points:Reading[]) {
  const parts:Reading[][]=[];
  for (const [i,p] of points.entries()) {
    const prev=points[i-1],prev2=points[i-2],next=points[i+1];
    const minute=(prev&&prev2&&prev.t-prev2.t<=90_000)||(next&&next.t-p.t<=90_000);
    if(!prev||p.t-prev.t>(minute?6:20)*MIN) parts.push([]);
    parts.at(-1)!.push(p);
  }
  return parts;
}

// All windows are half-open. Never use a future value as the pre-meal measurement.
export function sliceAt<T extends {t:number}>(rows: T[], from: number, to: number) {
  function index(t: number) {
    let l=0, h=rows.length;
    while(l<h) {
      const m=(l+h)>>>1;
      if(rows[m]!.t<t) l=m+1; else h=m;
    }
    return l;
  }
  return rows.slice(index(from),index(to));
}

export function evidence(rows: Reading[], a: number, b: number) {
  const part=sliceAt(rows,a,b);
  const check=sensorWindow(part,a,b);
  let low:Reading|null=null, high:Reading|null=null;
  for(const p of part) {
    if(!low||p.v<low.v) low=p;
    if(!high||p.v>high.v) high=p;
  }
  return {...check, from:a,to:b,n:part.length,low,high};
}

export type Turn = {kind:"rise"|"fall";start:Reading;end:Reading};
// Descriptive reversals, not clinical alerts. Require a sustained change and a
// distinct reversal to start a new leg. Missing samples break the chain.
export function movements(points: Reading[], gap=20*MIN, amplitude=1, duration=10*MIN): Turn[] {
  const out:Turn[]=[];
  let low:Reading|undefined,high:Reading|undefined, last:Reading|undefined;
  let dir=0;
  function finish() {
    if(!low||!high||high.v-low.v+1e-8<amplitude||Math.abs(high.t-low.t)<duration) return;
    if(low.t<high.t) out.push({kind:"rise",start:low,end:high});
    else out.push({kind:"fall",start:high,end:low});
  }
  for(const p of points) {
    if(!last||!low||!high||p.t-last.t>gap) {
      finish();low=high=p;dir=0;
    } else if(dir>0&&high.v-p.v+1e-8>=amplitude) {
      finish(); low=p;dir=-1;
    } else if(dir<0&&p.v-low.v+1e-8>=amplitude) {
      finish(); high=p;dir=1;
    } else {
      if(p.v>high.v) high=p;
      if(p.v<low.v) low=p;
      if(!dir&&high.v-low.v+1e-8>=amplitude) dir=high.t>low.t?1:-1;
    }
    last=p;
  }
  finish();
  return out;
}

export function excursions(points:Reading[], low:number, high:number, gap=20*MIN) {
  const ranges:{side:"below"|"above"; first:number; last:number; count:number; extreme:Reading}[]=[];
  let active:typeof ranges[number]|undefined;
  for(const p of points){
    const side=p.v<low?"below":p.v>high?"above":null;
    if(!side) {active=undefined;continue;}
    if(!active||active.side!==side||p.t-active.last>gap){
      active={side,first:p.t,last:p.t,count:1,extreme:p};
      ranges.push(active);
    }else{
      active.count++;active.last=p.t;
      if(side==="below"?p.v<active.extreme.v:p.v>active.extreme.v)active.extreme=p;
    }
  }
  return ranges;
}

// Use quarter-hour history for comparisons so high-frequency days have
// no extra weight. Keep the highest actual measurement separately.
export function mealResponse(e:EventView, events:EventView[], quarters:Reading[], detail:Reading[], now:number, high:number){
  const at=e.t, stop=at+4*HOUR, firstEnd=at+2*HOUR;
  const before=sliceAt(detail,at-20*MIN,at+1).at(-1)??null;
  const pre=sliceAt(quarters,at-20*MIN,at+1).at(-1)??null;
  const next=events.find(p=>p.kind==="meal"&&p.t>at&&p.t<stop);
  const until=Math.min(now+1,stop,next?.t??Infinity);
  const observed=evidence(detail,at,until);
  const main=evidence(quarters,at,firstEnd);
  const initial=evidence(detail,at,Math.min(until,firstEnd));
  const usable=!!pre&&now>=firstEnd&&main.adequate&&main.maxGapMin<=20&&!e.overlap&&!e.unverified&&
    !e.exclusion&&(!next||next.t>=firstEnd);
  const pts=sliceAt(quarters,at,until);
  const rise=usable&&main.high?main.high.v-pre!.v:null;
  const legs=movements(pts,20*MIN,.8,15*MIN);
  const crests=legs.filter(l=>l.kind==="rise"&&l.end.v>(pre?.v??Infinity)+.5);
  const first=crests[0]?.end??initial.high;
  const peak=initial.high;
  const later=crests.find(l=>first&&l.end.t>=first.t+30*MIN&&
    legs.some(f=>f.kind==="fall"&&f.start.t===first.t&&f.end.t===l.start.t))?.end;
  const continuous=observed.maxGapMin<=20&&runs(sliceAt(detail,at,until)).length===1;
  const after=peak&&before&&peak.v-before.v>.5?
    sliceAt(detail,peak.t+1,until).find(r=>r.v<=before.v+.5&&r.v>=before.v-.5):undefined;
  const returned=after&&evidence(detail,at,after.t+1).maxGapMin<=20&&runs(sliceAt(detail,at,after.t+1)).length===1?after.t:null;
  const windowEnd=Math.min(firstEnd,until);
  const intake=events.filter(p=>p.t>=at&&p.t<windowEnd&&p.kind==="exercise"&&!p.sameAs);
  return {key:e.key,t:at,date:e.localDate,name:e.description,source:e.source,log:e.logEntryId,
    grams:e.carbs,quality:e.carbsQuality,pre:before,peak,measuredRise:before&&peak?peak.v-before.v:null,
    peakMin:peak?Math.round((peak.t-at)/MIN):null,returned,observedTo:until,second:continuous?later??null:null,
    delayed:continuous&&observed.high&&observed.high.t>=firstEnd&&before&&observed.high.v>before.v+.5?observed.high:null,
    // Only count both observed endpoints above target, no extrapolation over gaps.
    aboveMin:initial.n>1?Math.round(runs(sliceAt(detail,at,windowEnd)).flatMap(rs=>excursions(rs,-Infinity,high))
      .reduce((a,r)=>a+(r.last-r.first),0)/MIN):null,
    partial:until<firstEnd||!initial.adequate||initial.maxGapMin>20, overlap:e.overlap||!!next,
    exercise:intake.map(x=>({at:x.t,min:x.exerciseMin,estimated:!!x.exerciseEstimated})),
    usable,rise,baseline:pre?.v??null,coverage:main.fraction, next:next?.t??null};
}
