import { availableTypes,agreementSection,emptyTypes,insulinError,P } from "./meal-insulin.js";
// Instellingen: language and glucose unit, thresholds, analysis windows, default meals and the opt-in dose
// helper. Every glucose number is stored in mmol/L; inputs show and accept the chosen unit (docs/i18n-server.md).
import { h, get, send, t, pageHead, select, numVal, notice, glu, gl, gdiff, n, unitLabel, dayPartLabel, themePicker } from "../lib.js";
import { neutralBand } from "../change-context.js";
import { getLang, getUnit, setPrefs, glucoseValue, glucoseDelta, glucoseFromInput, deltaFromInput } from "../i18n.js";
import { info, screenIntro } from "../help.js";
import { ref, invalidateRef } from "../ref.js";
import { screenUseCard } from "./screen-use.js";
import { loadProfile, portionSettings } from "./portion-profile.js";
import { garminCard, mainWatchCard } from "./watches.js";
import { screenSettings } from "./sport-screen.js";

const MEAL_PARTS = ["breakfast", "lunch", "dinner"];
const SAVED_FLAG = "glidepath.settings.saved";

/** Label with an info button next to it. The input gets its own aria-label so the button text stays out of its name. */
function field(key, text, input) {
  const id = `set-${key}`;
  input.id = id;
  input.setAttribute("aria-label", text);
  return h("label", { class: "field", for: id }, h("span", {}, text, " ", info(`settings.${key}`, text)), input);
}

const heading = (tag, key, helpKey, params) => h(tag, {}, t(key, params), helpKey ? [" ", info(helpKey)] : null);

// Keep display edits separate from the medication and analysis forms. A unit
// conversion can round a value, so only submit fields that actually changed.
function glucosePreferences(initial, onSaved) {
  const label = (key, params) => t("settings.thresholds." + key, params);
  const margins = ["changeLowMargin", "changeHighMargin"];
  const limits = ["low", "high", "veryLow", "tightHigh", "veryHigh"];
  const lines = ["lineLow", "lineHigh"];
  const keys = [...limits, ...margins, ...lines];
  const inputs = Object.fromEntries(keys.map(key => [key, h("input", { inputmode: "decimal", autocomplete: "off" })]));
  const control = key => field(key, label(key), inputs[key]);
  const preview = h("div", { class: "gp-band-preview", role: "status" });
  const message = h("div", { role: "status" });
  const save = h("button", { type: "submit", class: "btn" }, label("save"));
  const more = h("details", {}, h("summary", {}, label("more")),
    h("div", { class: "form-grid" }, ...limits.slice(2).map(control)),
    h("p", { class: "muted small" }, label("consensus", { veryLow: gl(3), low: gl(3.9), high: gl(10), veryHigh: gl(13.9), tight: gl(7.8) })));
  const form = h("form", { class: "card gp-limits", onsubmit: submit, oninput: refresh },
    heading("h2", "settings.thresholds.title", "settings.thresholds", { unit: unitLabel() }),
    h("div", { class: "gp-limit-pair" }, control("low"), control("high")),
    h("p", { class: "small muted" }, label("rangeHint")),
    h("h3", {}, label("lines")),
    h("div", { class: "gp-limit-pair" }, ...lines.map(control)),
    h("p", { class: "small muted" }, label("linesHint")),
    h("h3", {}, label("colours")),
    h("div", { class: "gp-limit-pair" }, ...margins.map(control)), preview,
    h("p", { class: "small muted" }, label("colourHint")), more,
    h("div", { class: "actions" }, save, message));
  const shown = key => (margins.includes(key) ? glucoseDelta : glucoseValue)(initial[key]);
  const format = value => value == null ? "" : n(value, getUnit() === "mgdl" ? 0 : Number.isInteger(value * 10) ? 1 : 2);
  function populate() {
    for (const key of keys) inputs[key].value = format(shown(key));
    refresh();
  }
  function refresh() {
    message.replaceChildren();
    const patch = {};
    for (const key of keys) {
      const value = numVal(inputs[key]);
      if (value !== shown(key)) patch[key] = (margins.includes(key) ? deltaFromInput : glucoseFromInput)(value);
    }
    const values = { ...initial, ...patch };
    const { veryLow, low, tightHigh, high, veryHigh } = values;
    const band = neutralBand(values);
    const line = { low: values.lineLow ?? low, high: values.lineHigh ?? high };
    // An empty line follows the target range next to it.
    inputs.lineLow.placeholder = format(glucoseValue(low));
    inputs.lineHigh.placeholder = format(glucoseValue(high));
    const invalid = keys.find(k => !(lines.includes(k) && values[k] === null && !inputs[k].value.trim()) && (!Number.isFinite(values[k]) || values[k] < (margins.includes(k) ? 0 : 2) ||
      values[k] > 25 || Math.abs(Math.round(values[k] * 100) - values[k] * 100) > 1e-8));
    const order = veryLow < low && low < tightHigh && tightHigh <= high && high < veryHigh;
    const error = invalid ? label("invalid", { field: label(invalid) }) : !order ? label("order") : !band ? label("overlap") :
      line.low < low || line.low >= line.high ? label("linesOrder") : null;
    if (invalid) inputs[invalid].setAttribute("aria-invalid", "true");
    preview.classList.toggle("invalid", !!error);
    preview.replaceChildren(...(error ? [error] : [
      h("span", {}, label("neutral")), h("strong", {}, format(glucoseValue(band.from)) + " – " + format(glucoseValue(band.to)) + " " + unitLabel()),
    ]));
    save.disabled = !!error || !Object.keys(patch).length;
    return save.disabled ? null : patch;
  }
  async function submit(event) {
    event.preventDefault();
    const patch = refresh();
    if (!patch) return;
    form.inert = true;
    try {
      initial = await send("PUT", "/api/v1/settings", patch);
      populate();
      onSaved(initial);
      message.textContent = label("saved");
    } catch (error) {
      message.replaceChildren(notice(error.message, "error"));
    } finally { form.inert = false; }
  }
  populate();
  return form;
}

function mealPreferences(initial, providers) {
  const a = key => t("library.ai." + key);
  const provider = select([["openai","OpenAI"], ["anthropic","Anthropic (Claude)"]],initial.provider,
    {"aria-label":a("provider")});
  const photo = h("input",{type:"checkbox",checked:initial.photoRecipe,autocomplete:"off"});
  const quick = h("input",{type:"checkbox",checked:initial.quickSave,autocomplete:"off"});
  const status = h("p",{class:"small",role:"status"});
  const hint = h("p",{class:"small muted"});
  const save = h("button",{type:"submit",class:"btn secondary"},a("savePrefs"));
  const clear = h("button",{type:"button",class:"btn ghost small",onclick:async()=>{
    clear.disabled=true;
    try {
      await send("DELETE","/api/v1/meal-ai/cache");
      status.textContent=a("cacheCleared");
    } catch (err) { status.textContent=err.message; }
    finally {clear.disabled=false}
  }},a("clearCache"));
  function update() {
    const web = provider.value === "openai";
    if (!web) photo.checked = false;
    photo.disabled = !web || (!providers.some(p=>p.id==="openai") && !photo.checked);
    hint.textContent = !web ? a("onlyOpenAI") : !providers.some(p=>p.id==="openai") ? a("unavailable") : a("permissionHint");
    status.textContent = "";
  }
  provider.addEventListener("change",update);
  photo.addEventListener("change",update);
  quick.addEventListener("change",update);
  update();
  const form = h("form",{class:"card meal-preferences",onsubmit:async e=>{
    e.preventDefault();
    form.inert = true;
    try {
      await send("PUT","/api/v1/settings",{mealAssistant:{
        provider:provider.value,photoRecipe:photo.checked,quickSave:quick.checked,
      }});
      status.textContent = a("savedPrefs");
    } catch (err) { status.textContent=err.message; }
    finally {form.inert=false}
  }},
    h("h2",{},a("prefsTitle")," ",info("settings.mealAssistant")),
    h("label",{class:"field"},a("provider"),provider),
    h("label",{class:"assistant-confirm"},photo,a("permission")),hint,
    h("label",{class:"assistant-confirm"},quick,a("skipCheck")),
    h("p",{class:"small muted"},a("skipHint")),h("div",{class:"actions"},save,status),
    h("details",{},h("summary",{},a("cacheTitle")),h("p",{class:"small muted"},a("cacheHint")),clear));
  return form;
}

function suuntoCard(state,feedback){
  if(!state?.available)return null;
  const P=(key,values)=>t("personal."+key,values);
  const section=h("section",{class:"card pi-card","data-suunto-sync":""});
  const stamp=at=>at?new Date(at).toLocaleString(getLang(),{dateStyle:"short",timeStyle:"short"}):"–";
  const action=(key,method,endpoint,disabled=false)=>h("button",{type:"button",class:"btn "+(key==="authorize"?"":"secondary"),
    disabled,onclick:async(e)=>{
      if(method==="DELETE"&&!window.confirm(P("disconnectConfirm")))return;
      const el=e.currentTarget;
      el.disabled=true;
      try{
        const answer=await send(method,"/api/v1/suunto-sync"+endpoint);
        if(endpoint==="/connect"){
          const url=new URL(answer.url);
          if(url.origin!=="https://suunto.mcp.visin.ch"||url.pathname!=="/authorize")throw Error();
          location.assign(url.href);
          return;
        }
        feedback=answer.revoked===false?"revoke":null;
        draw(answer);
      }catch{el.disabled=false;section.append(notice(P("syncError"),"warn"));}
    }},P(key));
  let timer;
  function draw(s){
    clearTimeout(timer);
    const retry=["login","account","storage"].includes(s.error);
    const cooldown=s.lastAttempt&&Date.now()-s.lastAttempt<60000;
    const content=h("div",{},h("h2",{},P("syncTitle")),h("p",{class:"small"},P("syncWhat")),
      s.connected?h("p",{class:"small muted"},P("syncWhat2")):null,
      feedback==="failed"?notice(P("syncError"),"warn"):feedback==="revoke"?notice(P("syncRevoke"),"warn"):null,
      s.connected?[h("div",{class:"pi-row"},P("syncLast"),h("strong",{},stamp(s.lastSuccess))),
        h("div",{class:"pi-row"},P("syncNext"),h("strong",{},s.busy?P("syncBusy"):stamp(s.next))),
        s.counts?h("p",{class:"small"},P("syncCounts",{n:s.counts.samples,w:s.counts.workouts,s:s.counts.sleeps})):null,
        s.error?notice(P("sync_"+s.error),"warn"):null,
        !s.busy&&cooldown&&!s.error?h("p",{class:"small muted"},P("syncCooldown")):null]:null,
      h("div",{class:"pi-actions"},
        !s.connected||retry?action(retry?"reconnect":"authorize","POST","/connect",s.busy):
          action("syncRun","POST","/run",s.busy||s.error==="limited"||!!cooldown),
        s.connected?action("disconnect","DELETE","",s.busy):null));
    section.replaceChildren(content);
    if(s.connected)timer=setTimeout(async()=>{
      if(!section.isConnected)return;
      try{draw(await get("/api/v1/suunto-sync"));}catch{section.append(notice(P("stale"),"warn"));}
    },s.busy?1800:30000);
  }
  draw(state);
  return section;
}

export async function settingsView(root,params=new URLSearchParams()) {
  const [sync, garmin, watches] = await Promise.all(["suunto-sync", "garmin-sync", "wearables"].map((x) => get("/api/v1/" + x).catch(() => null)));
  const [s, r, ai, profile] = await Promise.all([get("/api/v1/settings"), ref(true),
    get("/api/v1/meal-ai").catch(()=>({providers:[]})), loadProfile()]);
  const unit = unitLabel();
  const msg = h("div", { class: "settings-saved", "aria-live": "polite" });
  if (sessionStorage.getItem(SAVED_FLAG)) {
    sessionStorage.removeItem(SAVED_FLAG);
    msg.append(notice(t("settings.saved"), "ok"));
  }
  const numIn = (v) => h("input", { inputmode: "decimal", value: v ?? "" });
  /** A glucose level (mmol/L) as an input in the chosen unit. */
  const levelIn = (v) => numIn(glucoseValue(v));
  /** A glucose difference (rise, correction factor) as an input in the chosen unit. */
  const deltaIn = (v) => numIn(glucoseDelta(v));
  const level = (input) => glucoseFromInput(numVal(input));
  const delta = (input) => deltaFromInput(numVal(input));

  // ---------- language and unit (own form: switching works even while other fields are being edited) ----------
  const langSel = select([["nl", t("settings.language.nl")], ["en", t("settings.language.en")]], s.language ?? getLang());
  const unitSel = select([["mmol", "mmol/L"], ["mgdl", "mg/dL"]], s.glucoseUnit ?? getUnit());
  const prefsMsg = h("div", { "aria-live": "polite" });
  const savePrefs = async (e) => {
    e.preventDefault();
    const prefs = { language: langSel.value, glucoseUnit: unitSel.value };
    try {
      await send("PUT", "/api/v1/settings", prefs);
      await setPrefs(prefs);
      // Labels and threshold inputs follow the new language and unit; re-render unless the app already did.
      if (root.isConnected) await settingsView(root);
    } catch (x) {
      prefsMsg.replaceChildren(notice(x.message, "error"));
    }
  };

  // ---------- everything else ----------
  const f = {
    fastingFrom: h("input", { type: "time", value: s.fastingFrom }), fastingTo: h("input", { type: "time", value: s.fastingTo }),
    windowHours: numIn(s.windowHours), bigRise: deltaIn(s.bigRise), overlapHours: numIn(s.overlapHours), rapidActionHours: numIn(s.rapidActionHours),
    lunchWalkMinutes: h("input", { type: "number", min: "0", max: "180", step: "1", required: true, inputmode: "numeric", value: s.lunchWalkMinutes ?? 0 }),
    includeLibre: h("input", { type: "checkbox", checked: s.includeLibreCarbsInsulin }),
    prefill: h("input", { type: "checkbox", checked: s.prefillMeals }),
    nutrition: h("input", { type: "checkbox", checked: s.nutritionCheck }),
    sources: h("input", { type: "checkbox", checked: s.sourceCheck }),
  };
  const mealOpts = [["", t("common.none")], ...r.meals.map((m) => [m.name, m.name])];
  const dm = Object.fromEntries(MEAL_PARTS.map((p) => [p, select(mealOpts, s.defaultMeals?.[p] ?? "")]));
  const windows=Object.fromEntries(MEAL_PARTS.map(p=>{
    const slot=s.mealWindows[p];
    const enabled=h("input",{type:"checkbox",checked:slot.enabled});
    const empty=h("small",{class:"muted",role:"status"});
    const showHint=()=>{empty.textContent=enabled.checked&&!dm[p].value?t("settings.mealMissing"):"";empty.hidden=!empty.textContent;};
    showHint();
    dm[p].addEventListener("change",showHint);
    enabled.addEventListener("change",showHint);
    return [p,{enabled,empty,
      from:h("input",{type:"time",value:slot.from,required:true}),to:h("input",{type:"time",value:slot.to,required:true})}];
  }));

  const d = s.dose;
  const dose = {
    enabled: h("input", { type: "checkbox", checked: d.enabled }),
    target: levelIn(d.targetGlucose),
    roundTo: select([["0.5", t("settings.dose.roundHalf")], ["1", t("settings.dose.roundOne")]], String(d.roundTo)),
    max: numIn(d.maxDose), neg: h("input", { type: "checkbox", checked: d.negativeCorrection }),
  };
  // Fixed long-acting dose, logged automatically every day (docs/basal-schedule.md).
  const b = s.basalSchedule;
  const basalTypes = availableTypes(r,"basal");
  const original=r.insulins.find(x=>x.id===b.insulinTypeId&&!x.enabledForEntry);
  const basal = {
    enabled: h("input", { type: "checkbox", checked: b.enabled }),
    type: select([["", original?original.name+" · "+P("off"):t("common.none")], ...basalTypes.map((x) => [String(x.id), x.name])], b.insulinTypeId ? String(b.insulinTypeId) : ""),
    units: numIn(b.units),
    time: h("input", { type: "time", value: b.time }),
  };
  const ratioBody = h("tbody", {});
  const addRatio = (x) => {
    const tr = h("tr", {},
      h("td", {}, h("input", { type: "time", value: x?.from ?? "", "aria-label": t("settings.dose.col.from") })),
      h("td", {}, h("input", { inputmode: "decimal", value: x?.carbRatio ?? "", "aria-label": t("settings.dose.carbRatioAria") })),
      h("td", {}, h("input", { inputmode: "decimal", value: glucoseDelta(x?.correction ?? null) ?? "", "aria-label": t("settings.dose.correctionAria") })),
      h("td", {}, h("button", { class: "btn ghost small", type: "button", onclick: () => tr.remove(), "aria-label": t("settings.dose.removeRow") }, "×")));
    ratioBody.append(tr);
  };
  d.ratios.forEach(addRatio);

  const save = async (e) => {
    e.preventDefault();
    let previous="";
    for (const part of MEAL_PARTS) {
      const {enabled,from,to}=windows[part];
      if (!from.value || !to.value || from.value>=to.value || (enabled.checked && from.value<previous)) {
        msg.replaceChildren(notice(t("settings.mealTimesError"),"error"));
        msg.scrollIntoView({block:"center"});
        return;
      }
      if(enabled.checked)previous=to.value;
    }
    const body = {
      fastingFrom: f.fastingFrom.value, fastingTo: f.fastingTo.value,
      windowHours: numVal(f.windowHours), bigRise: delta(f.bigRise), overlapHours: numVal(f.overlapHours), rapidActionHours: numVal(f.rapidActionHours),
      lunchWalkMinutes: numVal(f.lunchWalkMinutes),
      includeLibreCarbsInsulin: f.includeLibre.checked, prefillMeals: f.prefill.checked, nutritionCheck: f.nutrition.checked, sourceCheck: f.sources.checked,
      defaultMeals: Object.fromEntries(Object.entries(dm).map(([k, v]) => [k, v.value || null])),
      mealWindows:Object.fromEntries(MEAL_PARTS.map(p=>[p,{enabled:windows[p].enabled.checked,from:windows[p].from.value,to:windows[p].to.value}])),
      basalSchedule: {
        enabled: basal.enabled.checked, insulinTypeId: basal.type.value ? Number(basal.type.value) : original?.id??null,
        units: numVal(basal.units), time: basal.time.value,
      },
      dose: {
        enabled: dose.enabled.checked, targetGlucose: level(dose.target), roundTo: Number(dose.roundTo.value), maxDose: numVal(dose.max),
        negativeCorrection: dose.neg.checked,
        ratios: [...ratioBody.children].map((tr) => {
          const [from, kh, cf] = tr.querySelectorAll("input");
          return { from: from.value, carbRatio: numVal(kh), correction: delta(cf) };
        }).filter((x) => x.from),
      },
    };
    // The language and unit pickers sit in their own card, but people expect this button to save them too.
    const prefs = { language: langSel.value, glucoseUnit: unitSel.value };
    const prefsChanged = prefs.language !== getLang() || prefs.glucoseUnit !== getUnit();
    try {
      await send("PUT", "/api/v1/settings", { ...body, ...prefs });
      invalidateRef();
      if (prefsChanged) {
        // The app re-renders this screen in the new language; the flag lets the new render confirm the save.
        sessionStorage.setItem(SAVED_FLAG, "1");
        await setPrefs(prefs);
        if (root.isConnected && !root.querySelector(".settings-saved .notice")) await settingsView(root);
        return;
      }
      msg.replaceChildren(notice(t("settings.saved"), "ok"));
    } catch (x) {
      msg.replaceChildren(notice(insulinError(x)??x.message, "error"));
    }
    msg.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const check = (key, input, label, hint) => {
    input.id = `set-${key}`;
    return h("div", { class: "toolbar", style: "align-items:flex-start;gap:8px" },
      h("label", { class: "toolbar set-check", for: input.id, style: "align-items:flex-start;gap:8px" }, input,
        h("span", {}, h("b", {}, label), hint ? h("div", { class: "muted small" }, hint) : null)),
      info(`settings.${key}`, label));
  };

  const ratiosHint = h("p", { class: "muted small" });
  const updateHint = settings => {
    ratiosHint.textContent = t("settings.dose.ratiosHint", { cf: gdiff(2), unit, low: glu(settings.low) });
  };
  updateHint(s);
  const limits = glucosePreferences(s, updateHint);
  root.replaceChildren(
    pageHead(t("settings.kicker"), t("settings.title"), t("settings.intro")),
    screenIntro("settings") ?? "",
    limits,
    suuntoCard(sync,params.get("suunto")) ?? "",
    garminCard(garmin) ?? "",
    mainWatchCard(watches) ?? "",
    screenSettings(),
    mealPreferences(s.mealAssistant,ai.providers),
    screenUseCard(),
    portionSettings(profile),
    h("div", { style: "height:16px" }),
    h("form", { onsubmit: savePrefs, class: "card" },
      heading("h2", "settings.prefs.title", "settings.prefs"),
      themePicker(),
      h("p", { class: "muted small" }, t("common.theme.hint")),
      h("div", { class: "form-grid" }, field("language", t("settings.prefs.language"), langSel), field("unit", t("settings.prefs.unit"), unitSel)),
      h("p", { class: "muted small" }, t("settings.prefs.hint")),
      prefsMsg,
      h("div", {}, h("button", { class: "btn secondary", type: "submit" }, t("settings.prefs.save")))),
    h("div", { style: "height:16px" }),
    h("form", { onsubmit: save, class: "stack" },
      h("section", { class: "card" }, heading("h2", "settings.analysis.title", "settings.analysis"),
        h("div", { class: "form-grid" },
          field("fastingFrom", t("settings.analysis.fastingFrom"), f.fastingFrom), field("fastingTo", t("settings.analysis.fastingTo"), f.fastingTo),
          field("windowHours", t("settings.analysis.windowHours"), f.windowHours), field("bigRise", t("settings.analysis.bigRise", { unit }), f.bigRise),
          field("overlapHours", t("settings.analysis.overlapHours"), f.overlapHours), field("rapidActionHours", t("settings.analysis.rapidActionHours"), f.rapidActionHours),
          field("lunchWalkMinutes", t("settings.analysis.lunchWalkMinutes"), f.lunchWalkMinutes)),
        h("p", { class: "small muted" }, t("settings.analysis.lunchWalkHint")),
        h("div", { style: "margin-top:12px", class: "stack" },
          check("includeLibre", f.includeLibre, t("settings.analysis.includeLibre"), t("settings.analysis.includeLibreHint")),
          check("prefill", f.prefill, t("settings.analysis.prefill"), t("settings.analysis.prefillHint")),
          check("nutrition", f.nutrition, t("settings.analysis.nutrition"), t("settings.analysis.nutritionHint")),
          check("sources", f.sources, t("settings.analysis.sources"), t("settings.analysis.sourcesHint")))),
      h("section", { class: "card" }, heading("h2", "settings.defaultMeals.title", "settings.defaultMeals"),
        h("p",{class:"small muted"},t("settings.mealWindows")),
        h("div", { class: "fp-meal-settings" }, MEAL_PARTS.map(p=>h("div",{},
          field(`meal-${p}`,dayPartLabel(p),dm[p]),
          h("label",{class:"check"},windows[p].enabled,t("settings.mealSuggest")),
          windows[p].empty,
          h("div",{class:"fp-times"},["from","to"].map(k=>h("label",{class:"field"},t("settings.meal"+k),
            windows[p][k]))))))),
      h("section", { class: "card" }, heading("h2", "settings.basal.title", "settings.basal"),
        h("p", { class: "muted small" }, t("settings.basal.lead")),
        h("div", { style: "margin:12px 0" }, check("basalEnabled", basal.enabled, t("settings.basal.enabled"), t("settings.basal.enabledHint"))),
        h("div", { class: "form-grid" },
          field("basalType", t("settings.basal.type"), basal.type), field("basalUnits", t("settings.basal.units"), basal.units),
          field("basalTime", t("settings.basal.time"), basal.time)),
        original?h("p",{class:"small"},original.name+" · "+P("archival")):null,
        basalTypes.length?null:availableTypes(r).length?h("p",{},t("settings.basal.noTypes")," ",h("a",{href:"#/insuline"},P("manage"))):emptyTypes(r)),
      agreementSection(r),
      h("section", { class: "card" }, heading("h2", "settings.dose.title", "settings.dose"),
        notice(t("logbook.reviewPause")), notice(t("settings.dose.notice")),
        h("div", { style: "margin:12px 0" }, check("doseEnabled", dose.enabled, t("settings.dose.enabled"))),
        h("div", { class: "form-grid" },
          field("doseTarget", t("settings.dose.target", { unit }), dose.target), field("roundTo", t("settings.dose.roundTo"), dose.roundTo),
          field("maxDose", t("settings.dose.max"), dose.max)),
        h("div", { style: "margin-top:12px" }, check("negativeCorrection", dose.neg, t("settings.dose.negative"), t("settings.dose.negativeHint"))),
        h("h3", { style: "margin-top:16px" }, t("settings.dose.ratiosTitle"), " ", info("settings.ratios")),
        h("div", { class: "table-wrap" }, h("table", { class: "data" },
          h("thead", {}, h("tr", {},
            h("th", {}, t("settings.dose.col.from")),
            h("th", {}, t("settings.dose.col.carbRatio"), " ", info("settings.carbRatio")),
            h("th", {}, t("settings.dose.col.correction", { unit }), " ", info("settings.correction")),
            h("th", {}))), ratioBody)),
        h("div", { class: "actions", style: "margin-top:8px" }, h("button", { class: "btn secondary small", type: "button", onclick: () => addRatio(null) }, t("settings.dose.addRow"))),
        ratiosHint),
      msg,
      h("div", {}, h("button", { class: "btn", type: "submit" }, t("settings.save")))));
  if(location.hash.includes("section=insulin"))root.querySelector("#set-basalEnabled")?.scrollIntoView({block:"center"});
  if (params.get("section") === "glucose") limits.scrollIntoView({ block: "start" });
  if(params.get("section")==="screen")root.querySelector(".gp-screen-settings")?.scrollIntoView({block:"start"});
}
