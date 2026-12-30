import type { Occurrence } from "../factor-context.ts";
import { toLocal } from "./time.ts";

// Separate research trial. Only structured registrations known by issue time.
// A point means "logged in the past hour", not a presumed physiological duration.
const bits = new Map([["illness",1],["stress",2],["alcohol",4]]);
export function factorMask(rows:Occurrence[], t:number) {
  let mask=0;
  for (const f of rows) if(f.known<=t && f.start<=t && t<(f.end??f.start+3600000)) mask|=bits.get(f.code)??0;
  return mask;
}
type Pair = {t:number;actual:number;base:number;trial:number;mask:number};
const avg=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
const p90=(xs:number[])=>xs.slice().sort((a,b)=>a-b)[Math.ceil(xs.length*.9)-1]!;
export function factorScore(rows:Pair[],tz:string,missing=0) {
  const n=rows.length;
  const base=rows.map(p=>Math.abs(p.actual-p.base)), candidate=rows.map(p=>Math.abs(p.actual-p.trial));
  const days=new Map<string,number[]>();
  for (const [i,r] of rows.entries()){
    const key=toLocal(r.t,tz).date;
    if(!days.has(key))days.set(key,[]);
    days.get(key)!.push(base[i]!-candidate[i]!);
  }
  const wins=[...days.values()].filter(g=>g.length>=4&&avg(g)>0).length;
  const passed=n>=24 && n>=.9*(n+missing) && wins>=3 && avg(base)>0 && avg(candidate)<=.90*avg(base) &&
    p90(candidate)<=p90(base) && rows.every((p,i)=>p.actual>=3.9||candidate[i]!<=base[i]!);
  return {n,days:days.size,wins,missing,passed,base:n?avg(base):null,trial:n?avg(candidate):null};
}

// Learn on the earlier partition only. Shrink and cap like the existing
// residual learner. Test separately for each pattern and horizon.
export function fitFactors(train:Omit<Pair,"trial">[],hold:Omit<Pair,"trial">[],tz:string) {
  const output:{mask:number;offset:number;score:ReturnType<typeof factorScore>}[]=[];
  for(let mask=1;mask<=7;mask++){
    const examples=train.filter(p=>p.mask===mask);
    if(examples.length<24 || new Set(examples.map(p=>toLocal(p.t,tz).date)).size<3) continue;
    const offset=Math.min(.5,Math.max(-.5,examples.reduce((sum,p)=>sum+p.actual-p.base,0)/(examples.length+48)));
    const pairs=hold.filter(p=>p.mask===mask).map(p=>({...p,trial:p.base+offset}));
    output.push({mask,offset,score:factorScore(pairs,tz)});
  }
  return output;
}
