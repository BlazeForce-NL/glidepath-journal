import type { Db } from "../db.ts";
import type { PollerState } from "../importers/librelinkup.ts";
import { mgdlToMmol } from "../importers/libreview.ts";
import { currentTrend, recentChanges } from "./live-insights.ts";
import { LIVE_POINT_SQL } from "./signal-gaps.ts";
import { MIN, HOUR } from "./reactions.ts";

type Poll = Pick<PollerState,"lastSuccessAt"|"lastAttemptAt"|"lastError"|"nextAttemptAt">;
type LivePoint = { t: number; v: number; mg: number };
const MAX_AGE = 5 * MIN;
const directions = { rising_fast: "SingleUp", rising: "FortyFiveUp", stable: "Flat",
  falling: "FortyFiveDown", falling_fast: "SingleDown" };

// Only original, unambiguous LLU live samples. A CSV import or a quarter-hour
// graph update must never turn a stale sensor into a current external reading.
function samples(db: Db, now: number) {
  const rows = db.prepare(`SELECT g.measured_at_utc t, min(g.value_mmol_l) v,
    min(g.source_value) raw, max(g.source_value) other, max(g.value_mmol_l) hi
    FROM glucose_reading g JOIN source_record r ON r.id=g.source_record_id
    WHERE g.series='llu' AND g.measured_at_utc BETWEEN ? AND ?
      AND r.source_type='librelinkup' AND g.source_unit='mg/dL' AND ${LIVE_POINT_SQL}
    GROUP BY g.measured_at_utc ORDER BY t`).all(now - 3 * HOUR, now);
  const perMinute = new Map<number,LivePoint|null>();
  for (const r of rows) {
    const t=Number(r.t), v=Number(r.v), mg=Number(r.raw);
    const ok=r.raw===r.other && r.v===r.hi && Number.isInteger(mg) && mg>=18 && mg<=630 && mgdlToMmol(mg)===v;
    perMinute.set(Math.floor(t/MIN),ok ? {t,v,mg}:null);
  }
  const slots=[...perMinute.values()];
  return { conflict: slots.at(-1)===null, points: slots.filter((p):p is LivePoint=>p!=null) };
}

export function sportSignal(db:Db, poll:Poll|null, now:number) {
  const {points,conflict}=samples(db,now);
  const last=points.at(-1);
  const checked=poll?.lastSuccessAt??null;
  const state=!poll?"disabled":poll.lastError?"sync_failed":
    !checked?"waiting":checked>now||now-checked>=MAX_AGE?"sync_late":
    conflict?"conflict":!last?"missing":now-last.t>=MAX_AGE?"stale":"current";
  const validUntil=state==="current" ? Math.min(last!.t,checked!)+MAX_AGE:null;
  return { now,state,validUntil,checked,attempted:poll?.lastAttemptAt??null,next:poll?.nextAttemptAt??null,
    measured:conflict?null:last?.t??null, points:state==="current"?points:[] };
}

// Do not derive slopes across a lost signal. Each new gap restarts the trend window.
function continuous(points: LivePoint[]) {
  let start=points.length-1;
  while (start>0 && points[start]!.t-points[start-1]!.t<=3*MIN) start--;
  return points.slice(Math.max(start,0));
}
export function sportSnapshot(db:Db, poll:Poll|null, now:number) {
  const {points,...signal}=sportSignal(db,poll,now);
  const tail=continuous(points);
  return {...signal, points:points.map(p=>[p.t,p.v]), connectedSince:tail[0]?.t??null,
    latest:tail.at(-1)??null,
    ...currentTrend(tail,now,MAX_AGE),changes:recentChanges(tail,now,MAX_AGE)};
}

// Small read-only subset of the Nightscout entries format. Unknown means unknown,
// not a flat arrow. Never reconstruct mg/dL by multiplying a rounded display value.
export function sgvEntries(signal: ReturnType<typeof sportSignal>, count:number) {
  const {points}=signal;
  return points.slice(-count).reverse().map(({t,mg},i)=>{
    const tail=continuous(points.slice(Math.max(0,points.length-i-22),points.length-i));
    const {trend}=currentTrend(tail,t,MAX_AGE);
    return { type:"sgv",date:t,dateString:new Date(t).toISOString(),sgv:mg,
      direction:trend?directions[trend]:"NOT COMPUTABLE" };
  });
}

// Single-owner display window. Memory only, never persisted to backups or reopened on restart.
// All requests must still pass the normal owner authentication and same-origin checks.
export function screenWindow() {
  let expires=0, lastRead:number|null=null, owner:string|undefined;
  const reads:number[]=[];
  function status(user:string,now:number) {
    const active=owner===user && expires>now;
    return {active,expires:active?expires:null,lastRead:active?lastRead:null};
  }
  function change(user:string,now:number,enabled:boolean) {
    owner=enabled?user:undefined;
    expires=enabled?now+4*HOUR:0;
    lastRead=null;
    reads.length=0;
    return status(user,now);
  }
  function request(user:string,now:number) {
    if(!status(user,now).active)return 403;
    while(reads.length && reads[0]!<=now-MIN)reads.shift();
    if(reads.length>=12)return 429;
    reads.push(now);
    lastRead=now;
    return 200;
  }
  return {status,change,request};
}
