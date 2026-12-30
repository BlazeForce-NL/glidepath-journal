import { linkIndex } from "../meal-insulin.ts";
import type { Ctx } from "./dashboard.ts";
import { factorEvents } from "../factor-context.ts";
import { factorAnalysis } from "./factor-analysis.ts";
import { loadRange } from "./dashboard.ts";
import { addDays, localStartUtc, toLocal } from "./time.ts";
import { glucoseStats, percentile, sensorWindow } from "./compute.ts";
import { loadResolvedReadings, lastReadingUtc, type Reading } from "./events.ts";
import { buildSportGlucose } from "./sport-glucose.ts";
import { sleepNights, wellnessDays, watchGaps } from "../wellness.ts";
import { evidence, excursions, HOUR, mealResponse, mean, MIN, movements, runs, sliceAt } from "./reactions.ts";
import { oneBrand } from "../wearables/providers.ts";

// A response is recomputed from originals, never persisted as a second
// medical record. Version the rules together with their source watermarks.
export const RULES="personal/1.0";
type ContextRow = {id:number; t:number; kind:string; text:string; data:Record<string,string|number>};
type Recipe = {id:number; recipe:number; portion:number; snapshot:string|null; name:string; phase:string|null; extra:number};
function summary(xs:{date:string; value:number}[]) {
  const values=xs.map(p=>p.value).sort((a,b)=>a-b);
  return {n:xs.length, median:percentile(values,.5), p25:percentile(values,.25),p75:percentile(values,.75),
    dates:xs.map(p=>p.date), up:values.filter(x=>x>1e-6).length};
}
function detected(rows:Reading[], ctx:Ctx) {
  return {turns:movements(rows), episodes:excursions(rows,ctx.settings.low,ctx.settings.high)};
}
export function personalInsights(ctx:Ctx, anchor:string, days:number, now=Date.now(), mode:"base"|"app"|"factors"="base") {
  const {db,tz,settings}=ctx;
  const from=addDays(anchor,-days), to=addDays(anchor,1);
  const ahead=addDays(to,1), earliest=addDays(from,-1);
  const start=localStartUtc(from,tz), end=Math.min(localStartUtc(to,tz),now+1);
  const history=loadRange(ctx,earliest,ahead);
  const until=Math.min(history.toUtc,now+1);
  const factors=mode==="base"?[]:factorEvents(db,tz,history.fromUtc,end,now);
  const quarters=history.readings.filter(p=>p.t<until);
  const receipts=db.prepare(`SELECT source_type AS source, MAX(imported_at) AS received
    FROM import_job WHERE status IN ('ok','partial') AND source_type IN ('suunto_api','garmin_api','libreview_csv','librelinkup')
    GROUP BY source_type`).all();
  const detail=loadResolvedReadings(db,history.fromUtc,until,true).readings;
  const events=history.events.filter(e=>!e.sameAs&&e.t<until).sort((a,b)=>a.t-b.t);
  const sleep=sleepNights(db,earliest,ahead),well=wellnessDays(db,earliest,ahead);
  const sg=buildSportGlucose(ctx,from,to);
  const marks=(db.prepare(`SELECT id,occurred_utc t,kind,text,data_json AS json FROM journal_entry
    WHERE deleted_at IS NULL AND occurred_utc<? AND kind IN ('symptom','note','stress','wellbeing')
      AND (occurred_utc>=? OR json_extract(data_json,'$.ongoing')=1 OR json_extract(data_json,'$.until')>=?)
      ORDER BY occurred_utc,id`).all(until,history.fromUtc,earliest) as {id:number;t:number;kind:string;text:string;json:string}[])
    .map(({json,...m}):ContextRow=>({...m,data:JSON.parse(json)})).filter(m=>m.kind!=="note"||!!m.data.topic||m.data.allDay===1||
      (mode==="factors" && (!!m.data.factorId || !!m.data.intervalEndUtc)));
  const base=db.prepare("SELECT date,status,log_entry_id AS log FROM basal_day WHERE date>=? AND date<?").all(earliest,to) as {date:string;status:string;log:number|null}[];
  const recipes=new Map((db.prepare(`SELECT id,meal_id recipe,COALESCE(portion,1) portion,meal_items_json snapshot,
    meal_name name,sport_phase phase,COALESCE(carbs_extra_g,0) extra FROM log_entry WHERE occurred_utc>=? AND occurred_utc<?`)
    .all(start,end) as Recipe[]).map(r=>[r.id,r]));
  const insulin=events.filter(e=>e.basal!=null||e.bolus!=null||e.otherInsulin!=null).map(e=>({
    t:e.t,source:e.source,status:e.basalPending?"auto":e.unverified||e.possibleDuplicateOf?.length?"unknown":e.source==="libre"?"libre":"recorded",
    basal:e.basal,bolus:e.bolus,other:e.otherInsulin,log:e.logEntryId}));
  function context(a:number,b:number) {
    const first = toLocal(a,tz).date;
    return marks.filter(m=>m.t<b&&(m.t>=a||m.data.ongoing===1||
      (m.data.allDay===1&&toLocal(m.t,tz).date===first)||
      (typeof m.data.until==="string"&&m.data.until>=first)));
  }
  function tags(date:string) {
    const a=localStartUtc(date,tz),b=localStartUtc(addDays(date,1),tz);
    const notes=context(a,b);
    const has=(code:string)=>factors.some(f=>f.code===code&&f.start<b&&(f.end??f.start+1)>a);
    const workplaces=[...new Set(notes.filter(m=>m.data.topic==="workplace").map(m=>m.data.place))];
    const exercise=events.filter(e=>e.t>=a&&e.t<b&&e.kind==="exercise");
    return {place:workplaces.length===1?String(workplaces[0]):workplaces.length?"mixed":"unknown",
      movement:exercise.some(e=>e.activityId)?"training":exercise.length?"movement":
        well.has(date)&&b<=now?"noneLogged":"unknown",
      illness:has("illness")||notes.some(m=>m.data.condition==="illness"), alcohol:has("alcohol")||notes.some(m=>m.data.topic==="alcohol"),
      stress:has("stress")||notes.some(m=>m.kind==="stress"), change:notes.some(m=>m.data.topic==="medication"&&m.data.state==="change")};
  }
  function one(date:string) {
    const a=localStartUtc(date,tz), b=localStartUtc(addDays(date,1),tz);
    const w=well.get(date);
    const s=sleep.get(date);
    const parts=(s?.intervals??[]).filter(([u,v])=>v>u&&v<=now);
    const last=parts.at(-1),first=parts[0]?.[0];
    const valid=!!last&&!!s&&!!first&&parts.length===s.periods&&!parts.some(([u],i)=>i>0&&u<parts[i-1]![1]);
    const coverage=parts.map(([u,v])=>evidence(quarters,u,v));
    const ok=valid&&coverage.every(z=>z.adequate);
    const vs=parts.flatMap(([u,v])=>sliceAt(quarters,u,v).map(p=>p.v));
    const stats=ok?glucoseStats(vs,settings):null;
    const blocks=parts.map(([u,v])=>evidence(detail,u,v));
    const min=blocks.flatMap(p=>p.low?[p.low]:[]).sort((p,q)=>p.v-q.v)[0]??null;
    const max=blocks.flatMap(p=>p.high?[p.high]:[]).sort((p,q)=>q.v-p.v)[0]??null;
    const awake=last?.[1]??null;
    const before=awake?sliceAt(quarters,awake-HOUR,awake):[];
    const after=awake?sliceAt(quarters,awake,awake+HOUR):[];
    const paired=ok&&awake&&last&&last[1]-last[0]>=HOUR&&awake+HOUR<=now&&before.length===4&&after.length===4&&
      sensorWindow(before,awake-HOUR,awake).fraction===1&&sensorWindow(after,awake,awake+HOUR).fraction===1;
    const delta=paired?mean(after.map(p=>p.v))!-mean(before.map(p=>p.v))!:null;
    const food=awake?events.find(e=>e.t>=awake&&e.t<awake+2*HOUR&&(e.kind==="meal"||Number(e.carbs)>0)):null;
    const clockEnd=localStartUtc(date,tz,360);
    const morning=awake?evidence(detail,awake,awake+2*HOUR):null;
    const clock=evidence(detail,a,clockEnd);
    const shift=awake?events.filter(e=>e.t>=awake-HOUR&&e.t<awake+HOUR&&e.kind==="exercise").length:0;
    const firstHour=awake?sliceAt(quarters,awake,Math.min(awake+HOUR,food?.t??Infinity)):[];
    const prior=addDays(date,-1);
    const actual=valid&&s?s:null;
    // Compare the same two portions of an intact final sleep block. Never
    // label a difference across an interruption as an overnight rise.
    const earlier=awake?sliceAt(quarters,awake-3*HOUR,awake-2*HOUR):[];
    const early=ok&&last&&last[1]-last[0]>=3*HOUR&&earlier.length===4&&before.length===4&&
      sensorWindow(earlier,last[1]-3*HOUR,last[1]-2*HOUR).fraction===1&&
      sensorWindow(before,last[1]-HOUR,last[1]).fraction===1?
      mean(before.map(p=>p.v))!-mean(earlier.map(p=>p.v))!:null;
    // Bedtime, lowest point, start of the rise and waking: the course of the night, not only its last hours.
    const near=(t:number)=>sliceAt(quarters,t-20*MIN,t+20*MIN).sort((p,q)=>Math.abs(p.t-t)-Math.abs(q.t-t))[0]??null;
    const night=ok&&first&&awake?sliceAt(quarters,first,awake):[];
    const wholeNight=ok&&!!first&&!!awake&&sensorWindow(night,first,awake).adequate;
    const lowest=wholeNight?night.reduce((p,q)=>q.v<p.v?q:p):null, wakePoint=wholeNight?near(awake!):null;
    const path=lowest?{bed:near(first!),low:lowest,wake:wakePoint,
      // The last reading still close to the lowest one, and only when the rise is a clear one.
      rise:wakePoint&&wakePoint.v-lowest.v>=1?night.findLast(q=>q.t>=lowest.t&&q.v<=lowest.v+.3)??lowest:null}:null;
    const interruptions=valid?parts.slice(1).map(([u],i)=>{
      const v=parts[i]![1], t=Math.round((u-v)/MIN);
      const points=sliceAt(quarters,v-30*MIN,v+30*MIN);
      const check=sensorWindow(points,v-30*MIN,v+30*MIN);
      const left=points.filter(p=>p.t<v),right=points.filter(p=>p.t>=v);
      const diff=t>=30&&v-parts[i]![0]>=30*MIN&&check.fraction===1&&left.length===2&&right.length===2?
        mean(right.map(p=>p.v))!-mean(left.map(p=>p.v))!:null;
      return {t:v,minutes:t,delta:diff};
    }):[];
    const dayPoints=sliceAt(quarters,a,b);
    const dayMean=b<=now&&sensorWindow(dayPoints,a,b).adequate?mean(dayPoints.map(p=>p.v)):null;
    const segments=valid?blocks.flatMap(p=>runs(sliceAt(detail,p.from,p.to))):[];
    const sleepMoves=segments.flatMap(rs=>movements(rs));
    const lows=segments.flatMap(rs=>excursions(rs,settings.low,settings.high)).filter(z=>z.side==="below");
    const preMeal=food&&awake?sliceAt(detail,awake,Math.min(food.t,awake+HOUR)).at(-1):null;
    return {date, watch:actual?.provider??null, ...tags(date), previous:tags(prior), status:!valid?"noSleep":!vs.length?"noGlucose":!ok?"limited":"ok",
      duration:actual?Math.round(actual.durationS/60):null,manual:actual?Math.round(actual.manualS/60):null,blocks,hrv:actual?.hrvAvg??null,hr:actual?.hrAvg??null,
      minHr:actual?.hrMin??null, quality:actual?.quality??null,deep:actual?.deepS!=null?Math.round(actual.deepS/60):null,
      balance:w?.balanceAvg??null, steps:w?.steps??null, awake,min,max,n:vs.length,
      coverage:coverage.length?Math.min(...coverage.map(c=>c.fraction)):null,
      gap:coverage.length?Math.max(...coverage.map(c=>c.maxGapMin)):null,
      mean:stats?.mean??null,cv:stats?.cv??null,tir:stats?.inRange??null,
      below:stats?stats.low+stats.veryLow:null,above:stats?stats.high+stats.veryHigh:null,
      delta,early,path,dayMean,interruptions,sleepMoves,food:food?.t??null,earlyMeal:!!(food&&awake&&food.t<awake+HOUR),movementAtWake:!!shift,
      preMeal:preMeal??null,lowCount:ok?lows.length:null,
      lowMin:ok?Math.round(lows.reduce((acc,p)=>acc+p.last-p.first,0)/MIN):null,
      beforeFood:paired&&firstHour.length===4?mean(firstHour.map(p=>p.v)):null,
      morning:morning?{...morning,complete:!!awake&&awake+2*HOUR<=now&&morning.adequate}:null,
      clock:{...clock,complete:clockEnd<=now&&clock.adequate},
      context:context(first??a,awake?awake+2*HOUR:b).map(m=>m.id),
      activity:sg.sessions.filter(x=>x.localDate===date).map(x=>x.id)};
  }
  const daysData=Array.from({length:days},(_,i)=>one(addDays(from,i)));
  const today=one(anchor);
  // One brand for what every watch measures in its own way; the days themselves show what was measured.
  const byWatch=oneBrand([...daysData,today],d=>d.watch,["hrv","hr","minHr","quality"]);
  const pairs=daysData.filter(p=>p.delta!=null);
  const summarizePairs=(rows:typeof pairs)=>summary(rows.map(d=>({date:d.date,value:d.delta!})));
  const baseline=(key:"hrv"|"minHr"|"hr"|"duration"|"mean")=>summary(byWatch.rows.slice(0,-1).slice(-14)
      .flatMap(p=>p[key]!=null?[{date:p.date,value:p[key]}]:[]));
  const recent=aDay(anchor);
  function aDay(d:string){
    const fromUtc=localStartUtc(d,tz),toUtc=Math.min(now+1,localStartUtc(addDays(d,1),tz));
    const raw=sliceAt(detail,fromUtc,toUtc);
    // Split intervals of sparse sensor history from high-frequency runs.
    const dense=raw.some((r,i)=>i>0&&r.t-raw[i-1]!.t<=90_000);
    const pieces=runs(raw).map(g=>detected(g,ctx));
    return {dense, turns:pieces.flatMap(p=>p.turns), episodes:pieces.flatMap(p=>p.episodes),
      coverage:toUtc>fromUtc?sensorWindow(raw,fromUtc,toUtc):null};
  }
  const links=linkIndex(db,history.fromUtc,until);
  const uncertain=new Set(events.filter(e=>e.possibleDuplicateOf?.length).map(e=>e.key));
  const meals=events.filter(e=>e.kind==="meal"&&e.t>=start&&e.t<end).map(e=>{
    const ref=recipes.get(e.logEntryId??-1);
    const n=sleep.get(addDays(e.localDate,1));
    const nextDinner=n?.intervals.length&&n.startUtc>e.t&&n.startUtc-e.t<12*HOUR&&
      !events.some(x=>x.kind==="meal"&&x.t>e.t&&x.t<n.startUtc);
    const response=mealResponse(e,events,quarters,detail,now,settings.high);
    const review=links.meal(e.logEntryId).injections.some(d=>uncertain.has(d.ref));
    return {...response,usable:response.usable&&!review,rise:review?null:response.rise,...tags(e.localDate),
      recipe:ref?.recipe??null,version:ref?.snapshot??null,portion:ref?.portion??null,extra:ref?.extra??0,part:e.dayPart,
      name:ref?.name||e.description,phase:ref?.phase??null,night:nextDinner?n!.wakeDate:null,minute:e.localMinute,
      insulin:insulin.filter(m=>Math.abs(m.t-e.t)<2*HOUR).map(m=>({t:m.t,status:m.status}))};
  });
  const comparable=meals.map(({version,...m})=>{
    const seen=new Set<string>();
    const others:string[]=[];
    const exclusions={snapshot:0,dayPart:0,quality:0,glucose:0,time:0,extras:0,portion:0,sameDate:0};
    // Count each prior registration of this recipe under the first rule that excluded it.
    if(m.recipe && version && m.baseline!=null && m.portion) {
      for (let i=meals.length-1;i>=0;i--) {
        const z=meals[i]!;
        if (z.date>=m.date || z.recipe!==m.recipe) continue;
        if (z.version!==version) exclusions.snapshot++;
        else if (z.part!==m.part) exclusions.dayPart++;
        else if (!z.usable || z.baseline==null) exclusions.quality++;
        else if (Math.abs(z.baseline-m.baseline)>2) exclusions.glucose++;
        else if (Math.abs(z.minute-m.minute)>180) exclusions.time++;
        else if (z.extra!==m.extra) exclusions.extras++;
        else if (z.portion==null || z.portion/m.portion<.8 || z.portion/m.portion>1.25) exclusions.portion++;
        else if (seen.has(z.date)) exclusions.sameDate++;
        else { seen.add(z.date); others.push(z.key); }
      }
    }
    return {...m,matched:others,exclusions};
  });
  const sports=sg.sessions.filter(s=>s.startUtc<end).map(s=>{
    const during=evidence(detail,s.startUtc,s.endUtc);
    const post=evidence(detail,s.endUtc,s.endUtc+4*HOUR);
    const prior=sg.sessions.filter(z=>z.localDate<s.localDate&&z.sportKey===s.sportKey&&z.inComparison&&
      Math.abs(z.durationMin-s.durationMin)<=Math.max(10,s.durationMin*.35)&&
      (s.intensity==null||s.intensity===z.intensity)&&z.glucose.start!=null&&s.glucose.start!=null&&
      Math.abs(z.glucose.start-s.glucose.start)<=2);
    return {id:s.id,workoutIds:s.workoutIds,label:s.label,localDate:s.localDate,localMinute:s.localMinute,startUtc:s.startUtc,endUtc:s.endUtc,
      inComparison:s.inComparison,sportKey:s.sportKey,previousIds:prior.map(z=>z.id),during,post,
      nearby:sg.sessions.some(z=>z.id!==s.id&&z.startUtc<s.endUtc+4*HOUR&&z.endUtc>s.startUtc-4*HOUR),
      duration:s.durationMin,avgHr:s.avgHr,intensity:s.intensity,glucose:s.glucose,context:s.context,nextDay:s.nextDay,
      change:s.glucose.start!=null&&s.glucose.end!=null?s.glucose.end-s.glucose.start:null,
      insulin:insulin.filter(m=>m.t<s.startUtc&&m.t>=s.startUtc-3*HOUR),
      past:summary(prior.map(z=>({date:z.localDate,value:z.glucose.drop!}))),
      falls:prior.filter(z=>z.glucose.lowReadings>0).length,
      morning:daysData.find(d=>d.date===s.localDate)?.hrv??(s.localDate===anchor?today.hrv:null)};
  });
  const watch=db.prepare("SELECT MAX(start_utc) t FROM wellness_hr_sample").get()?.t;
  const missingHours=watchGaps(db,localStartUtc(addDays(anchor,-7),tz),end);
  const last=detail.at(-1);
  const fresh=last&&last.t<=now&&now-last.t<5*MIN&&anchor===toLocal(now,tz).date;
  const prev=fresh?sliceAt(detail,last.t-16*MIN,last.t-14*MIN+1).at(-1):null;
  const latestMeal=meals.at(-1);
  const overnight=summary(daysData.filter(p=>p.early!==null).map(d=>({date:d.date,value:d.early!})));
  // The long-acting dose in effect on a day: the last recorded one, taken at most 36 hours
  // before midday. Unknown stays null and never counts as equal or as a change.
  const doses=new Map((db.prepare("SELECT id,insulin_type_id type FROM log_entry WHERE occurred_utc>=? AND occurred_utc<?")
    .all(history.fromUtc,end) as {id:number;type:number|null}[]).map(r=>[r.id,r.type]));
  function regimen(date:string){
    const noon=localStartUtc(date,tz,720);
    const last=insulin.findLast(m=>m.basal!=null&&m.status==="recorded"&&m.t<=noon&&m.t>noon-36*HOUR);
    return last?last.basal+"/"+(doses.get(last.log??-1)??"unknown"):null;
  }
  const changes=insulin.flatMap((m,i)=>{
    if(m.t<start||m.t>=end||m.basal==null||m.status!=="recorded")return [];
    const day=toLocal(m.t,tz).date;
    const previous=insulin.slice(0,i).findLast(z=>z.basal!=null&&z.status==="recorded");
    if(!previous||previous.basal===m.basal||toLocal(previous.t,tz).date!==addDays(day,-1))return [];
    const dayCounts=(day:string)=>insulin.filter(z=>z.basal!=null&&toLocal(z.t,tz).date===day).length;
    if(dayCounts(day)!==1||dayCounts(addDays(day,-1))!==1)return [];
    return [{t:m.t,previous:previous.basal,current:m.basal}];
  });
  return {anchor,from,to,now,days,zone:tz,daysData,today,recent,meals:comparable,sports,
    ...(mode==="factors"?{factors:factorAnalysis(ctx,factors,byWatch.rows.map(d=>({...d,basal:regimen(d.date)})),quarters,detail,events,
      new Set(sports.filter(s=>s.intensity==="high").map(s=>s.localDate)),now)}:{}),
    provenance:{version:RULES,computed:now,receipts,low:settings.low,high:settings.high,overlapHours:settings.overlapHours},
    latest:fresh?{...last,change:prev?last.v-prev.v:null}:null,limit:settings.low,changes,overnight,
    lastMeal:latestMeal&&now-latestMeal.t<24*HOUR?latestMeal.t:null,
    trainingMin:Math.round(sports.filter(p=>p.startUtc>=end-7*24*HOUR).reduce((a,p)=>a+p.duration,0)),
    context:marks.filter(m=>m.t<end),insulin:insulin.filter(m=>m.t<end),base,
    lastWatch:watch??null,lastGlucose:lastReadingUtc(db),missingHours:missingHours.length,conflicts:history.conflicts,
    baseline:{hrv:baseline("hrv"),minHr:baseline("minHr"),hr:baseline("hr"),duration:baseline("duration"),mean:baseline("mean")},
    morning:{all:summarizePairs(pairs),meal:summarizePairs(pairs.filter(p=>p.earlyMeal)),noMeal:summarizePairs(pairs.filter(p=>!p.earlyMeal))}};
}
