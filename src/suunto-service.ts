import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { addDays, daysBetween, isDate, toLocal } from "./analytics/time.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { connectReadOnly, oauthPost, PROVIDER, readSuunto, RESOURCE, SyncError, type RemoteFetch } from "./suunto-cloud.ts";

const HOUR=3600000;
const rand=()=>randomBytes(32).toString("base64url");
const digest=(s:string)=>createHash("sha256").update(s).digest("base64url");
type Credentials={client:string;token:string;refresh:string;expires:number};
type State={lastSuccess:number|null;lastAttempt:number|null;next:number|null;error:SyncError["reason"]|null;
  counts:Awaited<ReturnType<typeof readSuunto>>|null};
const blank=():State=>({lastSuccess:null,lastAttempt:null,next:null,error:null,counts:null});
const storageContext=Buffer.from("glidepath/suunto-connector/1");
export const callbackPath="/suunto/callback";
const tokenValue=(s:unknown)=>{
  if(typeof s!=="string"||!s||s.length>16384||/[\s\u0000-\u001f]/.test(s))throw new SyncError("invalid");
  return s;
};

function storage(cfg:Config) {
  const keys=cfg.lluKeyDir;
  if(!keys||!cfg.mcp||cfg.access?.allowedEmails.length!==1)return null;
  const rel=relative(resolve(cfg.dataDir),resolve(keys));
  if(!isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+sep))return null;
  const file=join(cfg.dataDir,"suunto.enc"),keyFile=join(keys,"suunto.key");
  function key(create=false){
    if(create&&!existsSync(keyFile))writeFileSync(keyFile,randomBytes(32),{mode:0o600,flag:"wx",flush:true});
    const k=readFileSync(keyFile);
    if(k.length!==32)throw new SyncError("storage");
    return k;
  }
  return {
    exists:()=>existsSync(file),
    remove:()=>rmSync(file,{force:true}),
    save(c:Credentials) {
      const iv=randomBytes(12);
      const cipher=createCipheriv("aes-256-gcm",key(true),iv);
      cipher.setAAD(storageContext);
      const payload=Buffer.concat([cipher.update(JSON.stringify(c),"utf8"),cipher.final()]);
      const tmp=file+"."+rand();
      try{
        writeFileSync(tmp,Buffer.concat([iv,cipher.getAuthTag(),payload]),{flag:"wx",mode:0o600,flush:true});
        renameSync(tmp,file);
      }finally{rmSync(tmp,{force:true});}
    },
    read():Credentials{
      const data=readFileSync(file);
      const decipher=createDecipheriv("aes-256-gcm",key(),data.subarray(0,12));
      decipher.setAAD(storageContext);
      decipher.setAuthTag(data.subarray(12,28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString("utf8"));
    }
  };
}

export function createSuuntoSync(db:Db,cfg:Config,http:RemoteFetch=fetch,now=Date.now){
  const vault=storage(cfg);
  const redirect=(cfg.mcp?.publicUrl??"")+callbackPath;
  const shutdown=new AbortController();
  const marker="suunto_hourly";
  const load=()=> {
    const row=db.prepare("SELECT state_json FROM connector_state WHERE name=?").get(marker);
    return row?JSON.parse(String(row.state_json)) as State:blank();
  };
  const save=(value:State)=>{
    db.prepare("INSERT INTO connector_state(name,state_json,updated_at) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at")
      .run(marker,JSON.stringify(value),now());
  };
  let busy=false,beginAfter=0,controller:AbortController|null=null;
  let pending:{state:string;browser:string;verifier:string;client:string;who:string;until:number}|null=null;
  const status=()=>({available:!!vault,connected:!!vault?.exists(),busy,...(vault?.exists()?load():blank())});

  async function begin(who:string){
    if(!vault||busy||beginAfter>now()||shutdown.signal.aborted)throw new SyncError("offline");
    busy=true;pending=null;beginAfter=now()+15_000;
    try{
      const registration=await oauthPost(http,"register",{client_name:"GlidePath",redirect_uris:[redirect],
        grant_types:["authorization_code","refresh_token"],response_types:["code"],token_endpoint_auth_method:"none"},shutdown.signal);
      const client=tokenValue(registration.client_id);
      const verifier=rand(), state=rand(),cookie=rand();
      pending={client,who,verifier,state,browser:digest(cookie),until:now()+10*60_000};
      const params=new URLSearchParams({response_type:"code",client_id:client,redirect_uri:redirect,
        scope:"suunto",resource:RESOURCE,state,code_challenge:digest(verifier),code_challenge_method:"S256"});
      return {url:PROVIDER+"/authorize?"+params.toString(),cookie};
    }finally{busy=false;}
  }
  async function exchange(client:string,params:Record<string,string>,signal:AbortSignal){
    const t=await oauthPost(http,"token",{client_id:client,resource:RESOURCE,...params},signal);
    if(String(t.token_type).toLowerCase()!=="bearer")throw new SyncError("invalid");
    const lifetime=Number(t.expires_in??3600);
    if(!Number.isFinite(lifetime)||lifetime<=0)throw new SyncError("invalid");
    const fresh={client,token:tokenValue(t.access_token),refresh:tokenValue(t.refresh_token??params.refresh_token),
      expires:now()+lifetime*1000};
    signal.throwIfAborted();
    try{vault!.save(fresh);}catch{throw new SyncError("storage");}
    return fresh;
  }
  async function finish(who:string,params:URLSearchParams,cookie:string){
    const flow=pending;
    if(!vault||busy||!flow||flow.until<=now()||flow.who!==who||flow.browser!==digest(cookie)||
      params.getAll("state").length!==1||flow.state!==params.get("state"))return false;
    pending=null;
    if(params.has("error")||params.getAll("code").length!==1)return false;
    busy=true;
    try{
      await exchange(flow.client,{grant_type:"authorization_code",code:tokenValue(params.get("code")),
        code_verifier:flow.verifier,redirect_uri:redirect},shutdown.signal);
      save({...blank(),next:now()});
    }catch{return false;}finally{busy=false;}
    void tick().catch(()=>{});
    return true;
  }
  async function tick(manual=false,historyEnd?:string){
    if(!vault?.exists()||busy||shutdown.signal.aborted)return;
    const state=load(),at=now();
    if(state.error==="login"||state.error==="storage"||state.error==="account")return;
    if((state.next??0)>at&&(!manual||state.error==="limited"||(!historyEnd&&at-(state.lastAttempt??0)<60_000)))return;
    if(historyEnd!==undefined){
      const today=toLocal(at,cfg.timeZone).date;
      if(!isDate(historyEnd)||daysBetween(historyEnd,today)<1||historyEnd<addDays(today,-7))throw new Error("expected a recent closed day");
    }
    // Serialize across overlapping servers during a rolling release. The
    // short lease expires automatically if a process exits abruptly.
    const lease=db.prepare("INSERT INTO connector_state(name,state_json,updated_at) VALUES ('suunto_lease','{}',?) ON CONFLICT(name) DO UPDATE SET updated_at=excluded.updated_at WHERE updated_at<?")
      .run(at,at-6*60_000);
    if(!lease.changes)return;
    busy=true;
    controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,shutdown.signal,AbortSignal.timeout(4*60_000)]);
    try{
      if(!historyEnd)state.lastAttempt=at;
      let c:Credentials;
      try{c=vault.read();}catch{throw new SyncError("storage");}
      const refresh=()=>exchange(c.client,{grant_type:"refresh_token",refresh_token:c.refresh},signal);
      let renewed=false;
      if(c.expires<=now()+120_000){c=await refresh();renewed=true;}
      for(;;){
        try{
          const read=await connectReadOnly(http,c.token,signal);
          const counts=await readSuunto(db,cfg,read,at,state.lastSuccess,()=>!signal.aborted,historyEnd);
          if(historyEnd) return counts;
          state.counts=counts;
          break;
        }catch(e){
          if(renewed||!(e instanceof SyncError)||e.reason!=="login")throw e;
          c=await refresh();renewed=true;
        }
      }
      state.error=null;
      state.lastSuccess=now();
      state.next=at+HOUR;
    }catch(err){
      if(historyEnd&&(!(err instanceof SyncError)||err.reason!=="limited"))throw err;
      state.error=err instanceof SyncError?err.reason:"offline";
      const wait=err instanceof SyncError?Math.min(86400,err.retrySeconds):0;
      state.next=["login","account","storage"].includes(state.error)?null:now()+Math.max(15*60,wait)*1000;
    }finally{
      busy=false;controller=null;
      if(!shutdown.signal.aborted){
        db.prepare("DELETE FROM connector_state WHERE name='suunto_lease' AND updated_at=?").run(at);
        if(vault.exists())save(state);
      }
    }
  }
  async function disconnect(){
    pending=null;
    if(!vault)return false;
    controller?.abort();
    let old:Credentials|undefined;
    try{old=vault.read();}catch{ /* Local removal also works after loss of the key. */ }
    vault.remove();
    save(blank());
    if(!old)return false;
    const results=await Promise.allSettled([old.token,old.refresh].map(token=>
      oauthPost(http,"revoke",{token,client_id:old!.client},shutdown.signal)));
    return results.every(z=>z.status==="fulfilled");
  }
  let timer:NodeJS.Timeout|undefined;
  const scheduled=()=>{void tick().catch(()=>console.error("Suunto scheduler unavailable"));};
  return {status,begin,finish,disconnect,tick,
    start(){if(!vault||timer)return;timer=setInterval(scheduled,30000);timer.unref();scheduled();},
    stop(){pending=null;shutdown.abort();clearInterval(timer);}
  };
}
