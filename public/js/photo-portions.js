import { recipeKey } from "./recipe-match.js";

// Working assumptions for a typical place setting. Capacity is in ml, not a
// measured mass. Only soup and drinks use the approximate water-density rule.
export const standards = [
  {id:"bowl",kind:"bowl",diameter:15,capacity:450},
  {id:"plate",kind:"plate",diameter:26,capacity:null},
  {id:"glass",kind:"glass",diameter:8,capacity:250},
];
export const fills = ["light","regular","full","unknown"];
const clamp = (x,lo,hi) => Math.min(hi, Math.max(lo,x));

export function recipeChecks(answer, base) {
  const count = base?.details?.servings ?? answer.recipeServings;
  const batch = base?.details?.estimatedYieldGrams ?? answer.cookedRecipeGrams;
  const rows = answer.ingredients;
  const known = rows.reduce((sum,r)=>sum+(r.grams ?? 0),0);
  const reference = base?.parts.reduce((sum,r)=>sum+r.grams,0);
  const ratio = known / (reference || batch/count);
  // A list that already weighs roughly the whole recipe may have been
  // returned per pan instead of per person. Do not divide a second time.
  const possibleBatch = count > 1 && ratio > 1.65 && Math.abs(ratio/count-1) < 0.4;
  const issues = [];
  if (base && (answer.recipeServings !== count ||
      Math.abs(answer.cookedRecipeGrams/batch-1) > 0.25)) issues.push("yieldConflict");
  if (possibleBatch || ratio > 2.2 || (rows.every(r=>r.grams) && ratio < 0.3) ||
      rows.some(r=>/^(water|bouillon)$/i.test(r.product) && r.grams * count > batch * 1.5))
    issues.push("ingredientConflict");
  if (!base && (answer.skipped || rows.some(r=>!r.grams))) issues.push("missingAmounts");
  const needsReview = !base && count > 1 && issues.includes("ingredientConflict");
  if (!base && (batch/count < 25 || batch/count > 2000)) issues.push("oddYield");
  return {batch,count,issues,needsReview};
}

export function resolveIngredientBasis(answer, whole) {
  if (!whole) return answer;
  return {...answer,ingredients:answer.ingredients.map(r=>({...r,
    grams:r.grams==null ? null : Math.max(0.1,Math.round(r.grams*100/answer.recipeServings)/100)}))};
}

export function estimatePortion(answer, base, profile = {}, selected, fill = answer.fill ?? "unknown") {
  const {vessels=[],weights=[]} = profile;
  const checks = recipeChecks(answer,base);
  const issues = checks.issues;
  const raw = answer.portionGrams;
  const title = answer.title.toLowerCase();
  const soup = /soep|soup|bouillon|gazpacho/.test(title);
  const drink = /smoothie|sap\b|juice|drank|shake\b|limonade|ijskoffie/.test(title);
  const visible = standards.some(v=>v.kind===answer.vessel);
  const kind = visible ? answer.vessel : soup ? "bowl" : drink ? "glass" : "plate";
  const vessel = [...vessels,...standards].find(v=>v.id===selected) ??
    vessels.find(v=>v.preferred && v.kind===kind) ?? standards.find(v=>v.kind===kind);
  const personal = vessel.id !== vessel.kind;
  const liquid = vessel.kind==="glass" || (soup && vessel.kind==="bowl");
  const standard = standards.find(v=>v.kind===vessel.kind);
  const size = vessel.kind==="plate" ? (vessel.diameter/standard.diameter)**2 : vessel.capacity/standard.capacity;
  const factor = {light:0.5,regular:0.8,full:0.95,unknown:0.8}[fill];
  let suggestion = raw;
  if (liquid) {
    const expected = vessel.capacity * factor;
    // The model has no physical scale. Use it as a bounded secondary signal.
    const blend = fill==="unknown" ? 0.55 : personal ? 0.1 : 0.2;
    suggestion = expected + blend * (clamp(raw,expected*0.55,expected*1.35)-expected);
    if (raw > vessel.capacity*1.15 || raw < expected*0.4) issues.push("sizeConflict");
  } else if (personal || selected || visible) {
    // Surface area scales with diameter squared. Avoid treating solid foods as water.
    const typical = (vessel.kind==="plate" ? 450 : 320) * factor/0.8;
    const scaled = raw * clamp(size,0.35,2.5);
    suggestion = fill==="unknown" ? scaled : scaled*0.75 + typical*size*0.25;
    if (scaled > typical*size*2.5 || scaled < typical*size*0.25) issues.push("sizeConflict");
  }
  if (!visible || fill==="unknown") issues.push("unclear");
  const source = recipeKey(answer.source);
  const series = weights.find(w=>w.source===source && w.vessel===vessel.id && w.fill===fill);
  const samples = [...(series?.grams ?? [])].sort((a,b)=>a-b);
  const n = samples.length;
  const median = n ? Math.round((samples[(n-1)>>1]+samples[n>>1])/2) : null;
  let grams = suggestion < 50 ? Math.max(1,Math.round(suggestion)) : Math.round(suggestion/10)*10;
  let learned = false;
  if (median !== null) {
    if (median > checks.batch || median > suggestion*2 || median < suggestion*0.5 ||
        samples[n-1] > samples[0]*1.6) issues.push("measureConflict");
    else { grams=median; learned=true; }
  }
  if (raw > checks.batch || grams > checks.batch || grams > 5000) issues.push("tooLarge");
  grams = Math.min(grams,5000,checks.batch);
  const uncertain = issues.some(x=>!base || !["yieldConflict","ingredientConflict"].includes(x));
  const confidence = uncertain || !base ? "low" : learned ? "personal" : "moderate";
  return {...checks,source,vessel,fill,grams,learned,samples:n,confidence};
}
