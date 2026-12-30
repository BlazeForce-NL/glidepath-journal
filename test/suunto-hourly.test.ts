import { test,type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { mkdtempSync,mkdirSync,readFileSync,rmSync,existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import type { Config } from "../src/config.ts";
import { createSuuntoSync } from "../src/suunto-service.ts";
import { PROVIDER,RESOURCE,readSuunto,type RemoteFetch } from "../src/suunto-cloud.ts";
import { createApp } from "../src/server.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { monitor } from "../src/monitor.ts";

const start="2026-03-03T08:00:00+01:00", key="0123456789abcdef01234567";
const workout={workout_key:key,start,end:"2026-03-03T08:30:00+01:00",duration_s:1800,activity_id:1,sport:"Running"};
const url="https://glidepath.example";
function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"gp-hourly-")),dataDir=join(dir,"data"),keys=join(dir,"keys");
  mkdirSync(dataDir);mkdirSync(keys);
  const cfg:Config={dataDir,rawDir:join(dataDir,"raw"),dbPath:join(dataDir,"test.db"),timeZone:"Europe/Amsterdam",
    host:"127.0.0.1",port:0,authUser:null,authPassword:null,access:{teamDomain:"test.cloudflareaccess.com",
      audience:"test",allowedEmails:["owner@example.org"]},mcp:{publicUrl:url},llu:null,lluKeyDir:keys,targetLow:3.9,targetHigh:10};
  const db=openDb(cfg.dbPath);
  const calls:string[]=[];
  let at=Date.parse(start)+3600000,limited=false,refreshes=0;
  const http:RemoteFetch=async(addr,o)=>{
    assert.equal(o.redirect,"error");
    calls.push(addr);
    if(addr===PROVIDER+"/register"){
      const input=JSON.parse(String(o.body));
      assert.deepEqual(input.redirect_uris,[url+"/suunto/callback"]);
      return Response.json({client_id:"sample"});
    }
    if(addr===PROVIDER+"/token"){
      const args=new URLSearchParams(String(o.body));
      if(args.get("grant_type")==="refresh_token"){
        assert.equal(args.get("refresh_token"),"private-renewal-"+refreshes);
        refreshes++;
      }else assert.ok(args.get("code_verifier"));
      return Response.json({access_token:"private-bearer",refresh_token:"private-renewal-"+refreshes,token_type:"Bearer",expires_in:3500});
    }
    if(addr===PROVIDER+"/revoke")return new Response("",{status:200});
    assert.equal(addr,RESOURCE);
    assert.equal(new Headers(o.headers).get("Authorization"),"Bearer private-bearer");
    if(limited)return new Response("",{status:429,headers:{"Retry-After":"7200"}});
    const {id,method,params}=JSON.parse(String(o.body));
    if(method==="initialize")return Response.json({id,result:{protocolVersion:"2025-06-18"}},{headers:{"Mcp-Session-Id":"demo"}});
    assert.equal(new Headers(o.headers).get("Mcp-Session-Id"),"demo");
    if(method==="notifications/initialized")return new Response(null,{status:202});
    assert.equal(method,"tools/call");
    const {name,arguments:args}=params;
    const rawStart=args.to+"T08:00:00+01:00";
    const points=args.resolution==="raw"?name==="suunto_recovery"
      ?[{start:rawStart,balance_pct_avg:50,stress_state:2,samples:1}]
      :[{start:rawStart,hr_avg:75,steps:4,samples:1},{start:rawStart,hr_avg:99,samples:7}]:[];
    const value=name==="suunto_list_workouts"?{workouts:[workout]}:name==="suunto_get_workout"?
      {...workout,start_position:{lon:12},samples:{heart_rate:{points:[{t:0,v:91},{t:60,v:100}],unit:"bpm"}}}:
      name==="suunto_daily_activity"?{days:[{date:"2026-03-03",steps:12}]}:name==="suunto_sleep"?
      {sleeps:[{date:"2026-03-03",bedtime_start:"2026-03-03T01:00:00+01:00",bedtime_end:"2026-03-03T07:00:00+01:00"}]}:{points};
    assert.ok(!JSON.stringify(args).includes("location"));
    calls.push(name);
    if(name==="suunto_recovery")return new Response("event: message\r\ndata: "+JSON.stringify({id,result:{content:[{type:"text",text:JSON.stringify(value)}]}})+"\r\n\r\n",{headers:{"Content-Type":"text/event-stream"}});
    return Response.json({id,result:{structuredContent:value}});
  };
  const now=()=>at;
  const service=createSuuntoSync(db,cfg,http,now);
  t.after(()=>{service.stop();db.close();rmSync(dir,{recursive:true,force:true});});
  return {cfg,db,service,now,http,calls,increase:(n:number)=>{at+=n;},limit:()=>{limited=true;}};
}
async function wait(s:ReturnType<typeof createSuuntoSync>){
  for(let i=0;s.status().busy&&i<80;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(s.status().busy,false);
}
test("owner consent requires state, PKCE, browser and user binding. No secrets in status, SQL or imports",async t=>{
  const {service:s,db,cfg,now,http,increase,calls,limit}=setup(t);
  const q=await s.begin("owner");
  const u=new URL(q.url);
  assert.equal(u.origin,PROVIDER);
  assert.equal(u.searchParams.get("code_challenge_method"),"S256");
  assert.ok(!u.searchParams.get("code_verifier"));
  const p=new URLSearchParams({code:"code",state:u.searchParams.get("state")!});
  assert.equal(await s.finish("other",p,q.cookie),false);
  assert.equal(await s.finish("owner",p,"wrong"),false);
  assert.equal(await s.finish("owner",new URLSearchParams("state=bad"),q.cookie),false);
  assert.equal(await s.finish("owner",p,q.cookie),true);
  await wait(s);
  assert.equal(await s.finish("owner",p,q.cookie),false);
  assert.deepEqual(s.status().counts,{workouts:1,sleeps:1,samples:1});
  assert.equal(s.status().error,null);
  assert.equal(s.status().lastSuccess,now());
  assert.equal(s.status().next,now()+3600000);
  assert.equal(db.prepare("SELECT hr_avg n FROM wellness_hr_sample").get()?.n,75);
  const job=db.prepare("SELECT raw_path p FROM import_job").get()!;
  assert.doesNotMatch(readFileSync(String(job.p),"utf8"),/position|private-/);
  assert.doesNotMatch(JSON.stringify(s.status())+JSON.stringify(db.prepare("SELECT * FROM connector_state").all()),/private-|verifier|refresh_token|code=/);
  const file=join(cfg.dataDir,"suunto.enc");
  assert.ok(!readFileSync(file).includes("private-"));
  await s.tick();
  assert.equal(calls.filter(n=>n==="suunto_sleep").length,1);
  increase(3600000);
  const newProcess=createSuuntoSync(db,cfg,http,now);
  await Promise.all([newProcess.tick(),newProcess.tick(),s.tick()]);
  assert.equal(calls.filter(n=>n==="suunto_sleep").length,2);
  assert.equal(calls.filter(n=>n.endsWith("/token")).length,2);
  for(const tbl of ["activity","sleep_session","wellness_hr_sample"])assert.equal(db.prepare("SELECT COUNT(*) n FROM "+tbl).get()?.n,1);
  increase(3600000);limit();
  await newProcess.tick();
  assert.equal(newProcess.status().error,"limited");
  assert.equal(newProcess.status().next,now()+7200000);
  assert.equal(monitor(db,cfg,now()).sources.find(r=>r.source==="suunto")?.state,"failed");
  const n=calls.length;
  await newProcess.tick(true);
  assert.equal(calls.length,n);
  assert.equal(await newProcess.disconnect(),true);
  assert.equal(existsSync(file),false);
  assert.equal(newProcess.status().connected,false);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity").get()?.n,1);
  newProcess.stop();
});
test("operator refresh honours local end dates and the lease and never advances the ordinary clock", async (t) => {
  const { service: s, db, now, increase } = setup(t);
  const a = await s.begin("owner");
  const p = new URLSearchParams({ code: "code", state: new URL(a.url).searchParams.get("state")! });
  assert.equal(await s.finish("owner", p, a.cookie), true);
  await wait(s);
  const old = s.status();
  increase(86400000);
  await assert.rejects(s.tick(true, "2026-03-04"), /closed day/);
  await assert.rejects(s.tick(true, "2026-02-20"), /closed day/);
  const lease = db.prepare("INSERT INTO connector_state VALUES('suunto_lease','{}',?)");
  lease.run(now());
  assert.equal(await s.tick(true, "2026-03-03"), undefined);
  db.prepare("DELETE FROM connector_state WHERE name='suunto_lease'").run();
  const result = await s.tick(true, "2026-03-03");
  assert.equal(result?.samples, 14);
  assert.equal(s.status().lastSuccess, old.lastSuccess);
  assert.equal(s.status().lastAttempt, old.lastAttempt);
  assert.equal(s.status().next, old.next);
  assert.equal(db.prepare("SELECT count(*) n FROM watch_sample").get()?.n, 28);
  assert.equal(db.prepare("SELECT count(*) n FROM activity").get()?.n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM connector_state WHERE name='suunto_lease'").get()?.n, 0);
});
test("no OAuth without one owner and a separate key path. Flow expires, no wrong-account import",async t=>{
  const {service:s,db,cfg,increase,now}=setup(t);
  assert.equal(createSuuntoSync(db,{...cfg,lluKeyDir:cfg.dataDir}).status().available,false);
  assert.equal(createSuuntoSync(db,{...cfg,access:null}).status().available,false);
  const q=await s.begin("owner");
  increase(610000);
  const p=new URLSearchParams({code:"test",state:new URL(q.url).searchParams.get("state")!});
  assert.equal(await s.finish("owner",p,q.cookie),false);
  importSuuntoData(db,{workouts:[workout]},{rawDir:cfg.rawDir,timeZone:cfg.timeZone,fileName:"sim"});
  await assert.rejects(readSuunto(db,cfg,async()=>({workouts:[{...workout,workout_key:"9".repeat(24)}]}),now(),null,()=>true),/account/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM import_job").get()?.n,1);
});
test("hourly endpoint requires an authenticated user and same-origin action, redirects without secrets",async t=>{
  const {db,cfg,service}=setup(t);
  const app=createApp(db,cfg,async token=>token==="ok"?{sub:"1",email:"owner@example.org"}:null,undefined,undefined,service);
  const server=createServer((req,res)=>void app(req,res));
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>server.close());
  const port=(server.address() as {port:number}).port;
  const endpoint="http://127.0.0.1:"+port+"/api/v1/suunto-sync";
  assert.equal((await fetch(endpoint)).status,403);
  const headers={"cf-access-jwt-assertion":"ok","X-Glidepath-Action":"1",origin:url};
  assert.equal((await fetch(endpoint+"/connect",{method:"POST",headers:{...headers,origin:"https://other.invalid"}})).status,403);
  const res=await fetch(endpoint,{headers});
  assert.equal(res.headers.get("cache-control"),"no-store");
  assert.equal(res.status,200);
  assert.equal((await fetch(endpoint+"/connect",{method:"POST",headers:{"cf-access-jwt-assertion":"ok"}})).status,403);
  const callback=await fetch("http://127.0.0.1:"+port+"/suunto/callback?code=secret&state=x",{redirect:"manual",headers});
  assert.equal(callback.status,303);
  assert.equal(callback.headers.get("location"),url+"/#/instellingen?suunto=failed");
});
