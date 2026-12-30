import { P,availableTypes,emptyTypes,insulinError,linkButton } from "./meal-insulin.js";
// Quick log (plan S1): one sheet, reachable from every screen, that saves the common entries in at most
// three taps. Time defaults to now. A meal, insulin or factor becomes a logbook entry (same API and
// validation as the full editor); a feeling or a note becomes a journal entry. Exercise is not here:
// it comes from Suunto and Libre, and the logbook editor still takes it by hand. Nothing is advised
// here: the meal form only adds up carbs, the opt-in dose helper stays in the Logboek.
import {purposeLabel,purposeField,lang} from "../food-purpose.js"
import { panel, icon } from "../panel.js";
import { savedMoment } from "./moment-actions.js";
import { dayFields } from "./day-fields.js";
import { mealFromText } from "../dictation.js";
import { I } from "./insights.js";
import { h, get, send, notice, numVal, todayLocal, nowHHMM, n } from "../lib.js";
import { t, locale } from "../i18n.js";
import { ref, invalidateRef } from "../ref.js";
import { fold } from "../combobox.js";
import { assistantButton } from "./meal-entry.js";
import { mealSnap } from "./meal-snap.js";
import { effectClass, factorMatches, byUse } from "../factors.js";

export const QUICK_TYPES = ["meal", "insulin", "factor", "feeling", "weight", "note", "dextrose"];
const TYPES = QUICK_TYPES;
/** Day part (code) -> stored logbook moment (Dutch value, as in the logbook editor). */
export const PART_MOMENT = { breakfast: "Voor ontbijt", lunch: "Voor lunch", dinner: "Voor avondeten", snack: "Tussendoor" };
/** Same boundaries as src/analytics/compute.ts dayPart. */
export function dayPartAt(hhmm) {
  const [hh, mm] = String(hhmm).split(":").map(Number);
  const x = hh + (mm || 0) / 60;
  if (!(x >= 0)) return "snack";
  if (x < 5) return "snack";
  if (x < 10.5) return "breakfast";
  if (x < 15) return "lunch";
  if (x >= 16.5 && x < 20.5) return "dinner";
  return "snack";
}
let open = null;

function close() {
  open?.close();
}

/** Stepper: big - and + buttons around a decimal input (pen step for insulin, 5 g for carbs). */
function stepper(input, step, min = 0, fallback = () => 0) {
  const bump = (d) => {
    const v = numVal(input);
    const next = Math.max(min, Math.round(((typeof v === "number" ? v : fallback()) + d) * 100) / 100);
    input.value = n(next, Number.isInteger(next) ? 0 : 1);
    input.dispatchEvent(new Event("input"));
  };
  return h("div", { class: "stepper" },
    h("button", { class: "btn secondary", type: "button", onclick: () => bump(-step), "aria-label": t("today.quick.less") }, "−"),
    input,
    h("button", { class: "btn secondary", type: "button", onclick: () => bump(step), "aria-label": t("today.quick.more") }, "+"));
}

/**
 * @param onSaved called after a save
 * @param initialType one of QUICK_TYPES
 * @param preset optional { factorId } to open the factor form with that factor chosen, or { text, part } for a spoken meal
 */
export async function openQuickLog(onSaved, initialType = "meal", preset = {}) {
  if (open?.dialog.open) return;
  const r = await ref(true).catch(() => ({ meals: [], insulins: [], factors: [] }));
  if (open?.dialog.open) return;
  r.factors ??= [];
  const date = h("input", { type: "date", value: preset.date || todayLocal(), "aria-label": t("today.quick.date") });
  const time = h("input", { type: "time", value: preset.time || (date.value === todayLocal() ? nowHHMM() : "12:00"), "aria-label": t("today.quick.time") });
  const day = dayFields(date,time);
  const msg = h("div", { role: "status" });
  const body = h("div", { class: "quick-body" });
  let type = TYPES.includes(initialType) ? initialType : "meal";
  let collect = () => null;

  const insulinOrder=availableTypes(r);
  const linked=()=>{invalidateRef();close();onSaved?.();savedMoment(P("saved"))};

  const label = (text, control) => h("label", { class: "field" }, text, control);
  let dictated = null;
  const forms = {
    meal() {
      // Day part from the time; changing the time moves it along until the user picks one themselves.
      let part = preset.meal?.part ?? preset.part ?? dayPartAt(time.value);
      let partTouched = !!(preset.meal || preset.part);
      const partBar = h("div", { class: "seg", role: "group", "aria-label": t("today.quick.dayPart") },
        ["breakfast", "lunch", "dinner", "snack"].map((p) => h("button", {
          type: "button", "aria-pressed": String(p === part),
          onclick: () => { partTouched = true; setPart(p); },
        }, t(`common.dayPart.${p}`))));
      function setPart(p) {
        part = p;
        for (const [i, b] of [...partBar.children].entries()) b.setAttribute("aria-pressed", String(["breakfast", "lunch", "dinner", "snack"][i] === p));
      }
      time.oninput = () => { if (!partTouched) setPart(dayPartAt(time.value)); };

      let mealId = dictated?.meal.id ?? preset.meal?.id ?? null;
      const portion = h("input", { inputmode: "decimal", value: String(dictated?.portion ?? 1).replace(".", t("body.decimal")) });
      dictated = null;
      const carbs = h("input", { inputmode: "decimal", placeholder: t("today.quick.carbsPlaceholder") });
      const search = h("input", { type: "search", placeholder: t("today.quick.mealSearch"), "aria-label": t("today.quick.mealSearch"), autocomplete: "off" });
      const chips = h("div", { class: "chips", role: "group", "aria-label": t("today.quick.meals") });
      const total = h("p", { class: "small muted", "aria-live": "polite" });
      const selected=h("strong",{class:"fp-selected"});
      const portionField = label(t("today.quick.portion"), stepper(portion, 0.5, 0.5));
      // Favourites, then the most recent, then the rest by name.
      const ordered = () => [...r.meals].sort((a, b) => (b.favorite - a.favorite) || (b.lastUsedUtc ?? 0) - (a.lastUsedUtc ?? 0) || a.name.localeCompare(b.name));
      const chosen = () => r.meals.find((m) => m.id === mealId) ?? null;
      function renderChips() {
        const q = fold(search.value);
        // Name or ingredient: "brood" also finds "Lunch 2 boterhammen kaas" via its bread.
        const list = ordered().filter((m) => !q || fold(m.name).includes(q) || (m.items ?? []).some((i) => fold(i.ingredient ?? "").includes(q)));
        const shown = list.slice(0, q ? 12 : 8);
        if (mealId !== null && !shown.some((m) => m.id === mealId) && chosen()) shown.unshift(chosen());
        chips.replaceChildren(...shown.map((m) => h("button", {
          type: "button", class: "chip", "aria-pressed": String(m.id === mealId),
          onclick: () => { mealId = mealId === m.id ? null : m.id; renderChips(); refreshTotal(); },
        }, m.favorite ? `♥ ${m.name}` : m.name)),
          ...(shown.length ? [] : [h("span", { class: "small muted" }, r.meals.length ? t("today.quick.noMealMatch") : t("today.quick.noMeals"))]));
      }
      let snap = null;
      function refreshTotal() {
        if (snap?.active()) {
          const extra = numVal(carbs);
          const sum = (snap.carbs() ?? 0) + (typeof extra === "number" ? extra : 0);
          total.textContent = typeof extra === "number" ? t("today.quick.carbsTotal", { carbs: n(sum, 0) }) : "";
          return;
        }
        const m = chosen();
        selected.textContent=m?.name??"";
        selected.hidden=!m;
        portionField.hidden = !m;
        const p = numVal(portion);
        const extra = numVal(carbs);
        const fromMeal = m ? m.carbs * (typeof p === "number" ? p : 1) : 0;
        const sum = fromMeal + (typeof extra === "number" ? extra : 0);
        total.textContent = m || typeof extra === "number"
          ? t(m?.unknownItems ? "today.quick.carbsTotalAtLeast" : "today.quick.carbsTotal", { carbs: n(sum, 0) })
          : "";
      }
      search.addEventListener("input", renderChips);
      portion.addEventListener("input", refreshTotal);
      carbs.addEventListener("input", refreshTotal);
      renderChips();
      refreshTotal();
      const compose = assistantButton((meal) => {
        if (!body.isConnected) return;
        r.meals.unshift({ favorite: false, lastUsedUtc: Date.now(), unknownItems: 0, ...meal });
        mealId = meal.id;
        portion.value = "1";
        search.value = "";
        renderChips();
        refreshTotal();
      }, true);
      // Photo + text first: the quickest way to log something new. Earlier meals below.
      const earlier = h("div", { class: "quick-search" },
        h("h3", { class: "snap-title" }, t(preset.meal?"today.quick.meals":"today.quick.snap.earlier")), search, chips);
      const assistant = h("p", { class: "small muted" }, compose, " ", t("today.quick.composeHint"));
      // While a photo meal is shown, its own list is the only place to change amounts.
      const carbsField = label(t("today.quick.carbs"), stepper(carbs, 5));
      snap = mealSnap(() => {
        const on = snap.active();
        earlier.hidden = assistant.hidden = carbsField.hidden = on;
        if (on) carbs.value = "";
        if (on) { mealId = null; portionField.hidden = selected.hidden = true; }
        refreshTotal();
      }, r.meals, preset.text);
      const purpose=purposeField(), phase=h("select",{},h("option",{value:""},"–"),["before","during","after"].map(p=>h("option",{value:p},t("logbook.sportPhase."+p))))
      const kind = h("select", { "aria-label": t("today.quick.insulinType") },
        h("option", { value: "" }, I("selectType")), insulinOrder.map(x => h("option", { value: x.id }, x.name)));
      const amount = h("input", { inputmode: "decimal", placeholder: "–", autocomplete: "off", "aria-label": t("today.quick.units") });
      const note = h("textarea", { rows: 2, maxlength: 500, placeholder: I("dictate"), "aria-label": t("today.quick.note") });
      const extras = h("details", { class: "gp-extras" }, h("summary", {}, I("extras")),
        h("div",{class:"gp-combine"},label(purposeLabel(),purpose),label(lang("Rond de training","Training phase"),phase)),
        insulinOrder.length ? h("div", { class: "gp-combine" }, label(t("today.quick.insulinType"), kind),
          label(t("today.quick.units"), amount)) : null,
        label(t("today.quick.note"), note), h("p", { class: "small muted" }, I("dictationHelp")));
      // Keep recorded insulin visible if the optional fields are collapsed.
      function updateSummary() {
        const label = kind.selectedOptions[0]?.textContent;
        const units = amount.value.trim();
        const fields = [purpose, phase].filter(field => field.value).map(field => field.selectedOptions[0]?.textContent);
        if (kind.value || units) fields.push(kind.value ? label : I("selectType"), (units || "–") + " " + t("common.unit.insulin"));
        extras.querySelector("summary").textContent = fields.join(" · ") || I("extras");
      }
      purpose.addEventListener("change", updateSummary);
      phase.addEventListener("change", updateSummary);
      kind.addEventListener("change", updateSummary);
      amount.addEventListener("input", updateSummary);
      function extrasValue() {
        const u = numVal(amount);
        if ((kind.value || amount.value.trim()) && (!kind.value || typeof u !== "number" || u <= 0 || u > 100)) {
          extras.open = true;
          return null;
        }
        return { nutritionPurpose:purpose.value||null,sportPhase:phase.value||null,...(kind.value ? { insulinTypeId: Number(kind.value), insulinUnits: u } : {}), note: note.value.trim() || null };
      }
      const quickSave = get("/api/v1/settings").then((s) => s.mealAssistant?.quickSave === true).catch(() => false);
      collect = () => {
        const extra = numVal(carbs);
        const info = extrasValue();
        if (!info) return { error: I("invalidPair") };
        if (snap.active()) {
          const problem = snap.problem();
          if (problem) return { error: problem };
          return {
            prepare: async () => {
              // If the meal was saved but the log entry failed, a retry only logs it.
              const meal = await snap.save(await quickSave);
              const skipped = snap.skipped();
              return {
                logbook: {
                  moment: PART_MOMENT[part], mealId: meal.id, portion: 1, carbsExtra: extra,
                  ...info, note: [info.note, skipped.length ? t("today.quick.snap.skippedNote", { items: skipped.join(", ") }).slice(0, 495) : ""].filter(Boolean).join(" · ") || null
                }
              };
            }
          };
        }
        if (mealId === null && extra === null) return { error: t("today.quick.needMealOrCarbs") };
        const prompt = preset.meal;
        const guard = prompt && prompt.id===mealId && part===prompt.part && date.value===prompt.date;
        return { logbook: { ...info, moment: PART_MOMENT[part], mealId, portion: mealId ? numVal(portion) : null, carbsExtra: extra,
          ...(guard?{mealPrompt:part}:{}) } };
      };
      const link=linkButton(()=>({date:date.value,time:time.value,mealId,portion:numVal(portion),carbsExtra:numVal(carbs),
        moment:PART_MOMENT[part],sportPhase:phase.value||null,nutritionPurpose:purpose.value||null,note:note.value}),linked);
      return preset.meal ? [partBar, selected, portionField, total,link,
        h("details",{class:"gp-extras"},h("summary",{},t("today.prompt.other")),earlier),
        carbsField, extras] : [partBar,link,snap.box,earlier,portionField,carbsField,total,extras,assistant];
    },
    insulin() {
      const sel = h("select", {},h("option",{value:""},P("choose")),insulinOrder.map((x) => h("option", { value: x.id }, x.name)));
      const units = h("input", { inputmode: "decimal", placeholder: "0" });
      collect = () => {
        const u = numVal(units);
        if (!sel.value || typeof u !== "number" || u <= 0) return { error: t("today.quick.needUnits") };
        return { logbook: { insulinTypeId: Number(sel.value), insulinUnits: u } };
      };
      const link=linkButton(()=>({injectionFirst:true,date:date.value,time:time.value,insulinTypeId:sel.value}),linked);
      return insulinOrder.length
        ? [label(t("today.quick.insulinType"),sel), label(t("today.quick.units"),stepper(units,0.5)),link]
        : [emptyTypes(r,close),link];
    },
    factor() {
      // One typed registration per selected factor. Keep saved items out of a partial retry.
      const picked = new Set(preset.factorId ? [Number(preset.factorId)] : []);
      const duration = h("input",{type:"number",min:1,max:2880,inputmode:"numeric",placeholder:"–"});
      const durationField=label(I("factor.duration"),duration);
      const syncDuration=()=>{ durationField.hidden=day.active(); duration.disabled=day.active(); };
      day.show(true,false,r.factors.some(f=>picked.has(f.id)&&f.code==="illness"));
      day.toggle.addEventListener("change",syncDuration);
      syncDuration();
      let category = "";
      let showAll = false;
      const search = h("input", { type: "search", placeholder: t("today.quick.factorSearch"), "aria-label": t("today.quick.factorSearch"), autocomplete: "off" });
      const cats = [...new Set(r.factors.map((f) => f.category))];
      const catBar = h("div", { class: "chips small-chips", role: "group", "aria-label": t("today.quick.factorCategory") });
      const chips = h("div", { class: "chips", role: "group", "aria-label": t("today.quick.factors") });
      const more = h("div", {});
      const note = h("input", { placeholder: t("today.quick.factorNotePlaceholder"), maxlength: 377 });
      const addMsg = h("div", { role: "status" });
      function renderCats() {
        catBar.replaceChildren(...["", ...cats].map((c) => h("button", {
          type: "button", class: "chip", "aria-pressed": String(c === category),
          onclick: () => { category = c; renderCats(); renderChips(); },
        }, c || t("today.quick.allCategories"))));
      }
      function renderChips() {
        const q = search.value.trim();
        const list = byUse(r.factors).filter((f) => (!category || f.category === category) && factorMatches(f, q));
        const limit = showAll || q || category ? list.length : 10;
        const shown = list.slice(0, limit);
        for (const id of picked) if (!shown.some((f) => f.id === id)) { const f = r.factors.find((x) => x.id === id); if (f) shown.unshift(f); }
        chips.replaceChildren(...shown.map((f) => h("button", {
          type: "button", class: `chip factor-chip ${effectClass(f.effect)}`, "aria-pressed": String(picked.has(f.id)), title: f.effect ?? "",
          onclick: () => {
            picked.has(f.id) ? picked.delete(f.id) : picked.add(f.id);
            if(f.code==="illness"){ day.show(true,false,picked.has(f.id)); syncDuration(); }
            renderChips();
          },
        }, f.name)));
        const exact = r.factors.some((f) => fold(f.name) === fold(q));
        more.replaceChildren(
          list.length > limit ? h("button", { type: "button", class: "btn ghost small", onclick: () => { showAll = true; renderChips(); } }, t("today.quick.showAllFactors", { count: list.length })) : "",
          !list.length ? h("p", { class: "small muted" }, t("today.quick.noFactorMatch")) : "",
          q && !exact ? h("button", { type: "button", class: "btn secondary small", onclick: () => addOwn(q) }, t("today.quick.addFactor", { name: q })) : "");
      }
      async function addOwn(name) {
        try {
          const { id } = await send("POST", "/api/v1/factors", { category: t("today.quick.ownCategory"), name });
          r.factors.push({ id, name, category: t("today.quick.ownCategory"), effect: null, origin: "user", timesLogged: 0, lastLoggedUtc: null });
          if (!cats.includes(t("today.quick.ownCategory"))) { cats.push(t("today.quick.ownCategory")); renderCats(); }
          invalidateRef();
          picked.add(id);
          search.value = "";
          renderChips();
        } catch (err) {
          addMsg.replaceChildren(notice(err.message, "error"));
        }
      }
      search.addEventListener("input", renderChips);
      renderCats();
      renderChips();
      collect = () => {
        if (!picked.size) return { error: t("today.quick.needFactor") };
        const text = note.value.trim() || null;
        // Same typed journal records as the health shortcuts. No duplicate log_entry.
        return {
          factors: [...picked].map((id,i)=>{
            const f=r.factors.find(x=>x.id===id);
            const fields=f.code==="illness"?{kind:"symptom",condition:"illness"}:f.code==="stress"?{kind:"stress"}:
              f.code==="alcohol"?{kind:"note",topic:"alcohol"}:{kind:"note",factorId:id};
            return {id,entry:{...fields,text:[f.name,i===0?text:null].filter(Boolean).join(" · "),
              ...(!day.active()&&duration.value?{durationMin:Number(duration.value)}:{})}};
          }),
          saved:id=>{picked.delete(id);note.value="";renderChips();},
        };
      };
      return [
        search, catBar, chips, more, addMsg,
        day.toggle,durationField,
        label(t("today.quick.note"), note),
        h("p", { class: "small muted" }, t("today.quick.factorHint"), " ", h("a", { href: "#/factoren", onclick: close }, t("today.quick.factorsLink"))),
      ];
    },
    feeling() {
      const scale = (name) => {
        let value = null;
        const group = h("div", { class: "chips scale", role: "group", "aria-label": t(`today.quick.${name}`) },
          [1, 2, 3, 4, 5].map((v) => h("button", {
            type: "button", class: "chip", "aria-pressed": "false",
            onclick: (e) => {
              value = v;
              for (const c of group.children) c.setAttribute("aria-pressed", String(c === e.currentTarget));
            },
          }, String(v))));
        return { group, get: () => value };
      };
      const score = scale("wellbeing");
      const energy = scale("energy");
      const note = h("input", { placeholder: t("today.quick.notePlaceholder"), maxlength: 500 });
      collect = () => {
        if (score.get() === null && energy.get() === null) return { error: t("today.quick.needScore") };
        return { journal: { kind: "wellbeing", score: score.get(), energy: energy.get(), text: note.value.trim() } };
      };
      return [
        h("div", {}, h("p", { class: "small" }, t("today.quick.wellbeing"), h("span", { class: "muted" }, ` ${t("today.quick.scaleHint")}`)), score.group),
        h("div", {}, h("p", { class: "small" }, t("today.quick.energy")), energy.group),
        label(t("today.quick.note"), note),
      ];
    },
    weight() {
      // Just the number; body composition goes through the Lichaam screen (link below). Same device as last time.
      const kg = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "kg" });
      collect = () => {
        const v = numVal(kg);
        if (v === null) return { error: t("today.quick.needWeight") };
        return { journal: { kind: "weight", weightKg: v, device: localStorage.getItem("glidepath.body.device") || null } };
      };
      return [
        label(t("today.quick.weight"), kg),
        h("p", { class: "small" }, h("a", { href: "#/lichaam?new=1", onclick: () => close() }, t("today.quick.weightMore"))),
      ];
    },
    dextrose() {
      // The count is always the user's own: no default, no suggestion.
      const count = h("input", { inputmode: "decimal", autocomplete: "off", placeholder: "–", "aria-label": t("today.quick.dextrose.count") });
      const purpose = purposeField("correction");
      const total = h("p", { class: "small muted", "aria-live": "polite" });
      const tablet = r.dextrose;
      const refresh = () => {
        const x = numVal(count);
        total.textContent = !tablet ? "" : typeof x === "number" && x > 0
          ? t("today.quick.dextrose.total", { carbs: n(x * tablet.carbs, 1), grams: n(tablet.grams, 0) })
          : t("today.quick.dextrose.perTablet", { grams: n(tablet.grams, 0) });
      };
      count.addEventListener("input", () => { msg.replaceChildren(); refresh(); });
      refresh();
      collect = () => {
        const x = numVal(count);
        if (typeof x !== "number" || x < 0.5 || x > 30 || !Number.isInteger(x * 2)) return { error: t("today.quick.dextrose.need") };
        return { logbook: { moment: PART_MOMENT.snack, dextroseTablets: x, nutritionPurpose: purpose.value || null } };
      };
      return [h("div", { class: "field" }, t("today.quick.dextrose.count"), stepper(count, 1, 1)), total, label(purposeLabel(), purpose)];
    },
    note() {
      const text = h("textarea", { rows: 3, maxlength: 500, placeholder: I("dictate") });
      collect = () => (text.value.trim() ? { journal: { kind: "note", text: text.value.trim() } } : { error: t("today.quick.needText") });
      const suggestion = h("div", { role: "status" });
      text.addEventListener("input", () => {
        const result = mealFromText(text.value, r.meals);
        suggestion.replaceChildren();
        if (!result) return;
        suggestion.append(h("button", {
          type: "button", class: "btn secondary gp-voice", onclick: () => {
            dictated = result;
            show("meal");
            body.querySelector(".chip[aria-pressed=true]")?.scrollIntoView({ block: "center" });
          }
        }, I("asMeal", { name: result.meal.name, portion: result.portion.toLocaleString(locale()) })));
      });
      return [label(t("today.quick.note"), text), day.toggle, suggestion, h("p", { class: "small muted" }, I("dictationHelp")),
      r.meals.length ? h("p", { class: "small muted" }, I("example", { meal: r.meals[0].name })) : null];
    },
  };

  function show(k) {
    type = k;
    day.show(type==="note",false,false);
    more.hidden = ["note", "feeling", "weight"].includes(type);
    const link = () => { more.href = "#/logboek?new=1&date=" + (date.value || todayLocal()); };
    date.onchange = link;
    link();
    sheet.heading.textContent = t(`today.quick.type.${type}`);
    form.querySelector(".gp-quick-fields").scrollTop = 0;
    sheet.dialog.setAttribute("aria-label", sheet.heading.textContent);
    msg.replaceChildren();
    time.oninput = null;
    body.replaceChildren(...forms[k]().filter(Boolean));
  }

  const saveBtn = h("button", { class: "btn", type: "submit" }, t("common.save"));
  const save = async (e) => {
    e.preventDefault();
    if (saveBtn.disabled) return;
    let out = collect();
    if (!out || out.error) {
      msg.replaceChildren(notice(out?.error ?? t("today.quick.needText"), "error"));
      msg.scrollIntoView({ block: "center" });
      return;
    }
    if (!date.value || (!day.active() && !time.value)) {
      msg.replaceChildren(notice(t("today.quick.needTime"), "error"));
      return;
    }
    const submitted = { date: date.value, ...day.values() };
    saveBtn.disabled = true;
    form.setAttribute("aria-busy", "true");
    for (const element of [sheet.head, body, date, time, more]) element.inert = true;
    try {
      // A new meal from photo + text is saved first, then logged like any chosen meal.
      if (out.prepare) out = await out.prepare();
      let target;
      if (out.factors) {
        for (const {id,entry} of out.factors) {
          const result = await send("POST", "/api/v1/journal", { ...submitted, ...entry });
          if (out.factors.length === 1) target = { store:"journal", ...result };
          invalidateRef();
          out.saved(id);
        }
      } else {
        const store = out.logbook ? "logbook" : "journal";
        const result = await send("POST", "/api/v1/" + store, { ...submitted, ...(out.logbook ?? out.journal) });
        target = { store, ...result };
      }
      invalidateRef();
      form.removeAttribute("aria-busy");
      close();
      onSaved?.();
      savedMoment(t("today.quick.saved", { what: t(`today.quick.type.${type}`) }), target, submitted.allDay ? t("journal.allDay") : submitted.time, onSaved);
    } catch (err) {
      msg.replaceChildren(notice(insulinError(err)??(err.status===409 && preset.meal ? t("today.prompt.changed") : err.message), "error"));
      msg.scrollIntoView({ block: "center" });
      saveBtn.disabled = false;
      form.removeAttribute("aria-busy");
      for (const element of [sheet.head, body, date, time, more]) element.inert = false;
    }
  };

  const more = h("a", { class: "btn secondary", onclick: close }, t("today.quick.fullEditor"));
  const form = h("form", { class: "quick", onsubmit: save },
    h("div", { class: "gp-quick-fields" }, body, h("div", { class: "quick-when" }, date, time), day.period,
      h("p", { class: "small muted" }, t("today.quick.hint")), msg),
    h("div", { class: "quick-actions" }, saveBtn, more));
  const sheet = panel(t("nav.quickLogLong"), "gp-log-form", () => form.getAttribute("aria-busy") === "true");
  if (preset.onBack) sheet.head.prepend(h("button", {
    class: "gp-icon-btn", type: "button", "aria-label": t("nav.chooseLog"),
    onclick: () => { if (!saveBtn.disabled) { close(); preset.onBack(); } }
  }, icon("back")));
  sheet.content.append(form);
  sheet.dialog.addEventListener("close", () => { if (open === sheet) open = null; });
  open = sheet;
  show(type);
  sheet.open();
}

