// Shared by the strength screens: texts, exercise pickers and small building blocks (docs/strength.md).
import { h, t, n, send, notice } from "../lib.js";
import { info } from "../help.js";
import { panel, icon } from "../panel.js";
import { figure, movingFigure } from "../strength-figures.js";
import { clock } from "../strength-session.js";

export const S = (key, params) => t("strength." + key, params);
export const post = body => send("POST", "/api/v1/strength", body);
export const kg = v => n(v, v % 1 === 0 ? 0 : Math.round(v * 100) % 10 === 0 ? 1 : 2);
export const byKey = d => new Map(d.exercises.map(e => [e.key, e]));

/** A button that runs a change and shows a failure next to itself. */
export function act(label, run, cls = "btn secondary", attrs = {}) {
  const b = h("button", { type: "button", class: cls, onclick: async () => {
    b.disabled = true;
    b.parentElement?.querySelector(":scope > .st-fail")?.remove();
    try { await run(); } catch (e) { const box = notice(e.message || S("failed"), "error"); box.classList.add("st-fail"); b.after(box); }
    b.disabled = false;
  }, ...attrs }, label);
  return b;
}
export const button = (label, run, cls = "btn secondary", attrs = {}) => h("button", { type: "button", class: cls, onclick: run, ...attrs }, label);

/** "40 kg × 12", "12 × +5 kg", "1:00". */
export function setText(e, s) {
  if (e.load === "time") return clock(s.seconds ?? 0) + (s.kg ? ` · ${kg(s.kg)} kg` : "");
  if (e.load === "body") return S("repsOnly", { reps: s.reps }) + (s.kg ? ` + ${kg(s.kg)} kg` : "");
  if (s.kg === null || s.kg === undefined) return S("repsOnly", { reps: s.reps });
  return (e.load === "help" ? S("helpShort") + " " : "") + `${kg(s.kg)} kg × ${s.reps}`;
}
export const range = (e, i) => { const f = v => e.load === "time" ? clock(v) : String(v); return i.min === i.max ? f(i.min) : `${f(i.min)}–${f(i.max)}`; };
/** "3 × 8–12" with the weight the programme sets, if any. */
export const itemText = (e, i) => `${i.sets} × ${range(e, i)}` + (i.kg !== undefined ? ` · ${kg(i.kg)} kg` : "");
export const restText = i => i.rest ? S("restShort", { time: clock(i.rest) }) : "";

export const thumb = e => { const box = h("span", { class: "st-thumb", "aria-hidden": "true" }), svg = figure(e.key, [e.muscle, ...e.also], { still: .5 }); box.append(svg ?? icon("sport")); return box; };
export const moving = e => movingFigure(e.key, [e.muscle, ...e.also], { label: S("figure", { name: e.name }), play: S("play"), pause: S("pause"), start: S("begin"), end: S("end") });
export const muscleText = (d, e) => { const name = k => d.muscles.find(m => m.key === k)?.name ?? k; return [name(e.muscle), ...e.also.map(name)].join(", "); };
export const equipmentText = (d, e) => e.needs.map(k => d.equipment.find(x => x.key === k)?.name ?? k).join(", ") || S("noEquipment");
export const videoSearch = e => "https://www.youtube.com/results?search_query=" + encodeURIComponent(e.name + " " + S("videoQuery"));

/** Drawing, cues, equipment and the two video links. */
export function explain(d, e) {
  return h("div", { class: "st-explain" }, moving(e) ?? h("div", { class: "sf-none" }, S("noFigure")),
    h("div", {}, e.cues.length ? h("ol", { class: "st-cues" }, e.cues.map(c => h("li", {}, c))) : null,
      h("p", { class: "small" }, h("b", {}, S("muscles") + ": "), muscleText(d, e)), h("p", { class: "small" }, h("b", {}, S("equipmentShort") + ": "), equipmentText(d, e)),
      e.note ? h("p", { class: "st-note" }, icon("note", 18), h("span", {}, e.note)) : null,
      h("div", { class: "st-row" }, e.video ? h("a", { class: "btn secondary small", href: e.video, target: "_blank", rel: "noreferrer" }, S("ownVideo")) : null,
        h("a", { class: "btn secondary small", href: videoSearch(e), target: "_blank", rel: "noreferrer" }, S("findVideo")))));
}

/** Own note (seat position) and own video link with an exercise. */
export function openNote(e, done) {
  const note = h("textarea", { rows: 3, maxlength: 300, value: e.note ?? "", placeholder: S("noteHint") }), video = h("input", { type: "url", maxlength: 300, value: e.video ?? "", placeholder: "https://" });
  const step = e.step > 0 && !e.own ? h("input", { type: "number", inputmode: "decimal", min: .25, max: 25, step: "any", required: true, value: e.step }) : null;
  sheetForm(e.name, [h("label", { class: "field" }, S("ownNote"), note), h("label", { class: "field" }, S("videoLink"), video), step ? h("label", { class: "field" }, S("ownStep"), step) : null],
    async () => { await post({ action: "exercise", key: e.key, note: note.value || null, video: video.value.trim() || null, step: step ? Number(step.value) : null }); if (step) e.step = Number(step.value); e.note = note.value.trim() || null; e.video = video.value.trim() || null; done(); });
}

export function sheetForm(title, content, save, label = t("common.save"), extra = []) {
  let busy = false;
  const sheet = panel(title, "life-sheet st-sheet", () => busy), status = h("div", { role: "alert" }), ok = h("button", { type: "submit", class: "btn" }, label);
  sheet.content.append(h("form", { class: "life-form", onsubmit: async ev => {
    ev.preventDefault();
    if (busy) return;
    busy = ok.disabled = true;
    try { const keep = await save(); busy = ok.disabled = false; if (keep !== false) sheet.close(); }
    catch (e) { busy = ok.disabled = false; status.replaceChildren(notice(e.message || S("failed"), "error")); }
  } }, content, status, h("div", { class: "actions" }, ok, extra)));
  sheet.open();
  return sheet;
}

/** Whether the equipment is there, in the gym or at home, and what to say when it is not. */
export const there = (e, place) => place === "home" ? e.home : e.available;
export const goneText = place => S(place === "home" ? "notAtHome" : "notAvailable");
/** Search and muscle filter over the exercises that can be done there. Replacements for `swap` come on top. `pick` also hears the place. */
export function pickExercise(d, { title, swap = null, pick, skip = [], home = false }) {
  const sheet = panel(title, "life-sheet st-sheet"), find = h("input", { type: "search", "aria-label": S("search"), placeholder: S("search"), autocomplete: "off", oninput: () => draw() });
  const chips = h("div", { class: "chips small-chips", role: "group", "aria-label": S("muscles") }), list = h("div", { class: "st-picks" });
  let muscle = null;
  const all = d.exercises.filter(e => !e.hidden && !skip.includes(e.key)), known = byKey(d);
  const row = e => h("button", { type: "button", class: "st-pick", onclick: () => { sheet.close(); pick(e, home ? "home" : "gym"); } }, thumb(e), h("span", {}, h("strong", {}, e.name), h("small", { class: "muted" }, muscleText(d, e))));
  function draw() {
    const place = home ? "home" : "gym", first = swap ? home ? swap.homeAlternatives : swap.alternatives : [];
    chips.replaceChildren(...[null, ...d.muscles.map(m => m.key)].map(k => h("button", { type: "button", class: "chip", "aria-pressed": String(k === muscle), onclick: () => { muscle = k; draw(); } }, k ? d.muscles.find(m => m.key === k).name : S("all"))));
    chips.prepend(h("button", { type: "button", class: "chip", "aria-pressed": String(home), onclick: () => { home = !home; draw(); } }, S("brief.home")));
    const found = search(all, d, find.value).filter(e => (!muscle || e.muscle === muscle) && there(e, place)), top = !muscle && !find.value.trim() ? first.map(k => known.get(k)).filter(e => e && there(e, place) && !skip.includes(e.key)) : [];
    list.replaceChildren(...(top.length ? [h("h3", {}, S("alternatives")), ...top.map(row), h("h3", {}, S("allExercises"))] : []), ...found.map(row), ...(found.length ? [] : [h("p", { class: "muted" }, S("nothingFound"))]));
  }
  draw();
  sheet.content.append(find, chips, list);
  sheet.open();
}
const plain = s => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function search(list, d, query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return words.length ? list.filter(e => { const text = plain([e.name, muscleText(d, e), equipmentText(d, e)].join(" ")); return words.every(w => text.includes(w)); }) : list;
}

/** Sets per muscle as bars, largest first. */
export function muscleBars(d, sets) {
  const rows = Object.entries(sets).filter(([k, v]) => v > 0 && k !== "cardio").sort((a, b) => b[1] - a[1]), top = Math.max(10, ...rows.map(r => r[1]));
  return h("div", { class: "st-bars" }, rows.map(([k, v]) => h("div", { class: "st-bar" }, h("span", {}, d.muscles.find(m => m.key === k)?.name ?? k),
    h("i", {}, h("b", { style: `width:${v / top * 100}%` })), h("span", { class: "num" }, n(v, v % 1 ? 1 : 0)))));
}

/** When to slow down. One at a time, the most important first; a stop stays until it no longer applies. */
export function brakeCard(d, brakes, done) {
  const b = brakes[0];
  if (!b) return null;
  const p = { exercise: byKey(d).get(b.exercise)?.name ?? "", muscle: (d.muscles.find(m => m.key === b.muscle)?.name ?? "").toLowerCase(), old: b.from === undefined ? "" : n(b.from, b.from % 1 ? 1 : 0), new: b.to === undefined ? "" : n(b.to, b.to % 1 ? 1 : 0) };
  return h("section", { class: `card st-brake st-${b.level}`, "aria-labelledby": "st-brake" }, icon("shield", 28), h("div", {}, h("h2", { id: "st-brake" }, S(`brake.${b.id}.title`, p)), h("p", {}, S(`brake.${b.id}.text`, p)),
    b.id === "pain" ? redFlags() : null,
    h("div", { class: "st-row" }, b.level === "stop" ? null : act(S("brakeOk"), async () => { await post({ action: "dismiss", key: b.key }); done(); }, "btn secondary small"), h("small", { class: "muted" }, S("brakeNote")), info("strength.brake"))));
}
export const redFlags = () => h("details", { class: "st-flags" }, h("summary", {}, S("flags.title")), h("ul", {}, ["stop", "emergency", "doctor", "physio", "shaky"].map(k => h("li", {}, h("b", {}, S(`flags.${k}.lead`)), " ", S(`flags.${k}.text`)))));

/** Thumb up or down. Tapping the chosen one again takes it back. `set` may return a promise. */
export function thumbs(value, label, set) {
  const box = h("div", { class: "st-thumbs", role: "group", "aria-label": label }), status = h("span", { class: "small", role: "alert" });
  const drawBox = () => box.replaceChildren(...[1, -1].map(v => h("button", { type: "button", class: "st-like" + (v < 0 ? " st-like-down" : ""), "aria-pressed": String(value === v), "aria-label": `${S(v > 0 ? "thumb.up" : "thumb.down")}: ${label}`, onclick: async () => {
    const old = value;
    value = value === v ? null : v;
    drawBox();
    box.children[v > 0 ? 0 : 1].focus();
    try { await set(value); status.textContent = ""; } catch (e) { value = old; drawBox(); status.textContent = e.message || S("failed"); }
  } }, icon("thumb", 20))), status);
  drawBox();
  return box;
}
