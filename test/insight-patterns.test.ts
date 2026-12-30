import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { getSettings } from "../src/settings.ts";
import { parseEntryBody, createEntry, removeEntry } from "../src/journal.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { saveEntry } from "../src/logbook.ts";
import { importFile } from "../src/importers/index.ts";
import { seedReference, listMeals } from "../src/reference.ts";
import { watchGaps } from "../src/wellness.ts";
import { libreCsv } from "./helpers.ts";
import { personalInsights } from "../src/analytics/personal.ts";
import { excursions, movements, runs, sliceAt, mealResponse, HOUR, MIN } from "../src/analytics/reactions.ts";
import type { EventView } from "../src/analytics/compute.ts";

const tz="Europe/Amsterdam";
const date="2026-03-04",at=Date.parse(date+"T00:00:00+01:00"),now=at+36*HOUR;
function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"gp-personal-")),db=openDb(join(dir,"sim.db"));
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const options={rawDir:join(dir,"raw"),timeZone:tz,fileName:"sim"};
  const ctx={db,tz,settings:getSettings(db)};
  const sleep=(from:string,to:string)=>({bedtime_start:date+"T"+from+":00+01:00",bedtime_end:date+"T"+to+":00+01:00",hr_min:56,hrv_avg_ms:54});
  const naps=[sleep("00:30","02:00"),sleep("03:00","06:00"),{...sleep("10:00","10:30"),is_nap:true}];
  const write=(days:number[],omit:(i:number)=>boolean=()=>false)=>{
    const file=join(dir,"libre.csv");
    const rows=days.flatMap(day=>Array.from({length:96},(_,i)=>({
      ts:`0${day}-03-2026 ${String(i>>2).padStart(2,"0")}:${String(i%4*15).padStart(2,"0")}`, type:0,
      historic:i>=8&&i<12?"3,0":i>=24&&i<31?"8,0":i>=20&&i<24?"7,0":i>=34&&i<36?"9,0":"6,0",
    })).filter((_,i)=>!omit(i)));
    writeFileSync(file,libreCsv(rows));importFile(db,file,options);
  };
  return {db,options,ctx,naps,write};
}

test("original extrema, complete pairs and interruptions respect actual sleep and never include a nap",t=>{
  const {db,ctx,naps,options,write}=setup(t);
  write([4]);
  const ingest=()=>importSuuntoData(db,{sleeps:naps},options);
  ingest();ingest();
  createEntry(db,parseEntryBody({date,time:"06:30",kind:"meal",text:"Fruit"},tz),tz);
  const a=personalInsights(ctx,"2026-03-05",7,now);
  const z=a.daysData.at(-1)!;
  assert.equal(z.status,"ok");
  assert.equal(z.n,18);
  assert.equal(z.duration,270);
  assert.equal(z.min?.v,6);
  assert.equal(z.clock.low?.v,3);
  assert.equal(z.delta,1);
  assert.equal(z.early,1);
  assert.equal(z.beforeFood,null);
  assert.equal(z.interruptions[0]?.delta,-3);
  assert.equal(z.morning?.high?.v,8);
  assert.deepEqual([a.morning.meal.n,a.morning.all.up,a.morning.noMeal.n],[1,1,0]);
  assert.equal(a.today.mean,null);
  assert.equal(a.today.delta,null);
  assert.equal(a.today.dayMean,null);
  assert.equal(a.sports.length,0);
  assert.equal(personalInsights(ctx,date,7,at+380*MIN).today.delta,null);
});
test("insufficient coverage in a single sleep record excludes the comparison while retaining observed lows",t=>{
  const {db,ctx,naps,options,write}=setup(t);
  write([4],i=>i>=2&&i<7);
  importSuuntoData(db,{sleeps:naps},options);
  const r=personalInsights(ctx,date,7,now);
  assert.equal(r.today.status,"limited");
  assert.equal(r.today.min?.v,6);
  assert.equal(r.today.mean,null);
  assert.equal(r.today.delta,null);
  assert.equal(r.today.tir,null);
  assert.equal(r.morning.all.n,0);
});
test("window boundaries, excursion endpoints and missing segments do not manufacture a crossing",()=>{
  const pts=[6,7,10,8,7,3,2,6].map((v,i)=>({t:i*15*MIN,v}));
  assert.deepEqual(sliceAt(pts,0,30*MIN),pts.slice(0,2));
  assert.deepEqual(movements(pts).map(r=>r.kind),["rise","fall","rise"]);
  assert.deepEqual(excursions(pts,3.9,10).map(p=>[p.count,p.extreme.v]),[[2,2]]);
  assert.equal(movements([pts[0]!,pts[2]!]).length,0);
  assert.equal(runs(pts).length,1);
  assert.equal(runs([0,1,2,12,13].map(t=>({t:t*MIN,v:6}))).length,2);
});
test("meal detail separates a later peak, measured return, missing pre-meal data and overlap",()=>{
  const e={key:"one",kind:"meal",t:at,localDate:date} as EventView;
  const rs=[6,6,9,11,12,9,6,7,8,11,14,9,7,6,6,6,6].map((v,i)=>({t:at+(i-1)*15*MIN,v}));
  const r=mealResponse(e,[e],rs,rs,now,10);
  assert.equal(r.rise,6);
  assert.equal(r.aboveMin,15);
  assert.equal(r.returned,at+75*MIN);
  assert.equal(r.second?.v,14);
  assert.equal(r.delayed?.v,14);
  assert.equal(r.usable,true);
  const cut=mealResponse(e,[e,{...e,key:"next",t:at+45*MIN}],rs,rs,now,10);
  assert.equal(cut.usable,false);
  assert.equal(cut.peak?.v,11);
  assert.equal(cut.second,null);
  const sparse=mealResponse(e,[e],rs.slice(2),rs.slice(2),now,10);
  assert.equal(sparse.pre,null);
  assert.equal(sparse.rise,null);
  assert.equal(mealResponse(e,[e],rs,rs,at+20*MIN,10).usable,false);
});
test("illness dates, workplace, medication states and deletion are reflected without inferring sport or intake",t=>{
  const {db,ctx}=setup(t);
  const note={kind:"note",date,text:"test",time:"06:15"};
  const add=(o:object)=>createEntry(db,parseEntryBody({...note,...o},tz),tz);
  const illness=add({kind:"symptom",condition:"illness",text:"Hardlopen niet mogelijk",ongoing:1});
  add({topic:"workplace",place:"office"});
  add({topic:"medication",state:"skipped",quantity:25,unit:"mg"});
  assert.throws(()=>add({topic:"workplace",place:"vacation"}));
  assert.throws(()=>add({topic:"medication",quantity:2,state:"planned"}));
  assert.throws(()=>add({topic:"medication",state:"take"}));
  assert.throws(()=>add({kind:"symptom",condition:"sideEffect",until:"2026-03-03"}));
  assert.throws(()=>add({kind:"symptom",ongoing:1,until:date}));
  const r=personalInsights(ctx,"2026-03-05",7,now);
  assert.equal(r.today.illness,true);
  assert.equal(r.today.place,"unknown");
  assert.equal(r.daysData.at(-1)?.place,"office");
  assert.equal(r.daysData.at(-1)?.movement,"unknown");
  assert.equal(r.insulin.length,0);
  assert.equal(r.context.find(z=>z.data.state==="skipped")?.data.quantity,25);
  removeEntry(db,illness);
  assert.equal(personalInsights(ctx,date,7,now).today.illness,false);
});
test("same recipe comparisons use earlier days and the logged portion and snapshot",t=>{
  const {db,ctx,write}=setup(t);
  write([1,2,3,4]);seedReference(db);
  const mealId=listMeals(db)[0]!.id;
  for(let i=1;i<=4;i++)saveEntry(db,null,{date:"2026-03-0"+i,time:"08:00",mealId,portion:i===2?2:1},tz);
  const r=personalInsights(ctx,date,7,now);
  assert.equal(r.meals.length,4);
  assert.equal(r.meals[0]!.matched.length,0);
  assert.deepEqual(r.meals.at(-1)!.matched,[r.meals[2]!.key,r.meals[0]!.key]);
  assert.ok(!("version" in r.meals[0]!));
});
test("sports profiles count each earlier date once, retain food and keep an incomplete session out",t=>{
  const {db,options,ctx,write}=setup(t);
  write([1,2,3,4]);
  const workouts=[1,2,3,4].map(i=>({workout_key:String(1000+i).padStart(24,"0"),sport:"Running",activity_id:1,
    start:"2026-03-0"+i+"T10:00:00+01:00",end:"2026-03-0"+i+"T10:30:00+01:00",duration_s:1800,distance:5.2,avg_hr:120}));
  workouts.push({...workouts[1]!,workout_key:"a".repeat(24),start:"2026-03-02T18:00:00+01:00",end:"2026-03-02T18:30:00+01:00"});
  workouts.push({...workouts[1]!,workout_key:"b".repeat(24),start:"2026-03-04T23:15:00+01:00",end:"2026-03-04T23:45:00+01:00"});
  importSuuntoData(db,{workouts},options);
  saveEntry(db,null,{date,time:"10:08",carbsExtra:12,sportPhase:"during"},tz);
  const r=personalInsights(ctx,date,7,now);
  const latest=r.sports.find(z=>z.localDate===date&&z.localMinute===600)!;
  assert.equal(latest.context.intake.during.grams,12);
  assert.equal(latest.past.n,3);
  assert.equal(new Set(latest.past.dates).size,3);
  assert.equal(r.sports.find(z=>z.localMinute===1395)?.inComparison,false);
});
test("only complete hours with heart-rate summaries flag absent details, including both repeated autumn hours",t=>{
  const {db,options}=setup(t);
  const a=Date.parse("2026-10-25T02:00:00+02:00");
  const points=[a,a+HOUR,a+2*HOUR].map(t=>({start:new Date(t).toISOString(),hr_avg:67,samples:6}));
  importSuuntoData(db,{activity_hours:points},options);
  assert.deepEqual(watchGaps(db,a,a+2*HOUR),[a,a+HOUR]);
  const add=()=>importSuuntoData(db,{activity_samples:[{...points[0],samples:1}]},options);
  add();add();
  assert.deepEqual(watchGaps(db,a,a+2*HOUR),[a+HOUR]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM wellness_hr_sample").get()?.n,1);
});
