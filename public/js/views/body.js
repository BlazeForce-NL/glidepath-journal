// Lichaam: weight, body composition and blood pressure (docs/body.md). A weighing is a journal entry of kind
// "weight" with optional extra values; blood pressure is kind "blood_pressure". Derived values (BMI, fat mass,
// FFMI, ...) come from the server and are never stored. Composition is only compared within one device.
import {
  h, get, send, n, t, signed, fmtDate, pageHead, field, select, numVal, invalidNumbers, notice, todayLocal, nowHHMM, addDays,
} from "../lib.js";
import { lineChart } from "../charts.js";
import { screenIntro, info } from "../help.js";
import { parseBodyText } from "../body-parse.js";

import { readHealth, asLocal } from "../apple-health.js";

const healthLabel = key => t("insights." + key);
function healthFile(data, review, expanded) {
  let version = 0;
  const out = h("div", { role: "status" });
  const field = h("input", { type: "file", accept: ".xml,text/xml,application/xml", "aria-label": healthLabel("fileInput") });
  const clear = () => { version++; field.value = ""; out.replaceChildren(); };
  const reset = key => h("button", { class: "btn secondary", type: "button", onclick: clear }, healthLabel(key));
  const block = h("details", { class: "card gp-device", open: expanded },
    h("summary", {}, healthLabel("apple")), h("p", { class: "small" }, healthLabel("fileHelp")), field, out);
  block.ontoggle = () => { if (!block.open) clear(); };
  field.onchange = async () => {
    const file = field.files[0];
    clear();
    if (!file) return;
    const id = version, active = () => id === version && block.isConnected && block.open;
    out.replaceChildren(h("p", {}, healthLabel("fileWorking")), reset("fileStop"));
    try {
      if (!/\.xml$/i.test(file.name)) throw new Error();
      const latest = await readHealth(file, active);
      if (!active() || !latest) return;
      const rows = h("div", { class: "gp-facts" });
      for (const [k, title, unit] of [["weight", label("weightKg"), "kg"], ["rest", healthLabel("restHr"), "bpm"], ["hrv", healthLabel("fileHRV"), "ms"]]) {
        const sample = latest[k];
        if (!sample) continue;
        const { date, time } = asLocal(sample.at, data.timeZone);
        rows.append(h("div", {}, title, h("strong", {}, n(sample.value, 1) + " " + unit), h("small", {}, date + " · " + time)));
      }
      out.replaceChildren(rows);
      if (latest.weight) {
        const { date, time } = asLocal(latest.weight.at, data.timeZone);
        const duplicate = data.measurements.some(m => m.date === date && m.time === time && m.values.weightKg === latest.weight.value);
        if (duplicate) out.append(notice(healthLabel("fileDone")));
        else out.append(h("button", {
          class: "btn", type: "button", onclick: () => {
            const draft = { date, time, weightKg: latest.weight.value };
            clear();
            review(draft);
          }
        }, healthLabel("fileUse")));
      }
      out.append(reset("fileClear"));
    } catch { if (active()) out.replaceChildren(notice(healthLabel("fileError"), "warn")); }
  };
  return block;
}

const PERIODS = [90, 365];
const DEVICE_KEY = "glidepath.body.device";
const METRIC_KEY = "glidepath.body.metric";

/** Field groups in form order; keys and limits match src/body.ts BODY_FIELDS. */
export const GROUPS = {
  fat: ["fatPct", "fatMassKg", "subcutaneousFatPct", "visceralFat"],
  muscle: ["fatFreeMassKg", "muscleMassKg", "skeletalMuscleKg", "skeletalMusclePct", "boneMassKg", "proteinPct", "proteinKg"],
  water: ["waterPct", "waterKg", "ecwKg", "icwKg"],
  metabolism: ["bmrKcal", "metabolicAge", "phaseAngle"],
  size: ["waistCm", "hipCm"],
  heart: ["heartRateBpm", "cardiacIndex"],
  segments: ["muscleArmRKg", "muscleArmLKg", "muscleLegRKg", "muscleLegLKg", "muscleTrunkKg", "fatArmRKg", "fatArmLKg", "fatLegRKg", "fatLegLKg", "fatTrunkKg"],
};

/** Tiles of the latest measurement, in reading order: [key, unit, digits]. */
const TILES = [
  ["weightKg", "kg", 1], ["bmi", "", 1], ["fatPct", "%", 1], ["fatMassKg", "kg", 1], ["fatFreeMassKg", "kg", 1],
  ["muscleMassKg", "kg", 1], ["muscleRatePct", "%", 1], ["skeletalMuscleKg", "kg", 1], ["skeletalMusclePct", "%", 1],
  ["boneMassKg", "kg", 1], ["proteinPct", "%", 1], ["proteinKg", "kg", 1], ["waterPct", "%", 1], ["waterKg", "kg", 1],
  ["ecwPct", "%", 1], ["subcutaneousFatPct", "%", 1], ["visceralFat", "", 1], ["metabolicAge", "years", 0], ["bmrKcal", "kcal", 0],
  ["phaseAngle", "deg", 1], ["ffmi", "kgm2", 1], ["smi", "kgm2", 1], ["waistCm", "cm", 1], ["waistToHeight", "", 2],
  ["hipCm", "cm", 1], ["waistToHip", "", 2], ["heartRateBpm", "bpm", 0], ["cardiacIndex", "lminm2", 1],
];
const UNIT_OF = Object.fromEntries(TILES.map(([k, u, d]) => [k, { u, d }]));
/** Lower is better for these; the change arrow is coloured accordingly. */
const LOWER_BETTER = new Set(["weightKg", "bmi", "fatPct", "fatMassKg", "subcutaneousFatPct", "visceralFat", "metabolicAge", "waistCm", "waistToHeight", "waistToHip", "hipCm"]);
const HIGHER_BETTER = new Set(["muscleMassKg", "muscleRatePct", "skeletalMuscleKg", "skeletalMusclePct", "fatFreeMassKg", "phaseAngle", "smi", "ffmi", "proteinKg", "proteinPct"]);

const label = (k) => t(`body.metric.${k}`);
const unitLabel = (u) => (u ? t(`body.unit.${u}`) : "");
const fmt = (k, v) => (v === null || v === undefined ? "–" : n(v, UNIT_OF[k]?.d ?? 1));
const statusClass = { ok: "good", low: "warn", high: "warn", veryHigh: "bad" };

export async function bodyView(root, params) {
  const days = Number(params.get("days")) || 365;
  const to = addDays(todayLocal(), 1);
  const from = addDays(to, -days);
  const data = await get(`/api/v1/body?from=${from}&to=${to}`);
  const reload = () => bodyView(root, params);
  const nav = (patch) => {
    const q = new URLSearchParams({ days: String(days), ...patch });
    location.hash = `#/lichaam?${q}`;
  };

  const formHost = h("div", {});
  const openForm = (kind, entry, draft) => {
    formHost.replaceChildren(kind === "blood_pressure"
      ? bpForm({ entry, onSaved: reload, onCancel: () => formHost.replaceChildren() })
      : measurementForm({ entry, draft, devices: data.devices, latest: data.latest, onSaved: reload, onCancel: () => formHost.replaceChildren() }));
    formHost.scrollIntoView({ block: "start", behavior: "smooth" });
    formHost.querySelector("input, textarea")?.focus();
  };

  const head = pageHead(t("body.kicker"), t("body.title"), t("body.lead"),
    h("div", { class: "seg", role: "group", "aria-label": t("body.period.label") },
      PERIODS.map((d) => h("button", { type: "button", "aria-pressed": String(d === days), onclick: () => nav({ days: String(d) }) }, t(`body.period.d${d}`)))),
    h("button", { class: "btn", type: "button", onclick: () => openForm("weight") }, t("body.addMeasurement")),
    h("button", { class: "btn secondary", type: "button", onclick: () => openForm("blood_pressure") }, t("body.addBloodPressure")));

  root.replaceChildren(head, screenIntro("body") ?? "", healthFile(data, draft => openForm("weight", null, draft), params.get("apple") === "1"), formHost,
    profileCard(data, reload),
    latestSection(data),
    trendCard(data),
    segmentsCard(data.measurements.find((m) => GROUPS.segments.some((k) => m.values[k] !== undefined))),
    bloodPressureCard(data, (e) => openForm("blood_pressure", e)),
    historyCard(data, (e) => openForm("weight", e), reload));

  if (params.get("new") === "1") openForm("weight");
  if (params.get("new") === "bp") openForm("blood_pressure");
}

/* ---------- profile ---------- */

function profileCard(data, reload) {
  const p = data.profile;
  const missing = !p.heightCm || !p.birthDate || !p.sex;
  const card = h("section", { class: "card body-profile" });
  const show = () => {
    const facts = [
      [t("body.profile.age"), p.age !== null ? t("body.profile.ageValue", { age: p.age }) : "–"],
      [t("body.profile.height"), p.heightCm ? `${n(p.heightCm, 0)} cm` : "–"],
      [t("body.profile.sex"), p.sex ? t(`body.profile.sexValue.${p.sex}`) : "–"],
      [t("body.profile.target"), p.targetWeightKg ? `${n(p.targetWeightKg, 1)} kg` : "–"],
      [t("body.profile.healthy"), data.healthyWeight ? `${n(data.healthyWeight.min, 1)}–${n(data.healthyWeight.max, 1)} kg` : "–"],
    ];
    card.replaceChildren(
      h("div", { class: "page-head" }, h("h2", {}, t("body.profile.title"), " ", info("body.profile")),
        h("button", { class: "btn ghost small", type: "button", onclick: edit }, t("body.profile.edit"))),
      ...[missing ? h("p", { class: "small muted" }, t("body.profile.missing")) : null,
      h("dl", { class: "facts" }, facts.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v)))),
      goalLine(data)].filter(Boolean));
  };
  const edit = () => {
    const inp = {
      birthDate: h("input", { type: "date", value: p.birthDate ?? "" }),
      heightCm: h("input", { type: "text", inputmode: "decimal", value: p.heightCm ?? "", placeholder: "cm" }),
      sex: select([["", "–"], ["male", t("body.profile.sexValue.male")], ["female", t("body.profile.sexValue.female")]], p.sex ?? ""),
      targetWeightKg: h("input", { type: "text", inputmode: "decimal", value: p.targetWeightKg ?? "", placeholder: "kg" }),
    };
    const msg = h("div", {});
    const save = async (ev) => {
      ev.preventDefault();
      const bad = invalidNumbers({ [t("body.profile.height")]: inp.heightCm, [t("body.profile.target")]: inp.targetWeightKg });
      if (bad.length) return msg.replaceChildren(notice(t("body.invalid", { fields: bad.join(", ") }), "error"));
      try {
        await send("PUT", "/api/v1/settings", {
          profile: {
            birthDate: inp.birthDate.value || null, heightCm: numVal(inp.heightCm), sex: inp.sex.value || null, targetWeightKg: numVal(inp.targetWeightKg),
          }
        });
        reload();
      } catch (err) {
        msg.replaceChildren(notice(err.message, "error"));
      }
    };
    card.replaceChildren(h("form", { class: "editor", onsubmit: save },
      h("h2", {}, t("body.profile.title")),
      h("p", { class: "small muted" }, t("body.profile.why")),
      h("div", { class: "form-grid" },
        field(t("body.profile.birthDate"), inp.birthDate), field(t("body.profile.height"), inp.heightCm),
        field(t("body.profile.sex"), inp.sex), field(t("body.profile.target"), inp.targetWeightKg)),
      msg,
      h("div", { class: "actions" },
        h("button", { class: "btn", type: "submit" }, t("common.save")),
        h("button", { class: "btn secondary", type: "button", onclick: show }, t("common.cancel")))));
    inp.birthDate.focus();
  };
  show();
  return card;
}

/** "Nog 4,2 kg tot je doel" with a small bar from the first weighing in the period to the target. */
function goalLine(data) {
  const target = data.profile.targetWeightKg;
  const last = data.latest?.values.weightKg;
  if (!target || last === undefined) return null;
  const first = data.measurements.at(-1)?.values.weightKg ?? last;
  const left = Math.round((last - target) * 10) / 10;
  const total = first - target;
  const done = total !== 0 ? Math.max(0, Math.min(1, (first - last) / total)) : 1;
  const text = Math.abs(left) < 0.05 ? t("body.goal.reached")
    : left > 0 ? t("body.goal.toLose", { kg: n(left, 1) }) : t("body.goal.toGain", { kg: n(-left, 1) });
  return h("div", { class: "goal" },
    h("p", { class: "small" }, h("b", {}, text), " ", t("body.goal.since", { kg: signed(Math.round((last - first) * 10) / 10, 1) })),
    h("div", { class: "goal-bar", role: "img", "aria-label": t("body.goal.aria", { pct: Math.round(done * 100) }) }, h("span", { style: `width:${Math.round(done * 100)}%` })));
}

/* ---------- latest measurement ---------- */

function latestSection(data) {
  const m = data.latest;
  if (!m) {
    return h("section", { class: "card" }, h("h2", {}, t("body.latest.title")), h("div", { class: "empty" }, t("body.latest.empty")));
  }
  const prev = data.previousSameDevice;
  const tiles = TILES.filter(([k]) => m.values[k] !== undefined).map(([k, u]) => {
    const v = m.values[k];
    const st = m.status[k];
    const base = k === "weightKg" ? data.previousWeight?.kg : prev?.values[k];
    const delta = base !== undefined && base !== null ? Math.round((v - base) * 100) / 100 : null;
    const good = delta === null || delta === 0 ? null : LOWER_BETTER.has(k) ? delta < 0 : HIGHER_BETTER.has(k) ? delta > 0 : null;
    return h("button", { type: "button", class: `tile body-tile ${st ? statusClass[st] : ""}`, onclick: () => pickMetric(k), title: t("body.latest.showTrend") },
      h("div", { class: "label" }, label(k), m.derived.includes(k) ? h("span", { class: "derived" }, t("body.latest.derived")) : null),
      h("div", { class: "value" }, fmt(k, v), u ? h("small", {}, unitLabel(u)) : null),
      h("div", { class: "sub" },
        st ? h("span", { class: `pill st-${st}` }, t(`body.status.${k === "metabolicAge" ? "age." : ""}${st}`)) : null,
        delta !== null && delta !== 0 ? h("span", { class: `delta ${good === null ? "" : good ? "up-good" : "up-bad"}` }, `${signed(delta, UNIT_OF[k]?.d ?? 1)}`) : null));
  });
  const when = `${fmtDate(m.date)} ${m.time}`;
  return h("section", { class: "card" },
    h("div", { class: "page-head" },
      h("h2", {}, t("body.latest.title"), " ", info("body.latest")),
      h("p", { class: "small muted" }, m.device ? t("body.latest.whenDevice", { when, device: m.device }) : t("body.latest.when", { when }))),
    prev ? h("p", { class: "small muted" }, t("body.latest.compared", { date: fmtDate(prev.date) })) : null,
    h("div", { class: "tiles body-tiles" }, tiles),
    h("p", { class: "small muted" }, t("body.latest.note")));
}

/* ---------- trend ---------- */

let pickMetric = () => { };

function trendCard(data) {
  const card = h("section", { class: "card" });
  const keys = TILES.map(([k]) => k).filter((k) => data.measurements.some((m) => m.values[k] !== undefined));
  if (!keys.length) return "";
  let metric = localStorage.getItem(METRIC_KEY);
  if (!keys.includes(metric)) metric = "weightKg";
  let device = data.latest?.device ?? "";
  const metricSel = select(keys.map((k) => [k, label(k)]), metric, { "aria-label": t("body.trend.metric") });
  const deviceSel = select([["*", t("body.trend.allDevices")], ...data.devices.map((d) => [d, d])], device || "*", { "aria-label": t("body.trend.device") });
  const chartHost = h("div", {});
  const draw = () => {
    const same = metric === "weightKg" || deviceSel.value === "*" ? data.measurements : data.measurements.filter((m) => (m.device ?? "") === deviceSel.value);
    const pts = same.filter((m) => m.values[metric] !== undefined).slice().reverse()
      .map((m) => ({ label: t("body.trend.dayMonth", { d: Number(m.date.slice(8)), m: Number(m.date.slice(5, 7)) }), tipLabel: `${fmtDate(m.date)}${m.device ? ` · ${m.device}` : ""}`, v: m.values[metric] }));
    const guides = metric === "weightKg" && data.profile.targetWeightKg ? [{ v: data.profile.targetWeightKg, label: t("body.trend.target") }] : [];
    chartHost.replaceChildren(pts.length >= 2
      ? lineChart({ points: pts, unit: unitLabel(UNIT_OF[metric]?.u), aria: t("body.trend.aria", { metric: label(metric) }), digits: UNIT_OF[metric]?.d ?? 1, guides })
      : h("div", { class: "empty" }, t("body.trend.few")));
  };
  metricSel.addEventListener("change", () => { metric = metricSel.value; localStorage.setItem(METRIC_KEY, metric); draw(); });
  deviceSel.addEventListener("change", draw);
  pickMetric = (k) => {
    if (!keys.includes(k)) return;
    metric = k; metricSel.value = k; localStorage.setItem(METRIC_KEY, k); draw();
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  draw();
  card.append(
    h("div", { class: "page-head" }, h("h2", {}, t("body.trend.title"), " ", info("body.trend")),
      h("div", { class: "toolbar body-trend-pick" }, metricSel, data.devices.length > 1 ? deviceSel : null)),
    chartHost,
    h("p", { class: "small muted" }, t("body.trend.note")));
  return card;
}

/* ---------- segments ---------- */

function segmentsCard(m) {
  if (!m) return "";
  const v = m.values;
  const rows = [["arm", "ArmR", "ArmL"], ["leg", "LegR", "LegL"]];
  const any = GROUPS.segments.some((k) => v[k] !== undefined);
  if (!any) return "";
  const cell = (k) => h("td", { class: "n" }, v[k] !== undefined ? `${n(v[k], 1)} kg` : "–");
  const balance = (r, l) => (v[r] !== undefined && v[l] !== undefined ? `${n(Math.abs(v[r] - v[l]) / Math.max(v[r], v[l]) * 100, 0)}%` : "–");
  return h("section", { class: "card" },
    h("div", { class: "page-head" }, h("h2", {}, t("body.segments.title"), " ", info("body.segments")),
      h("p", { class: "small muted" }, `${fmtDate(m.date)}${m.device ? ` · ${m.device}` : ""}`)),
    h("div", { class: "table-wrap" }, h("table", { class: "data" },
      h("thead", {}, h("tr", {}, h("th", {}, ""), h("th", { class: "n" }, t("body.segments.right")), h("th", { class: "n" }, t("body.segments.left")), h("th", { class: "n" }, t("body.segments.diff")))),
      h("tbody", {},
        rows.map(([part, r, l]) => [
          h("tr", {}, h("td", {}, t(`body.segments.muscle.${part}`)), cell(`muscle${r}Kg`), cell(`muscle${l}Kg`), h("td", { class: "n" }, balance(`muscle${r}Kg`, `muscle${l}Kg`))),
          h("tr", {}, h("td", {}, t(`body.segments.fat.${part}`)), cell(`fat${r}Kg`), cell(`fat${l}Kg`), h("td", { class: "n" }, balance(`fat${r}Kg`, `fat${l}Kg`))),
        ]),
        h("tr", {}, h("td", {}, t("body.segments.muscle.trunk")), h("td", { class: "n", colspan: 2 }, v.muscleTrunkKg !== undefined ? `${n(v.muscleTrunkKg, 1)} kg` : "–"), h("td", {}, "")),
        h("tr", {}, h("td", {}, t("body.segments.fat.trunk")), h("td", { class: "n", colspan: 2 }, v.fatTrunkKg !== undefined ? `${n(v.fatTrunkKg, 1)} kg` : "–"), h("td", {}, ""))))));
}

/* ---------- blood pressure ---------- */

function bloodPressureCard(data, onEdit) {
  const bp = data.bloodPressure;
  const card = h("section", { class: "card" }, h("h2", {}, t("body.bp.title"), " ", info("body.bp")));
  if (!bp.readings.length) {
    card.append(h("div", { class: "empty" }, t("body.bp.empty")));
    return card;
  }
  const last = bp.readings[0];
  const a = bp.average;
  card.append(
    h("div", { class: "tiles" },
      h("div", { class: `tile ${statusClass[last.status]}` },
        h("div", { class: "label" }, t("body.bp.last")),
        h("div", { class: "value" }, `${last.systolic}/${last.diastolic}`, h("small", {}, "mmHg")),
        h("div", { class: "sub" }, h("span", { class: `pill st-${last.status}` }, t(`body.status.bp.${last.status}`)), " ", `${fmtDate(last.date)} ${last.time}`)),
      h("div", { class: `tile ${statusClass[a.status]}` },
        h("div", { class: "label" }, t("body.bp.average")),
        h("div", { class: "value" }, `${a.systolic}/${a.diastolic}`, h("small", {}, "mmHg")),
        h("div", { class: "sub" }, h("span", { class: `pill st-${a.status}` }, t(`body.status.bp.${a.status}`)), " ", t("body.bp.count", { count: a.count }))),
      a.pulse !== null ? h("div", { class: "tile" },
        h("div", { class: "label" }, t("body.bp.pulse")),
        h("div", { class: "value" }, String(a.pulse), h("small", {}, "bpm")),
        h("div", { class: "sub" }, t("body.bp.pulseSub"))) : null),
    bp.readings.length >= 2 ? lineChart({
      points: bp.readings.slice().reverse().map((r) => ({ label: t("body.trend.dayMonth", { d: Number(r.date.slice(8)), m: Number(r.date.slice(5, 7)) }), tipLabel: `${fmtDate(r.date)} ${r.time} · ${r.systolic}/${r.diastolic}`, v: r.systolic })),
      unit: "mmHg", aria: t("body.bp.aria"), digits: 0, color: "#d1495b",
    }) : "",
    h("details", { class: "small" }, h("summary", {}, t("body.bp.list")),
      h("ul", { class: "plain" }, bp.readings.slice(0, 50).map((r) => h("li", {},
        `${fmtDate(r.date)} ${r.time} · ${r.systolic}/${r.diastolic} mmHg${r.pulse ? ` · ${r.pulse} bpm` : ""} `,
        h("button", { class: "btn ghost small", type: "button", onclick: () => onEdit(r) }, t("body.correct")))))),
    h("p", { class: "small muted" }, t("body.bp.note")));
  return card;
}

function bpForm({ entry, onSaved, onCancel }) {
  const inp = {
    date: h("input", { type: "date", value: entry?.date ?? todayLocal(), required: true }),
    time: h("input", { type: "time", value: entry?.time ?? nowHHMM(), required: true }),
    systolic: h("input", { type: "text", inputmode: "numeric", value: entry?.systolic ?? "", placeholder: "120" }),
    diastolic: h("input", { type: "text", inputmode: "numeric", value: entry?.diastolic ?? "", placeholder: "80" }),
    pulse: h("input", { type: "text", inputmode: "numeric", value: entry?.pulse ?? "", placeholder: "bpm" }),
    text: h("input", { type: "text", maxlength: 500, value: entry?.text ?? "", placeholder: t("body.bp.textPlaceholder") }),
  };
  const msg = h("div", {});
  const save = async (ev) => {
    ev.preventDefault();
    const bad = invalidNumbers({ [t("body.bp.systolic")]: inp.systolic, [t("body.bp.diastolic")]: inp.diastolic, [t("body.bp.pulse")]: inp.pulse });
    if (bad.length) return msg.replaceChildren(notice(t("body.invalid", { fields: bad.join(", ") }), "error"));
    const body = {
      kind: "blood_pressure", date: inp.date.value, time: inp.time.value, text: inp.text.value,
      systolic: numVal(inp.systolic), diastolic: numVal(inp.diastolic), pulse: numVal(inp.pulse)
    };
    try {
      if (entry) await send("PUT", `/api/v1/journal/${entry.id}`, body);
      else await send("POST", "/api/v1/journal", body);
      onSaved();
    } catch (err) {
      msg.replaceChildren(notice(err.message, "error"));
    }
  };
  return h("form", { class: "editor", onsubmit: save },
    h("h3", {}, entry ? t("body.bp.editTitle") : t("body.bp.newTitle")),
    h("div", { class: "form-grid" },
      field(t("body.form.date"), inp.date), field(t("body.form.time"), inp.time),
      field(t("body.bp.systolic"), inp.systolic), field(t("body.bp.diastolic"), inp.diastolic), field(t("body.bp.pulse"), inp.pulse),
      field(t("body.form.text"), inp.text, "wide")),
    msg,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "submit" }, t("common.save")),
      h("button", { class: "btn secondary", type: "button", onclick: onCancel }, t("common.cancel"))));
}

/* ---------- history ---------- */

function historyCard(data, onEdit, reload) {
  const ms = data.measurements;
  if (!ms.length) return "";
  const cols = ["weightKg", "fatPct", "muscleMassKg", "visceralFat", "waterPct", "bmi"].filter((k) => ms.some((m) => m.values[k] !== undefined));
  const msg = h("div", {});
  const del = async (m) => {
    try {
      await send("DELETE", `/api/v1/journal/${m.id}`);
      reload();
    } catch (err) {
      msg.replaceChildren(notice(err.message, "error"));
    }
  };
  return h("section", { class: "card" },
    h("h2", {}, t("body.history.title"), " ", info("body.history")),
    msg,
    h("div", { class: "table-wrap" }, h("table", { class: "data" },
      h("thead", {}, h("tr", {}, h("th", {}, t("body.history.when")), h("th", {}, t("body.history.device")),
        cols.map((k) => h("th", { class: "n" }, label(k))), h("th", {}, ""))),
      h("tbody", {}, ms.slice(0, 200).map((m) => h("tr", {},
        h("td", {}, `${fmtDate(m.date)} ${m.time}`),
        h("td", {}, m.device ?? "–"),
        cols.map((k) => h("td", { class: "n" }, fmt(k, m.values[k]))),
        h("td", { class: "n" },
          h("button", { class: "btn ghost small", type: "button", onclick: () => onEdit(m) }, t("body.correct")),
          h("button", { class: "btn ghost small", type: "button", onclick: () => del(m) }, t("common.delete")))))))),
    h("p", { class: "small muted" }, t("body.history.note")));
}

/* ---------- measurement form ---------- */

function measurementForm({ entry, draft, devices, latest, onSaved, onCancel }) {
  // Values as measured (not the derived ones): the server sends derived keys separately.
  const own = entry ? Object.fromEntries(Object.entries(entry.values).filter(([k]) => !entry.derived.includes(k))) : {};
  const lastDevice = draft ? "Apple Health" : entry?.device ?? localStorage.getItem(DEVICE_KEY) ?? latest?.device ?? "";
  const listId = "body-devices";
  const initial = entry ?? draft;
  const inp = {
    date: h("input", { type: "date", value: initial?.date ?? todayLocal(), required: true }),
    time: h("input", { type: "time", value: initial?.time ?? nowHHMM(), required: true }),
    device: h("input", { type: "text", maxlength: 40, list: listId, value: lastDevice, placeholder: t("body.form.devicePlaceholder") }),
    weightKg: numInput(own.weightKg ?? draft?.weightKg, "kg"),
    text: h("input", { type: "text", maxlength: 500, value: entry?.text ?? "", placeholder: t("body.form.textPlaceholder") }),
  };
  for (const keys of Object.values(GROUPS)) for (const k of keys) inp[k] = numInput(own[k], unitLabel(fieldUnit(k)));
  const msg = h("div", {});
  const pasteMsg = h("div", { "aria-live": "polite" });
  const paste = h("textarea", { rows: 3, placeholder: t("body.paste.placeholder"), "aria-label": t("body.paste.title") });
  const groupEls = {};
  const fill = () => {
    const { values, found } = parseBodyText(paste.value);
    for (const [k, v] of Object.entries(values)) if (inp[k]) inp[k].value = String(v).replace(".", t("body.decimal"));
    for (const [g, keys] of Object.entries(GROUPS)) if (keys.some((k) => values[k] !== undefined)) groupEls[g].open = true;
    pasteMsg.replaceChildren(notice(found ? t("body.paste.found", { count: found }) : t("body.paste.none"), found ? "" : "error"));
  };

  const save = async (ev) => {
    ev.preventDefault();
    const numeric = { [label("weightKg")]: inp.weightKg };
    for (const keys of Object.values(GROUPS)) for (const k of keys) numeric[label(k)] = inp[k];
    const bad = invalidNumbers(numeric);
    if (bad.length) return msg.replaceChildren(notice(t("body.invalid", { fields: bad.join(", ") }), "error"));
    const body = { kind: "weight", date: inp.date.value, time: inp.time.value, text: inp.text.value, device: inp.device.value.trim() || null, weightKg: numVal(inp.weightKg) };
    for (const keys of Object.values(GROUPS)) for (const k of keys) body[k] = numVal(inp[k]);
    const form = ev.currentTarget;
    if (form.getAttribute("aria-busy") === "true") return;
    form.setAttribute("aria-busy", "true");
    try {
      if (entry) await send("PUT", `/api/v1/journal/${entry.id}`, body);
      else await send("POST", "/api/v1/journal", body);
      if (body.device && !draft) localStorage.setItem(DEVICE_KEY, body.device);
      onSaved();
    } catch (err) {
      form.removeAttribute("aria-busy");
      msg.replaceChildren(notice(err.message, "error"));
    }
  };

  const groups = Object.entries(GROUPS).map(([g, keys]) => {
    const has = keys.some((k) => own[k] !== undefined);
    const el = h("details", { class: "body-group", open: has || g === "fat" || g === "muscle" },
      h("summary", {}, t(`body.group.${g}`)),
      h("div", { class: "form-grid" }, keys.map((k) => field(label(k), inp[k]))));
    groupEls[g] = el;
    return el;
  });

  return h("form", { class: "editor body-form", onsubmit: save },
    h("h3", {}, entry ? t("body.form.editTitle") : t("body.form.newTitle")),
    h("p", { class: "small muted" }, t("body.form.lead")),
    h("details", { class: "body-paste", open: !entry && !draft },
      h("summary", {}, t("body.paste.title"), " ", info("body.paste")),
      h("p", { class: "small muted" }, t("body.paste.how")),
      paste,
      h("div", { class: "toolbar" }, h("button", { class: "btn secondary small", type: "button", onclick: fill }, t("body.paste.fill"))),
      pasteMsg),
    h("div", { class: "form-grid" },
      field(t("body.form.date"), inp.date), field(t("body.form.time"), inp.time),
      field(t("body.form.device"), inp.device), field(label("weightKg"), inp.weightKg)),
    h("datalist", { id: listId }, devices.map((d) => h("option", { value: d }))),
    groups,
    field(t("body.form.text"), inp.text, "wide"),
    msg,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "submit" }, t("common.save")),
      h("button", { class: "btn secondary", type: "button", onclick: onCancel }, t("common.cancel"))));
}

function numInput(v, placeholder) {
  return h("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: v ?? "", placeholder: placeholder ?? "" });
}

function fieldUnit(k) {
  if (UNIT_OF[k]) return UNIT_OF[k].u;
  return k.endsWith("Kg") ? "kg" : k.endsWith("Pct") ? "%" : "";
}

