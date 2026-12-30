import {h, t, field, select, get, send, notice} from "../lib.js";
import {estimatePortion, standards, fills} from "../photo-portions.js";
import {info} from "../help.js";

const tr = (key,params) => t("library.portionProfile."+key,params);
const url = "/api/v1/portion-profile";
export const loadProfile = () => get(url).catch(()=>({unavailable:true,vessels:[],weights:[]}));
const button = (label,onclick) => h("button",{type:"button",class:"btn secondary small",onclick},tr(label));
const label = v => (v.name || tr(v.kind)) + " · " +
  (v.capacity ? v.capacity+" ml" : "Ø "+v.diameter+" cm");
const types = standards.map(v=>v.kind);

export function portionSettings(initial) {
  const panel = h("details",{class:"card meal-preferences portion-settings"},h("summary",{},tr("title")));
  if (initial.unavailable) { panel.append(notice(tr("unavailable"))); return panel; }
  const main = h("div",{}),status = h("p",{role:"status",class:"small"});
  panel.append(h("p",{class:"small muted"},tr("privacy")," ",info("settings.tableware")),status,main);
  let profile = initial;
  async function update(data) {
    main.inert = true;
    try {
      profile = await send("POST",url,data);
      render();
      status.textContent=tr("saved");
    } catch { status.textContent=tr("failed"); }
    finally { main.inert=false; }
  }
  function render(item) {
    const {vessels,weights} = profile;
    const locked = Boolean(item && weights.some(w=>w.vessel===item.id));
    const name=h("input",{maxlength:40,required:true,value:item?.name ?? "",placeholder:tr("example")});
    const kind=select(types.map(k=>[k,tr(k)]),item?.kind ?? "bowl",{disabled:locked});
    const diameter=h("input",{type:"number",min:3,max:40,step:0.1,inputmode:"decimal",required:true,
      disabled:locked,value:item?.diameter});
    const capacity=h("input",{type:"number",min:30,max:3000,step:1,inputmode:"numeric",value:item?.capacity});
    const ml=field(tr("capacity"),capacity);
    function showSize() {
      const plate=kind.value==="plate";
      ml.hidden=plate;
      diameter.min=plate ? "15" : "3";
      capacity.disabled=plate || locked;
      capacity.required=!plate;
    }
    kind.addEventListener("change",showSize);
    showSize();
    const preferred=h("input",{type:"checkbox",checked:item?.preferred ?? true});
    const edit = h("form",{onsubmit:e=>{
      e.preventDefault();
      if (!name.value.trim()) { name.focus(); return; }
      update({action:"save",id:item?.id ?? null,name:name.value.trim(),kind:kind.value,
        diameter:diameter.valueAsNumber,capacity:kind.value==="plate" ? null : capacity.valueAsNumber,
        preferred:preferred.checked});
    }},h("h3",{},tr(item?"edit":"add")),
      h("div",{class:"form-grid"},field(tr("name"),name),field(tr("type"),kind),field(tr("diameter"),diameter),ml),
      locked ? h("p",{class:"small"},tr("locked")) : null,
      h("label",{class:"assistant-confirm"},preferred,tr("preferred")),
      h("div",{class:"actions"},h("button",{class:"btn secondary",type:"submit"},tr("save")),
        item ? button("cancel",()=>render()) : null));
    main.replaceChildren(
      ...vessels.map(v=>h("div",{class:"portion-record"},
        h("span",{},label(v),v.capacity ? " · Ø "+v.diameter+" cm" : "",v.preferred?" · "+tr("default"):""),
        h("div",{class:"actions"},button("edit",()=>{render(v);main.querySelector("form input").focus()}),
          button("remove",()=>{if(window.confirm(tr("removeHint"))) update({action:"remove",id:v.id})})))),
      edit,h("h3",{},tr("history")),h("p",{class:"small muted"},tr("historyHint")),
      ...weights.map(w=>h("div",{class:"portion-record"},
        h("span",{},w.title+" · "+(vessels.find(v=>v.id===w.vessel)?.name ?? tr(w.vessel))+" · "+tr(w.fill),
          h("br"),w.grams.join(" / ")+" g"),
        button("forget",()=>{if(window.confirm(tr("forgetHint"))) update({action:"forget",id:w.id})}))));
  }
  render();
  return panel;
}

export function portionPanel({answer,base,profile,plan},portion,batch,onChange) {
  const vessel=select([...profile.vessels,...standards].map(v=>[v.id,label(v)]),plan.vessel.id);
  const fill=select(fills.map(x=>[x,tr(x)]),plan.fill);
  const note=h("div",{class:"small portion-quality",role:"status"});
  const feedback=h("p",{class:"small",role:"status"});
  let manual=false, recorded=false, pending=false, wholeServing=false;
  const weigh=button("weigh",async()=>{
    if (pending || weigh.disabled) return;
    pending=true;
    const value=portion.valueAsNumber;
    const current=plan;
    paint();
    try {
      const updated=await send("POST",url,{action:"weigh",title:answer.title,source:current.source,
        grams:value,vessel:current.vessel.id,fill:current.fill});
      profile.weights=updated.weights;
      if (current===plan && value===portion.valueAsNumber) {
        recorded=true;
        feedback.textContent=tr("weighed");
      }
    } catch { feedback.textContent=tr("failed"); }
    finally { pending=false; paint(); }
  });
  const reset=button("reset",()=>{manual=false;choose()});
  const controls=h("div",{class:"actions"},weigh,reset);
  const title=h("summary",{});
  const review = h("div",{class:"portion-profile"},
    h("details",{},title,h("div",{class:"recipe-controls"},field(tr("type"),vessel),field(tr("fill"),fill)),note,
      profile.unavailable ? notice(tr("unavailable")) : h("p",{class:"small muted"},tr("howTo"))),controls,feedback);
  function paint() {
    const edited=manual || batch.valueAsNumber!==plan.batch;
    title.textContent=label(plan.vessel)+" · "+tr(plan.fill)+" · "+tr("confidence")+" · "+tr(edited?"edited":plan.confidence);
    note.replaceChildren(
      h("p",{},tr("raw",{grams:answer.portionGrams,batch:answer.cookedRecipeGrams})),
      h("p",{},edited ? tr("manual") : plan.learned ? tr("median",{n:plan.samples}) :
        tr(plan.vessel.kind==="plate" ? "area" : "volume")),
      ...plan.issues.filter(issue=>issue!=="missingAmounts").map(issue=>h("p",{class:"portion-warning"},tr(issue))),
      ...(base && plan.issues.some(x=>x==="ingredientConflict"||x==="yieldConflict") ? [h("p",{},tr("base"))] : []));
    controls.hidden=!manual;
    weigh.hidden=profile.unavailable || recorded || wholeServing;
    weigh.disabled=pending || !portion.validity.valid || !batch.validity.valid || portion.valueAsNumber>batch.valueAsNumber;
  }
  function choose() {
    plan=estimatePortion(answer,base,profile,vessel.value,fill.value);
    recorded=false;
    feedback.textContent="";
    if (!manual) portion.value=plan.grams;
    onChange();
    paint();
  }
  for(const control of [vessel,fill]) control.addEventListener("change",choose);
  portion.addEventListener("input",e=>{manual=true;wholeServing=e.detail==="recipeServing";recorded=false;feedback.textContent="";paint()});
  batch.addEventListener("input",paint);
  paint();
  return review;
}
