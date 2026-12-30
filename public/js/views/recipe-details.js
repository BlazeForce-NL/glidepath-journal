import {mealPhoto} from "./meal-photo.js";
import {h, field, get, n, numCalc, t} from "../lib.js";
const R=(key, params)=>t("library.recipe."+key,params);

export function portionForGrams(recipe, grams) {
  if (!recipe?.yieldGrams || !Number.isFinite(grams) || grams <= 0 || grams > recipe.yieldGrams) return null;
  const factor = grams * recipe.servings / recipe.yieldGrams;
  return factor >= 0.1 && factor <= 10 ? Math.round(factor * 1e6) / 1e6 : null;
}

// Preserve the entered recipe amounts per serving. The measured weight after
// cooking is deliberately independent of the total of raw ingredient weights.
export function recipeFields(details, photo, portions=1, onChange=()=>{}, singlePhotoPortion=false) {
  const count = h("input",{type:"number",min:1,max:100,step:1,required:true,value:details?.servings ?? portions});
  const weight = h("input",{inputmode:"decimal",value:details?.yieldGrams ?? "",placeholder:"g"});
  const volume = h("input",{inputmode:"decimal",value:details?.yieldMl ?? "",placeholder:"ml"});
  const source = h("input",{type:"url",maxlength:1024,value:details?.source ?? "",placeholder:"https://…"});
  const notes = h("textarea",{rows:details?.preparation ? 6 : 3,maxlength:4000,value:details?.preparation ?? ""});
  const keep = h("input",{type:"checkbox",autocomplete:"off"});
  const status = h("p",{class:"small muted","aria-live":"polite"});
  const box = h("details",{class:"recipe-fields",open:Boolean(details?.source || details?.yieldGrams || portions>1)},
    h("summary",{},R("details")+(details?.preparation ? " · "+t("library.ai.methodReady") : "")),
    singlePhotoPortion ? h("p",{class:"small"},R("photoPortionOnly")) : [
      h("p",{class:"small"},R("yieldHelp")),
      h("div",{class:"recipe-controls"},field(R("panCount"),count),field(R("panWeight"),weight),field(R("panVolume"),volume)),
    ],
    status, field(R("source"),source),field(R("method"),notes));
  const store = h("label",{class:"assistant-confirm"},keep,R("storePhoto"));
  const remove = h("input",{type:"checkbox",autocomplete:"off"});
  const removeField = h("label",{class:"assistant-confirm"},remove,R("removePhoto"));
  if(!photo) {
    photo = mealPhoto(box,()=>{
      keep.checked = remove.checked = false;
      store.hidden = !photo.ready();
      removeField.hidden = photo.ready();
    }, true);
    box.append(photo.box);
  }
  store.hidden = !photo.ready();
  box.append(store);
  if(details?.hasPhoto) box.append(removeField);
  function update(){
    const grams=numCalc(weight), servings=count.valueAsNumber;
    const valid=!weight.value.trim() || (grams>=1 && grams<=200000);
    const ml=numCalc(volume);
    volume.setCustomValidity(!volume.value.trim() || (ml>=1 && ml<=200000)?"":R("invalidVolume"));
    weight.setCustomValidity(valid?"":R("invalidPan"));
    status.textContent=!valid?R("invalidPan"):grams && servings>0?R("perPortion",{grams:n(grams/servings,1)}):"";
  }
  box.addEventListener("input",()=>{update();onChange()});
  box.addEventListener("invalid",()=>{box.open=true},true);
  update();
  function value(){
    const result={servings:count.valueAsNumber,yieldGrams:numCalc(weight),yieldMl:numCalc(volume),source:source.value.trim(),preparation:notes.value.trim()};
    if(photo.loading()) throw Error(R("waitPhoto"));
    if(keep.checked && photo.ready()) {
      result.photo=photo.jpeg();
      if(!result.photo || result.photo.length>1048576)throw Error(t("library.ai.tooBig"));
    } else if(remove.checked && details?.hasPhoto)result.photo=null;
    return result;
  }
  return {box,value};
}

export function sourceLink(source) {
  return source ? h("a",{href:source,target:"_blank",rel:"noreferrer noopener",class:"source-link"},
    R("sourceLink")+" · "+new URL(source).hostname+" ↗") : null;
}

// The list contains only hasPhoto. Keep a small, view-local cache of photo requests
// to reuse a thumbnail's download when opening the corresponding full recipe.
export function recipePhotos() {
  const requests = new Map();
  async function draw(meal, holder, thumbnail) {
    if (!requests.has(meal.id)) {
      if (requests.size >= 12) requests.delete(requests.keys().next().value);
      requests.set(meal.id, get("/api/v1/meal-photo/" + meal.id));
    }
    try {
      const answer = await requests.get(meal.id);
      if (!holder.isConnected) return;
      const bytes = Uint8Array.from(atob(answer.photo), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      try {
        const scale = thumbnail ? Math.min(1, 540 / Math.max(bitmap.width, bitmap.height)) : 1;
        const photo = h("canvas", thumbnail ? { "aria-hidden": "true" } : { role: "img", "aria-label": meal.name });
        photo.width = Math.max(1, Math.round(bitmap.width * scale));
        photo.height = Math.max(1, Math.round(bitmap.height * scale));
        photo.getContext("2d").drawImage(bitmap, 0, 0, photo.width, photo.height);
        holder.replaceChildren(photo);
      } finally { bitmap.close(); }
    } catch {
      requests.delete(meal.id);
      if (!thumbnail) holder.replaceChildren(h("button", { type: "button", class: "btn secondary small",
        onclick: () => draw(meal, holder, false) }, R("photoError")));
      else holder.replaceChildren(h("span", { class: "small" }, t("library.browse.photoMissing")));
    }
  }
  return draw;
}

export function recipeInfo(meal) {
  const r = meal.recipe;
  if (!r) return null;
  return h("div", { class: "recipe-info" },
    r.estimated ? h("p", { class: "small recipe-estimated" }, r.estimatedPortionGrams ?
      R("estimatedPortion", { grams: n(r.estimatedPortionGrams,0) }) : R("estimated")) : null,
    r.servings > 1 || r.yieldGrams ? h("p", { class: "small" }, R("panShare", { count: r.servings }),
      r.yieldGrams ? " · " + R("perPortion", { grams: n(r.yieldGrams/r.servings,1) }) : "") : null,
    sourceLink(r.source),
    r.preparation ? h("details", { open: true }, h("summary", {}, R("method")), h("p", {}, r.preparation)) : null);
}

export function gramPortion(meal, portion, selected) {
  const grams=h("input",{inputmode:"decimal",placeholder:"g",autocomplete:"off"});
  const hint=h("span",{class:"small muted","aria-live":"polite"});
  const box=h("div",{class:"wide weighed-meal"},field(R("weighed"),grams),hint);
  function reset(){
    grams.value="";grams.setCustomValidity("");
    const r=selected()?.recipe;
    box.hidden=!r?.yieldGrams;
    hint.textContent=box.hidden?"":R("perPortion",{grams:n(r.yieldGrams/r.servings,1)});
  }
  meal.addEventListener("change",()=>{if(grams.value)portion.value="";reset()});
  portion.addEventListener("input",reset);
  grams.addEventListener("input",()=>{
    if(!grams.value.trim()){portion.value="";reset()}
    else{
      const factor=portionForGrams(selected()?.recipe,numCalc(grams));
      grams.setCustomValidity(factor===null?R("invalidBowl"):"");
      portion.value=factor===null?"":String(factor).replace(".",",");
      hint.textContent=factor===null?R("invalidBowl"):R("fraction",{factor:n(factor,3)});
    }
    portion.dispatchEvent(new Event("change",{bubbles:true}));
  });
  reset();
  return box;
}
