import { historyButton } from "./insulin-history.js";
import { P,insulinError } from "./meal-insulin.js";
import { fold } from "../combobox.js";
import { panel } from "../panel.js";
import { sortableTable, dataRow, sortHeaders } from "../sorting.js";
import {factorNav} from "./factor-overview.js";
// Maaltijden, Ingrediënten, Insuline, Factoren (catalog namespace "library").
// Ingredients use a split editor on desktop. Meals open in a detail dialog.
import { h, send, n, t, pageHead, field, select, numVal, notice, fmtStamp } from "../lib.js";
import { getLang, locale } from "../i18n.js";
import { info, openHelp } from "../help.js";
import { portionPicker, portieCredit } from "./portions.js";
import { assistantButton } from "./meal-entry.js";
import { nevoPanel, sourceLabel } from "./nevo.js";
import { recipeFields } from "./recipe-details.js";
import { labelFields } from "./label-fields.js";
import { libraryIndex, ingredientColumns, findIngredients } from "../library-search.js";
import { browse, libraryTools, noResults } from "./library-tools.js";
import { mealGallery, mealTotal } from "./meal-gallery.js";
import { ref, invalidateRef } from "../ref.js";
import { openQuickLog } from "./quicklog.js";
import { effectClass, effectKind, factorMatches, byUse } from "../factors.js";

const err = (host, e) => host.replaceChildren(notice(e.message === "active_basal_type" ? t("today.basal.activeType") : e.message, "error"));
const L = (key, params) => t(`library.${key}`, params);
/** Header text with its (i) button; the button is left out when there is no help text. */
const withInfo = (text, key) => h("span", {}, text, " ", info(`library.${key}`, text));

/**
 * "What you see here" for one of the four screens. Same markup as screenIntro() in help.js, but the
 * library namespace holds four screens, so the text is "library.help.<screen>Intro" and the panel
 * "library.help.<screen>".
 */
function libIntro(screen) {
  const key = `library.help.${screen}Intro`;
  const store = `glidepath.intro.library-${screen}.${getLang()}`;
  const box = h("details", { class: "screen-intro", open: !localStorage.getItem(store) },
    h("summary", {}, t("common.help.whatYouSee")),
    h("p", {}, t(key)),
    h("p", {}, h("button", { class: "btn ghost small", type: "button", onclick: (e) => openHelp(`library.help.${screen}`, e.currentTarget) }, t("common.help.moreAboutScreen"))));
  box.addEventListener("toggle", () => {
    if (!box.open) localStorage.setItem(store, "1");
    else localStorage.removeItem(store);
  });
  return box;
}

const wide = () => matchMedia("(min-width: 900px)").matches;
/** Bring a freshly opened editor into view; on a phone it sits above the list. */
function reveal(host) {
  if (!wide()) host.scrollIntoView({ behavior: "smooth", block: "start" });
  host.querySelector("input, select, textarea")?.focus({ preventScroll: true });
}
const placeholder = (text) => h("div", { class: "card split-empty muted" }, text);


// ---------- meals ----------

export async function mealsView(root, params, state = {}) {
  const r = await ref(true);
  if (!state.mode) state.mode = localStorage.getItem("glidepath.mealMode") === "list" ? "list" : "grid";
  if (params.has("q")) state.q = params.get("q");
  const host = h("div", { class: "meal-edit-host" });
  const gallery = mealGallery(r.meals, state, show);
  const added = r.meals.find(m => String(m.id) === params.get("added"));
  const head = pageHead(browse("library"), withInfo(L("meals.title"), "meals"), null,
    assistantButton(async (meal) => {
      if (root.isConnected) await mealsView(root, new URLSearchParams({ added: String(meal.id) }));
    }),
    h("button", { class: "btn secondary", type: "button", onclick: () => show(null) }, L("meals.new")));
  const addedNote = added ? h("div", { class: "notice ok", role: "status" },
    browse("saved", { name: added.name, total: mealTotal(added) }), " ",
    h("a", { href: "#/logboek?new=1&meal=" + added.id }, L("meals.logIt"))) : null;
  head.classList.add("browse-head");
  const overview = h("div", {}, head, addedNote, gallery.node);
  function show(meal) {
    overview.hidden = true;
    const cancel = () => {
      host.replaceChildren();
      overview.hidden = false;
      gallery.focus(meal);
    };
    host.replaceChildren(mealEditor(meal, r, async () => {
      invalidateRef();
      if (root.isConnected) await mealsView(root, new URLSearchParams(), meal ? state : {});
    }, cancel));
    if (wide()) host.scrollIntoView({ block: "start" });
    reveal(host);
  }
  root.replaceChildren(overview, host);
  const opened = r.meals.find(m => String(m.id) === params.get("id"));
  if (opened) show(opened);
}

function mealEditor(meal, r, done, cancel) {
  const name = h("input", { value: meal?.name ?? "", required: true, maxlength: 120 });
  const details = recipeFields(meal?.recipe);
  const rows = h("tbody", {});
  const total = h("b", {});
  const msg = h("div", {});
  const ingOptions = [["", L("meals.choose")], ...r.ingredients.map((i) => [i.id, i.carbsPer100g === null
    ? L("meals.optionUnknown", { name: i.name })
    : L("meals.optionPer100", { name: i.name, carbs: n(i.carbsPer100g, 0) })])];
  const recalc = () => {
    let sum = 0;
    let known = 0;
    let incomplete = false;
    for (const tr of rows.children) {
      const ing = r.ingredients.find((i) => String(i.id) === tr._ing.value);
      const g = numVal(tr._g);
      const c = ing && ing.carbsPer100g !== null && typeof g === "number" && g >= 0.1 && g <= 5000 ? Math.round(ing.carbsPer100g * g) / 100 : null;
      if (ing && c === null) incomplete = true;
      tr._c.textContent = n(c, 1);
      if (c !== null) { sum += c; known++; }
    }
    total.textContent = incomplete && !known ? L("meals.carbsUnknown")
      : incomplete ? L("meals.carbsIncomplete", { carbs: n(Math.round(sum * 10) / 10, 1) }) : L("meals.carbsTotal", { carbs: n(Math.round(sum * 10) / 10, 1) });
  };
  const addRow = (item) => {
    const ing = select(ingOptions, item?.ingredientId ?? "", { "aria-label": L("meals.colIngredient") });
    const g = h("input", { inputmode: "decimal", value: item?.grams ?? "", "aria-label": L("meals.colGrams"), style: "max-width:100px" });
    const c = h("td", { class: "n", "data-label": L("meals.colCarbs") });
    const measure = h("div", {});
    const tr = h("tr", {}, h("td", {}, ing, measure), h("td", { class: "n", "data-label": L("meals.colGrams") }, g), c,
      h("td", {}, h("button", { class: "btn ghost small", type: "button", onclick: () => { tr.remove(); recalc(); }, "aria-label": L("meals.removeRow") }, "×")));
    Object.assign(tr, { _ing: ing, _g: g, _c: c });
    rows.append(tr);
    const setIngredient = (changed) => {
      const ingredient = r.ingredients.find((i) => String(i.id) === ing.value);
      if (changed) g.value = "";
      tr._picker = portionPicker({ ingredient, weight: g, recalc, meta: r.portie, initial: changed });
      measure.replaceChildren(tr._picker.node);
      recalc();
    };
    setIngredient(false);
    ing.addEventListener("change", () => setIngredient(true));
    g.addEventListener("input", () => { tr._picker.reset(); recalc(); });
  };
  (meal?.items.length ? meal.items : [null, null, null]).forEach(addRow);
  recalc();
  const save = async (e) => {
    e.preventDefault();
    const items = [...rows.children].filter((tr) => tr._ing.value).map((tr) => ({ ingredientId: Number(tr._ing.value), grams: numVal(tr._g), measure: tr._picker.measure() }));
    if (items.some((i) => typeof i.grams !== "number" || i.grams < 0.1 || i.grams > 5000)) {
      msg.replaceChildren(notice(L("meals.gramsRange"), "error"));
      return;
    }
    try {
      await send(meal ? "PUT" : "POST", meal ? `/api/v1/meals/${meal.id}` : "/api/v1/meals", { name: name.value, items, recipe: details.value() });
      await done();
    } catch (x) { err(msg, x); }
  };
  const del = async () => {
    try { await send("DELETE", `/api/v1/meals/${meal.id}`); await done(); } catch (x) { err(msg, x); }
  };
  const form = h("form", { class: "card editor", onsubmit: save, style: "margin-bottom:16px" },
    h("h2", {}, meal ? L("meals.editTitle") : L("meals.newTitle"), " ", info("library.meals", L("meals.title"))),
    field(L("meals.name"), name), details.box,
    h("div", { class: "table-wrap", style: "margin-top:12px" }, h("table", { class: "data meal-editor" },
      h("thead", {}, h("tr", {}, h("th", {}, L("meals.colIngredient")), h("th", { class: "n" }, L("meals.colGrams")), h("th", { class: "n" }, L("meals.colCarbs")), h("th", {}))), rows)),
    h("div", { class: "actions" },
      h("button", { class: "btn secondary small", type: "button", onclick: () => addRow(null) }, L("meals.addIngredient")),
      h("span", {}, L("meals.total"), " ", total)),
    msg,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "submit" }, t("common.save")),
      h("button", { class: "btn secondary", type: "button", onclick: cancel }, t("common.cancel")),
      meal ? h("button", { class: "btn danger", type: "button", onclick: del }, t("common.delete")) : null),
    portieCredit(r.portie),
    h("p", { class: "muted small" }, L("meals.deleteNote"), " ", info("library.fixedAtLogging")));
  return form;
}

// ---------- ingredients ----------

export async function ingredientsView(root, params, state = {}) {
  const r = await ref(true);
  if (params.has("q")) state.q = params.get("q");
  if (params.has("cat")) state.cat = params.get("cat");
  const index = libraryIndex(r.ingredients, false);
  const other = L("otherCategory");
  const catOf = (i) => i.category ?? other;
  const cats = [...new Set(r.ingredients.map(catOf))].sort((a, b) => a.localeCompare(b, locale()));
  if (!cats.includes(state.cat)) delete state.cat;
  const msg = h("div", {});
  const body = h("tbody", {});
  const panel = h("div", {});
  const detail = h("div", { class: "split-detail" }, placeholder(L("ingredients.pick")));
  const open = h("button", { class: "btn secondary", type: "button", onclick: () => compare(null, open) }, L("ingredients.openNevo"));
  function compare(item, trigger) {
    msg.replaceChildren();
    const close = () => { panel.replaceChildren(); trigger.focus(); };
    panel.replaceChildren(nevoPanel(r, item?.nevo ? String(item.nevo.food.code) : item?.name ?? tools.search.value, item, close,
      async (name) => {
        invalidateRef();
        await ingredientsView(root, new URLSearchParams({ q: name, added: "1" }));
      }));
  }
  if (params.get("added") === "1") {
    msg.append(h("div", { class: "notice ok", role: "status" }, L("ingredients.added"), " ",
      h("a", { href: "#/maaltijden" }, L("ingredients.toMeals"))));
    requestAnimationFrame(() => msg.scrollIntoView({ block: "nearest" }));
  }
  const reload = async () => { invalidateRef(); await ingredientsView(root, new URLSearchParams(), state); };

  function row(i) {
    // data-label feeds the phone card layout (CSS ::before), so the labels follow the language.
    return h("tr", {},
      h("td", {}, i.name, sourceLabel(i.nevo),
        h("button", { class: "nevo-compare", type: "button", onclick: (e) => compare(i, e.currentTarget),
          "aria-label": L("ingredients.compareAria", { name: i.name }) }, L("ingredients.compare")),
        i.note ? h("div", { class: "muted small" }, i.note) : null),
      h("td", {}, i.category ?? ""),
      h("td", { class: "n", "data-label": L("ingredients.colPer100") }, i.carbsPer100g === null ? h("span", { class: "hi" }, L("ingredients.lookUp")) : n(i.carbsPer100g, 1)),
      h("td", { class: "n", "data-label": L("ingredients.colPortion") }, i.portionG === null ? "" : L("ingredients.portionGrams", { grams: n(i.portionG, Number.isInteger(i.portionG) ? 0 : 2) })),
      h("td", {}, i.portionLabel ?? ""),
      h("td", { class: "n", "data-label": L("ingredients.colPerPortion") }, n(i.carbsPerPortion, i.nevo ? 2 : 1)),
      h("td", {}, h("button", { class: "btn ghost small", type: "button", onclick: (e) => edit(i, e.currentTarget) }, t("common.edit"))));
  }
  function edit(i, trigger) {
    msg.replaceChildren();
    const f = {
      name: h("input", { value: i?.name ?? "", required: true }),
      category: h("input", { value: i?.category ?? "", list: "ing-cats" }),
      carbs: h("input", { inputmode: "decimal", value: i?.carbsPer100g ?? "" }),
      portionG: h("input", { inputmode: "decimal", value: i?.portionG ?? "" }),
      portionLabel: h("input", { value: i?.portionLabel ?? "" }),
      note: h("input", { value: i?.note ?? "" }),
      brand: h("input", { value: i?.brand ?? "", maxlength: 60 }),
      barcode: h("input", { value: i?.barcode ?? "", inputmode: "numeric", pattern: "[0-9]{8,14}" }),
    };
    const label = labelFields(i);
    const fmsg = h("div", {});
    const cancel = () => {
      detail.replaceChildren(placeholder(L("ingredients.pick")));
      trigger?.isConnected && trigger.focus();
    };
    const save = async (e) => {
      e.preventDefault();
      const b = { name: f.name.value, category: f.category.value || null, carbsPer100g: numVal(f.carbs), portionG: numVal(f.portionG), portionLabel: f.portionLabel.value || null, note: f.note.value || null,
        brand: f.brand.value.trim() || null, barcode: f.barcode.value.trim() || null, ...label.value(f.carbs.value !== String(i?.carbsPer100g ?? "")) };
      try {
        await send(i ? "PUT" : "POST", i ? `/api/v1/ingredients/${i.id}` : "/api/v1/ingredients", b);
        await reload();
      } catch (x) { err(fmsg, x); }
    };
    const del = async () => { try { await send("DELETE", `/api/v1/ingredients/${i.id}`); await reload(); } catch (x) { err(fmsg, x); } };
    detail.replaceChildren(h("form", { class: "card editor ingredient-editor", onsubmit: save },
      h("h2", {}, i ? L("ingredients.editTitle") : L("ingredients.newTitle"), " ", info("library.ingredients", L("ingredients.kicker"))),
      sourceLabel(i?.nevo),
      h("div", { class: "form-grid" },
        field(L("ingredients.name"), f.name, "wide"),
        field(L("ingredients.category"), f.category),
        field(withInfo(L("ingredients.per100"), "carbsPer100"), f.carbs),
        field(withInfo(L("ingredients.portionG"), "portion"), f.portionG),
        field(L("ingredients.portionLabel"), f.portionLabel),
        field(L("ingredients.note"), f.note, "wide"),
        field(L("label.brand"), f.brand), field(L("label.barcode"), f.barcode)),
      label.box,
      i?.aliases?.length ? h("p", { class: "muted small" }, L("label.aliases", { names: i.aliases.join(", ") })) : null,
      i?.usedInMeals ? h("p", { class: "muted small" }, L("ingredients.usedInMeals", { count: i.usedInMeals })) : null,
      fmsg,
      h("div", { class: "actions" },
        h("button", { class: "btn", type: "submit" }, t("common.save")),
        h("button", { class: "btn secondary", type: "button", onclick: cancel }, t("common.cancel")),
        i && !i.usedInMeals ? h("button", { class: "btn danger", type: "button", onclick: del }, t("common.delete")) : null)));
    reveal(detail);
  }
  const addBtn = h("button", { class: "btn", type: "button", onclick: () => edit(null, addBtn) }, L("ingredients.add"));
  const cols = ["colIngredient", "colCategory", "colPer100", "colPortion", "colPortionLabel", "colPerPortion"]
    .map(key => L("ingredients." + key));
  const tableHead = h("thead", {}, h("tr", {}, cols.map((label, index) => {
    const key = index === 2 ? "carbsPer100" : index === 3 ? "portion" : null;
    return h("th", { class: [2,3,5].includes(index) ? "n" : "" }, label, key ? info("library." + key, label) : null);
  }), h("th", {})));
  const table = h("div", { class: "table-wrap" }, h("table", { class: "data ingredients" }, tableHead, body));
  const empty = h("div", {});
  const indicate = sortHeaders(tableHead, (index, desc) => {
    tools.changeSort((desc ? "-" : "") + ingredientColumns[index]);
  });
  const tools = libraryTools({ state, categories: cats, columnLabels: cols, total: r.ingredients.length, render(valid) {
    const hits = findIngredients(index, state, other);
    const order = state.sort ?? "";
    indicate(ingredientColumns.indexOf(order.replace(/^-/, "")), order.startsWith("-"));
    body.replaceChildren(...hits.map(row));
    table.hidden = hits.length === 0;
    empty.replaceChildren(...(!hits.length && valid ? [noResults(tools.reset)] : []));
    return hits.length;
  } });
  tools.update();
  const head = pageHead(browse("library"), withInfo(L("ingredients.kicker"), "ingredients"), null, open, addBtn);
  head.classList.add("browse-head");
  root.replaceChildren(head, panel, msg, h("datalist", { id: "ing-cats" }, cats.map((c) => h("option", { value: c }))),
    tools.node, h("div", { class: "split split-wide" }, h("div", { class: "split-list" }, table, empty), detail));
}

// ---------- insulin ----------

const USE_KINDS = ["bolus", "basal", "mix", "other"];
const useLabel = (k) => (USE_KINDS.includes(k) ? L(`use.${k}`) : k ?? "");

export async function insulinView(root) {
  const r=await ref(true);
  const msg=h("div",{role:"status"}), list=h("div",{class:"gp-insulin-list"});
  const count=h("strong",{"aria-live":"polite"});
  const search=h("input",{type:"search",placeholder:P("search"),"aria-label":P("search"),oninput:render});
  const filter=h("div",{class:"seg",role:"group","aria-label":P("available")});
  const order=select([["name",L("insulin.brand")],["useKind",L("insulin.use")],["substance",L("insulin.substance")]],"name",{"aria-label":P("sort"),onchange:render});
  let mode="all",busy=false;
  for(const key of ["all","on","off"])filter.append(h("button",{type:"button",onclick:()=>{mode=key;render()}},P(key)));
  const reload=()=>insulinView(root);
  function toggle(item,checked){
    const sw=h("input",{type:"checkbox",role:"switch",checked,"aria-label":P("available")+(item?" · "+item.name:"")});
    if(item)sw.onchange=()=>persist(item,sw);
    return h("label",{class:"gp-insulin-switch"},sw,P("available"));
  }
  const first=h("div",{},h("p",{class:"muted small"},P("review")),
    r.insulins.some(i=>i.proposed)?h("button",{class:"btn secondary small",type:"button",onclick:()=>persist(null,null,true)},P("enableProposed")):null,
    h("button",{class:"btn secondary small",type:"button",onclick:()=>persist(null,null)},P("selectNone")));
  async function persist(item,sw,proposals=false){
    if(busy){if(sw)sw.checked=item.enabledForEntry;return}
    busy=true;
    const ids=r.insulins.filter(i=>proposals?i.proposed:i===item?sw.checked:i.enabledForEntry).map(i=>i.id);
    msg.replaceChildren();
    try{
      const data=await send("PUT","/api/v1/insulin-list",{ids,revision:r.insulinList.revision});
      invalidateRef();
      Object.assign(r,data);
      render();
      if(item)list.querySelector('[data-id="'+item.id+'"] input')?.focus({preventScroll:true});
    }catch(e){
      if(sw)sw.checked=item.enabledForEntry;
      msg.replaceChildren(notice(insulinError(e)??P("failed"),"error"),
        h("a",{href:"#/instellingen?section=insulin"},P("viewSettings")));
      msg.scrollIntoView({block:"nearest"});
    }finally{busy=false}
  }
  function edit(x){
    const sheet=panel(x?x.name:L("insulin.add"),"gp-insulin",()=>busy);
    const status=h("div",{role:"status"}), f={};
    const use=select([["",P("choose")],...USE_KINDS.map(k=>[k,useLabel(k)])],x?.useKind??"",{required:true});
    const sw=toggle(null,false);
    const save=async ev=>{
      ev.preventDefault();
      if(busy)return;
      busy=true;
      try{
        const data={...Object.fromEntries(Object.entries(f).map(([k,v])=>[k,v.value||null])),useKind:use.value};
        if(!x)Object.assign(data,{enabledForEntry:sw.querySelector("input").checked,revision:r.insulinList.revision});
        await send(x?"PUT":"POST","/api/v1/insulins"+(x?"/"+x.id:""),data);
        invalidateRef();busy=false;sheet.close();await reload();
      }catch(e){status.replaceChildren(notice(insulinError(e)??e.message,"error"))}finally{busy=false}
    };
    sheet.content.append(h("form",{class:"stack",onsubmit:save},
      ["name","substance","kind","onset","peak","duration","note"].map(k=>{
        f[k]=h("input",{value:x?.[k]??"",required:k==="name"});
        return field(L("insulin."+(k==="name"?"brand":k)),f[k]);
      }),field(L("insulin.use"),use),x?null:sw,status,h("button",{type:"submit",class:"btn"},t("common.save"))));
    sheet.open();
  }
  function render(){
    first.hidden=r.insulinList.configured;
    count.textContent=r.insulinList.enabled+" / "+r.insulins.length+" "+P("count");
    [...filter.children].forEach((el,i)=>el.setAttribute("aria-pressed",String(mode===["all","on","off"][i])));
    const rows=r.insulins.filter(i=>(mode==="all"||i.enabledForEntry===(mode==="on"))&&
      fold([i.name,i.substance,i.kind,useLabel(i.useKind),i.note].join(" ")).includes(fold(search.value)));
    const label=i=>order.value==="useKind"?useLabel(i.useKind):i[order.value]??"";
    rows.sort((a,b)=>label(a).localeCompare(label(b),locale())||a.name.localeCompare(b.name,locale()));
    list.replaceChildren(...rows.map(i=>h("section",{class:"gp-insulin-row","data-id":i.id},
      h("div",{},h("strong",{},i.name),i.proposed?h("span",{class:"pill"},P("suggestion")):null,
        h("div",{class:"small muted"},[useLabel(i.useKind),i.substance,i.kind].filter(Boolean).join(" · ")),
        h("div",{class:"small"},["onset","peak","duration"].filter(k=>i[k]).map(k=>L("insulin."+k)+" "+i[k]).join(" · ")),
        i.note?h("small",{},i.note):null,historyButton(r,i)),
      toggle(i,i.enabledForEntry),
      h("button",{class:"btn ghost small",type:"button",onclick:()=>edit(i)},t("common.edit")))));
    if(!rows.length)list.append(h("p",{},t("common.nothingMatched")));
  }
  root.replaceChildren(pageHead(L("insulin.kicker"),L("insulin.title"),L("insulin.lead"),
    h("button",{class:"btn",type:"button",onclick:()=>edit(null)},L("insulin.add"))),
    libIntro("insulin"),h("section",{class:"card stack"},first,h("div",{class:"toolbar"},search,filter,count,field(P("sort"),order)),msg,list));
  render();
}

// ---------- factors ----------

/** Filters survive a re-render (after saving), not a page reload. */
const factorFilter = { q: "", category: "", effect: "", logged: false, sort: "category" };

export async function factorsView(root) {
  const r = await ref(true);
  const msg = h("div", {});
  const reload = async () => { invalidateRef(); await factorsView(root); };
  const logNow = (f) => openQuickLog(reload, "factor", { factorId: f.id });
  const exp = (f) => {
    const ta = h("textarea", { rows: 2, placeholder: L("factors.experiencePlaceholder"), "aria-label": L("factors.experienceAria", { name: f.name }) }, f.experience ?? "");
    const save = h("button", { class: "btn small", type: "button", onclick: async () => {
      try { await send("PUT", `/api/v1/factors/${f.id}`, f.origin === "excel" ? { experience: ta.value || null } : { ...f, experience: ta.value || null }); save.textContent = L("factors.saved"); } catch (x) { err(msg, x); }
    } }, t("common.save"));
    ta.addEventListener("input", () => (save.textContent = t("common.save")));
    return h("div", { class: "toolbar", style: "margin-top:6px" }, h("div", { style: "flex:1;min-width:200px" }, ta), save);
  };
  const newForm = () => {
    const f = Object.fromEntries(["category", "name", "effect", "timing", "explanation", "tip"].map((k) => [k, h("input", {})]));
    return h("form", { class: "card editor", onsubmit: async (e) => {
      e.preventDefault();
      try { await send("POST", "/api/v1/factors", Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.value || null]))); await reload(); } catch (x) { err(msg, x); }
    } }, h("h2", {}, L("factors.newTitle")), h("div", { class: "form-grid" },
      field(L("factors.category"), f.category), field(L("factors.name"), f.name), field(L("factors.effect"), f.effect), field(L("factors.timing"), f.timing),
      field(L("factors.explanation"), f.explanation, "wide"), field(L("factors.tipField"), f.tip, "wide")),
    h("div", { class: "actions" }, h("button", { class: "btn", type: "submit" }, t("common.add")), h("button", { class: "btn secondary", type: "button", onclick: () => host.replaceChildren() }, t("common.cancel"))));
  };
  const host = h("div", {});

  // One row per factor: what it does at a glance, "Log nu" one tap away, the rest folded away.
  const row = (f) => h("div", { class: "factor-row" },
    h("div", { class: "factor-main" },
      h("div", {}, h("b", {}, f.name), " ", f.effect ? h("span", { class: `pill ${effectClass(f.effect)}` }, f.effect) : null,
        f.timing && f.timing !== "-" ? h("span", { class: "muted small" }, ` · ${f.timing}`) : null),
      h("div", { class: "muted small" },
        f.timesLogged
          ? [L("factors.timesLogged", { count: f.timesLogged }), " · ",
            h("a", { href: `#/logboek?date=${new Date(f.lastLoggedUtc).toLocaleDateString("sv-SE")}` }, L("factors.lastLogged", { date: fmtStamp(f.lastLoggedUtc, "dateLong") }))]
          : L("factors.neverLogged"),
        factorFilter.sort === "category" ? "" : ` · ${f.category}`),
      h("details", { class: "factor-more" }, h("summary", { class: "small" }, f.experience ? L("factors.moreWithExperience") : L("factors.more")),
        f.explanation ? h("div", { class: "small" }, f.explanation) : null,
        f.tip ? h("div", { class: "small muted" }, L("factors.tip", { tip: f.tip })) : null,
        exp(f))),
    h("button", { class: "btn secondary small", type: "button", onclick: () => logNow(f), "aria-label": L("factors.logNowAria", { name: f.name }) }, L("factors.logNow")));

  const cats = [...new Set(r.factors.map((f) => f.category))];
  const search = h("input", { type: "search", value: factorFilter.q, placeholder: L("factors.search"), "aria-label": L("factors.search") });
  const catSel = select([["", L("factors.allCategories")], ...cats.map((c) => [c, c])], factorFilter.category);
  catSel.setAttribute("aria-label", L("factors.category"));
  const effSel = select([["", L("factors.effectAll")], ["up", L("factors.effectUp")], ["down", L("factors.effectDown")], ["other", L("factors.effectOther")]], factorFilter.effect);
  effSel.setAttribute("aria-label", L("factors.effect"));
  const sortBy = select([["category", L("factors.sortCategory")], ["recent", L("factors.sortRecent")], ["count", L("factors.sortCount")], ["name", L("factors.sortName")]], factorFilter.sort);
  sortBy.setAttribute("aria-label", L("factors.sort"));
  const loggedOnly = h("input", { type: "checkbox", checked: factorFilter.logged });
  const count = h("p", { class: "small muted", "aria-live": "polite" });
  const results = h("div", {});

  function render() {
    Object.assign(factorFilter, { q: search.value, category: catSel.value, effect: effSel.value, logged: loggedOnly.checked, sort: sortBy.value });
    const list = r.factors.filter((f) => factorMatches(f, factorFilter.q)
      && (!factorFilter.category || f.category === factorFilter.category)
      && (!factorFilter.effect || effectKind(f.effect) === factorFilter.effect)
      && (!factorFilter.logged || f.timesLogged > 0));
    count.textContent = L("factors.count", { shown: list.length, total: r.factors.length });
    if (!list.length) {
      results.replaceChildren(h("p", { class: "muted" }, L("factors.noMatch")));
      return;
    }
    if (factorFilter.sort === "category") {
      const groups = new Map();
      for (const f of list) (groups.get(f.category) ?? groups.set(f.category, []).get(f.category)).push(f);
      results.replaceChildren(h("div", { class: "grid grid-2" }, [...groups].map(([cat, fs]) => h("section", { class: "card" }, h("h2", {}, cat), fs.map(row)))));
      return;
    }
    const sorted = factorFilter.sort === "recent" ? byUse(list)
      : factorFilter.sort === "count" ? [...list].sort((a, b) => b.timesLogged - a.timesLogged || (b.lastLoggedUtc ?? 0) - (a.lastLoggedUtc ?? 0) || a.id - b.id)
        : [...list].sort((a, b) => a.name.localeCompare(b.name, locale()));
    results.replaceChildren(h("section", { class: "card" }, sorted.map(row)));
  }
  search.addEventListener("input", render);
  for (const el of [catSel, effSel, sortBy, loggedOnly]) el.addEventListener("change", render);

  root.replaceChildren(
    pageHead(L("factors.kicker"), L("factors.title"), L("factors.lead"),
      h("button", { class: "btn", type: "button", onclick: () => openQuickLog(reload, "factor") }, L("factors.logButton")),
      h("button", { class: "btn secondary", type: "button", onclick: () => { host.replaceChildren(newForm()); reveal(host); } }, L("factors.add"))),
    factorNav(true),libIntro("factors"),
    msg, host,
    h("div", { class: "card factor-filters" },
      h("div", { class: "toolbar" },
        h("div", { style: "flex:3 1 260px" }, search), catSel, effSel, sortBy,
        h("label", { class: "check" }, loggedOnly, " ", L("factors.loggedOnly"))),
      count),
    results);
  render();
}
