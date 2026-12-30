import { h, field, get, select, t } from "../lib.js";
import { estimatePortion } from "../photo-portions.js";
import { fold } from "../combobox.js";
import { foodFamily } from "../food-plate.js";
import { adultPortions } from "../meal-review.js";
import { matchIngredient } from "../recipe-ingredient.js";

export const A = (key, params) => t("library.ai." + key, params);
const providers = { openai: "OpenAI", anthropic: "Anthropic (Claude)" };
const errors = new Set(["ai_consent", "ai_portion", "ai_input", "ai_source", "ai_credit", "ai_disabled", "ai_key", "ai_limit", "ai_empty", "ai_timeout", "ai_failed"]);

const family = (code) => {
  for (const group of [[117,5168,660,5428],[1,982,1457,3333],[558,26],[63,64,1393],[128,1230],[310,879],
    [841,2819,2953],[4,659],[811,2157],[5,658],[712,1014],[37,562],[3318,3319,919,2296,1615],[921,920],[83,84,1314]])
    if (group.includes(code)) return group[0];
  return foodFamily(code);
};

export function aiDraft(proposal, typed, foods, dish = "") {
  const rows = [], optional = [];
  const remaining = typed.filter(r => !r.bare || r.food);
  const fixed = remaining.filter(r => !r.bare);
  const locked = new Set(fixed.filter(r => r.food).map(r => family(r.food.code)));
  const seen = new Set();
  const normalized = fold(dish).replace(/[^a-z]/g, "");
  const brown = /bruinebonen/.test(normalized);
  const mixed = /soep|stoof|curry|salade|stamppot|lasagne|saus|schotel/.test(normalized);
  const full = fixed.filter(r => r.grams > 0).length >= 2;
  for (const ingredient of proposal.ingredients) {
    const { product, source } = ingredient;
    const beans = brown && !/soep/i.test(product) && /bruin.*bonen|bonen.*bruin/i.test(product);
    const match = matchIngredient(ingredient, foods, proposal.recipeServings);
    if (beans && !/gekookt|droog|gedroogd|blik|glas/i.test(product)) match.food=undefined;
    const {food} = match;
    const k = beans ? 117 : food && family(food.code);
    const index = remaining.findIndex(r => !r.bare && ((r.food && family(r.food.code) === k) ||
      fold(r.source).endsWith(" " + fold(product))));
    if (index >= 0) {
      rows.push({ ...remaining.splice(index, 1)[0], origin: "typed" });
      continue;
    }
    const row = { ...match, source: product, main: beans,
      origin: source === "photo" ? "aiPhoto" : source === "possible" ? "aiPossible" : "aiText" };
    const explicit = normalized.includes(fold(product).replace(/[^a-z]/g, ""));
    // A prepared dish is never added on top of its components. A weighed
    // recipe is complete until the user explicitly accepts another product.
    const wholeDish = proposal.ingredients.length > 1 && /(?:soep|bolognese|lasagne|stamppot)\b/i.test(product) &&
      !/groente|kruiden|poeder/i.test(product);
    if (wholeDish || (k && (seen.has(k) || locked.has(k))) || full || (!beans && (source === "possible" ||
        (mixed && !proposal.source && !explicit && /spek|bouillon|tomaat|vlees|worst|olie|room|boter|kaas|saus/i.test(product)))))
      optional.push(row);
    else rows.push(row);
    if (k) seen.add(k);
  }
  for (const r of remaining) {
    if (r.bare && r.food && (seen.has(family(r.food.code)) || locked.has(family(r.food.code)))) continue;
    rows.push({ ...r, origin: "typed" });
  }
  if (brown && !rows.some(r => r.main || (r.food && family(r.food.code) === 117)))
    rows.unshift({ source: "Bruine bonen", main: true, origin: "aiText" });
  rows.sort((a,b) => Number(Boolean(b.main)) - Number(Boolean(a.main)));
  return { rows:adultPortions(rows), optional };
}

// Treat the photo as one prepared serving. Ingredient weights in the catalogue
// and recipe include raw or dry foods and cannot be summed as a cooked yield.
export function photoRecipeDraft(answer, base, foods, dish, grams = answer.portionGrams,
    batchGrams = base?.details?.estimatedYieldGrams ?? answer.cookedRecipeGrams) {
  const count = base?.details?.servings ?? answer.recipeServings;
  if (!Number.isInteger(batchGrams) || batchGrams < count || batchGrams > 200000 || grams > batchGrams) return null;
  const scale = grams * count / batchGrams;
  if (!Number.isFinite(scale) || scale <= 0 || scale > 10 || grams < 1 || grams > 5000) return null;
  const draft = base ? {rows:base.parts.map(p=>({...p,source:p.sourceName ?? p.food.title,origin:"base"})),optional:[]} :
    aiDraft(answer, [], foods, dish);
  const resize = item => ({
    ...item, grams: item.grams == null ? undefined : Math.max(0.1, Math.round(item.grams * scale * 100) / 100),
  });
  return { rows:draft.rows.map(resize), optional:draft.optional.map(resize), scale, count, batchGrams };
}

// Both the UI and isolated production checks use this exact calculation.
export function preparePhotoRecipe(answer,base,foods,query,profile) {
  const plan=estimatePortion(answer,base,profile);
  const draft=photoRecipeDraft(answer,base,foods,query,plan.grams,plan.batch);
  return draft && {...draft,estimated:{answer,base,query,profile,plan,batchGrams:plan.batch}};
}

export function aiControls(photo, submit, preferences) {
  const content = h("div", {});
  const box = h("details", { class: "meal-ai" }, h("summary", {}, A("summary")), content);
  const state = h("p", { class: "small", role: "status" });
  const image = h("input", { type: "checkbox", autocomplete: "off" });
  const consent = h("input", { type: "checkbox", autocomplete: "off" });
  const label = h("span", {});
  const search = h("input", {type:"search", autocomplete:"off", maxlength:90, placeholder:A("webExample")});
  const searchButton = h("button", {type:"button",class:"btn secondary",disabled:true,
    onclick:()=> {
      if (!pending && box.open && provider.value==="openai" && search.value.trim())
        submit({id:"openai",name:"OpenAI",web:true,term:search.value.trim(),includePhoto:false});
    }}, A("webGo"));
  const webBox = h("details", {class:"web-recipe"},h("summary",{},A("webTitle")),
    h("p",{class:"small"},A("webHint")),field(A("webTerm"),search),searchButton);
  search.addEventListener("input",()=>{consent.checked=false;refresh()});
  const photoOption = h("div", {}, h("label", { class: "assistant-confirm" }, image, A("photo")),
    h("p", { class: "small muted" }, A("photoHint")));
  const send = h("button", { type: "button", class: "btn secondary", disabled: true });
  let provider, pending = false, loading = false;
  function refresh() {
    photoOption.hidden = !photo.ready();
    if (!provider) return;
    webBox.hidden = provider.value !== "openai";
    searchButton.disabled = pending || !search.value.trim() || webBox.hidden;
    search.disabled = pending;
    const name = providers[provider.value];
    label.textContent = A("confirm", { provider: name });
    send.textContent = A("send", { provider: name });
    send.disabled = !consent.checked || pending;
    provider.disabled = image.disabled = consent.disabled = pending;
  }
  function reset() {
    image.checked = consent.checked = false;
    state.textContent = "";
    refresh();
  }
  function busy(value) {
    pending = value;
    if (!value) state.textContent = "";
    refresh();
  }
  image.addEventListener("change", () => { consent.checked = false; refresh(); });
  consent.addEventListener("change", refresh);
  send.addEventListener("click", () => {
    if (pending || !consent.checked || !provider || !box.open) return;
    const id = provider.value;
    const includePhoto = image.checked && photo.ready();
    consent.checked = false;
    refresh();
    submit({ id, includePhoto, name: providers[id] });
  });
  box.addEventListener("toggle", async () => {
    if (!box.open) { reset(); return; }
    if (loading || provider) return;
    loading = true;
    content.replaceChildren(A("loading"));
    try {
      const result = await get("/api/v1/meal-ai");
      const available = result.providers.filter(p => Object.hasOwn(providers, p.id));
      if (!available.length) {
        content.replaceChildren(h("p", {}, A("off")), h("p", { class: "small muted" }, A("setup")),
          h("code", {}, "GLIDEPATH_OPENAI_API_KEY"), h("code", {}, "GLIDEPATH_ANTHROPIC_API_KEY"));
        return;
      }
      const preferred = (await preferences).provider;
      provider = select(available.map(p => [p.id, providers[p.id] + " · " + p.model]),
        available.find(p=>p.id === preferred)?.id ?? available[0].id);
      provider.addEventListener("change", reset);
      content.replaceChildren(field(A("provider"), provider), webBox,
        h("p", { class: "small" }, A("privacy")), photoOption,
        h("label", { class: "assistant-confirm" }, consent, label),
        h("p", { class: "small muted" }, A("limits")), send, state);
      reset();
    } catch { content.replaceChildren(A("unable")); }
    finally { loading = false; }
  });
  async function analyze(choice, values, signal) {
    const { id, name, includePhoto } = choice;
    if (!choice.web && !includePhoto && !values.dish && !values.description) throw new Error(A("input"));
    const body = choice.photoRecipe ?
      {provider:id, photoRecipe:choice.photoRecipe, ...(choice.photoRecipe==="once"?{confirmed:true}:{}),
        dish:values.dish, description:"", servings:1, includePhoto:true} :
      choice.web ? {provider:id, confirmed:true, dish:choice.term, description:"", servings:1, includePhoto:false, web:true} :
      { provider: id, confirmed: true, ...values, includePhoto };
    if (includePhoto) {
      body.image = photo.jpeg();
      if (!choice.photoRecipe) body.diameter = photo.diameter.valueAsNumber;
      if (!body.image || body.image.length > 1048576) throw new Error(A("tooBig"));
    }
    state.textContent = A("status", { provider: name });
    let r, json;
    try {
      r = await fetch("/api/v1/meal-ai", {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
        headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1" },
        body: JSON.stringify(body),
      });
      json = await r.json();
    } catch { throw new Error(A("ai_failed")); }
    if (!r.ok || !Array.isArray(json.ingredients)) throw new Error(A(errors.has(json.error) ? json.error : "ai_failed"));
    return json;
  }
  return { box, reset, busy, analyze };
}
