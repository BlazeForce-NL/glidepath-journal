import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { runDailyReview, sensorReview } from "../src/sensor-review.ts";
import { createApp } from "../src/server.ts";
import { monitor } from "../src/monitor.ts";
import { signalGaps } from "../src/analytics/signal-gaps.ts";

const tz = "Europe/Amsterdam";
const min = 60_000;
const t0 = Date.parse("2026-03-28T22:30:00Z");
function fixture(t: TestContext, start = t0) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const cfg: Config = { host: "127.0.0.1", port: 0, timeZone: tz, dataDir: ".", rawDir: ".", dbPath: ":memory:",
    targetLow: 3.9, targetHigh: 10, authUser: "owner", authPassword: "synthetic-password", mcp: null, access: null,
    llu: { email: "private@example.test", password: "dont-log-this", intervalMin: 1, region: "eu" } };
  const makeJob = (type: string, when = start) => db.prepare(`INSERT INTO import_job
    (source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES (?,'test','test','test','test',?,'ok')`)
    .run(type, when).lastInsertRowid;
  const llu = makeJob("librelinkup");
  const csv = makeJob("libreview_csv");
  const add = (minute: number, series = "llu", type?:number, received = minute) => {
    const tm = start + minute * min;
    const job = type == null ? llu : makeJob("librelinkup", start + received * min + 8000);
    const record = db.prepare(`INSERT INTO source_record (source_type,source_key,import_job_id,record_kind,payload_json)
      VALUES (?,?,?,'glucose',?)`).run(series === "llu" ? "librelinkup" : "libreview_csv", series + tm,
        series === "llu" ? job : csv, JSON.stringify({type}));
    db.prepare(`INSERT INTO glucose_reading (source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,
      tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,?,?,'',?,'explicit','exact',6,'108','mg/dL','synthetic')`)
      .run(record.lastInsertRowid, series, tm, tz);
  };
  const review = (minute: number) => sensorReview(db, tz, 1, start + minute * min);
  const poll = (minute: number) => {
    const at = start + min * minute;
    db.prepare("INSERT OR REPLACE INTO connector_state VALUES ('librelinkup',?,?)").run(
      JSON.stringify({ lastSuccessAt: at, consecutiveFailures: 0 }), at);
  };
  return { db, cfg, add, review, poll };
}

test("chart preserves the original interruption, separates late history and counts each recovered minute once", t => {
  const { db, add } = fixture(t);
  const gaps = (from=0, to=18) => signalGaps(db, t0 + from*min, t0 + to*min, t0 + 29*min, 1);
  add(0,"llu",1);
  for (let i=16;i<=28;i++) add(i,"llu",1);
  add(4,"scan");
  const original = {start:t0,end:t0+16*min,expected:15,restored:0,history:0,open:false,status:"empty"};
  assert.deepEqual(gaps(),[original]);
  assert.deepEqual(gaps(16,18),[]);
  assert.deepEqual(gaps(-20,0),[]);
  add(9,"llu",0,26);
  add(9.1,"llu",0,27);
  assert.deepEqual(gaps(4,12),[{...original,status:"partial",history:1}]);
  add(9.2,"llu",1,28);
  assert.deepEqual(gaps(),[{...original,status:"partial",restored:1}]);
  for (let i=1;i<=15;i++) if (i!==9) add(i,"llu",1,28);
  assert.deepEqual(gaps(),[{...original,status:"full",restored:15}]);
  assert.deepEqual(gaps(7,8),gaps());
});

test("quarter-hour records during an hour away and a late batch never erase the missing minutes", t => {
  const { db, add } = fixture(t);
  add(0,"llu",1);
  for (const i of [9,24,39,54]) add(i,"llu",0,61);
  for (const i of [58,59,60]) add(i,"llu",1,60);
  assert.deepEqual(signalGaps(db,t0+10*min,t0+40*min,t0+62*min,1),[
    {start:t0,end:t0+60*min,open:false,expected:59,restored:2,history:4,status:"partial"}
  ]);
});

test("ongoing gaps require active minute sync and appear after five missing minutes", t => {
  const { db, add } = fixture(t);
  const gaps = (time:number, cadence?:number) => signalGaps(db,t0-60*min,t0+24*60*min,t0+time*min,cadence);
  add(-30,"historic"); add(-15,"llu",0,-1);
  assert.deepEqual(gaps(10,1),[]);
  add(0,"llu",1);
  assert.deepEqual(gaps(5,1),[]);
  assert.deepEqual(gaps(7),[]);
  assert.deepEqual(gaps(7,15),[]);
  assert.deepEqual(gaps(7,1),[{start:t0,end:t0+7*min,open:true,expected:7,restored:0,history:0,status:"open"}]);
  add(8,"llu",1); add(13,"llu",1);
  assert.deepEqual(gaps(14,1),[{start:t0,end:t0+8*min,open:false,expected:7,restored:0,history:0,status:"empty"}]);
  assert.deepEqual(gaps(14,15),[]);
});

test("gaps across midnight and DST retain their duration and never undo a deliberate deletion", t => {
  const { db, add } = fixture(t);
  for (const i of [25,31,149,155]) add(i,"llu",1);
  const at = (m:number) => signalGaps(db,t0+m*min,t0+(m+1)*min,t0+160*min,1);
  for (const m of [30,150]) assert.equal(at(m)[0]?.expected,5);
  db.prepare("INSERT INTO deleted_period(from_date,to_date,from_utc,to_utc,deleted_at,summary_json) VALUES ('a','b',?,?,?, '{}')")
    .run(t0+27*min,t0+29*min,t0+100*min);
  assert.deepEqual(at(30),[]);
  assert.equal(at(150).length,1);
});

test("today returns only public gap details and updates a pinned window on a late history import", async t => {
  const { db, cfg, add } = fixture(t);
  add(0,"llu",1); add(16,"llu",1); add(17,"llu",1);
  const app = createApp(db,cfg);
  const server = createServer((req,res) => void app(req,res));
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as {port:number}).port}/api/v1/glucose/latest?range=1h&at=${t0+17*min}`;
  const headers = {Authorization:"Basic "+Buffer.from(`${cfg.authUser}:${cfg.authPassword}`).toString("base64")};
  async function get() {
    const response = await fetch(url,{headers});
    assert.equal(response.status,200);
    return (await response.json() as {interruptions:unknown}).interruptions;
  }
  const gap = {start:t0,end:t0+16*min,expected:15,restored:0,history:0,open:false,status:"empty"};
  assert.equal((await fetch(url)).status,401);
  assert.deepEqual(await get(),[gap]);
  add(9,"llu",0,26);
  assert.deepEqual(await get(),[{...gap,history:1,status:"partial"}]);
});

test("a delayed historical point closes a 22 minute gap without a permanent warning", t => {
  const { add, review } = fixture(t);
  add(-22);
  add(0);
  assert.equal(review(0).waiting, 1);
  assert.equal(review(0).incomplete, 0);
  add(-7);
  assert.deepEqual(review(1).periods, []);
  assert.equal(review(1).coarse, 0);
});

test("incomplete recovery is distinct from a healthy current connection and clears on backfill", t => {
  const { db, cfg, add, poll } = fixture(t);
  for (const i of [0, 40, 55, 69, 70]) add(i);
  poll(70);
  const m = () => monitor(db, cfg, t0 + 70 * min);
  assert.equal(m().sources[0]?.state, "ok");
  assert.equal(m().coverage?.incomplete, 1);
  assert.equal(m().coverage?.expired, 0);
  assert.equal(m().coverage?.periods[0]?.from, t0);
  add(10, "scan");
  assert.equal(m().coverage?.incomplete, 1);
  add(15); add(30);
  assert.equal(m().coverage?.periods.length, 0);
  assert.equal(m().coverage?.coarse, 1);
  assert.ok(!JSON.stringify(m().coverage).includes("dont-log-this"));
});

test("open outage transitions to CSV advice, then a LibreView import removes the warning", t => {
  const { add, review, db, cfg } = fixture(t);
  add(0);
  assert.equal(review(20).waiting, 0);
  assert.equal(review(21).periods[0]?.open, true);
  assert.equal(review(719).expired, 0);
  assert.equal(review(720).expired, 1);
  add(735);
  assert.equal(review(735).expired, 1);
  assert.equal(review(735).periods[0]?.open, false);
  for (let i = 15; i < 735; i += 15) add(i, "historic");
  assert.equal(review(735).periods.length, 0);
  assert.equal(review(735).coarse, 1);
  assert.equal(sensorReview(db, tz, 15, t0 + 735 * min).coarse, 0);
  cfg.llu = null;
  assert.equal(monitor(db, cfg, t0).coverage, null);
  assert.equal(runDailyReview(db, cfg), false);
});

test("erased days, future points and time before a first import do not create gaps", t => {
  const { add, review, db } = fixture(t);
  add(-1000, "historic");
  add(0); add(1470); add(3000);
  db.prepare("INSERT INTO deleted_period(from_date,to_date,from_utc,to_utc,deleted_at,summary_json) VALUES ('a','b',?,?,?, '{}')")
    .run(t0 + 15 * min, t0 + 1455 * min, t0 + 1460 * min);
  assert.deepEqual(review(1471).periods, []);
  assert.equal(review(1471).since, t0);
});

test("daily review runs once per local day across DST and catches up after downtime", t => {
  const { db, cfg, add, review } = fixture(t);
  assert.equal(runDailyReview(db, cfg, t0), false);
  add(0);
  assert.equal(runDailyReview(db, cfg, t0), true);
  assert.equal(runDailyReview(db, cfg, t0 + 29 * min), false);
  assert.equal(runDailyReview(db, cfg, t0 + 30 * min), true);
  assert.equal(runDailyReview(db, cfg, t0 + (30 + 23 * 60 - 1) * min), false);
  assert.equal(runDailyReview(db, cfg, t0 + (30 + 23 * 60) * min), true);
  const late = t0 + 18 * 24 * 60 * min;
  assert.equal(runDailyReview(db, cfg, late), true);
  assert.equal(review(18 * 24 * 60).lastDailyAt, late);
  assert.equal(review(18 * 24 * 60).expired, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM connector_state WHERE name='sensor_review'").get()?.n, 1);
});

test("authenticated event stream invalidates on updates without sending health or login data", async t => {
  const { db, cfg, poll } = fixture(t);
  const stop = new AbortController();
  const app = createApp(db, cfg, undefined, undefined, stop.signal);
  const server = createServer((req, res) => void app(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { stop.abort(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/live`;
  const headers = { Authorization: "Basic " + Buffer.from(`${cfg.authUser}:${cfg.authPassword}`).toString("base64"), Accept: "text/event-stream" };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: "https://example.test" } })).status, 400);
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(7000) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /text\/event-stream/);
  assert.match(res.headers.get("cache-control")!, /no-store/);
  const reader = res.body!.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.equal(await read(), "retry: 3000\ndata: ready\n\n");
  poll(1);
  assert.equal(await read(), "data: update\n\n");
  stop.abort();
  assert.equal((await reader.read()).done, true);
});

import { healthTools } from "../src/mcp/health.ts";
import { permissions } from "../src/analytics/health/access.ts";
test("MCP distinguishes complete quarters from missing minutes across two feed breaks",t=>{
  const start=Date.parse("2026-12-21T00:00+01:00");
  const {db,cfg,add}=fixture(t,start);
  for(let m=0;m<90;m++)if(!(m>11&&m<17)&&!(m>45&&m<61))add(m,"llu",1);
  add(60,"llu",0,67);
  const tools=healthTools(permissions,()=>({lastSuccessAt:null,failed:null}));
  const call=(name:string,args={})=>(tools.find(t=>t.name===name)!.run({start:"2026-12-21",end:"2026-12-22",...args},
    {db,cfg,now:()=>start+89*min+10000,clientId:"test"}).result as any).data;
  const quality=call("get_data_quality")[0];
  const gaps=call("get_signal_gaps");
  assert.deepEqual([quality.coverage.share,quality.gapCount,quality.minuteGapCount],[1,0,2]);
  assert.deepEqual(gaps.map((g:any)=>[g.durationMin,g.expectedMinutes,g.restoredMinutes,g.historicalPoints,g.status]),
    [[6,5,0,0,"empty"],[16,15,0,1,"partial"]]);
  assert.deepEqual(quality.minuteGaps,gaps);
  assert.deepEqual(call("get_health_timeline",{include:["signal_gaps"]}),gaps);
  assert.ok(call("get_health_timeline",{include:["glucose"]}).every((e:any)=>e.kind==="glucose"));
  add(14,"llu",1,70);
  assert.equal(call("get_signal_gaps")[0].missingMinutes,4);
});
