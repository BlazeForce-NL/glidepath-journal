import { addDays, localStartUtc, toLocal } from "../time.ts";
import { median, MIN, HOUR, sliceAt } from "../reactions.ts";
import { DAY_MIN_COVERAGE } from "../dashboard.ts";
import { sleepNights, sportLabel, type SleepNight } from "../../wellness.ts";
import { readRows, athleteChange } from "../../athlete.ts";
import { CoachingError } from "../../coaching.ts";
import { MANUAL } from "../../manual-sleep.ts";
import { isProvider, usedProviders, workoutId } from "../../wearables/providers.ts";
import { type Query, sub } from "./model.ts";
import { quarters } from "./series.ts";
import { workouts, moments } from "./records.ts";
import { coachBody } from "./coach-body.ts";
import { exerciseProfile, minuteCoverage } from "./exercise.ts";
import { loadResolvedReadings } from "../events.ts";

type Session = ReturnType<typeof exerciseProfile>[number]["session"];
const iso = (t: number) => new Date(t).toISOString();
const day = (q: Query, t: number) => toLocal(t, q.tz).date;
const r1 = (v: number) => Math.round(v*10)/10;
const span = (q: Query, from: string, to: string) => sub(q,localStartUtc(from,q.tz),localStartUtc(to,q.tz));
function history(q: Query, from: string, to: string) {
  return exerciseProfile({...span(q,from,to), match:undefined}).map(r=>r.session)
    .filter(w=>Date.parse(w.end!)<=q.now).sort((a,b)=>a.at.localeCompare(b.at));
}
function reference(nights: SleepNight[], key: "durationS"|"hrAvg"|"hrvAvg") {
  const values=nights.flatMap(n=>n[key] == null ? [] : [n[key]!]);
  return { n:values.length, median:values.length>=7 ? r1(median(values)!) : null };
}
// A night is the watch's main cluster. Never include a gap between sleep blocks
// or a nap in its glucose statistics. Count distinct quarter slots, not readings.
export function nightReview(q:Query, date:string, after?:number, source?:string) {
  const from=addDays(date,-28), to=addDays(date,after == null ? 1 : 3);
  // One brand in use: the chosen nights are that brand's, with what the owner added.
  const brand=source && isProvider(source) && usedProviders(q.db).length>1 ? source : q.provider;
  const nights=[...sleepNights(q.db,from,to,brand).values()]
    .filter(n=>n.periods>0 && n.endUtc<=q.now && n.durationS>0);
  const night=nights.find(n=>after == null ? n.wakeDate===date :
    n.startUtc>=after && n.startUtc<after+24*HOUR);
  const wake=night?.wakeDate ?? date, since=addDays(wake,-28);
  const earlier=nights.filter(n=>n.wakeDate>=since && n.wakeDate<wake && (!night || [night.provider,n.provider].includes(MANUAL) || n.provider===night.provider));
  const baseline={from:since,until:wake,minNights:7,sleepSeconds:reference(earlier,"durationS"),hr:reference(earlier,"hrAvg"),hrv:reference(earlier,"hrvAvg")};
  if(!night) return {baseline,night:null};
  const points=quarters(sub(q,night.startUtc,night.endUtc));
  const inside=night.intervals.flatMap(([a,b])=>sliceAt(points,a,b));
  const distinct=[...new Map(inside.map(p=>[p.t,p])).values()];
  const measured=new Set(distinct.map(p=>Math.floor(p.t/(15*MIN)))).size;
  const slots=new Set<number>();
  for(const [a,b] of night.intervals) for(let i=Math.floor(a/(15*MIN)); i<Math.ceil(b/(15*MIN));i++)slots.add(i);
  const coverage=slots.size?measured/slots.size:null;
  const adequate=coverage!=null&&coverage>=DAY_MIN_COVERAGE&&measured>=3;
  return {baseline,night:{date:wake,provider:night.provider,estimated:true,seconds:night.durationS,hr:night.hrAvg,hrv:night.hrvAvg,
    blocks:night.intervals.map(([a,b])=>({start:iso(a),end:iso(b)})),
    glucose:{series:"quarter",coverage,measured,slots:slots.size,median:adequate?r1(median(distinct.map(p=>p.v))!):null}}};
}
function summary(q:Query,w:Session) {
  const id=workoutId(w.ref)!;
  const stats=workouts(span(q,w.date,addDays(w.date,1))).find(s=>s.ref===w.ref);
  const review=readRows(q.db,"feedback",w.date,addDays(w.date,1)).find(r=>r.activityId===id);
  const usable=w.duringQuality==="sufficient" && w.duringN>=2 && w.change!=null;
  return {id,pte:stats?.pte??null,recoveryHoursEstimate:stats?.recoveryHoursEstimate??null,tss:stats?.tss??null,ref:w.ref,at:w.at,end:w.end,date:w.date,durationMin:w.durationMin,
    label:sportLabel(w.original,null,q.settings.language),provider:w.ref.split(":")[0]!,
    sourceResolution:w.sourceResolution,duringQuality:w.duringQuality,duringN:w.duringN,duringCoverage:w.duringCoverage,
    detailN:w.detailN,quarterN:w.quarterN,quarterQuality:w.quarterQuality,usable,
    start:usable?w.changeBaseline:null,finish:usable?w.endGlucose:null,change:usable?w.change:null,
    lower4h:w.lower4h,complete4h:w.complete4h,night00to06Low:w.followingNightLow,
    nextRecovery:review?.values.nextRecovery??null,snack:w.snack,foodConflict:w.foodConflict,
    needsReview:w.classificationReview,eligible:w.eligible,exclusions:w.exclusions};
}
// Short, bounded input for Today and the existing daily coaching tool. Historical
// requests only use sessions and sleep that ended before the requested cut-off.
export function dayStart(q:Query) {
  const date=q.from, now=Math.min(q.now,localStartUtc(addDays(date,1),q.tz)-1);
  const ctx={...q,now};
  const recent=history(ctx,addDays(date,-1),addDays(date,1));
  const w=recent.at(-1), session=w?summary(ctx,w):null;
  const sleep=nightReview(ctx,date);
  const afterSession=!!(session && sleep.night && Date.parse(sleep.night.blocks[0]!.start)>=Date.parse(session.end!)
    && Date.parse(sleep.night.blocks[0]!.start)<Date.parse(session.end!)+24*HOUR);
  const revision=session?readRows(q.db,"feedback",session.date,addDays(session.date,1))
    .find(r=>r.activityId===session.id)?.revision??null:null;
  const body=coachBody(ctx);
  const last=body.rows.find(m=>m.ref===body.bodyProfile?.latestRefs.weightKg);
  const latestWeight=last&&typeof last.weightKg==="number"?{date:last.date,kg:last.weightKg,ref:last.ref}:null;
  return {date,timeZone:q.tz,latestWeight,revision,hasFood:!!w?.foodBefore.length,session,afterSession,...sleep};
}
export function compareSessions(rows:Session[], chosen:Session, days:number) {
  const from=addDays(chosen.date,-days);
  const group=rows.filter(s=>s.ref!==chosen.ref && s.date>=from && s.date<chosen.date && s.sport===chosen.sport
    && s.ref.split(":")[0]===chosen.ref.split(":")[0]);
  const reasons={quality:0,nearby:0,duration:0,intensity:0};
  const tolerance=Math.max(5,chosen.durationMin*.25);
  const examples=group.filter(s=>{
    if(s.otherSessions.length){reasons.nearby++;return false;}
    if(!s.eligible || s.change==null || s.duringN<2){reasons.quality++;return false;}
    if(Math.abs(s.durationMin-chosen.durationMin)>tolerance){reasons.duration++;return false;}
    if(!s.intensity||!chosen.intensity||s.intensity!==chosen.intensity){reasons.intensity++;return false;}
    return true;
  });
  const values=examples.map(w=>w.change!);
  const ok=chosen.eligible&&chosen.duringN>=2&&values.length>=3;
  return {from,until:chosen.date,days,total:group.length,reasons,tolerance,matched:examples.length,minimum:3,
    median:ok?r1(median(values)!):null,min:ok?Math.min(...values):null,max:ok?Math.max(...values):null,
    examples:examples.slice(-10).reverse().map(w=>({ref:w.ref,at:w.at,change:w.change,durationMin:w.durationMin}))};
}
// Elapsed intervals, including pauses. The watch's own stream is used, never a
// neighbouring activity or an all-day average. Give each measured minute equal weight.
export function workoutSplits(q:Query,id:number,start:number,end:number) {
  if(!(end>start) || end>q.now || end-start>48*HOUR) return null;
  const width=Math.max(10,Math.ceil((end-start)/(24*5*MIN))*5);
  const readings=loadResolvedReadings(q.db,start,end,true).readings;
  const food=moments(sub(q,start-2*HOUR,end)).filter(e=>e.kind==="meal"||e.carbs!=null);
  const totals=(a:number,b:number)=>{
    const intake=food.filter(e=>e.t>=a&&e.t<b);
    const known=intake.filter(e=>e.carbs!=null);
    return {meals:intake.length,carbs:known.length?r1(known.reduce((s,e)=>s+e.carbs!,0)):null,
      partial:known.length!==intake.length||known.some(e=>e.carbsQuality==="lower_bound"),
      estimated:known.some(e=>e.carbsQuality==="estimated")};
  };
  const pulse=q.db.prepare(`SELECT CAST((t_utc-?)/60000 AS INTEGER) minute, AVG(bpm) bpm FROM hr_sample
    WHERE activity_id=? AND t_utc>=? AND t_utc<? AND bpm>0 GROUP BY minute ORDER BY minute`)
    .all(start,id,start,end) as {minute:number;bpm:number}[];
  const rows=[];
  for(let a=start; a<end; a+=width*MIN) {
    const b=Math.min(end,a+width*MIN);
    const glucose=sliceAt(readings,a,b);
    const quality=minuteCoverage(glucose,a,b);
    const hr=pulse.filter(p=>start+p.minute*MIN>=a && start+p.minute*MIN<b);
    const hrCoverage=hr.length/Math.ceil((b-a)/MIN);
    const first=glucose[0],last=glucose.at(-1);
    const usable=quality.adequate && first && last && first.t-a<=2*MIN && b-last.t<=2*MIN;
    rows.push({start:a,end:b,n:glucose.length,coverage:quality.fraction,
      from:usable?first.v:null,to:usable?last.v:null,
      delta:usable?r1(last.v-first.v):null,
      heart:hrCoverage>=.8?Math.round(hr.reduce((s,p)=>s+p.bpm,0)/hr.length):null,hrCoverage,
      ...totals(a,b)});
  }
  return {width,rows,before:totals(start-2*HOUR,start),during:totals(start,end)};
}

export function workoutReview(q:Query,id:number,days:number) {
  const rows=history(q,addDays(q.from,-days),addDays(q.from,1));
  const w=rows.find(s=>workoutId(s.ref)===id);
  if(!w) return null;
  const session=summary(q,w), end=Date.parse(w.end!);
  const feedback=readRows(q.db,"feedback",w.date,addDays(w.date,1)).find(s=>s.activityId===id);
  const link=feedback?q.db.prepare("SELECT json_extract(data_json,'$._snackRef') ref FROM coach_record WHERE id=?").get(feedback.id)?.ref:null;
  return {session,timeZone:q.tz, ...nightReview(q,day(q,end),end),
    splits:workoutSplits(q,id,Date.parse(w.at),end),
    intensity:w.intensity,
    compare:compareSessions(rows,w,days),food:w.foodBefore,
    linked:typeof link==="string" && w.foodBefore.some(m=>m.ref===link)?link:null,
    revision:feedback?.revision??null,
    sameDay:rows.filter(s=>s.date===w.date).map(s=>({id:workoutId(s.ref),at:s.at,durationMin:s.durationMin,
      label:sportLabel(s.original,null,q.settings.language),nearby:s.otherSessions.length>0}))};
}
// Merge one explicit answer into the existing evaluation. The caller wraps this
// read/check/write in one transaction. Never insert food or an insulin record.
export function answerReview(q:Query,id:number,b:Record<string,unknown>) {
  const w=history(q,q.from,addDays(q.from,1)).find(s=>workoutId(s.ref)===id);
  if(!w)throw new CoachingError("changed");
  const old=readRows(q.db,"feedback",w.date,addDays(w.date,1)).find(s=>s.activityId===id);
  if(b.revision!==(old?.revision??null))throw new CoachingError("changed");
  const data={...old?.values};
  if(b.field==="snack" && (b.value==="yes"||b.value==="no")){
    if(b.link!=null && (b.value!=="yes"||typeof b.link!=="string"||!w.foodBefore.some(m=>m.ref===b.link)))throw new CoachingError("changed");
    data.snack=b.value;
  } else if(b.field==="nextRecovery"&&typeof b.value==="number"&&Number.isInteger(b.value)&&b.value>=1&&b.value<=10
    && day(q,Date.parse(w.end!))<day(q,q.now)) data.nextRecovery=b.value;
  else throw new CoachingError("invalid");
  return athleteChange(q.db,q.tz,{action:"record",kind:"feedback",date:w.date,activityId:id,id:old?.id,
    revision:old?.revision,planId:old?.planId,values:data},q.now,"save",b.field==="snack"?(typeof b.link==="string"?b.link:null):undefined);
}
