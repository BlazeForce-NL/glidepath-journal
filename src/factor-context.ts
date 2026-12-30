import type { Db } from "./db.ts";
import { isSleepName } from "./manual-sleep.ts";
import { addDays, localStartUtc, toLocal } from "./analytics/time.ts";

// Match only the seeded catalogue and structured codes. Never classify free text.
const builtins = new Map([
  ["Ziekte, infectie, koorts", "illness"], ["Stress / spanning", "stress"], ["Alcohol", "alcohol"],
]);
export function factorCode(f: {id:number; name:string; origin:string}) {
  return (f.origin === "excel" && builtins.get(f.name)) || "factor:" + f.id;
}
type Data = Record<string, string | number>;
function journalCode(kind:string, data:Data, name:string) {
  if (kind === "stress") return "stress";
  if (kind === "symptom") return ["illness","sideEffect"].includes(String(data.condition)) ? String(data.condition) : "symptom";
  if (kind !== "note") return null;
  // Sleep the watch missed counts as sleep (src/manual-sleep.ts), so it is not also a circumstance.
  if (data.intervalEndUtc && isSleepName(name)) return null;
  if (data.intervalEndUtc) return "interval:" + name.trim().normalize("NFC").toLowerCase();
  if (data.factorId) return "factor:" + data.factorId;
  if (data.topic === "workplace") return String(data.place);
  if (data.topic === "medication") return data.state === "change" || data.state === "stopped" ? "change" : null;
  if (data.topic === "alcohol" || data.topic === "waking") return String(data.topic);
  return null;
}

export type Occurrence = {
  key:string; code:string; label:string; start:number; end:number|null; allDay:boolean; ongoing:boolean;
  known:number; source:"journal"|"log"|"interval";
};

export function factorEvents(db:Db, tz:string, from:number, to:number, now:number):Occurrence[] {
  const stop = Math.min(now + 1, to);
  if (stop <= from) return [];
  const first = toLocal(from,tz).date;
  const catalogue = db.prepare("SELECT id, name, origin FROM factor").all() as {id:number; name:string; origin:string}[];
  const byCode = new Map(catalogue.map(f=>[factorCode(f),f.name]));
  const logs = db.prepare(`SELECT l.id AS entry, l.occurred_utc AS start,l.updated_at AS known, f.id,f.name,f.origin
    FROM log_entry l JOIN factor f ON l.factor_id=f.id WHERE l.occurred_utc>=? AND l.occurred_utc<?`)
    .all(from,stop) as {entry:number; start:number; known:number; id:number; name:string; origin:string}[];
  const result:Occurrence[] = logs.map(r=>({key:"log:"+r.entry,source:"log",code:factorCode(r),label:r.name,
    start:r.start, end:null, allDay:false, ongoing:false, known:r.known}));
  const journal = db.prepare(`SELECT id,kind,text,occurred_utc AS start, data_json AS data, COALESCE(updated_at,created_at) AS known
    FROM journal_entry WHERE deleted_at IS NULL AND kind IN ('symptom','note','stress') AND occurred_utc<?
    AND (occurred_utc>=? OR json_extract(data_json,'$.ongoing')=1 OR json_extract(data_json,'$.until')>=?)`)
    .all(stop,from-48*3600000,first) as {id:number;kind:string;text:string;start:number;data:string;known:number}[];
  for (const r of journal) {
    const d = JSON.parse(r.data) as Data, code = journalCode(r.kind,d,r.text);
    if (!code) continue;
    const allDay = d.allDay === 1, ongoing = d.ongoing === 1;
    const end = d.intervalEndUtc ? Number(d.intervalEndUtc) : d.durationMin ? r.start + Number(d.durationMin)*60000 :
      ongoing ? now + 1 : d.until || allDay ? localStartUtc(addDays(String(d.until || toLocal(r.start,tz).date),1),tz) : null;
    if ((end ?? r.start+1) <= from) continue;
    result.push({key:"journal:"+r.id, source:d.intervalEndUtc ? "interval" : "journal", code,
      label:byCode.get(code) ?? (d.intervalEndUtc ? r.text : ""), start:r.start,end,allDay,ongoing,known:r.known});
  }
  return result.sort((a,b)=>a.start-b.start || a.key.localeCompare(b.key));
}

// No raw notes, free text from medication entries or timestamps of edits on the chart.
export function chartFactors(db:Db,tz:string,from:number,to:number,now:number) {
  return factorEvents(db,tz,from,to,now).map(({known, ...f})=>f);
}

export function factorCounts(db:Db) {
  const counts = new Map<string,{n:number;last:number}>();
  const entries = db.prepare(`SELECT kind, data_json AS data, occurred_utc AS t FROM journal_entry
    WHERE deleted_at IS NULL AND kind IN ('symptom','stress','note') AND
      (kind<>'note' OR json_extract(data_json,'$.topic')='alcohol' OR json_extract(data_json,'$.factorId') IS NOT NULL)`)
    .all() as {kind:string;data:string;t:number}[];
  for (const entry of entries) {
    const code = journalCode(entry.kind,JSON.parse(entry.data),"");
    if (!code) continue;
    const current = counts.get(code);
    counts.set(code,{n:(current?.n??0)+1,last:Math.max(current?.last??0,entry.t)});
  }
  return counts;
}
