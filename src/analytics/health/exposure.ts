import { covers, periods, product, publicPeriod, type Period } from "../../insulin-history.ts";
import { linkIndex } from "../../meal-insulin.ts";
import { localToUtc } from "../../lib/time.ts";
import { insulinUseLookup } from "../dashboard.ts";
import { loadEvents, loadLibreEvents, refreshLibreEvents } from "../events.ts";
import { toLocal } from "../time.ts";
import { HOUR } from "../reactions.ts";
import { iso, type Query } from "./model.ts";
import { confirmedInjection } from "./records.ts";

type Link = ReturnType<ReturnType<typeof linkIndex>["meal"]> & {uncertain?:boolean};
const lower = Date.UTC(1800,0), upper = Date.UTC(2300,0);
function ambiguous(t: number, tz: string) {
  const {date, minute} = toLocal(t,tz);
  return localToUtc({year:+date.slice(0,4),month:+date.slice(5,7),day:+date.slice(8),
    hour:Math.floor(minute/60), minute:minute%60},tz).resolution !== "exact";
}

// One request-scoped index, independent of the report dates. Only explicit
// links and an administration on the very same record can establish use at a
// meal. Neighbouring records may exclude a comparison, never create a link.
export function exposureIndex(q: Query, preview?: Period) {
  const {db,tz,now} = q;
  const selected = product(db,q.productId);
  const saved = periods(db,q.historyOwner ?? "",selected.id);
  const active = preview ? [...saved.filter(p=>p.id!==preview.id),preview] : saved;
  refreshLibreEvents(db);
  const unresolvedLibre = new Set(loadLibreEvents(db,tz).filter(e=>e.ambiguousTime).map(e=>"libre:"+e.id));
  const all = loadEvents(db,tz,lower,upper,{includeLibre:true,insulinUse:insulinUseLookup(db)})
    .filter(e=>!e.sameAs).sort((a,b)=>a.t-b.t || a.key.localeCompare(b.key));
  const identities = new Map((db.prepare(`SELECT l.id,l.insulin_type_id productId,l.time_zone zone,
      i.meal_id meal FROM log_entry l LEFT JOIN meal_injection i ON l.id=i.injection_id`)
    .all() as {id:number;productId:number|null;zone:string;meal:number|null}[]).map(r=>[r.id,r]));
  const journalZones = new Map(db.prepare("SELECT id,time_zone FROM journal_entry WHERE kind IN ('meal','insulin') AND deleted_at IS NULL")
    .all().map(r=>["journal:"+r.id,String(r.time_zone)]));
  const events = new Map(all.map(e=>[e.key,e]));
  const meals = all.filter(e=>e.kind==="meal");
  const noBolus = new Set(db.prepare("SELECT meal_id FROM meal_context WHERE no_bolus=1").all().map(r=>Number(r.meal_id)));
  const mealById = new Map(meals.filter(m=>m.logEntryId).map(m=>[m.logEntryId!,m]));
  const doses = all.filter(e=>e.bolus || e.basal || e.otherInsulin || e.kind==="insulin").map(e=>{
    const row = identities.get(e.logEntryId ?? -1);
    const same = e.kind==="meal" ? e : null;
    const meal = row?.meal ? mealById.get(row.meal) : same;
    const duplicate = !!e.possibleDuplicateOf?.length;
    const productId = row?.productId ?? null;
    const confirmed = confirmedInjection(e,now) && !unresolvedLibre.has(e.key);
    return {ref:e.key,t:e.t,productId,mealRef:meal?.key??null,mealAt:meal?.t??null,duplicate,confirmed,
      basal:e.basal!=null || !!e.basalPending, amount:e.basal??e.bolus??e.otherInsulin,
      matches:productId===selected.id, pending:!!e.basalPending};
  });
  const first = (a:number,b:number) => {
    const d = doses.find(d=>d.matches && d.confirmed && d.t>=a && d.t<b);
    return d ? {ref:d.ref,at:iso(d.t)!} : null;
  };
  const reviewed = active.map(p=>{
    const conflicts = doses.filter(d=>d.matches && !d.pending &&
        (covers(p,d.t) || (d.mealAt!=null && covers(p,d.mealAt))))
      .map(d=>({ref:d.ref,at:iso(d.t)!,mealRef:d.mealRef,confirmed:d.confirmed,
        reason:d.duplicate?"duplicate":!d.confirmed?"unconfirmed":covers(p,d.t)?"dose_in_period":"linked_outside"}));
    // A linked outside dose contradicts the covered meal only. An in-period
    // administration (or an unresolved copy of it) disputes the whole period.
    const suspended = conflicts.some(d=>covers(p,Date.parse(d.at)));
    return {p,conflicts,suspended};
  });
  function assessment(ref:string, t:number, linked:Link|null, hours:number) {
    const e=events.get(ref), log=identities.get(e?.logEntryId??-1);
    const item=reviewed.find(r=>covers(r.p,t));
    const together=doses.filter(d=>(!d.basal || d.matches) &&
      (d.mealRef===ref || linked?.injections.some(i=>i.ref===d.ref)));
    const used=together.some(d=>d.confirmed && d.matches);
    const none=selected.kind==="bolus" && (linked?.bolusStatus==="none" || noBolus.has(e?.logEntryId??-1));
    const reasons:string[]=[];
    const context=doses.filter(d=>!d.pending && d.t>=t-3*HOUR && d.t<t+hours*HOUR && !together.includes(d) && !d.basal);
    const relevant=[...together,...context].filter(d=>!d.basal || d.matches);
    if (item?.suspended) reasons.push("disputed_period");
    if (used && (item || none)) reasons.push("contradiction");
    if (none && together.some(d=>!d.basal && !d.matches)) reasons.push("contradiction");
    if (linked?.uncertain || together.some(d=>!d.confirmed)) reasons.push("unconfirmed_dose");
    if (relevant.some(d=>d.duplicate)) reasons.push("duplicate");
    if (relevant.some(d=>d.productId==null)) reasons.push("unknown_product");
    if (relevant.some(d=>!d.matches && d.productId!=null)) reasons.push("other_bolus");
    if (context.some(d=>d.matches)) reasons.push("separate_dose");
    if (e?.unverified) reasons.push("unverified_source");
    if (unresolvedLibre.has(ref) || ambiguous(t,log?.zone??journalZones.get(ref)??tz))
      reasons.push("ambiguous_time");
    if (meals.some(m=>m.key!==ref && m.t===t)) reasons.push("simultaneous");
    const needsReview = reasons.some(r=>r!=="other_bolus" && r!=="separate_dose");
    if (item && t+hours*HOUR>item.p.b!) reasons.push("crosses_cutoff");
    const uncertain = together.some(d=>!d.confirmed || d.productId==null) || linked?.uncertain;
    // Keep the submitted declaration and its reference as evidence. While it
    // is disputed it cannot on its own establish non-use for any meal.
    const nonUse = !uncertain && ((!!item && !item.suspended) || none);
    const status = used ? "confirmed_used" : nonUse ? "confirmed_not_used" : "unknown";
    const historical=!!item && !item.suspended;
    const evidence = used ? "linked_dose" : historical ? "user_reported_period" : none ? "meal_no_bolus" : "unknown";
    const cohort = used ? "exposed" : !nonUse ? "unknown" : historical ? "historical_baseline" : "explicit_none";
    if (cohort==="unknown" || cohort==="explicit_none") reasons.push(cohort);
    return {productId:selected.id,status,evidence,declarationRef:item ? "period:"+item.p.id : null,
      revision:item?.p.revision??null,cohort,needsReview,exclusionReasons:[...new Set(reasons)]};
  }
  return {selected,reviewed,meals,doses,assessment,firstRecorded:first(lower,upper),firstInWindow:first(q.a,q.b)};
}
export type Index = ReturnType<typeof exposureIndex>;
export type Assessment = ReturnType<Index["assessment"]>;

export function historyRows(q:Query) {
  const index=exposureIndex(q);
  const rows=index.reviewed.filter(({p})=>p.state==="possession" || ((p.a??-Infinity)<q.b && (p.b??Infinity)>q.a));
  return [
    {kind:"product",productId:index.selected.id,firstRecorded:index.firstRecorded,firstInWindow:index.firstInWindow},
    ...rows.map(({p,conflicts,suspended})=>({kind:"declaration",...publicPeriod(p),
      needsReview:!!conflicts.length,suspended,conflictCount:conflicts.length})),
    ...rows.flatMap(({p,conflicts})=>conflicts.map(c=>({kind:"conflict",declarationRef:"period:"+p.id,...c}))),
  ];
}
