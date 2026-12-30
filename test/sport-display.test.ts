import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import type { Config } from "../src/config.ts";
import type { LluService } from "../src/llu-service.ts";
import {createApp} from "../src/server.ts";
import {screenWindow,sportSignal,sportSnapshot,sgvEntries} from "../src/analytics/sport-display.ts";
import {workoutSplits} from "../src/analytics/health/sport-review.ts";
import {contextStudy, validation} from "../src/analytics/health/exercise.ts";
import {reviewFixture} from "./review-fixture.ts";
import {mgdlToMmol} from "../src/importers/libreview.ts";
import {modelVersion,MIN} from "../src/analytics/forecast.ts";
import {openDb} from "../src/db.ts";
import {importLluGraph} from "../src/importers/librelinkup.ts";

const now=Date.UTC(2026,2,29,8,35);
const poll=(t:number)=>({lastSuccessAt:t,lastAttemptAt:t,lastError:null});
function add(db:ReturnType<typeof openDb>,t:number,mg:number,type=1) {
  const d=new Date(t);
  const stamp=d.toLocaleString("en-US",{timeZone:"UTC",hour12:true}).replace(",","");
  const glucoseMeasurement={type,ValueInMgPerDl:mg,FactoryTimestamp:stamp};
  const r=importLluGraph(db,{data:{connection:{glucoseMeasurement}}},".","Europe/Amsterdam",t);
  assert.equal(r.rowsNew,1);
}

test("watch source uses original mg/dL, visible direction and acquisition time, no graph or scan fill",()=>{
  const db=openDb(":memory:");
  try{
    for(let i=12;i>=0;i--)add(db,now-i*MIN,129-2*i);
    add(db,now+MIN,194,0);
    const signal=sportSignal(db,poll(now),now+MIN);
    assert.equal(signal.state,"current");
    const rows=sgvEntries(signal,12);
    assert.equal(rows.length,12);
    assert.deepEqual(rows[0],{type:"sgv",sgv:129,date:now,dateString:new Date(now).toISOString(),direction:"SingleUp"});
    assert.equal(rows.at(-1)?.direction,"NOT COMPUTABLE");
    const snap=sportSnapshot(db,poll(now),now+MIN);
    assert.deepEqual(snap.latest,{t:now,v:mgdlToMmol(129),mg:129});
    assert.equal(snap.trend,"rising_fast");
    assert.equal(snap.points.length,13);
    assert.equal(snap.changes[0]?.from,now-5*MIN);
    const late=now+7*MIN;
    assert.equal(sportSignal(db,poll(late),late).state,"stale");
    assert.equal(sportSignal(db,poll(now),late).state,"sync_late");
    assert.equal(sportSignal(db,poll(now+1),now).state,"sync_late");
    assert.equal(sportSignal(db,null,now).state,"disabled");
    const fails=sportSnapshot(db,{...poll(now),lastError:"internal message"},now);
    assert.equal(fails.state,"sync_failed");
    assert.equal(fails.latest,null);
    assert.ok(!JSON.stringify(fails).includes("internal"));
    assert.deepEqual(sgvEntries(sportSignal(db,poll(late),late),12),[]);
    add(db,late,117);
    const again=sportSnapshot(db,poll(late),late);
    assert.equal(again.trend,null);
    assert.equal(again.connectedSince,late);
    assert.ok(again.changes.every(r=>r.delta===null));
  }finally{db.close();}
});

test("future, stale history, ambiguous and duplicate minute data do not manufacture a live sample",()=>{
  const f=reviewFixture();
  try{
    f.glucose(now,7,"historic");
    add(f.db,now+MIN,150);
    assert.equal(sportSignal(f.db,poll(now),now).state,"missing");
    add(f.db,now-30000,120);
    add(f.db,now-20000,130);
    assert.deepEqual(sportSnapshot(f.db,poll(now),now).points,[[now-20000,mgdlToMmol(130)]]);
    f.db.prepare("UPDATE glucose_reading SET value_mmol_l=22 WHERE measured_at_utc=?").run(now-20000);
    assert.equal(sportSnapshot(f.db,poll(now),now).state,"conflict");
  }finally{f.db.close();}
});

test("a temporary display is off on restart, scoped, rate limited, revocable and expires",()=>{
  const g=screenWindow();
  g.change("a",now,true);
  assert.equal(screenWindow().request("a",now),403);
  assert.equal(g.request("b",now),403);
  for(let i=0;i<12;i++)assert.equal(g.request("a",now+i),200);
  assert.equal(g.request("a",now+20),429);
  assert.equal(g.request("a",now+MIN),200);
  assert.equal(g.request("a",now+240*MIN),403);
  g.change("a",now,true);g.change("a",now+1,false);
  assert.equal(g.request("a",now+2),403);
});

test("display HTTP routes require authenticated owner, explicit intent and same origin, no URL tokens or writes",async()=>{
  const f=reviewFixture();
  const cfg:Config={host:"127.0.0.1",port:0,dbPath:":memory:",dataDir:".",rawDir:".",
    timeZone:"Europe/Amsterdam",targetLow:3.9,targetHigh:10,authUser:null,authPassword:null,mcp:null,llu:null,
    access:{teamDomain:"example.com",audience:"fixture",allowedEmails:["owner@example.com"]}};
  const t=Math.floor(Date.now()/1000)*1000-2000;
  add(f.db,t,126);
  let checked=t;
  const service={status:()=>({state:poll(checked)})} as unknown as LluService;
  const app=createApp(f.db,cfg,async id=>id?{sub:id,email:id+"@example.com"}:null,service);
  const server=createServer((req,res)=>void app(req,res));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+(server.address() as {port:number}).port;
  const path="/api/v1/sport-screen",sgv="/api/v1/entries/sgv.json";
  const headers={"cf-access-jwt-assertion":"owner","content-type":"application/json","x-glidepath-action":"1",origin:base};
  const req=(url:string,method="GET",extra={},body?:unknown)=>fetch(base+url,{method,headers:{...headers,...extra},body:JSON.stringify(body)});
  try{
    assert.equal((await fetch(base+path)).status,403);
    assert.equal((await req(sgv)).status,403);
    assert.equal((await req(path,"POST",{origin:"https://other.invalid"},{enabled:true})).status,403);
    assert.equal((await req(path,"POST",{"x-glidepath-action":""},{enabled:true})).status,403);
    assert.equal((await req(path,"POST",{},{enabled:true,extra:true})).status,400);
    assert.equal((await req(path,"POST",{},{enabled:true})).status,200);
    assert.equal((await req(sgv,"GET",{"cf-access-jwt-assertion":"other"})).status,403);
    assert.equal((await req(sgv,"GET",{origin:"https://other.invalid"})).status,403);
    for(const query of ["?count=0","?count=241","?count=1&count=2","?token=x","?find[a]=1"]){
      assert.equal((await req(sgv+query)).status,400);
    }
    assert.equal((await req(sgv,"POST",{},{enabled:true})).status,405);
    const response=await req(sgv+"?count=240");
    assert.equal(response.status,200);
    assert.equal(response.headers.get("cache-control"),"no-store");
    assert.deepEqual(await response.json(),[{date:t,dateString:new Date(t).toISOString(),sgv:126,direction:"NOT COMPUTABLE",type:"sgv"}]);
    assert.deepEqual(await (await req("/api/v1/status.json")).json(),{settings:{units:"mmol"}});
    checked=Date.now()-5*MIN;
    const late=await req(sgv);
    assert.equal(late.status,503);
    assert.deepEqual(await late.json(),{error:"sync_late"});
    assert.equal((await req(path,"POST",{},{enabled:false})).status,200);
    assert.equal((await req(sgv)).status,403);
    assert.equal((await req("/api/v1/sport-validation?days=200")).status,400);
    assert.equal((await req("/api/v1/sport-validation?days=28")).status,200);
  }finally{server.closeAllConnections();server.close();f.db.close();}
});

test("elapsed splits cross midnight, skip sparse readings and assign food at boundaries exactly once",()=>{
  const f=reviewFixture("2026-03-29");
  try{
    const a=f.time(f.previous,23*60+50),end=a+21*MIN;
    const id=f.training(a,21),other=f.training(a,21);
    const row=f.db.prepare("INSERT INTO hr_sample(activity_id,seq,t_utc,bpm,source_value,source_unit) VALUES(?,?,?,?,?,'bpm')");
    for(let i=0;i<10;i++){
      f.glucose(a+i*MIN,7+i/10);
      row.run(id,i,a+i*MIN,110,110);
      row.run(other,i,a+i*MIN,190,190);
    }
    row.run(id,100,a+1,150,150);
    f.glucose(a+12*MIN,12);
    f.meal(a-2*60*MIN); f.meal(a-2*60*MIN-1); f.meal(a+10*MIN); f.meal(end);
    const b=workoutSplits(f.query(),id,a,end)!;
    assert.equal(b.rows.length,3);
    assert.equal(b.before.carbs,16);
    assert.equal(b.during.carbs,16);
    assert.equal(b.rows[0]!.heart,112);
    assert.equal(b.rows[0]!.delta,.9);
    assert.equal(b.rows[0]!.carbs,null);
    assert.equal(b.rows[1]!.carbs,16);
    assert.equal(b.rows[1]!.delta,null);
    assert.equal(b.rows[1]!.heart,null);
    assert.equal(b.rows[2]!.meals,0);
    assert.equal(workoutSplits(f.query(),id,a,a+60*60*MIN),null);
  }finally{f.db.close();}
});

test("sport validation separates missing outcomes from errors and never publishes unscored predictions",()=>{
  const f=reviewFixture();
  try{
    f.training(f.start,60);
    const insert=f.db.prepare(`INSERT INTO glucose_forecast(origin,horizon,version,issued,target,value,raw,estimate,radius,context,
      sampled,training_end,actual,measured,scored) VALUES (?,15,?,?,?,7,8,8,2,0,1,'2026-03-01',?,?,?)`);
    for(const i of [0,15,30,50]){
      const origin=f.start+i*MIN,target=origin+15*MIN;
      insert.run(origin,modelVersion,origin,target,i===15?null:8.5,i===15?null:target,i===15?null:target+2*MIN);
    }
    const q=f.query(f.previous);
    const row=contextStudy(q).find(x=>x.context==="running"&&x.horizonMin===15)!;
    assert.equal(row.n,2);
    assert.equal(row.quality.due,3);
    assert.equal(row.quality.missing,1);
    assert.equal(row.quality.eligibleDays,0);
    assert.equal(row.mae,.5);
    assert.equal(row.baselineMae,1.5);
    assert.equal(row.showForecast,false);
    assert.equal(row.passed,false);
    assert.ok(!("estimate" in row));
    assert.deepEqual(validation(q),contextStudy(q).map(({quality:_,...r})=>r));
  }finally{f.db.close();}
});
