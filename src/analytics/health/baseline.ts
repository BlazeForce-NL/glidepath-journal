import { type Query, sub, numbers, interval, delta, group } from "./model.ts";
import { mealReactions } from "./responses.ts";
import { meals, entries } from "./records.ts";
import { exposureIndex, type Index } from "./exposure.ts";
import { occurrences, overlaps } from "./context.ts";
import { median, HOUR } from "../reactions.ts";
import { addDays, addMonths, toLocal, localStartUtc } from "../time.ts";
import { publicPeriod, type Period } from "../../insulin-history.ts";

// Legacy callers do not get an extra key, even when the owner has declared
// a period. Generic insulin links are never altered by the product resolver.
export function mealHistory(q:Query) {
  const idx=q.productId?exposureIndex(q):null;
  return meals(q).filter(r=>!q.id || r.ref===q.id).map(r=>({
    ...r,...(idx?{productExposure:idx.assessment(r.ref,Date.parse(r.at),r.linkedInsulin,q.hours)}:{}),
  }));
}
export function mealResponses(q:Query) {
  const idx=q.productId?exposureIndex(q):null;
  return mealReactions(q).map(r=>({
    ...r,...(idx?{productExposure:responseAssessment(q,idx,r)}:{}),
  }));
}

// Keep generic dashboard eligibility intact. A product comparison has its
// own bounds and does not use a fixed two-hour overlap after the requested end.
function responseAssessment(q:Query,idx:Index,r:ReturnType<typeof mealReactions>[number]) {
  const t=Date.parse(r.at), end=t+q.hours*HOUR;
  const exposure=idx.assessment(r.ref,t,r.linkedInsulin,q.hours);
  const reasons=new Set(exposure.exclusionReasons);
  if (!r.complete) reasons.add(r.laterFood?"later_food":end>q.now?"incomplete_window":"missing_glucose");
  if (!r.baseline) reasons.add("missing_glucose");
  if (idx.meals.some(m=>m.t<t && t-m.t<=q.settings.overlapHours*HOUR)) reasons.add("prior_meal");
  return {...exposure,eligible:!reasons.size,exclusionReasons:[...reasons]};
}

function observations(q:Query, idx:Index) {
  const raw=mealReactions(q);
  const logs=entries(q), byKey=new Map(idx.meals.map(m=>[m.key,m]));
  const factors = occurrences(sub(q,q.a-24*HOUR,q.b+q.hours*HOUR));
  const basal = idx.doses.filter(d=>d.basal && d.confirmed);
  return raw.map(r=>{
    const t=Date.parse(r.at), end=t+q.hours*HOUR;
    const productExposure=responseAssessment(q,idx,r);
    const flags:string[]=[];
    if (r.laterFood) flags.push("later_food");
    if (r.exercise.length) flags.push("activity");
    if (r.medication.length) flags.push("medication");
    const symptoms=q.allow.includes("symptoms:read");
    if (symptoms && factors.some(f=>f.code==="illness" && overlaps(f,t,end))) flags.push("illness");
    const previous=basal.filter(b=>b.t<=t).at(-1);
    const regimen=previous && t-previous.t<=36*HOUR ? previous : null;
    const earlier=previous ? basal.filter(b=>b.t<previous.t).at(-1) : null;
    const changed=regimen && earlier && (earlier.productId!==regimen.productId || earlier.amount!==regimen.amount);
    if (changed || basal.some(b=>b.t>t && b.t<end && (b.amount!==regimen?.amount || b.productId!==regimen?.productId))) flags.push("basal_change");
    const missing:string[]=[];
    const ctx=r.linkedInsulin?.context?.trim().toLowerCase() || null;
    const log=logs.get(byKey.get(r.ref)?.logEntryId??-1);
    const identity=r.recipe ? "recipe:"+r.recipe : r.name?.trim().toLowerCase();
    if (!identity) missing.push("meal_identity");
    if (r.portion==null) missing.push("portion");
    if (!r.carbRecorded || r.carbs==null) missing.push("carbohydrates");
    if ((!ctx && !r.workplace) || r.workplace==="mixed" || r.workplace==="unknown") missing.push("context");
    if (!regimen) missing.push("basal");
    if (!symptoms) missing.push("illness_permission");
    const local=toLocal(t,q.tz);
    const matchKey=identity ? JSON.stringify([identity,log?.mealItems??null,r.category,ctx,r.workplace,
      log?.sportPhase??null,log?.nutritionPurpose??null,flags.includes("activity"),flags.includes("illness")]) : null;
    return {
      ref:r.ref,at:r.at,date:local.date,minute:local.minute,name:r.name,recipe:r.recipe,
      category:r.category,portion:r.portion,carbsG:r.carbs,context:r.linkedInsulin?.context??null,place:r.workplace,
      productExposure,eligible:productExposure.eligible,exclusionReasons:[...productExposure.exclusionReasons],flags,missing,
      sensorCoverage:r.n ? r.coverage : null,startMmolL:r.baseline?.mmolL??null,riseMmolL:r.rise,
      peakMinutes:r.peakMin,hourly:r.hourly.map(h=>({hour:h.hour,mmolL:h.reading?.mmolL??null})),
      lowEpisodes:r.lowEpisodes,basalRef:regimen?.ref??null,exerciseRefs:r.exercise.slice(0,8),
      medicationRefs:r.medication.slice(0,8),laterMealRefs:r.otherMeals.slice(0,8),
      matchKey,basalKey:regimen ? JSON.stringify([regimen.productId,regimen.amount]) : null,
    };
  });
}
type Observation = ReturnType<typeof observations>[number];
export function productObservations(q:Query, idx=exposureIndex(q)) {
  return observations(q,idx).map(({matchKey,basalKey,...r})=>r);
}
type PublicObservation = ReturnType<typeof productObservations>[number];

function reasons(rows:PublicObservation[]) {
  return group(rows.flatMap(r=>r.exclusionReasons),s=>s).map(([reason,items])=>({reason,n:items.length}));
}
function count(rows:PublicObservation[]) {
  const eligible=rows.filter(r=>r.eligible);
  return {
    registered:rows.length,eligible:eligible.length,excluded:rows.length-eligible.length,
    baseline:rows.filter(r=>r.productExposure.cohort==="historical_baseline").length,
    eligibleBaseline:eligible.filter(r=>r.productExposure.cohort==="historical_baseline").length,
    exposed:rows.filter(r=>r.productExposure.cohort==="exposed").length,
    eligibleExposed:eligible.filter(r=>r.productExposure.cohort==="exposed").length,
    explicitNone:rows.filter(r=>r.productExposure.cohort==="explicit_none").length,
    unknown:rows.filter(r=>r.productExposure.cohort==="unknown").length,
    review:rows.filter(r=>r.productExposure.needsReview).length,
    missingGlucose:rows.filter(r=>r.exclusionReasons.includes("missing_glucose")).length,
    excludedByReason:reasons(rows),
    provenance:group(rows,r=>r.productExposure.evidence).map(([evidence,items])=>({evidence,n:items.length})),
  };
}
export function cohortReport(q:Query) {
  const rows=productObservations(q);
  return {productId:q.productId!,windowHours:q.hours,...interval(q),...count(rows)};
}
export function historyPreview(q:Query, p:Period) {
  const idx=exposureIndex(q,p);
  const declaration=idx.reviewed.find(r=>r.p.id===p.id)!;
  // Visit only occupied calendar months, including all past imports. Never
  // bootstrap an unbounded interval from the week selected in the UI.
  const dates=new Set(idx.meals.filter(m=>m.t>=(p.a??-Infinity) && m.t<p.b!)
    .map(m=>toLocal(m.t,q.tz).date.slice(0,7)+"-01"));
  const rows:PublicObservation[]=[];
  for(const first of dates) {
    const next=addMonths(first,1);
    const a=Math.max(localStartUtc(first,q.tz),p.a??-Infinity);
    const b=Math.min(localStartUtc(next,q.tz),p.b!);
    rows.push(...productObservations(sub(q,a,b),idx));
  }
  return { start:p.start,endExclusive:p.end,through:addDays(p.end!,-1),timeZone:p.timeZone,
    ...count(rows),conflicts:declaration.conflicts,suspended:declaration.suspended,windowHours:q.hours };
}
export function ownerHistory(q:Query) {
  const idx=exposureIndex(q);
  return {product:idx.selected,timeZone:q.tz,today:toLocal(q.now,q.tz).date,firstRecorded:idx.firstRecorded,
    declarations:idx.reviewed.map(({p,conflicts,suspended})=>({...publicPeriod(p),id:p.id,
      privateNote:p.privateNote,conflicts,suspended}))};
}
function distribution(values:(number|null|undefined)[]) {
  const v=numbers(values);
  return {n:v.length,median:median(v)};
}
function stats(rows:Observation[], hours:number) {
  const low=numbers(rows.map(r=>r.lowEpisodes));
  return {n:rows.length,coverage:distribution(rows.map(r=>r.sensorCoverage)),
    startMmolL:distribution(rows.map(r=>r.startMmolL)),riseMmolL:distribution(rows.map(r=>r.riseMmolL)),
    peakMinutes:distribution(rows.map(r=>r.peakMinutes)),
    hourly:[1,2,3,4].filter(h=>h<=hours).map(hour=>({hour,...distribution(rows.map(r=>r.hourly[hour-1]?.mmolL))})),
    lowEpisodes:{n:low.length,total:low.length?low.reduce((a,b)=>a+b,0):null}};
}

const rules = {portionRelative:0.1,carbsG:5,startMmolL:1,clockMinutes:90};
function distance(a:Observation,b:Observation) {
  if (!a.matchKey || a.matchKey!==b.matchKey ||
      a.missing.some(k=>["portion","carbohydrates","context"].includes(k)) ||
      b.missing.some(k=>["portion","carbohydrates","context"].includes(k)) ||
      a.flags.includes("activity")!==b.flags.includes("activity") ||
      a.flags.includes("illness")!==b.flags.includes("illness")) return Infinity;
  const clock=Math.abs(a.minute-b.minute);
  const parts=[Math.min(clock,1440-clock)/rules.clockMinutes,
    Math.abs(a.portion!-b.portion!)/Math.max(a.portion!,b.portion!)/rules.portionRelative,
    Math.abs(a.carbsG!-b.carbsG!)/rules.carbsG, Math.abs(a.startMmolL!-b.startMmolL!)/rules.startMmolL];
  return parts.some(x=>x>1) ? Infinity : parts.reduce((s,x)=>s+x,0);
}

export function productComparison(q:Query) {
  const idx=exposureIndex(q), prior=sub(q,q.baseline!.a,q.baseline!.b);
  const earlier=observations(prior,idx), current=observations(q,idx);
  const unique = new Map([...earlier,...current].map(r=>[r.ref,r]));
  const before = new Set(earlier.map(r=>r.ref)), after = new Set(current.map(r=>r.ref));
  const records = [...unique.values()];
  for (const r of records) {
    if (r.eligible && !(r.productExposure.cohort==="historical_baseline" ? before : after).has(r.ref)) {
      r.exclusionReasons.push("outside_cohort_period");
      r.eligible=false;
      r.productExposure={...r.productExposure,eligible:false,exclusionReasons:[...r.exclusionReasons]};
    }
  }
  const baseline=records.filter(r=>r.eligible && r.productExposure.cohort==="historical_baseline");
  const exposed=records.filter(r=>r.eligible && r.productExposure.cohort==="exposed");
  const matched=new Map<string,string>();
  for (const r of exposed) {
    let best:Observation|undefined, score=Infinity;
    for (const b of baseline) {
      if (matched.has(b.ref)) continue;
      const d=distance(b,r);
      if (d<score) {score=d;best=b;}
    }
    if (best) {matched.set(r.ref,best.ref);matched.set(best.ref,r.ref);}
  }
  const summary={kind:"summary",mode:"product",productId:idx.selected.id,windowHours:q.hours,
    baselinePeriod:interval(prior),comparisonPeriod:interval(q),lowThreshold:q.settings.low,
    ...count(records),pairs:matched.size/2,unmatched:baseline.length+exposed.length-matched.size,
    state:!baseline.length?"no_baseline":!exposed.length?"no_exposed":!matched.size?"no_match":"matched",
    matching:{...rules,method:"One to one, closest unused snapshot. Exact category, known context, place, activity, illness and sports purpose. Missing context never matches."},
    observationalOnly:true};
  // Only like-for-like matched observations can share a two-sided result.
  // Unmatched observations remain descriptive, split by cohort and snapshot.
  const groups = group(records.filter(r=>r.eligible),r=>JSON.stringify([r.matchKey??r.ref,
    matched.has(r.ref)?"paired":r.productExposure.cohort])).map(([,items])=>{
    const first=items[0]!, b=items.filter(r=>r.productExposure.cohort==="historical_baseline");
    const e=items.filter(r=>r.productExposure.cohort==="exposed");
    const pairs=e.filter(r=>matched.has(r.ref));
    const differences=pairs.map(r=>delta(unique.get(matched.get(r.ref)!)!.riseMmolL,r.riseMmolL));
    return {kind:"group",name:first.name,recipe:first.recipe,context:first.context,place:first.place,category:first.category,
      firstRef:first.ref,baseline:stats(b,q.hours),exposed:stats(e,q.hours),pairs:pairs.length,
      pairedRiseDifference:pairs.length?distribution(differences):null};
  });
  const detail=records.map(({matchKey,basalKey,...r})=>{
    const matchRef=matched.get(r.ref)??null;
    const other=matchRef ? unique.get(matchRef) : null;
    const flags=[...r.flags];
    if (basalKey && other?.basalKey && other.basalKey!==basalKey) flags.push("different_basal");
    return {kind:"meal",...r,flags,matchRef,matchStatus:!r.eligible?"excluded":matchRef?"paired":
      r.missing.some(k=>!["basal","illness_permission"].includes(k))?"missing_match_data":"no_comparable_meal"};
  });
  return [summary,...groups,...detail];
}
