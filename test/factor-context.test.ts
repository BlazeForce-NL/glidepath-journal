import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { listFactors,seedReference,saveFactor } from "../src/reference.ts";
import { getSettings } from "../src/settings.ts";
import { createEntry,parseEntryBody,removeEntry,updateEntry } from "../src/journal.ts";
import { saveEntry } from "../src/logbook.ts";
import { factorEvents,chartFactors,type Occurrence } from "../src/factor-context.ts";
import { factorAnalysis } from "../src/analytics/factor-analysis.ts";
import { factorMask, factorScore,fitFactors } from "../src/analytics/factor-trial.ts";
import { addDays,localStartUtc } from "../src/analytics/time.ts";

const tz="Europe/Amsterdam",date="2026-03-29";
const start=localStartUtc(date,tz),hour=3600000,now=start+96*hour;
function setup(){
  const db=openDb(":memory:");
  seedReference(db);
  const parse=(b:Record<string,unknown>)=>parseEntryBody(b,tz,now);
  const log=(b:Record<string,unknown>)=>createEntry(db,parse(b),tz,now);
  return {db,log,parse,settings:getSettings(db),tz};
}

test("structured and legacy factors retain their IDs and date precision across the DST boundary",()=>{
  const {db,log}=setup();
  const id=listFactors(db).find(f=>f.code==="illness")!.id;
  saveEntry(db,null,{date,time:"10:14",factorId:id,note:"Private"},tz,now);
  const journal=log({kind:"symptom",condition:"illness",date,allDay:true,text:"Private"});
  log({kind:"note",date,text:"Stress / spanning",time:"12:00"});
  const found=chartFactors(db,tz,start,start+24*hour,now);
  assert.deepEqual(found.map(r=>r.code),["illness","illness"]);
  assert.equal(found[0]!.end,start+23*hour);
  assert.equal(found[1]!.end,null);
  assert.ok(!JSON.stringify(found).includes("Private"));
  assert.equal(listFactors(db).find(f=>f.id===id)!.timesLogged,2);
  assert.equal(chartFactors(db,tz,start+23*hour,start+24*hour,now).length,0);
  assert.throws(()=>log({kind:"note",date,time:"10:00",factorId:id,text:"Invalid type"}));
  removeEntry(db,journal,now+1);
  assert.equal(listFactors(db).find(f=>f.id===id)!.timesLogged,1);
  db.close();
});

test("intervals, duration and ongoing context span midnight. Text never creates a factor",()=>{
  const {db,parse,log}=setup();
  const factorId=saveFactor(db,null,{category:"test",name:"Workshop"});
  const body={kind:"note",factorId,time:"23:50",date,text:"Workshop",durationMin:20};
  const id=log(body);
  log({kind:"stress",allDay:true,date,ongoing:1,text:"Test"});
  log({kind:"note",startUtc:start+22.9*hour,endUtc:start+23.4*hour,text:"Douchen",intervalNote:"private"});
  const next=()=>factorEvents(db,tz,start+23*hour,now+hour,now);
  assert.deepEqual(next().map(f=>f.code),["stress","factor:"+factorId,"interval:douchen"]);
  assert.equal(next()[0]!.end,now+1);
  assert.equal(next()[1]!.end,start+23*hour+600000);
  updateEntry(db,id,parse({...body,durationMin:10}),now+1);
  assert.equal(next().length,2);
  for(const item of [{durationMin:0},{durationMin:2881},{durationMin:2.5},{allDay:true},{factorId:9999},{date:"2026-04-02"}]){
    assert.throws(()=>log({...body,...item}));
  }
  db.close();
});

test("comparisons deduplicate days, count runs, avoid missing data and show concurrent factors",()=>{
  const ctx=setup();
  const first="2026-03-02";
  const dates=Array.from({length:15},(_,i)=>({date:addDays(first,i),place:"home",movement:"unknown",
    duration:i===2?350:450,hr:i===2?null:60,hrv:55}));
  const cases=[1,2,3,4];
  for(const i of [1,2,2,3,4])ctx.log({kind:"stress",text:"Test",time:"10:00",date:dates[i]!.date});
  ctx.log({kind:"symptom",text:"Test",allDay:true,condition:"illness",date:dates[2]!.date});
  const quarters=dates.flatMap(({date},i)=>Array.from({length:i===3?5:96},(_,q)=>({
    t:localStartUtc(date,tz)+q*900000,v:cases.includes(i)?9:7})));
  const factors=factorEvents(ctx.db,tz,localStartUtc(first,tz),now,now);
  const a=factorAnalysis(ctx,factors,dates,quarters,quarters,[],new Set([dates[2]!.date]),now);
  const g=a.groups.find(g=>g.codes.includes("stress"))!;
  assert.equal(g.days,4);
  assert.equal(g.n,3);
  assert.equal(g.runs,1);
  assert.equal(g.confidence,"few");
  assert.equal(new Set(g.pairs.map(p=>p[1])).size,3);
  assert.equal(g.scores.find(s=>s.key==="mean")!.difference,2);
  assert.equal(g.scores.find(s=>s.key==="hr")!.n,2);
  assert.equal(a.days[3]!.mean,null);
  assert.equal(a.rows.find(r=>r.date===dates[3]!.date)!.after?.mean,null);
  assert.ok(a.rows.find(r=>r.code==="illness")!.other.includes("stress"));
  assert.ok(a.combined.some(c=>["shortSleep","illness","intense"].every(k=>c.codes.includes(k))));
  assert.equal(a.rows.find(r=>r.code==="stress"&&r.date===dates[1]!.date)!.point?.v,9);
  ctx.db.close();
});

test("forecast trial never uses retroactive context, sparse days, poorer low results or an untested correction",()=>{
  const f:Occurrence={code:"stress",source:"journal",key:"journal:2",start,known:start+hour/2,end:null,label:"",ongoing:false,allDay:false};
  assert.equal(factorMask([f],start),0);
  assert.equal(factorMask([f],start+hour/2),2);
  assert.equal(factorMask([f],start+hour),0);
  const pairs=Array.from({length:24},(_,i)=>({t:start+(24*Math.floor(i/8)+(i%8)*.25)*hour,mask:2,actual:7,base:6,trial:6.25}));
  assert.equal(factorScore(pairs,tz).passed,true);
  assert.equal(factorScore(pairs,tz,4).passed,false);
  assert.equal(factorScore(pairs.slice(0,23),tz).passed,false);
  assert.equal(factorScore(pairs.map(p=>({...p,t:start})),tz).passed,false);
  assert.equal(factorScore(pairs.map((p,i)=>i?p:{...p,actual:3}),tz).passed,false);
  assert.deepEqual(fitFactors(pairs.slice(1),pairs,tz),[]);
  assert.equal(fitFactors(pairs,[],tz)[0]!.score.passed,false);
  const later=pairs.map(p=>({...p,t:p.t+7*24*hour}));
  const trained=fitFactors(pairs,later,tz)[0]!;
  assert.ok(trained.score.passed);
  const changed=fitFactors(pairs,later.map(p=>({...p,actual:5})),tz)[0]!;
  assert.equal(changed.offset,trained.offset);
  assert.equal(changed.score.passed,false);
});
