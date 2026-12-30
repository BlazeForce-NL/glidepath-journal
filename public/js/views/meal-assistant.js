import { h, get, send, field, select, n, numCalc, notice, t } from "../lib.js";
import { fold, setCatalogue } from "../combobox.js";
import { parseMeal, mergePlate } from "../food-text.js";
import { loadCatalogue } from "../food-catalogue.js";
import { portionPicker, portieCredit } from "./portions.js";
import { mealPhoto } from "./meal-photo.js";
import { invalidateRef, ref } from "../ref.js";
import { recipeSearch, onlineSearch, R } from "./recipe-search.js";
import { perServing, recipeBook, recipeAlternatives, recipeDraft } from "../recipe-match.js";
import { recipeFields, sourceLink } from "./recipe-details.js";
import { getLang } from "../i18n.js";
import { resolveIngredientBasis } from "../photo-portions.js";
import { missingField, differentState } from "../meal-review.js";
import { loadProfile, portionPanel } from "./portion-profile.js";
import { A, aiControls, aiDraft, photoRecipeDraft, preparePhotoRecipe } from "./meal-ai.js";

const U = (key, params) => t("library.mealUi." + key, params);
const button = (label, onclick, style = "secondary") => h("button", { type: "button", class: "btn " + style, onclick }, label);
const example = "2 sneetjes volkorenbrood met 30 g pindakaas en een banaan";
let data;
const load = loadCatalogue;

export function openAssistant(onSave, fromLog = false) {
  const dialog = h("dialog", { class: "meal-assistant", "aria-labelledby": "assistant-title" });
  const dish = h("input", { maxlength: 240, placeholder: R("example"), autocomplete: "off", autofocus: true });
  const servings = h("input", { type: "number", min: 1, max: 100, step: 1, value: 1, inputmode: "numeric" });
  const description = h("textarea", { maxlength: 1500, rows: 3, placeholder: R("recipeExample") });
  const intro = h("div", {});
  const output = h("div", {class:"assistant-output"});
  const problem = h("div", { role: "alert" });
  const cancel = button(U("close"), () => dialog.close(), "ghost small");
  const start = button(U("propose"), () => analyze(false, Boolean(dish.value.trim())), "");
  const search = button(R("search"), () => analyze(false, true));
  const manual = button(U("manual"), () => analyze(true));
  const stop = button(U("stop"), () => { changed(); photo.stop(); });
  stop.hidden = true;
  let generation = 0;
  let saving = false;
  let external;
  let prefs = {};
  const preferences = get("/api/v1/settings").then(s => s.mealAssistant ?? {}).catch(()=>({}));
  const profile = loadProfile();
  let quickMode = false;
  const automatic = button(A("photoGo"), () => analyze(false, false,
    {id:"openai",name:"OpenAI",photoRecipe:quickMode ? true : "once",includePhoto:true}), "");
  const fresh = button(A("fresh"),()=>analyze(false,false,
    {id:"openai",name:"OpenAI",photoRecipe:"once",includePhoto:true}),"secondary small");
  fresh.hidden=true;
  const quickHint = h("p",{class:"small muted",role:"status"});
  const quickBox = h("div",{class:"photo-recipe-start",hidden:true},automatic,quickHint);
  const localTip = h("a",{class:"small",href:"#/instellingen"},A("prefsLink"));
  function updateQuick(pending) {
    automatic.disabled = pending || !dish.value.trim() || !photo.ready() || Boolean(description.value.trim());
    fresh.disabled = automatic.disabled;
    fresh.hidden = !quickMode;
    automatic.textContent = pending ? A("working") : A(quickMode ? "photoGo" : "onceGo");
    quickHint.textContent = description.value.trim() ? A("manualText") : A(quickMode ? "photoHintShort" : "onceHint");
  }
  function busy(value) {
    ai.busy(value);
    updateQuick(value);
    start.disabled = search.disabled = manual.disabled = value;
    stop.hidden = !value;
    start.textContent = value ? U("analyzing") : U("propose");
  }
  function changed() {
    generation++;
    external?.abort();
    ai.reset();
    busy(false);
    problem.replaceChildren();
  }
  const photo = mealPhoto(dialog, changed);
  profile.then(p=>{
    const plate=p.vessels.find(v=>v.preferred && v.kind==="plate");
    if (plate && !photo.ready() && !photo.loading()) photo.diameter.value=plate.diameter;
  });
  const ai = aiControls(photo, choice => analyze(false, false, choice), preferences);
  description.addEventListener("input", () => { changed(); photo.stop(); });
  dish.addEventListener("input", () => {
    changed();
    photo.stop();
    start.hidden = Boolean(dish.value.trim());
    search.classList.toggle("secondary", !start.hidden);
  });
  servings.addEventListener("input", () => { changed(); photo.stop(); });
  dish.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); (!quickMode || automatic.disabled ? search : automatic).click(); }
  });
  const fillExample = button(U("fillExample"), () => {
    description.value = example;
    description.dispatchEvent(new Event("input"));
    description.focus();
  }, "ghost small");
  const more = h("details",{open:true},
    h("summary",{},A("moreOptions")),fresh,h("p",{class:"small muted"},R("help")),
    field(U("whatAte"), description), h("p", { class: "small muted" }, R("direct")),
    U("dutchOnly") ? h("p", { class: "small muted" }, U("dutchOnly")) : null,
    h("div", { class: "recipe-amount" }, field(R("servings"), servings), fillExample),
    h("div", { class: "actions" }, start, search, manual), ai.box, onlineSearch());
  const dishField = field(R("dish"), dish);
  intro.append(dishField, photo.box, quickBox, stop, more, localTip);
  preferences.then(value=>{
    prefs = value;
    quickMode = prefs.photoRecipe === true && prefs.provider === "openai";
    quickBox.hidden = !quickMode;
    if (!quickMode && prefs.provider === "openai") {
      get("/api/v1/meal-ai").then(result=>{
        if(result.providers.some(p=>p.id==="openai")) {
          quickBox.hidden=false;
          automatic.classList.add("secondary");
        }
      }).catch(()=>{});
    }
    if (quickMode && !description.value && !ai.box.open) {
      const simplify = () => {
        dishField.firstChild.textContent = more.open ? R("dish") : A("dishName");
        photo.box.classList.toggle("simple-photo",!more.open);
      };
      more.addEventListener("toggle",simplify);
      more.open=false;
      simplify();
      search.classList.add("secondary");
      if (dialog.open && dialog.contains(document.activeElement)) dish.focus({preventScroll:true});
    }
    updateQuick(!stop.hidden);
  });
  dialog.append(h("div", { class: "assistant-head" },
    h("div", {}, h("div", { class: "kicker" }, U("kicker")), h("h2", { id: "assistant-title" }, R("title"))), cancel),
    intro, problem, output,
    h("a", { class: "small muted", href: "/vision-notices.txt", target: "_blank", rel: "noreferrer" }, U("vision")));
  dialog.addEventListener("cancel", (e) => { if (saving) e.preventDefault(); });
  const resizeDialog = () => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    dialog.style.setProperty("--assistant-visible",Math.floor(viewport.height * 0.96)+"px");
    dialog.style.setProperty("--assistant-offset",Math.max(0,innerHeight-viewport.height-viewport.offsetTop)+"px");
  };
  resizeDialog();
  window.visualViewport?.addEventListener("resize",resizeDialog);
  dialog.addEventListener("close",()=>window.visualViewport?.removeEventListener("resize",resizeDialog),{once:true});
  const leave = () => { if (!saving) dialog.close(); };
  window.addEventListener("hashchange", leave);
  dialog.addEventListener("close", () => { window.removeEventListener("hashchange", leave); dialog.remove(); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();

  async function analyze(blank, searchMode = false, choice = null) {
    const text = description.value.trim();
    const portions = choice?.photoRecipe ? 1 : servings.valueAsNumber;
    if (choice?.photoRecipe && (!photo.ready() || !dish.value.trim() || text)) {
      problem.replaceChildren(notice(A(text ? "manualText" : "needBoth"), "error"));
      return;
    }
    if (!blank && !(Number.isInteger(portions) && portions >= 1 && portions <= 100)) {
      problem.replaceChildren(notice(R("invalid"), "error"));
      servings.focus();
      return;
    }
    if (!blank && photo.loading()) {
      problem.replaceChildren(notice(U("waitPhoto")));
      return;
    }
    if (!blank && !searchMode && !choice && !text && !photo.ready()) {
      problem.replaceChildren(notice(U("needInput"), "error"));
      return;
    }
    const diameter = photo.diameter.valueAsNumber;
    if (!blank && !choice?.photoRecipe && (!choice || choice.includePhoto) && photo.ready() && !(diameter >= 15 && diameter <= 40)) {
      problem.replaceChildren(notice(t("library.plate.invalid"), "error"));
      photo.diameter.focus();
      return;
    }
    const mine = ++generation;
    if (!choice) ai.reset();
    busy(true);
    problem.replaceChildren();
    try {
      prefs = await preferences;
      data ??= await load();
      if (!dialog.open || generation !== mine) return;
      const entered = blank ? [] : parseMeal(text, data.foods);
      if ((searchMode || choice) && !choice?.web && !choice?.photoRecipe) {
        const amounts = parseMeal(dish.value, data.foods).filter(r => r.explicit &&
          !entered.some(e => e.food && e.food.code === r.food?.code));
        entered.push(...amounts);
      }
      const proposal = perServing(entered, blank ? 1 : portions);
      if (choice) {
        external = new AbortController();
        let answer;
        try {
          answer = await ai.analyze(choice, {
            dish: dish.value.trim(), description: text, servings: portions,
          }, external.signal);
        } catch (e) {
          if (generation !== mine || !dialog.open) return;
          if (!proposal.some(r => !r.bare) || proposal.length > 40) throw e;
          ai.reset();
          showProposal(proposal, null, e.message + " " + A("fallback"));
          return;
        }
        if (generation !== mine || !dialog.open) return;
        const query = choice.web ? choice.term : dish.value.trim();
        const { meals } = await ref(true);
        if (generation !== mine || !dialog.open) return;
        const { saved, base } = recipeAlternatives(recipeBook(data, meals, getLang()), query || answer.title, answer.source);
        if (choice.photoRecipe) {
          const personal = await profile;
          if (generation !== mine || !dialog.open) return;
          const recipe = preparePhotoRecipe(answer,base,data.foods,query,personal);
          if (!recipe) throw new Error(A("ai_portion"));
          const label = base?.name ?? answer.title;
          let name = label;
          for (let i=1; meals.some(m=>fold(m.name)===fold(name)); i++)
            name = label.slice(0,95) + " (" + (i+1) + ")";
          const method = base?.details?.preparation || answer.preparation || "";
          ai.reset();
          showProposal(recipe.rows,null,"",{
            name,ai:choice.name,withImage:true,optional:recipe.optional,
            estimated:recipe.estimated, skipped:base ? 0 : answer.skipped,
            details:{source:answer.source,preparation:method,servings:1},
          });
          return;
        }
        const useBase=choice.web && base && !proposal.length;
        const draft = useBase ? {rows:recipeDraft(base,[],[],diameter).rows,optional:[]} :
          aiDraft(answer, proposal, data.foods, query || answer.title);
        let compare = null;
        if (choice.web && photo.ready()) {
          try {
            const local = await photo.analyze();
            compare = local.items.map(i => data.byCode.get(i.code)?.title).filter(Boolean);
          } catch { compare = []; }
          if (generation !== mine || !dialog.open) return;
        }
        if (draft.rows.length > 40) throw new Error(R("max"));
        ai.reset();
        const review = () => showProposal(draft.rows, null, "", {
          name: answer.title, ai: choice.name, optional: draft.optional, withImage: choice.includePhoto || Boolean(compare),
          skipped:useBase ? 0 : answer.skipped, compare, details:answer.source || answer.preparation ? {source:answer.source,
            servings:base?.details?.servings ?? answer.recipeServings ?? portions,
            preparation:base?.details?.preparation || answer.preparation || ""} : null,
          saved, base:useBase ? null : base, useRecipe: selected => {
            const chosen = recipeDraft(selected, proposal, [], diameter);
            if (chosen.rows.length > 40) {
              problem.replaceChildren(notice(R("max"), "error"));
              dialog.scrollTop = 0;
              return;
            }
            problem.replaceChildren();
            showProposal(chosen.rows, null, "", { ...selected, fromAI: true }, chosen.notes, review);
          },
        });
        review();
        return;
      }
      let result = null;
      let error = "";
      if (!blank && photo.ready()) {
        try {
          result = await photo.analyze();
        } catch {
          error = U("photoUnavailable");
        }
        if (generation !== mine || !dialog.open) return;
      }
      if (searchMode) {
        const { meals } = await ref(true);
        if (generation !== mine || !dialog.open) return;
        const showSearch = () => {
          intro.hidden = true;
          output.replaceChildren(view.screen);
          dialog.scrollTop = 0;
          view.heading.focus({ preventScroll: true });
        };
        const view = recipeSearch({
          data, meals, text: [dish.value, text].join(" "), typed: proposal, result, diameter, error, edit,
          preview: result ? photo.preview() : null,
          plain: () => {
            const rows = proposal.map(row => ({ ...row }));
            if (result && rows.filter(r=>!r.bare).length<2) mergePlate(rows, result.items, data.byCode, diameter);
            else if(result) result.choices = [...new Map([...result.items,...result.choices].map(i=>[i.code,i])).values()];
            if (rows.length > 40) { edit(); problem.replaceChildren(notice(R("max"), "error")); return; }
            showProposal(rows.length ? rows : [{}], result, error);
          },
          choose: (recipe, draft) => {
            const options = result ? { ...result, choices: [...draft.extras, ...result.choices]
              .filter(i => i.code !== recipe.dish) } : null;
            showProposal(draft.rows, options, error, { ...recipe, details: draft.scale===1 ? recipe.details :
              { ...recipe.details, servings:1, yieldGrams:null } }, draft.notes, showSearch);
          },
        });
        showSearch();
        return;
      }
      if (result && proposal.filter(r=>!r.bare).length<2) mergePlate(proposal, result.items, data.byCode, diameter);
      else if(result) result.choices = [...new Map([...result.items,...result.choices].map(i=>[i.code,i])).values()];
      if (proposal.length > 40) throw new Error(U("max40"));
      if (!proposal.length) proposal.push({ source: "", warning: U("pickAndCheck") });
      showProposal(proposal, result, error);
    } catch (e) {
      if (mine === generation) problem.replaceChildren(notice(e.message, "error"));
    } finally { if (mine === generation) { external = null; busy(false); } }
  }

  function edit() {
    intro.hidden = false;
    output.replaceChildren();
    problem.replaceChildren();
    (more.open ? description : dish).focus();
  }

  function showProposal(proposal, result, error, recipe, notes = [], showSearch) {
    intro.hidden = true;
    dialog.scrollTop = 0;
    const back = button(R("adjust"), edit, "secondary small");
    const name = h("input", { required: true, maxlength: 120, placeholder: U("namePlaceholder") });
    const ingredients = h("div", { class: "proposal-items" });
    const summary = h("div", { class: "recipe-summary", "aria-live": "polite" });
    const assumptions=h("div",{class:"review-assumptions small"});
    const quickSave = prefs.quickSave === true;
    const confirm = h("input", { type: "checkbox", required: !quickSave });
    const estimate = recipe?.estimated;
    const portion = estimate ? h("input",{type:"number",inputmode:"numeric",min:1,max:5000,step:1,required:true,
      value:estimate.plan.grams}) : null;
    const batch = estimate ? h("input",{type:"number",inputmode:"numeric",min:1,max:200000,step:1,required:true,
      value:estimate.batchGrams}) : null;
    const portionHint = h("p",{class:"small muted",role:"status"});
    let portionValid=true;
    let profilePanel;
    let needsBasis=Boolean(estimate?.plan.needsReview);
    const basisBox=h("div",{class:"portion-check",hidden:!needsBasis});
    const details = recipeFields(recipe?.details ? { ...recipe.details, hasPhoto:false } : null,
      photo, proposal.some(r=>r.dividedBy) ? servings.valueAsNumber : 1, () => { confirm.checked=false; enable(); }, Boolean(estimate));
    if (estimate) details.box.open=false;
    const productDetails = h("details",{class:"review-ingredients"},h("summary",{},A("editProducts")),ingredients);
    const problems = h("div",{class:"review-issues"});
    const footerMessage = h("div",{class:"small review-status",role:"status"});
    const jump = button("",()=>next?.go(),"secondary small review-jump");
    let next;
    const moveTo = input => {
      for(let node=input;node;node=node.parentElement) if(node.tagName==="DETAILS") node.open=true;
      requestAnimationFrame(()=>{
        input.scrollIntoView({block:"center",inline:"nearest"});
        input.focus({preventScroll:true});
      });
    };
    const progress = h("div",{class:"recipe-progress",role:"status"});
    const save = h("button", { class: "btn", type: "submit", disabled: true }, recipe ?
      R(fromLog ? "applyLog" : "apply") : fromLog ? U("saveAndPick") : U("saveMeal"));
    const info = h("div", { role: "alert" });
    const choices = h("div", { class: "actions" });
    const list = [];
    let customName = Boolean(recipe || dish.value.trim());
    if(!recipe) name.value=dish.value.trim().slice(0,120);
    if (recipe) name.value = recipe.id ? R("copy", { name: recipe.name.slice(0, 105) }) : recipe.name;
    const add = button(U("addIngredient"), () => addRow({}, true));
    productDetails.append(add);
    function suggestName() {
      if (customName) return;
      const names = list.map((r) => r.food?.title).filter(Boolean).slice(0, 3);
      name.value = [names[0], names.slice(1).join(U("and"))].filter(Boolean).join(U("with"))
        .replace(/^./, (s) => s.toUpperCase()).slice(0, 120);
    }
    const validRow = row => !missingField(row);
    function enable() {
      const missing=list.filter(r=>!validRow(r));
      const first=missing[0];
      next = needsBasis ? {label:A("checkBasis"),go:()=>moveTo(basisBox.querySelector("button"))} :
        !portionValid ? {label:A("checkPortion"),go:()=>moveTo(!batch.validity.valid ? batch : portion)} :
        !list.length ? {label:A("addItem"),go:()=>moveTo(add)} :
        first ? {label:A("fixCount",{count:missing.length}),go:first.focusIssue} :
        !name.value.trim() ? {label:A("enterName"),go:()=>moveTo(name)} :
        !quickSave && !confirm.checked ? {label:A("confirmFirst"),go:()=>moveTo(confirm)} : null;
      save.disabled = saving || Boolean(next);
      jump.hidden = !next;
      jump.textContent = next?.label ?? "";
      footerMessage.hidden=Boolean(next);
      footerMessage.textContent = !next ? A("readyCount",{count:list.length}) : "";
    }
    function recalc() {
      info.replaceChildren();
      confirm.checked = false;
      add.disabled = list.length >= 40;
      enable();
      const complete = list.filter(validRow);
      const counted=complete.filter(r=>r.food.per100.carbs!=null).length;
      const partial = counted < list.length || !list.length;
      progress.classList.toggle("incomplete",partial);
      progress.textContent=list.length ? A(partial?"included":"allIncluded",{done:counted,total:list.length}) : A("addItem");
      problems.replaceChildren();
      for(const row of list) {
        const why = missingField(row);
        const unknown = !why && row.food.per100.carbs==null;
        row.block.classList.toggle("needs-input",Boolean(why));
        row.issue.textContent = why ? A(why) : unknown ? A("unknownCarbs") : "";
        row.issue.hidden=!row.issue.textContent;
        const title=row.title.textContent;
        if (why || unknown) {
          const label=title+" · "+row.issue.textContent;
          problems.append(why ? button(label,row.focusIssue,"ghost small") : h("p",{},label));
        }
      }
      const approximated=list.filter(r=>(r.draft.approximate && r.food===r.draft.food) ||
        (r.draft.estimatedGrams && !r.locked));
      const adult=approximated.filter(r=>r.draft.adultEstimate && !r.locked);
      assumptions.hidden=!approximated.length;
      assumptions.replaceChildren();
      if (approximated.length) {
        const first=approximated[0];
        assumptions.append(button(A("checkEstimates",{count:approximated.length}),()=>{
          productDetails.open=true; moveTo(first.block.querySelector("input[data-grams]"));
        },"ghost small"));
        if(adult.length) assumptions.append(h("p",{},A("adultItems",{items:adult.map(r=>r.title.textContent).join(", ")})));
        if(approximated.some(r=>r.draft.sourceName==="Fijne aardappeltjes" && !r.locked && r.food===r.draft.food)) assumptions.append(h("p",{},A("bagHint")));
      }
      const total = (key) => {
        let sum = 0;
        let known = 0;
        for (const r of complete) {
          const value = r.food.per100[key];
          if (value == null) continue;
          sum += key === "carbs" ? Math.round(value * r.grams) / 100 : value * r.grams / 100;
          known++;
        }
        if (!known) return "–";
        const amount = key === "carbs" ? Math.round(sum * 10) / 10 : sum;
        return (known < list.length ? "≥ " : "") + n(amount, key === "kcal" ? 0 : 1) + (key === "kcal" ? " kcal" : " g");
      };
      if (needsBasis) { summary.replaceChildren(); progress.textContent=A("chooseBasis"); return; }
      if (!portionValid) {
        summary.replaceChildren();
        progress.textContent=A("invalidWeights");
        progress.classList.add("incomplete");
        return;
      }
      summary.replaceChildren(...[[U("carbs"),"carbs"],[U("energy"),"kcal"],[U("protein"),"protein"],[U("fat"),"fat"],[U("fibre"),"fibre"]]
        .map(([label, key]) => h("div", {}, h("span", { class: "muted small" }, label), h("b", {}, total(key)))));
      if (!estimate && complete.length === list.length && list.length) summary.append(h("div", {},
        h("span", { class: "muted small" }, R("total")), h("b", {}, n(complete.reduce((s, r) => s + r.grams, 0), 1) + " g")));
      if (partial) summary.append(h("div",{class:"summary-help"},A("partialTotals")));
    }
    function addRow(item, focus = false) {
      if (list.length >= 40) { info.replaceChildren(notice(U("max40short"), "error")); return; }
      const row = { food: item.food, grams: item.grams, draft:item };
      if (item.main && item.food && ![117,5168,660,5428].includes(item.food.code)) row.food=undefined;
      list.push(row);
      const chosen = row.food ? [row.food.code, `${row.food.name} · ${row.food.ingredientId ? R("own") : row.food.code}`] : ["", U("pickProduct")];
      const product = select([chosen], chosen[0], { "aria-label": U("product") });
      setCatalogue(product, row.food?.ingredientId ? [{ key: fold(row.food.name),
        option: { value: String(chosen[0]), label: chosen[1] } }, ...data.choices] : data.choices);
      const weight = h("input", { inputmode: "decimal", value: String(item.grams ?? "").replace(".", ","), "aria-label": U("grams"), "data-grams": "" });
      row.resize = grams => {
        if (row.locked) return;
        weight.value=String(grams ?? "").replace(".",",");
        picker.reset();
        update();
      };
      const amount = h("b", {});
      const hint = h("div", { class: "muted small" }, item.main ? A("beans") : item.estimated ?
        t("library.plate.estimate", { diameter: photo.diameter.value }) : item.dividedBy ?
          R("divided", { portions: item.dividedBy }) : item.warning ?? "");
      const measure = h("div", {});
      const remove = button(U("remove"), () => {
        list.splice(list.indexOf(row), 1);
        block.remove();
        suggestName();
        recalc();
      }, "ghost small");
      const title = h("strong", {}, item.sourceName || (item.fromPhoto ? item.food.title : item.source || U("extraIngredient")));
      const origin = h("span", { class: "recipe-origin small" }, item.origin ? R(item.origin) : "");
      const issue = h("div",{class:"small row-issue",hidden:true});
      const provenance = h("div",{class:"small recipe-origin"});
      function refreshOrigin() {
        provenance.textContent=[
          item.approximate && row.food===item.food ? A("approximation",{product:item.food?.name ?? ""}) : "",
          item.estimatedGrams && !row.locked ? A(item.adultEstimate?"adultWeight":"estimatedWeight") : "",
          item.recipeMeasure ? A("measureInRecipe",{amount:item.recipeMeasure}) : "",
        ].filter(Boolean).join(" · ");
      }
      const block = h("div", { class: "proposal-row"+(item.main?" recipe-main":"") },
        h("div", { class: "assistant-head" }, h("div", { class: "plate-ingredient" },
          item.cell != null ? photo.preview(item.cell) : null, title, origin), remove),
        h("div", { class: "proposal-fields" }, field(U("product"), product), field(U("grams"), weight),
          h("div", { class: "item-kh" }, h("span", { class: "small muted" }, U("carbs")), amount)),
        issue,provenance,measure, hint);
      Object.assign(row,{block,title,issue,focusIssue:()=>{
        productDetails.open=true;
        const input = row.food ? weight : block.querySelector("input[role=combobox]") ?? product;
        moveTo(input);
      }});
      ingredients.append(block);
      let picker;
      function update() {
        row.grams = numCalc(weight);
        refreshOrigin();
        amount.textContent = validRow(row) && row.food.per100.carbs != null ?
          n(Math.round(row.food.per100.carbs * row.grams) / 100, 1) + " g" : "–";
        recalc();
      }
      function setProduct(initial) {
        if (!initial) {
          const previous=row.food;
          row.food = Number(product.value) === item.food?.code ? item.food : data.byCode.get(Number(product.value));
          if (row.food===previous) return;
          if (item.fromPhoto || item.origin || !item.source) title.textContent = row.food?.title ?? U("product");
          origin.textContent = "";
          // Linking a missing product must not discard the known quantity.
          // Switching between dry and cooked products needs a new weight.
          if (previous && !row.locked && !item.explicit && differentState(previous,row.food)) weight.value="";
          hint.textContent=weight.value ? A("keptWeight") : "";
        }
        picker = portionPicker({ ingredient: row.food, weight, recalc: () => {
          row.locked = true;
          if (item.origin) origin.textContent = R("typed");
          if (item.estimated) hint.textContent = "";
          update();
        }, meta: data.portie,
          suggested: initial ? item : undefined });
        measure.replaceChildren(picker.node);
        suggestName();
        update();
      }
      product.addEventListener("change", () => setProduct(false));
      weight.addEventListener("input", () => {
        row.locked = true;
        picker.reset(); hint.textContent = "";
        if (item.origin) origin.textContent = R("typed");
        update();
      });
      setProduct(true);
      if (focus) requestAnimationFrame(() => block.querySelector("input[role=combobox]")?.focus());
    }
    for (const item of proposal) addRow(item);
    if (estimate) {
      const {answer,base,query}=estimate;
      let normalized=answer;
      if (needsBasis) {
        const choose = whole => {
          normalized=resolveIngredientBasis(answer,whole);
          needsBasis=false;
          basisBox.hidden=true;
          scalePhoto();
        };
        basisBox.append(notice(A("chooseBasis")),
          h("p",{class:"small"},answer.ingredients.map(x=>x.product+" "+(x.grams ?? "–")+" g").join(" · ")),
          h("div",{class:"actions"},button(A("perBatch"),()=>choose(true)),button(A("perServing"),()=>choose(false))));
      }
      function scalePhoto() {
        const grams=portion.valueAsNumber;
        const scaled=Number.isInteger(grams) && photoRecipeDraft(normalized,base,data.foods,query,grams,batch.valueAsNumber);
        portionValid=Boolean(scaled);
        portion.setCustomValidity(portionValid ? "" : A("invalidWeights"));
        const origin=batch.valueAsNumber !== estimate.batchGrams ? "batchEntered" :
          base?.details?.estimatedYieldGrams ? "batchBase" : "batchAI";
        portionHint.textContent=scaled ? A("share",{share:n(scaled.scale,2),count:scaled.count,
          total:scaled.batchGrams,origin:A(origin)}) : A("invalidWeights");
        if (scaled) {
          const amounts=new Map([...proposal,...recipe.optional].map((item,i)=>[item,
            i<proposal.length ? scaled.rows[i].grams : scaled.optional[i-proposal.length].grams]));
          for(const row of list) if(amounts.has(row.draft)) row.resize(amounts.get(row.draft));
          for(const item of recipe.optional) {
            item.grams=amounts.get(item);
            if(item.button) item.button.textContent=optionLabel(item);
          }
        }
        recalc();
      }
      portion.addEventListener("input",scalePhoto);
      batch.addEventListener("input",scalePhoto);
      scalePhoto();
      profilePanel=portionPanel(estimate,portion,batch,scalePhoto);
    }
    function optionLabel(item) { return "+ " + item.source + (item.grams ? " · " + item.grams + " g" : ""); }
    if (recipe?.ai) {
      for (const item of recipe.optional) {
        const pick = button(optionLabel(item), () => {
          if (list.length >= 40) { info.replaceChildren(notice(R("max"), "error")); return; }
          addRow(item, true);
          pick.remove();
          if (!choices.childElementCount) choices.parentElement.hidden = true;
        }, "secondary small");
        item.button=pick;
        choices.append(pick);
      }
      recalc();
    }
    for (const choice of result?.choices ?? []) {
      const food = data.byCode.get(choice.code);
      if (food && !proposal.some((p) => (p.food?.nevoCode ?? p.food?.code) === food.code)) {
        choices.append(button("+ " + food.name, () => {
          if (list.some((row) => row.food?.code === food.code)) return;
          if (list.length === 1 && !list[0].food && !list[0].grams && !proposal[0].source) {
            ingredients.replaceChildren(); list.length = 0;
          }
          const extra = [];
          mergePlate(extra, [choice], data.byCode, photo.diameter.valueAsNumber);
          addRow(extra[0], true);
        }, "secondary small"));
      }
    }
    name.addEventListener("input", () => { customName = true; confirm.checked = false; enable(); });
    confirm.addEventListener("change", enable);
    async function submit(e) {
      e.preventDefault();
      if (save.disabled || saving) return;
      saving = true;
      save.disabled = cancel.disabled = true;
      form.inert = true;
      let meal;
      try {
        ({ meal } = await send("POST", "/api/v1/meals/assisted", {
          name: name.value.trim(), confirmed: !quickSave && confirm.checked, quickSave, version: data.version,
          estimatedPortionGrams: portion?.valueAsNumber,
          recipeId: recipe?.id, recipe: details.value(),
          items: list.map((r) => r.food.ingredientId ? { ingredientId: r.food.ingredientId, grams: r.grams } :
            { code: r.food.code, grams: r.grams }),
        }));
      } catch (e) {
        info.replaceChildren(notice(e.message, "error"));
        info.scrollIntoView({block:"nearest"});
        return;
      } finally {
        saving = false;
        form.inert = cancel.disabled = false;
        enable();
      }
      invalidateRef();
      dialog.close();
      await onSave(meal);
    }
    recalc();
    productDetails.open=!estimate || !list.every(validRow);
    const oneServing=estimate ? button(A("adultServing"),()=>{
      const count=estimate.base?.details?.servings ?? estimate.answer.recipeServings;
      if (!Number.isInteger(batch.valueAsNumber) || batch.valueAsNumber < count) {moveTo(batch);return;}
      portion.value=Math.round(batch.valueAsNumber/count);
      portion.dispatchEvent(new CustomEvent("input",{bubbles:true,detail:"recipeServing"}));
    },"secondary small") : null;
    const review=h("div",{class:"proposal-scroll",tabindex:"-1"},
      h("div", { class: "assistant-head" }, h("h3", {}, U("checkProposal")), back),
      problems,estimate ? basisBox : null,
      recipe?.ai ? h("div", { class: "recipe-chosen photo-review" },
        recipe.withImage ? photo.preview() : null, estimate ?
          h("div",{},h("strong",{},estimate.answer.title),
            estimate.answer.reused ? h("div",{class:"small recipe-estimated",role:"status"},A("reused")) : null,
            h("div",{class:"recipe-controls"},field(A("portion"),portion),field(A("batch"),batch)),portionHint,oneServing) :
          h("p", { class: "small" }, A("review", { provider: recipe.ai }))) :
      recipe ? h("div", { class: "recipe-chosen" },
        h("strong", {}, recipe.name), button(recipe.fromAI ? A("backToAI") : R("back"), showSearch, "ghost small"),
        h("p", { class: "small" }, R("review"), recipe.id ? " " + R("variant") : "")) : null,
      summary,assumptions,profilePanel,
      recipe?.details?.source ? sourceLink(recipe.details.source) : null,
      estimate ? h("p",{class:"small muted"},A(estimate.base?"knownSource":"aiSource")) : null,
      recipe?.skipped ? notice(A("skipped",{count:recipe.skipped}),"error") : null,
      recipe?.compare ? notice(A("comparison",{items:recipe.compare.join(", ")||"–"})) : null,
      recipe?.saved ? h("div",{class:"saved-recipe"},h("span",{},A("learned")),
        button(R("chooseSaved",{name:recipe.saved.name}),()=>recipe.useRecipe(recipe.saved),"secondary small")) : null,
      recipe?.base ? h("div",{class:"saved-recipe"},h("span",{},A("linked",{count:recipe.base.details.servings})),
        button(A("useBase",{name:recipe.base.name}),()=>recipe.useRecipe(recipe.base),"secondary small")) : null,
      notes.length ? notice(R("reviewNotes") + " · " + notes.join(", ")) : null,
      field(U("mealName"), name),
      progress, productDetails, details.box,
      recipe?.ai && recipe.details?.source && !recipe.details.preparation ? h("p",{class:"small muted"},A("noMethod")) : null,
      error ? notice(error, "error") : null,
      result ? h("div", { class: "photo-review" }, photo.preview(), h("p", { class: "small" },
        t(result.items.length ? "library.plate.review" : "library.plate.uncertain"))) : null,
      result ? h("p", { class: "small muted" }, result.source === "cached" ? U("modelReused") :
        result.source === "saved" ? U("modelSaved") :
        U("modelNotSaved")) : null,
      choices.childElementCount ? h("details", { open: Boolean(recipe) || !result?.items.length },
        h("summary", {}, recipe?.ai ? A("optional") : R("extra")), choices) : null,
      h("p", { class: "small muted" }, U("legend")),
      quickSave ? h("p",{class:"small recipe-estimated"},R("estimated")) :
        h("label", { class: "assistant-confirm" }, confirm, U("confirmChecked")),
      info, portieCredit(data.portie),
      h("div", { class: "small muted" }, data.attribution, " ", data.changes, " ",
        h("a", { href: data.license, target: "_blank", rel: "noreferrer" }, U("license"))));
    const form=h("form",{onsubmit:submit,class:"meal-proposal"},review,
      h("footer",{class:"proposal-save"},footerMessage,jump,save));
    output.replaceChildren(form);
    review.focus({preventScroll:true});
  }
}
