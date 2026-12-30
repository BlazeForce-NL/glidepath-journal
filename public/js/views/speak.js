// Say or type several things at once, check the proposals, then save. The microphone is the one on the phone's
// keyboard, so Glidepath records no sound. Nothing is saved before the button at the bottom is pressed.
import { h, send, t, notice, numVal, todayLocal, nowHHMM } from "../lib.js";
import { panel, icon } from "../panel.js";
import { ref, invalidateRef } from "../ref.js";
import { proposals } from "../speak.js";
import { openQuickLog, dayPartAt, PART_MOMENT } from "./quicklog.js";
import { savedMoment } from "./moment-actions.js";

const S = (key, params) => t("plan.speak." + key, params);
const shift = (date, days) => { const d = new Date(date + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
const minuteOf = hhmm => { const [a, b] = hhmm.split(":").map(Number); return a * 60 + b; };
const hhmm = m => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");

export async function openSpeak(saved, { date = todayLocal(), back, start } = {}) {
  const sheet = panel(S("title"), "gp-log-form", () => busy);
  let busy = false, rows = [];
  const text = h("textarea", { rows:4, maxlength:600, placeholder:S("placeholder"), "aria-label":S("label") });
  const make = h("button", { type:"button", class:"btn", onclick:() => propose() }, S("make"));
  const list = h("div", { class:"speak-list" });
  const msg = h("div", { role:"status" });
  const save = h("button", { type:"button", class:"btn", hidden:true, onclick:() => store() });
  if (back) sheet.head.prepend(h("button", { type:"button", class:"gp-icon-btn", "aria-label":t("nav.chooseLog"),
    onclick:() => { if (!busy) { sheet.close(); back(); } } }, icon("back")));
  sheet.content.append(h("label", { class:"field" }, S("label"), text), h("p", { class:"small muted" }, S("hint")), make, list, msg,
    h("div", { class:"actions" }, save));
  const reference = ref(true).catch(() => ({ meals:[], insulins:[] }));
  sheet.open(text);

  const input = (label, props) => { const el = h("input", props); return { el, field:h("label", { class:"field" }, label, el) }; };
  const number = (key, v, max) => input(S(key), { inputmode:"decimal", autocomplete:"off", value:v == null ? "" : String(v).replace(".", t("body.decimal")), "data-max":max });
  const need = (el, min, max) => { const v = numVal(el); if (typeof v !== "number" || v < min || v > max) { el.focus(); throw new Error(S("range", { min, max })); } return v; };

  /** `later` = saves nothing here: its own form opens after the other items are saved. */
  function item(type, body, detail, fields, later = false) {
    const on = h("input", { type:"checkbox", checked:true, onchange:label });
    const el = h("section", { class:"card speak-item" }, h("label", { class:"check" }, on, h("strong", {}, S("type." + type))),
      detail ? h("p", { class:"small muted" }, detail) : null, fields ? h("div", { class:"plan-fields" }, fields) : null);
    rows.push({ on, body, el, later });
    return el;
  }

  function card(p) {
    if (p.type === "insulin" || p.type === "medication")
      return item(p.type, () => ({ form:p.type }), S("ownForm"), null, true);
    const from = p.time ?? (date === todayLocal() ? hhmm(Math.max(0, minuteOf(nowHHMM()) - (p.type === "exercise" ? p.minutes ?? 0 : 0))) : "12:00");
    const day = input(t("today.quick.date"), { type:"date", value:p.yesterday ? shift(todayLocal(), -1) : date, max:todayLocal() });
    const time = input(t(p.type === "exercise" ? "plan.speak.startTime" : "today.quick.time"), { type:"time", value:from });
    const when = () => {
      if (!day.el.value || !time.el.value) throw new Error(t("today.quick.needTime"));
      if (day.el.value + time.el.value > todayLocal() + nowHHMM()) { time.el.focus(); throw new Error(S("future")); }
      return { date:day.el.value, time:time.el.value };
    };
    let fields = [], body, detail = null;
    const journal = make => () => ({ path:"journal", body:{ ...when(), ...make() } });
    if (p.type === "meal") {
      const part = () => p.part ?? dayPartAt(time.el.value);
      if (p.saved) {
        const portion = number("portion", p.saved.portion);
        fields = [portion.field];
        detail = p.saved.meal.name;
        body = () => ({ path:"logbook", body:{ ...when(), moment:PART_MOMENT[part()], mealId:p.saved.meal.id, portion:need(portion.el, 0.1, 10) } });
      } else {
        const words = input(S("food"), { maxlength:240, value:p.text });
        fields = [words.field];
        detail = S("estimateNext");
        body = () => ({ estimate:{ ...when(), part:part(), text:words.el.value.trim() } });
      }
    } else if (p.type === "exercise") {
      const kind = input(S("sport"), { maxlength:60, value:S("sports." + p.sport) }), min = number("minutes", p.minutes);
      fields = [kind.field, min.field];
      detail = S("watch");
      body = () => ({ path:"logbook", body:{ ...when(), moment:"Sport", exerciseType:kind.el.value.trim() || null, exerciseMin:Math.round(need(min.el, 1, 1440)) } });
    } else if (p.type === "weight") {
      const kg = number("kg", p.weightKg);
      fields = [kg.field];
      body = journal(() => ({ kind:"weight", weightKg:need(kg.el, 25, 300), device:localStorage.getItem("glidepath.body.device") || null }));
    } else if (p.type === "blood_pressure") {
      const high = number("systolic", p.systolic), low = number("diastolic", p.diastolic);
      fields = [high.field, low.field];
      body = journal(() => ({ kind:"blood_pressure", systolic:need(high.el, 60, 260), diastolic:need(low.el, 30, 160) }));
    } else if (p.type === "feeling") {
      const score = number("score", p.score), energy = number("energy", p.energy);
      fields = [score.field, energy.field];
      body = journal(() => ({ kind:"wellbeing", score:need(score.el, 1, 5), energy:energy.el.value.trim() ? need(energy.el, 1, 5) : null }));
    } else {
      const words = input(S("note"), { maxlength:500, value:p.text });
      fields = [words.field];
      body = journal(() => {
        if (!words.el.value.trim()) throw new Error(t("today.quick.needText"));
        return { kind:"note", text:words.el.value.trim() };
      });
    }
    return item(p.type, body, detail, [fields, day.field, time.field], p.type === "meal" && !p.saved);
  }

  function label() {
    const chosen = rows.filter(r => r.on.checked), count = chosen.filter(r => !r.later).length;
    save.hidden = !rows.length;
    save.disabled = !chosen.length;
    save.textContent = count ? S("save", { count }) : S("next");
  }

  async function propose() {
    if (!text.value.trim()) { msg.replaceChildren(notice(t("today.quick.needText"), "error")); return text.focus(); }
    const r = await reference;
    rows = [];
    msg.replaceChildren();
    const found = proposals(text.value, { meals:r.meals, insulins:(r.insulins ?? []).map(i => i.name), minute:date === todayLocal() ? minuteOf(nowHHMM()) : 1439 });
    list.replaceChildren(...found.map(card));
    make.textContent = S("again");
    make.className = "btn secondary";
    label();
    if (!found.length) msg.replaceChildren(notice(S("nothing"), "warn"));
    else list.firstElementChild.scrollIntoView({ block:"nearest" });
  }

  async function store() {
    let plan;
    // Check every item first, so a typing error in the last one does not leave half of the list saved.
    try { plan = rows.filter(r => r.on.checked).map(r => ({ r, out:r.body() })); }
    catch (err) { return msg.replaceChildren(notice(err.message, "error")); }
    busy = true;
    sheet.content.inert = true;
    let done = 0;
    try {
      for (const { r, out } of plan) {
        if (r.later) continue;
        await send("POST", "/api/v1/" + out.path, out.body);
        done++;
        rows = rows.filter(x => x !== r);
        r.el.remove();
      }
    } catch (err) {
      msg.replaceChildren(notice(err.message, "error"));
      busy = sheet.content.inert = false;
      label();
      if (done) { invalidateRef(); saved?.(); }
      return;
    }
    busy = false;
    sheet.close();
    invalidateRef();
    if (done) { saved?.(); savedMoment(S("saved", { count:done })); }
    // What still needs a form of its own follows one by one; closing a form ends the series.
    const later = plan.filter(x => x.r.later).map(x => x.out);
    const next = () => {
      const out = later.shift(), done = () => { saved?.(); next(); };
      if (out?.estimate) void openQuickLog(done, "meal", out.estimate);
      else if (out) start?.(out.form, done);
    };
    next();
  }
}
