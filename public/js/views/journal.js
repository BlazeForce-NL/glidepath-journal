// Health entries in Logboek: weight, wellbeing, symptoms, stress and notes, typed in the app or confirmed from the assistant.
// Every correction keeps the version before it; deleting hides an entry and can be undone (US-015/016/017/034).
import {
  h, get, send, n, t, signed, fmtDate, fmtStamp, field, select, numVal, invalidNumbers, notice,
  todayLocal, nowHHMM,
} from "../lib.js";
import { has } from "../i18n.js";
import { journalMoment, momentActions } from "./moment-actions.js";
import { intervalCaption, intervalForm } from "./interval-note.js";
import { dayFields } from "./day-fields.js";
import { lineChart } from "../charts.js";
import { info } from "../help.js";

/** Journal kinds (src/journal.ts JOURNAL_KINDS); labels come from the catalog. */
const KINDS = ["weight", "wellbeing", "blood_pressure", "symptom", "stress", "note", "meal", "insulin"];
/** Kinds you add here; meals and insulin go through the Logboek (with meal snapshot and insulin type). */
const NEW_KINDS = ["weight", "wellbeing", "blood_pressure", "symptom", "stress", "note"];
/** Values of a weighing besides weightKg (body composition, device); the Lichaam screen edits them, this editor keeps them. */
const WEIGHT_CORE = new Set(["weightKg"]);

export const journalKindLabel = (k) => (KINDS.includes(k) && has(`journal.kind.${k}`) ? t(`journal.kind.${k}`) : k);
/** Pill colour class: meals and insulin like the logbook, the rest neutral. */
export const journalKindClass = (k) => (k === "meal" ? "k-meal" : k === "insulin" ? "k-insulin" : "k-note");
/** Label of a 1–5 scale value: score (wellbeing), energy or severity. */
const scaleLabel = (scale, v) => t(`journal.scale.${scale}.${v}`);

/** Short description of an entry's values, e.g. "82,4 kg" or "voelt: goed (4/5) · energie: weinig (2/5)". */
export function describe(e) {
  const d = e.data ?? {};
  const out = [];
  if (d.allDay && e.date && (d.ongoing || d.until)) out.push(fmtDate(e.date));
  if (d.intervalEndUtc && e.occurredUtc != null) {
    out.push(intervalCaption(e.occurredUtc, d.intervalEndUtc, e.timeZone));
    if (d.intervalNote) out.push(d.intervalNote);
  }
  if (d.weightKg !== undefined) out.push(t("journal.describe.weight", { value: n(d.weightKg, 1) }));
  if (d.fatPct !== undefined) out.push(t("journal.describe.fat", { value: n(d.fatPct, 1) }));
  const extra = Object.keys(d).filter((k) => !["weightKg", "fatPct", "device", "systolic", "diastolic", "pulse", "arm", "score", "energy", "severity", "carbsG", "insulinUnits", "insulinType"].includes(k)).length;
  if (extra && e.kind === "weight") out.push(t("journal.describe.body", { count: extra }));
  for (const key of ["topic","place","state","condition"]) if (d[key]) out.push(t("personal."+d[key]));
  if (d.quantity != null) out.push(d.quantity.toLocaleString()+" "+t("personal."+d.unit));
  if (d.ongoing) out.push(t("personal.ongoing"));
  if (d.durationMin) out.push(n(d.durationMin,0)+" min");
  if (d.until) out.push(t("personal.until")+" "+fmtDate(d.until));
  if (d.systolic !== undefined) out.push(t("journal.describe.bp", { sys: d.systolic, dia: d.diastolic }));
  if (d.pulse !== undefined) out.push(t("journal.describe.pulse", { value: d.pulse }));
  if (d.score !== undefined) out.push(t("journal.describe.score", { label: scaleLabel("score", d.score), value: d.score }));
  if (d.energy !== undefined) out.push(t("journal.describe.energy", { label: scaleLabel("energy", d.energy), value: d.energy }));
  if (d.severity !== undefined) out.push(t("journal.describe.severity", { label: scaleLabel("severity", d.severity), value: d.severity }));
  if (d.carbsG !== undefined) out.push(t("journal.describe.carbs", { value: n(d.carbsG, 0) }));
  if (d.insulinUnits !== undefined) {
    const v = n(d.insulinUnits, 1);
    out.push(d.insulinType === "long" ? t("journal.describe.insulinLong", { value: v })
      : d.insulinType === "rapid" ? t("journal.describe.insulinRapid", { value: v })
        : t("journal.describe.insulin", { value: v }));
  }
  return out.join(" · ");
}

function tile(label, helpKey, value, unit, sub) {
  return h("div", { class: "tile" },
    h("div", { class: "label" }, label, " ", info(helpKey)),
    h("div", { class: "value" }, value, unit ? h("small", {}, unit) : null),
    sub ? h("div", { class: "sub" }, sub) : null);
}

export function healthSummary(data) {
  const entries = data.entries;
  const live = entries.filter((e) => e.deletedAt === null);
  const w = data.weight;
  const wellbeing = live.filter((e) => e.kind === "wellbeing" && e.data.score !== undefined);
  const avgScore = wellbeing.length ? wellbeing.reduce((a, e) => a + e.data.score, 0) / wellbeing.length : null;
  const complaints = live.filter((e) => e.kind === "symptom");
  const complaintDays = new Set(complaints.map((e) => e.date)).size;
  const kg = t("journal.unit.kg");
  const tiles = h("div", { class: "tiles" },
    tile(t("journal.tile.weight"), "journal.weight", w.last ? n(w.last.kg, 1) : "–", w.last ? kg : null,
      w.last ? t("journal.tile.weightLast", { date: fmtDate(w.last.date) }) : t("journal.tile.weightNone")),
    tile(t("journal.tile.change7"), "journal.change", w.change7 === null ? "–" : signed(w.change7, 1), w.change7 === null ? null : kg,
      w.change7 === null ? t("journal.tile.change7None") : t("journal.tile.change7Sub")),
    tile(t("journal.tile.change30"), "journal.change", w.change30 === null ? "–" : signed(w.change30, 1), w.change30 === null ? null : kg,
      w.change30 === null ? t("journal.tile.change30None") : t("journal.tile.change30Sub")),
    tile(t("journal.tile.wellbeing"), "journal.wellbeing", avgScore === null ? "–" : n(avgScore, 1), avgScore === null ? null : t("journal.tile.outOf5"),
      wellbeing.length ? t("journal.tile.wellbeingSub", { count: wellbeing.length }) : t("journal.tile.wellbeingNone")),
    tile(t("journal.tile.complaints"), "journal.complaints", n(complaints.length, 0), null,
      t("journal.tile.complaintDays", { count: complaintDays })));

  const weightCard = w.points.length >= 2
    ? h("section", { class: "card" }, h("h2", {}, t("journal.chart.title"), " ", info("journal.weightChart")),
      lineChart({
        points: w.points.map((p) => ({
          label: t("journal.chart.dayMonth", { d: Number(p.date.slice(8)), m: Number(p.date.slice(5, 7)) }),
          tipLabel: fmtDate(p.date), v: p.kg,
        })),
        unit: kg, aria: t("journal.chart.aria"),
      }),
      h("p", { class: "muted small" }, t("journal.chart.note")))
    : null;

  return [tiles, weightCard];
}

export function healthRow(e, reload, reaction) {
  const deleted = e.deletedAt !== null;
  const details = describe(e);
  const text = e.text && !details.split(" · ").includes(e.text) ? e.text : null;
  const msg = h("div", {});
  const restore = async () => {
    if (document.querySelector("#view .editor")) {
      msg.replaceChildren(notice(t("logbook.manage.draft"), "warn"));
      return;
    }
    try {
      await send("POST", `/api/v1/journal/${e.id}/restore`, { undo:e.deletedAt });
      await reload();
    } catch (err) {
      msg.replaceChildren(notice(err.status === 409 ? t("logbook.manage.changed") : err.message, "error"));
    }
  };
  const history = e.revisions > 0
    ? h("details", { class: "small" }, h("summary", {}, t("journal.history.summary", { count: e.revisions }), " ", info("journal.history")))
    : null;
  history?.addEventListener("toggle", async () => {
    if (!history.open || history.dataset.loaded) return;
    history.dataset.loaded = "1";
    try {
      const r = await get(`/api/v1/journal/${e.id}`);
      history.append(h("ul", {}, r.history.map((v) => {
        const parts = [journalKindLabel(v.before.kind), fmtStamp(v.before.occurredUtc, v.before.data?.allDay ? "dateLong" : "short", e.timeZone)];
        if (v.before.data?.allDay) parts.push(t("journal.allDay"));
        const desc = describe({ ...v.before, timeZone:e.timeZone });
        if (desc) parts.push(desc);
        if (v.before.text) parts.push(t("journal.history.quoted", { text: v.before.text }));
        return h("li", {}, t("journal.history.line", {
          when: fmtStamp(v.changedAt, "short"), action: t(`journal.history.action.${v.action}`), before: parts.join(", "),
        }));
      })));
    } catch (err) {
      history.append(notice(err.message, "error"));
    }
  });
  return h("div", { class: `moment${deleted ? " is-deleted" : ""}`, "data-journal": e.id, "data-key": "journal:" + e.id, style: deleted ? "opacity:.6" : null },
    h("div", { class: "time" }, e.data.allDay ? t("journal.allDay") : e.time),
    h("div", { class: "what" },
      h("div", {}, h("span", { class: `pill ${journalKindClass(e.kind)}` }, e.data.intervalEndUtc ? t("insights.selection.button") : journalKindLabel(e.kind)), " ",
        h("span", { class: "pill src" }, e.source === "app" ? t("journal.source.app") : t("journal.source.assistant")),
        e.updatedAt ? [" ", h("span", { class: "pill src" }, t("journal.corrected"))] : null,
        deleted ? [" ", h("span", { class: "pill src" }, t("journal.deleted"))] : null),
      e.data.intervalEndUtc ? [
        h("p", { class:"health-values" }, e.text),
        h("div", { class:"small muted" }, intervalCaption(e.occurredUtc, e.data.intervalEndUtc, e.timeZone)),
        e.data.intervalNote ? h("p", {}, e.data.intervalNote) : null,
      ] : [
        details ? h("p", { class:"health-values" }, details) : null,
        text ? h("p", {}, text) : null,
      ],
      history,
      h("div", { class: "toolbar" },
        e.data.intervalEndUtc && !deleted ? h("a", { class:"btn secondary small", href:"#/vandaag?interval=" + e.id }, t("insights.selection.zoomLabel")) : null,
        deleted
          ? h("button", { class: "btn ghost small", type: "button", onclick: restore }, t("journal.restore"))
          : momentActions(journalMoment(e), reload)),
      msg), reaction);
}

/** A form field with its (i) next to the label; the input keeps its own accessible name. */
function fld(label, input, helpKey, cls) {
  input.setAttribute("aria-label", label);
  return field(h("span", {}, label, helpKey ? [" ", info(helpKey)] : null), input, cls);
}

export function journalEditor({ kind, entry, topic, date, onSaved, onCancel, simple = false }) {
  if (entry?.data.intervalEndUtc) return intervalForm({entry, start:entry.occurredUtc, end:entry.data.intervalEndUtc,
    zone:entry.timeZone, onSaved, onCancel});
  const kinds = entry ? [entry.kind, ...NEW_KINDS.filter((k) => k !== entry.kind)] : NEW_KINDS;
  const d = entry?.data ?? {};
  const scale = (name, order, v) => select([["", "–"], ...order.map((s) => [s, t("journal.scale.option", { value: s, label: scaleLabel(name, s) })])], v ?? "");
  const inp = {
    kind: select(kinds.map((k) => [k, journalKindLabel(k)]), kind),
    date: h("input", { type: "date", value: entry?.date ?? date, required: true }),
    time: h("input", { type: "time", value: entry?.time || ((entry?.date ?? date) === todayLocal() ? nowHHMM() : "08:00"), required: true }),
    weightKg: h("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: d.weightKg ?? "", placeholder: t("journal.unit.kg") }),
    score: scale("score", [5, 4, 3, 2, 1], d.score),
    energy: scale("energy", [5, 4, 3, 2, 1], d.energy),
    severity: scale("severity", [1, 2, 3, 4, 5], d.severity),
    carbsG: h("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: d.carbsG ?? "", placeholder: t("common.unit.carbs") }),
    insulinUnits: h("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: d.insulinUnits ?? "", placeholder: t("common.unit.insulin") }),
    insulinType: select([["", "–"], ["rapid", t("journal.insulinType.rapid")], ["long", t("journal.insulinType.long")]], d.insulinType ?? ""),
    systolic: h("input", { type: "text", inputmode: "numeric", autocomplete: "off", value: d.systolic ?? "", placeholder: "mmHg" }),
    diastolic: h("input", { type: "text", inputmode: "numeric", autocomplete: "off", value: d.diastolic ?? "", placeholder: "mmHg" }),
    pulse: h("input", { type: "text", inputmode: "numeric", autocomplete: "off", value: d.pulse ?? "", placeholder: "bpm" }),
    text: h("textarea", { rows: 2, maxlength: 500 }, entry?.text ?? ""),
  };
  const J = key => t("personal."+key);
  const choices = (keys,init) => select([["","–"], ...keys.map(k=>[k,J(k)])],init??"");
  const topicInput=choices(["medication","workplace","alcohol","waking"],d.topic??topic);
  const place=choices(["office","home","mixed"],d.place);
  const state=choices(["confirmed","planned","skipped","unknown","change","stopped"],d.state);
  const unit=choices(["mg","mcg","ml","g","tablet","capsule"],d.unit);
  const amount=h("input",{inputmode:"decimal",value:d.quantity??"",autocomplete:"off"});
  const condition=choices(["illness","sideEffect","other"],d.condition??topic);
  const L = (k) => t(`journal.field.${k}`);
  const timeField = fld(L("time"),inp.time);
  const day = dayFields(inp.date,inp.time,timeField,d);
  const duration=h("input",{type:"number",min:1,max:2880,value:d.durationMin??"",inputmode:"numeric"});
  const durationField=fld(t("insights.factor.duration"),duration);
  const syncDuration=()=>{
    const active=inp.kind.value==="stress" || inp.kind.value==="symptom" ||
      (inp.kind.value==="note" && (d.factorId || topicInput.value==="alcohol"));
    durationField.hidden=duration.disabled=!active || day.active() || !!day.values().until || !!day.values().ongoing;
  };
  day.toggle.addEventListener("change",syncDuration);
  day.period.addEventListener("change",syncDuration);
  if(entry?.kind==="insulin"){inp.kind.disabled=inp.insulinType.disabled=inp.insulinUnits.readOnly=true;}
  if(d.factorId){inp.kind.disabled=true;topicInput.disabled=true;}
  const showDay = (reset = false) => {
    const k = inp.kind.value;
    inp.text.placeholder = k==="symptom" && condition.value==="illness" ? t("journal.illnessNote") : t(`journal.placeholder.${k}`);
    day.show(k==="symptom" || k==="stress" || (k==="note" && (!topicInput.value || topicInput.value==="alcohol")), k==="symptom",
      reset && !entry ? k==="symptom" && condition.value==="illness" : undefined);
    syncDuration();
  };
  condition.addEventListener("change",()=>showDay(true));
  const msg = h("div", {});
  const valueHost = h("div", { class: "form-grid wide" });
  // Both entry types share a single control. A DOM node has only one parent.
  const severity = fld(L("severity"), inp.severity, "journal.scales");
  const showValues = () => {
    const k = inp.kind.value;
    valueHost.replaceChildren(...{
      weight: [fld(L("weightKg"), inp.weightKg), h("p", { class: "small muted wide" }, h("a", { href: "#/lichaam?new=1" }, t("journal.toBody")))],
      blood_pressure: [fld(L("systolic"), inp.systolic), fld(L("diastolic"), inp.diastolic), fld(L("pulse"), inp.pulse)],
      wellbeing: [fld(L("score"), inp.score, "journal.scales"), fld(L("energy"), inp.energy, "journal.scales")],
      symptom: [severity,simple ? null : fld(J("condition"),condition)],
      stress: [severity],
      note: [simple ? null : fld(J("topic"),topicInput),
        ...(topicInput.value==="workplace"?[fld(J("workplace"),place)]:[]),
        ...(topicInput.value==="medication"?[fld(J("state"),state),fld(J("quantity"),amount),fld(J("unit"),unit),
          h("p",{class:"muted small wide"},J("medicineNote"))]:[])],
      meal: [fld(L("carbsG"), inp.carbsG)],
      insulin: [fld(L("insulinUnits"), inp.insulinUnits), fld(L("insulinType"), inp.insulinType)],
    }[k].filter(Boolean));
    valueHost.append(durationField);
    showDay(true);
  };
  inp.kind.addEventListener("change", showValues);
  topicInput.addEventListener("change",showValues);
  showValues();

  const save = async (ev) => {
    ev.preventDefault();
    if (form.getAttribute("aria-busy") === "true") return;
    const k = inp.kind.value;
    const numbers = { weight: { [L("weightKg")]: inp.weightKg }, blood_pressure: { [L("systolic")]: inp.systolic, [L("diastolic")]: inp.diastolic, [L("pulse")]: inp.pulse }, meal: { [L("carbsG")]: inp.carbsG }, insulin: { [L("insulinUnits")]: inp.insulinUnits } }[k] ?? {};
    const bad = invalidNumbers(numbers);
    if (bad.length) {
      msg.replaceChildren(notice(t("journal.invalid", { fields: bad.join(", ") }), "error"));
      return;
    }
    const int = (el) => (el.value === "" ? null : Number(el.value));
    const values = {
      // Keep body composition and device of a weighing: this editor only changes the weight itself.
      weight: { ...(entry?.kind === "weight" ? Object.fromEntries(Object.entries(d).filter(([key]) => !WEIGHT_CORE.has(key))) : {}), weightKg: numVal(inp.weightKg) },
      blood_pressure: { systolic: numVal(inp.systolic), diastolic: numVal(inp.diastolic), pulse: numVal(inp.pulse), arm:d.arm },
      wellbeing: { score: int(inp.score), energy: int(inp.energy) },
      symptom: { severity: int(inp.severity),condition:condition.value },
      stress: { severity: int(inp.severity) },
      note: { topic:topicInput.value,...(topicInput.value==="workplace"?{place:place.value}:{}),
        ...(topicInput.value==="medication"?{state:state.value,quantity:amount.value.trim()?Number(amount.value.trim().replace(",",".")):null,unit:unit.value}:{}) },
      meal: { carbsG: numVal(inp.carbsG) },
      insulin: { insulinUnits: numVal(inp.insulinUnits), insulinType: inp.insulinType.value || null },
    }[k];
    const body = { kind:k, date:inp.date.value, ...day.values(), text:inp.text.value, ...values };
    if(d.factorId)body.factorId=d.factorId;
    if(d.durationMin||(!duration.disabled && duration.value))body.durationMin=duration.disabled?null:int(duration);
    if (k==="symptom" && condition.value==="illness" && !body.text.trim()) body.text=J("illness");
    if(k==="note" && topicInput.value==="medication" && amount.value.trim() && !Number.isFinite(body.quantity)){
      msg.replaceChildren(notice(J("invalid"),"error"));return;
    }
    if(k==="note" && !body.text.trim() && ["workplace","alcohol","waking"].includes(topicInput.value))
      body.text=J(topicInput.value);
    let result;
    form.setAttribute("aria-busy", "true");
    form.inert = true;
    try {
      if (entry) await send("PUT", `/api/v1/journal/${entry.id}`, { ...body, version:entry.updatedAt ?? entry.createdAt });
      else result = await send("POST", "/api/v1/journal", body);
    } catch (err) {
      msg.replaceChildren(notice(err.status === 409 ? t("logbook.manage.changed") : err.message, "error"));
      msg.scrollIntoView({block:"center"});
      return;
    } finally {
      form.inert = false;
      form.removeAttribute("aria-busy");
    }
    onSaved(result, body.allDay ? t("journal.allDay") : body.time);
  };

  const form = h("form", { class: "editor journal-editor", onsubmit: save },
    simple ? null : h("h3", {}, entry ? t("journal.editor.titleEdit", { kind: journalKindLabel(entry.kind) }) : t("journal.editor.titleNew")),
    entry ? h("p", { class: "muted small" }, t("journal.editor.keepsVersion")) : null,
    h("div", { class: "form-grid" },
      simple ? null : fld(L("kind"), inp.kind, "journal.kinds"), fld(L("date"), inp.date), day.toggle, timeField,
      valueHost, day.period,
      fld(L("text"), inp.text, null, "wide")),
    msg,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "submit" }, t("common.save")),
      h("button", { class: "btn secondary", type: "button", onclick: () => onCancel(form) }, t("common.cancel"))));
  return form;
}
