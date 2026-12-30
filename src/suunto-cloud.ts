import type { Db } from "./db.ts";
import type { Config } from "./config.ts";
import { importSuuntoData, MAX_ITEMS, sanitize } from "./importers/suunto-api.ts";
import { addDays, toLocal } from "./analytics/time.ts";

export const PROVIDER = "https://suunto.mcp.visin.ch";
export const RESOURCE = PROVIDER + "/mcp";
export type RemoteFetch = (url:string, options:RequestInit)=>Promise<Response>;
type Obj = Record<string,unknown>;
export class SyncError extends Error {
  readonly reason:"login"|"limited"|"account"|"invalid"|"rejected"|"empty"|"storage"|"offline";
  readonly retrySeconds:number;
  constructor(reason:SyncError["reason"],retrySeconds=0) {
    super(reason);this.reason=reason;this.retrySeconds=retrySeconds;
  }
}
function record(v:unknown):Obj {
  if(v===null || typeof v!=="object" || Array.isArray(v)) throw new SyncError("invalid");
  return v as Obj;
}
function records(v:unknown):Obj[] {
  if(!Array.isArray(v))throw new SyncError("invalid");
  return v.map(record);
}

async function body(r:Response,max:number,streamId?:number) {
  if(r.status===429)throw new SyncError("limited",Math.max(3600,Number(r.headers.get("retry-after"))||0));
  if(r.status===401 || r.status===403)throw new SyncError("login");
  if(!r.ok||!r.body)throw new SyncError("offline");
  const reader=r.body.getReader(),decoder=new TextDecoder();
  const stream=streamId!=null&&r.headers.get("content-type")?.includes("text/event-stream");
  let s="",n=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      n+=value.length;
      if(n>max)throw new SyncError("invalid");
      s+=decoder.decode(value,{stream:true});
      if(stream){
        const events=s.split(/\r?\n\r?\n/);
        s=events.pop()!;
        for(const e of events) {
          const content=e.split(/\r?\n/).filter(z=>z.startsWith("data:")).map(z=>z.substring(5).trimStart()).join("\n");
          if(!content)continue;
          const item=record(JSON.parse(content));
          if(item.id===streamId)return item;
        }
      }
    }
    if(stream)throw new SyncError("invalid");
    return record(JSON.parse(s+decoder.decode()));
  }finally{await reader.cancel().catch(()=>{});}
}

export async function oauthPost(http:RemoteFetch,path:"register"|"token"|"revoke",data:Obj,signal:AbortSignal){
  const registration=path==="register";
  const r=await http(PROVIDER+"/"+path,{method:"POST",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
    headers:{"Content-Type":registration?"application/json":"application/x-www-form-urlencoded",Accept:"application/json"},
    body:registration?JSON.stringify(data):new URLSearchParams(data as Record<string,string>).toString()});
  if(path==="revoke"){await r.body?.cancel();if(!r.ok)throw new SyncError("offline");return {} as Obj;}
  if(path==="token"&&r.status===400)throw new SyncError("login");
  return body(r,64*1024);
}

type ReadTool="suunto_activity_samples"|"suunto_recovery"|"suunto_daily_activity"|"suunto_sleep"|"suunto_list_workouts"|"suunto_get_workout";
type Read=(name:ReadTool,args:Obj)=>Promise<Obj>;

// No model, remote instructions, tool discovery or user-provided URLs. The
// fixed set of requests below is the entire read-only transport surface.
export async function connectReadOnly(http:RemoteFetch,token:string,signal:AbortSignal):Promise<Read> {
  let seq=0,session:string|undefined,version="2025-06-18";
  async function rpc(method:string,params:Obj,notify=false) {
    const id=++seq;
    const r=await http(RESOURCE,{method:"POST",redirect:"error",signal:AbortSignal.any([signal,AbortSignal.timeout(35000)]),
      headers:{Accept:"application/json, text/event-stream","Content-Type":"application/json",Authorization:"Bearer "+token,
        ...(method==="initialize"?{}:{"MCP-Protocol-Version":version}),...(session?{"Mcp-Session-Id":session}:{})},
      body:JSON.stringify({jsonrpc:"2.0",method,params,...(notify?{}:{id})})});
    if(notify&&r.ok){await r.body?.cancel();return {} as Obj;}
    const v=await body(r,6*1024*1024,id);
    if(v.id!==id||v.error)throw new SyncError("invalid");
    if(method==="initialize")session=r.headers.get("Mcp-Session-Id")??undefined;
    return record(v.result);
  }
  const info=await rpc("initialize",{protocolVersion:version,clientInfo:{name:"GlidePath",version:"1.0"},capabilities:{}});
  if(!["2025-11-25","2025-06-18","2025-03-26"].includes(String(info.protocolVersion)))throw new SyncError("invalid");
  version=String(info.protocolVersion);
  await rpc("notifications/initialized",{},true);
  return async(name,args)=>{
    const data=await rpc("tools/call",{name,arguments:args});
    if(data.isError)throw new SyncError("invalid");
    if(data.structuredContent)return record(data.structuredContent);
    const text=records(data.content).find(row=>row.type==="text")?.text;
    if(typeof text!=="string")throw new SyncError("invalid");
    return record(JSON.parse(text));
  };
}

// Confirm at least one known workout when an existing user connects. Refuse
// to mix two accounts if the service's upstream connection changes.
export async function readSuunto(
  db: Db,
  cfg: Config,
  read: Read,
  now: number,
  since: number | null,
  stillActive: () => boolean,
  historyEnd?: string,
) {
  const today = historyEnd ?? toLocal(now, cfg.timeZone).date;
  const yesterday = addDays(today, -1);
  const previous = since ? addDays(toLocal(Math.min(now, since), cfg.timeZone).date, -1) : yesterday;
  const from = historyEnd ? addDays(today, -27) : previous < addDays(today, -6) ? addDays(today, -6) : previous;
  const known = db
    .prepare(
      "SELECT suunto_workout_key k,detail_version n,start_utc t FROM activity_all WHERE suunto_workout_key IS NOT NULL ORDER BY start_utc DESC LIMIT 100",
    )
    .all() as { k: string; n: number; t: number }[];
  const byKey = new Map(known.map((z) => [z.k, z.n]));
  const latestDate = known.length ? toLocal(known[0]!.t, cfg.timeZone).date : from;
  const workoutsResponse = await read("suunto_list_workouts", {
    limit: 60,
    units: "metric",
    to: today,
    from: latestDate < from ? latestDate : from,
  });
  const list = records(workoutsResponse.workouts);
  // Never silently ignore the remainder of an unusually busy period.
  for (let page = 1, reply = workoutsResponse; reply.next_offset != null; page++) {
    if (page >= 5 || reply.next_offset !== list.length || list.length === 0) throw new SyncError("invalid");
    reply = await read("suunto_list_workouts", {
      limit: 60,
      units: "metric",
      offset: list.length,
      to: today,
      from: latestDate < from ? latestDate : from,
    });
    list.push(...records(reply.workouts));
  }
  if (known.length && !list.some((w) => byKey.has(String(w.workout_key)))) throw new SyncError("account");
  const workouts: Obj[] = [];
  const requested = ["heart_rate", "altitude", "speed", "cadence", "power", "temperature", "pace", "distance"];
  const complete = new Set<string>();
  for (const w of list) {
    if (
      typeof w.workout_key !== "string" ||
      !/^[a-f0-9]{24}$/i.test(w.workout_key) ||
      typeof w.start !== "string" ||
      !Number.isFinite(Date.parse(w.start))
    )
      throw new SyncError("invalid");
    const day = toLocal(Date.parse(w.start), cfg.timeZone).date;
    if (day < from || day > today || (!historyEnd && byKey.get(w.workout_key))) continue;
    const max = Math.min(1000, Math.max(10, Math.ceil(Number(w.duration_s ?? 3600))));
    const full = await read("suunto_get_workout", {
      workout_key: w.workout_key,
      units: "metric",
      max_points: max,
      samples: requested,
    });
    if (full.workout_key !== w.workout_key) throw new SyncError("invalid");
    workouts.push(record(sanitize(full)));
    // A watch can advertise a stream before the points are ready. Retry such
    // sessions on the next poll. Missing HR is valid on some watches.
    const available = full.available_data;
    const expected = Array.isArray(available) ? requested.filter((s) => available.includes(s)) : ["heart_rate"];
    const samples = record(full.samples ?? {});
    if (
      expected.length &&
      expected.every((s) => {
        const part = samples[s];
        const points = Array.isArray(part) ? part : record(part ?? {}).points;
        return Array.isArray(points) && points.length > 0;
      })
    )
      complete.add(w.workout_key);
  }
  const period = { from, to: today };
  async function rows(tool: ReadTool, args: Obj, field = "points") {
    const value = await read(tool, args);
    if (value.time_zone && value.time_zone !== cfg.timeZone) throw new SyncError("account");
    return records(value[field]);
  }
  const raw: Obj[] = [],
    movement_samples: Obj[] = [],
    recovery_samples: Obj[] = [];
  for (let to = today; to >= from; to = addDays(to, -2)) {
    const start = addDays(to, -1);
    const result = await rows("suunto_activity_samples", {
      from: start < from ? from : start,
      to,
      resolution: "raw",
      units: "metric",
    });
    movement_samples.push(
      ...result.filter((r) => r.samples === 1 && r.end == null && (r.steps != null || r.energy_kcal != null)),
    );
    const recovery = await rows("suunto_recovery", { from: start < from ? from : start, to, resolution: "raw" });
    recovery_samples.push(
      ...recovery.filter(
        (r) => r.samples === 1 && r.end == null && (r.stress_state != null || r.balance_pct_avg != null),
      ),
    );
    raw.push(...result.filter((r) => r.samples === 1 && r.hr_avg != null && r.end == null));
  }
  const data = {
    workouts,
    activity_samples: raw,
    movement_samples,
    recovery_samples,
    daily_activity: await rows("suunto_daily_activity", { ...period, units: "metric" }, "days"),
    activity_days: await rows("suunto_activity_samples", { ...period, resolution: "day", units: "metric" }),
    activity_hours: await rows("suunto_activity_samples", { ...period, resolution: "hour", units: "metric" }),
    recovery_days: await rows("suunto_recovery", { ...period, resolution: "day" }),
    recovery_hours: await rows("suunto_recovery", { ...period, resolution: "hour" }),
    sleeps: await rows("suunto_sleep", period, "sleeps"),
  };
  if (!stillActive()) throw new SyncError("offline");
  if (!Object.values(data).some((z) => z.length)) throw new SyncError("empty");
  const options = {
    rawDir: cfg.rawDir,
    timeZone: cfg.timeZone,
    fileName: historyEnd ? "Suunto-history" : "Suunto-hourly",
    now: () => now,
  };
  let samples = 0,
    added = 0;
  // Bound each stored bundle independently, even on densely sampled watches.
  // Leave the first batch for the general import containing the daily summaries.
  for (const key of ["activity_samples", "movement_samples", "recovery_samples", "workouts"] as const) {
    const limit = MAX_ITEMS[key];
    while (data[key].length > limit) {
      const batch = importSuuntoData(db, { [key]: data[key].splice(limit, limit) }, options);
      if (batch.status !== "ok" || batch.rowsRejected) throw new SyncError("rejected");
      added += batch.report.workouts.new;
      samples += batch.report.heartRateSamples;
    }
  }
  const result = importSuuntoData(db, data, options);
  if (result.status !== "ok" || result.rowsRejected) throw new SyncError("rejected");
  samples += result.report.heartRateSamples;
  if (!samples && data.activity_hours.some((h) => h.hr_avg != null)) throw new SyncError("empty");
  // A list item or partial manual import must not suppress a later full fetch.
  const mark = db.prepare("UPDATE activity_all SET detail_version=1 WHERE suunto_workout_key=?");
  for (const key of complete) mark.run(key);
  return { samples, workouts: added + result.report.workouts.new, sleeps: result.report.sleeps.new };
}
