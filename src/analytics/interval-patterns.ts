// Personal labels describe what the user recorded. Similarity of sensor traces
// is never evidence that an activity occurred, or that it caused the change.
import { MIN, percentile } from "./compute.ts";
import type { Ctx } from "./dashboard.ts";
import { loadResolvedReadings, type Reading } from "./events.ts";
import { chartEvents, minuteCurve } from "./live-insights.ts";
import { addDays, toLocal } from "./time.ts";
import { getJournalEntry, namedIntervals } from "../journal.ts";
import { sleepNights } from "../wellness.ts";

const DAY = 1440 * MIN;
const MAX_EXAMPLES = 60;
const MIN_LENGTH = 5 * MIN;
const MAX_LENGTH = 48 * 60 * MIN;
const MAX_RECENT = 60 * MIN;
const labelKey = (name: string) => name.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
const median = (rows: number[]) => percentile(rows.sort((a,b) => a-b), .5)!;

type Span = { start:number; end:number };
type Example = Span & { id:number; label:string };
type Trace = Span & { delta:number; range:number; shape:number[] };
type Reference = Trace & { id:number; label:string; day:string };
const duration = (r:Span) => r.end-r.start;
const overlap = (a: Span, b: Span) => a.end > b.start && a.start < b.end;

// As in displayCurve, a resolved clock minute gets the measured live value,
// never its moving average. Keep at most one observation per minute, and do
// not reintroduce a minute dropped by the source conflict rules.
export function samples({ db }:Ctx, start:number, end:number) {
  const from = Math.floor(start / MIN) * MIN, until = (Math.floor(end / MIN) + 1) * MIN;
  const byMinute = new Map<number,Reading>();
  for (const r of loadResolvedReadings(db,from,until,true).readings) byMinute.set(Math.floor(r.t/MIN),r);
  for (const [t,v] of minuteCurve(db,from,until)) {
    const key = Math.floor(t/MIN);
    if (byMinute.has(key)) byMinute.set(key,{t,v});
  }
  return [...byMinute.values()].filter(r=>r.t>=start && r.t<=end);
}

// Compare elapsed times, even on a clock change. Sample the curve at the nearest
// real reading to each quarter. Keep the two extrema to catch reversals in between.
export function intervalTrace({start,end}:Span, rows:Reading[]):Trace|null {
  const length = end-start;
  if (length < MIN_LENGTH || length > MAX_LENGTH || rows.length < 5) return null;
  const first = rows[0]!, last = rows.at(-1)!;
  const edge = Math.min(5*MIN, Math.max(75_000,length*.10));
  if (first.t-start > edge || end-last.t > edge) return null;
  const maxGap = Math.min(16*MIN,Math.max(2*MIN,length*.20));
  let prev = start, low = first.v, high = first.v;
  for (const r of rows) {
    if (r.t-prev > maxGap || r.t<prev || r.t>end || !Number.isFinite(r.v)) return null;
    low = Math.min(low,r.v);
    high = Math.max(high,r.v);
    prev = r.t;
  }
  const range = high-low, delta = last.v-first.v;
  const shape = [.25,.5,.75].map(f => {
    const t = start+length*f;
    return rows.reduce((a,b)=>Math.abs(a.t-t)<=Math.abs(b.t-t) ? a : b).v - first.v;
  });
  shape.push(delta, low-first.v, high-first.v);
  return {start,end,delta,range,shape};
}

function history({db}:Ctx, before:number, since=before-90*DAY): Example[] {
  // Select a bounded number of titles only. Body text never enters recognition.
  return db.prepare(`SELECT id, occurred_utc AS start, json_extract(data_json,'$.intervalEndUtc') AS end, text AS label
    FROM journal_entry WHERE kind='note' AND source='app' AND deleted_at IS NULL
      AND occurred_utc >= ? AND occurred_utc < ?
      AND json_extract(data_json,'$.intervalEndUtc') <= ?
    ORDER BY occurred_utc DESC,id DESC LIMIT ?`).all(Math.max(since,before-90*DAY),before,before,MAX_EXAMPLES) as Example[];
}

function references(c:Ctx, examples:Example[], focus:number) {
  const result:Reference[] = [];
  let budget = 7*DAY;
  for (const row of examples) {
    const length = duration(row);
    if (length < MIN_LENGTH || length > budget || length > MAX_LENGTH) continue;
    if (focus && (length < focus/1.5 || length > focus*1.5)) continue;
    if (result.some(r=>labelKey(r.label)===labelKey(row.label) && overlap(r,row))) continue;
    budget -= length;
    const trace = intervalTrace(row,samples(c,row.start,row.end));
    if (trace) result.push({...row,...trace,day:toLocal(row.start,c.tz).date});
  }
  return result;
}

function difference(a:Trace, b:Trace, strict:boolean):number|null {
  const lengthRatio = Math.max(duration(a),duration(b))/Math.min(duration(a),duration(b));
  const size = Math.max(a.range,b.range);
  if (lengthRatio > (strict ? 1.25 : 1.5) || Math.min(a.range,b.range) < (strict ? .8 : .5)-1e-8 ||
      Math.min(a.range,b.range)/size < (strict ? .7 : .57)) return null;
  if (Math.sign(a.delta)!==Math.sign(b.delta) && Math.max(Math.abs(a.delta),Math.abs(b.delta))>.3) return null;
  const distances = a.shape.map((v,i)=>Math.abs(v-b.shape[i]!)/size);
  if (Math.max(...distances) > (strict ? .32 : .45)) return null;
  const rms = Math.sqrt(distances.reduce((sum,d)=>sum+d*d,0)/distances.length);
  return rms <= (strict ? .19 : .28) ? rms + (lengthRatio-1)*.25 : null;
}

function groups(refs:Reference[]) {
  const map = new Map<string,Reference[]>();
  for (const row of refs) {
    const key = labelKey(row.label);
    const group = map.get(key) ?? [];
    group.push(row);
    map.set(key,group);
  }
  return [...map.values()];
}

function evidence(rows: Reference[]) {
  return {
    count:rows.length, days:new Set(rows.map(r=>r.day)).size,
    duration:median(rows.map(duration)), delta:median(rows.map(r=>r.delta)),
    examples:rows.slice(0,3).map(({id,start,end,delta})=>({id,start,end,delta})),
  };
}

function closest(trace:Trace, labels:Reference[][], strict:boolean) {
  const matches = labels.flatMap(group => {
    const hits:Reference[] = [];
    let total = 0;
    for (const ref of group) {
      const distance = difference(trace,ref,strict);
      if (distance === null) continue;
      hits.push(ref);
      total += distance;
    }
    return hits.length ? [{hits, eligible:group.length, score:total/hits.length}] : [];
  }).sort((a,b) => a.score-b.score);
  const best = matches[0];
  if (!best || (matches[1] && matches[1].score-best.score < .09)) return null;
  if (strict && (new Set(best.hits.map(r=>r.day)).size < 2 || best.hits.length*2 <= best.eligible)) return null;
  return best;
}

function proposal(trace:Trace, match:NonNullable<ReturnType<typeof closest>>) {
  return {start:trace.start, end:trace.end, change:trace.delta, label:match.hits[0]!.label,
    eligible:match.eligible, ...evidence(match.hits)};
}

// A named selection compares *all* usable earlier examples of that name,
// including opposite changes. Filtering by similarity here would bias the comparison.
export function intervalMatch(c:Ctx, span:Span, id?:number, since?:number) {
  const entry = id ? getJournalEntry(c.db,id,c.tz) : null;
  if (id && (!entry || entry.kind!=="note" || entry.deletedAt || entry.occurredUtc!==span.start ||
      entry.data.intervalEndUtc!==span.end)) return null;
  const earlier = history(c,span.start,since).filter(row=>!entry || labelKey(row.label)===labelKey(entry.text));
  if (!earlier.length) return {};
  const trace = intervalTrace(span,samples(c,span.start,span.end));
  if (!trace) return {sparse:true};
  const refs = references(c,earlier,entry ? 0 : duration(span));
  if (entry) return refs.length ? {comparison:{...evidence(refs),change:trace.delta,excluded:earlier.length-refs.length}} : {sparse:true};
  const best = closest(trace,groups(refs),false);
  return best ? {suggestion:proposal(trace,best)} : {};
}

export function recentInterval(c:Ctx, now:number) {
  const last = samples(c,now-80*MIN,now);
  const latest = last.at(-1);
  if (!latest || now-latest.t>5*MIN || last.length<5) return null;
  const from = latest.t-75*MIN;
  const today = toLocal(latest.t,c.tz).date;
  const earlier = history(c,from).filter(r=>duration(r)<=MAX_RECENT && toLocal(r.start,c.tz).date!==today);
  if (earlier.length < 2) return null;
  const labels = groups(references(c,earlier,0));
  const lengths = new Set<number>();
  for (const group of labels) {
    if (new Set(group.map(r=>r.day)).size < 2) continue;
    const typical = median(group.map(duration));
    for (const f of [1,.85,1.15]) {
      const length = Math.round(typical*f/MIN)*MIN;
      if (length>=MIN_LENGTH && length<=MAX_RECENT) lengths.add(length);
    }
  }
  if (!lengths.size) return null;
  // Look back a few minutes so opening Today shortly afterwards still works.
  // Never prompt on top of a named interval, registered event or sleep.
  const {events,activities} = chartEvents(c,from-15*MIN,now+1,now);
  const sleeps = [...sleepNights(c.db,toLocal(from,c.tz).date,addDays(today,2)).values()].flatMap(n=>n.intervals);
  const occupied = namedIntervals(c.db,from-15*MIN,now);
  let winner:{trace:Trace;match:NonNullable<ReturnType<typeof closest>>}|undefined;
  for (const end of last.filter(r=>latest.t-r.t<=15*MIN).reverse()) {
    for (const length of lengths) {
      const start = end.t-length, span = {start,end:end.t};
      if (occupied.some(p=>overlap(span,{start:p.start-15*MIN,end:p.end+15*MIN})) ||
          activities.some(p=>overlap(span,p)) || sleeps.some(([a,b])=>a<span.end && b>start) ||
          events.some(e=>e.t>=start && e.t<=span.end && e.kind!=="measurement")) continue;
      const trace = intervalTrace(span,last.filter(r=>r.t>=start && r.t<=span.end));
      if (!trace) continue;
      const match = closest(trace,labels,true);
      if (!match) continue;
      if (!winner || match.score < winner.match.score) winner = {trace,match};
    }
  }
  return winner ? proposal(winner.trace,winner.match) : null;
}
