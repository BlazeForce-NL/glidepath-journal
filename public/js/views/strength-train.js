// Training mode: one exercise at a time, large controls for one hand, and a rest timer. Every change is kept on
// this device first and then sent, so a gym without reception loses nothing (docs/strength.md).
import { h, t, get, n, glu, ago, gClass, notice, fmtDate, fmtStamp } from "../lib.js";
import { icon } from "../panel.js";
import { hasTrend, trendArrow } from "./insights.js";
import { S, act, byKey, button, equipmentText, explain, goneText, kg, moving, openNote, pickExercise, post, range, redFlags, restText, setText, sheetForm, there, thumbs } from "./strength-parts.js";
import { begin, clock, complete, defaultItem, endOf, entry, jump, load, nextAt, payload, plates, ready, remaining, shorten, store, warmups, working } from "../strength-session.js";

const BAR = "glidepath.strength.bar";
const BARS = { barbell: 20, smith: 15, ezbar: 10, trapbar: 25 };

export const current = () => load(localStorage);
export const forget = () => store(localStorage, null);
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, "0")).join("");
/** Opens training mode. An unfinished training on this device always comes first. */
export function open(draft) {
  if (!current()) store(localStorage, draft);
  location.hash = "#/kracht?do=1";
}
/** `program`: the programme, or a short session with its own targets. */
export const start = (d, day, past = null, program = d.program) => open(begin({ key: newKey(), now: Date.now(), program, day, name: S("freeTraining"), exercises: d.exercises, last: d.last, past }));

/** Sends what is on this device. True when the server has it. A finished training is removed from the device afterwards. */
export async function flush(draft) {
  const r = await post(payload(draft));
  draft.id = r.id;
  draft.pending = false;
  return r.id;
}

// One audio context, opened by the tap on "set done": phones only allow sound after a touch.
let audio = null;
function wakeSound() { try { audio ??= new AudioContext(); if (audio.state === "suspended") void audio.resume(); } catch { audio = null; } }
function beep() {
  try { navigator.vibrate?.([200, 100, 200]); } catch { /* Not every phone vibrates. */ }
  if (!audio) return;
  for (const [i, tone] of [660, 660, 880].entries()) {
    const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + i * .22;
    o.frequency.value = tone;
    g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.4, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + .18);
    o.connect(g).connect(audio.destination); o.start(at); o.stop(at + .2);
  }
}

export async function trainView(root, d) {
  const draft = current(), known = byKey(d);
  if (!draft) return void (location.hash = "#/kracht");
  // A removed exercise would make the server refuse the whole training.
  draft.entries = draft.entries.filter(e => known.has(e.exercise));
  draft.at = Math.min(draft.at, Math.max(0, draft.entries.length - 1));
  // Where this training is, also when it was started on another device.
  draft.place ??= (draft.programId === d.program?.id ? d.program?.days[draft.day] : d.shorts.find(p => p.id === draft.programId)?.days[0])?.place ?? "gym";
  // A training that was already running before there were thumbs.
  draft.thumbs ??= { all: null, by: {} };
  const sure = new Map();
  let editing = null, warm = false, input = null, syncing = false, again = false, trouble = null, drawing = null, drawn = null, glucose = null;
  const keep = () => { if (!store(localStorage, draft)) trouble = S("noStorage"); };
  const here = () => draft.entries[draft.at] ?? null;

  async function sync() {
    if (draft.past) return;
    draft.pending = true;
    keep();
    if (syncing) { again = true; return; }
    syncing = true;
    try { do { again = false; await flush(draft); } while (again); trouble = null; keep(); }
    catch (e) { trouble = e.status >= 400 && e.status < 500 ? e.message : null; }
    syncing = false;
    drawState();
  }
  function go(i) { draft.at = i; editing = null; warm = false; input = null; draft.clock = null; keep(); draw(); scrollTo(0, 0); }

  // ---------- one set ----------

  function values() {
    const e = here(), item = known.get(e.exercise), v = editing !== null ? e.sets[editing] : input ?? ready(e);
    return { timed: item.load === "time", weight: ["kg", "hand", "help"].includes(item.load) || item.step > 0, kg: v.kg, reps: v.reps, seconds: v.seconds };
  }
  function saveSet(v) {
    const e = here(), item = known.get(e.exercise), timed = item.load === "time", now = Date.now();
    const set = { warmup: warm, kg: v.kg, reps: timed ? null : v.reps, seconds: timed ? v.seconds : null, rir: null, doneAt: draft.past ? null : now };
    if (editing !== null) { Object.assign(e.sets[editing], { kg: set.kg, reps: set.reps, seconds: set.seconds, warmup: warm }); editing = null; warm = false; input = null; }
    else {
      e.sets.push(set);
      e.skipped = false;
      draft.clock = null;
      input = warm ? null : { kg: v.kg, reps: v.reps, seconds: v.seconds };
      if (!draft.past && e.item.rest && !(complete(e) && nextAt(draft) < 0)) draft.rest = { until: now + (warm ? Math.min(60, e.item.rest) : e.item.rest) * 1000, total: warm ? Math.min(60, e.item.rest) : e.item.rest };
      warm = false;
      // The question how much was left belongs to the set just done, so the exercise stays in view until the next one is chosen.
      if (complete(e)) e.extra = false;
    }
    keep();
    void sync();
    draw(".st-main");
  }

  function stepper(label, value, step, set, o = {}) {
    const box = h("input", { type: "text", inputmode: o.time ? "numeric" : "decimal", "aria-label": label, value: o.time ? clock(value ?? 0) : value === null ? "" : kg(value), onfocus: ev => ev.target.select() });
    const show = v => { box.value = o.time ? clock(v) : kg(v); set(v); o.after?.(v); };
    const read = () => {
      const raw = box.value.trim().replace(",", ".");
      if (raw === "") return o.empty ? null : 0;
      if (o.time && raw.includes(":")) { const [m, s] = raw.split(":").map(Number); return m * 60 + s; }
      return Number(raw);
    };
    box.addEventListener("input", () => { const v = read(), ok = v === null || Number.isFinite(v) && v >= 0; box.toggleAttribute("aria-invalid", !ok); set(ok ? v : NaN); o.after?.(ok ? v : null); });
    const move = by => { const v = read() || 0; show(Math.max(o.min ?? 0, Math.round((v + by) * 100) / 100)); };
    return h("div", { class: "st-step" }, h("span", {}, label), h("div", {}, button("−", () => move(-step), "st-minus", { "aria-label": S("less", { what: label }) }), box, button("+", () => move(step), "st-plus", { "aria-label": S("more", { what: label }) })));
  }

  function setForm(e, item) {
    const v = values(), state = { kg: v.weight ? v.kg : null, reps: v.reps, seconds: v.seconds };
    const status = h("div", { role: "alert" }), plate = h("div", {});
    const bar = item.needs.find(k => BARS[k]);
    const drawPlates = () => plate.replaceChildren(bar && item.load === "kg" && state.kg ? plateRow(state.kg, bar, () => drawPlates()) : "");
    drawPlates();
    // A weight far above the last six weeks is asked about once; "that is right" counts for this weight and lower.
    const leap = h("div", { role: "status" }), recent = d.last[e.exercise]?.recent;
    const drawLeap = () => leap.replaceChildren(!draft.past && !warm && jump(item, state.kg, recent) && !(sure.has(item.key) && !(item.load === "help" ? state.kg < sure.get(item.key) : state.kg > sure.get(item.key)))
      ? h("div", { class: "notice st-leap" }, h("b", {}, S("brake.jump.title")), h("p", {}, S(item.load === "help" ? "brake.jump.help" : "brake.jump.text", { old: kg(recent.kg), new: kg(state.kg) })), button(S("brakeRight"), () => { sure.set(item.key, state.kg); drawLeap(); }, "btn secondary small")) : "");
    drawLeap();
    const remember = () => { if (editing === null) input = { ...state }; };
    const count = working(e).length, edit = editing !== null;
    const done = () => {
      if (Object.values(state).some(x => Number.isNaN(x)) || (v.timed ? !state.seconds : state.reps === null)) return status.replaceChildren(notice(S("checkNumbers"), "error"));
      // An empty weight is nearly always a forgotten one, and then the next training has nothing to build on.
      if (state.kg === null && (item.load === "kg" || item.load === "hand")) return status.replaceChildren(notice(S("weightMissing"), "error"));
      if (!draft.past) wakeSound();
      saveSet(state);
    };
    const label = edit ? t("common.save") : warm ? S("warmDone") : S("setDone", { n: count + 1 });
    return h("div", { class: "st-set" },
      h("div", { class: "st-steps" },
        v.weight ? stepper(S("kgLabel." + item.load), state.kg, item.step || 2.5, x => { state.kg = x; remember(); }, { empty: true, after: () => { drawPlates(); const had = leap.childElementCount; drawLeap(); if (leap.childElementCount && !had) clear(leap); } }) : null,
        v.timed ? stepper(S("time"), state.seconds, state.seconds >= 180 ? 30 : 5, x => { state.seconds = x; remember(); }, { time: true, min: 1 })
          : stepper(item.side ? S("repsSide") : S("reps"), state.reps, 1, x => { state.reps = x === null ? null : Math.round(x); remember(); })),
      plate, leap, status,
      h("div", { class: "st-go" },
        v.timed && !edit && !draft.past ? timer(e, state) : null,
        button([icon("check"), label], done, "btn st-main" + (v.timed && !edit && !draft.past ? " st-quiet" : ""))),
      h("div", { class: "st-row" },
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: warm, onchange: ev => { warm = ev.target.checked; draw(); } }), S("warmup")),
        edit ? [button(S("removeSet"), () => { e.sets.splice(editing, 1); editing = null; warm = false; keep(); void sync(); draw(); }, "btn danger small"), button(t("common.cancel"), () => { editing = null; warm = false; draw(); }, "btn ghost small")] : null));
  }

  /**
   * Counts down to the goal and on after it. It runs on the clock, so a locked screen does not slow it down.
   * A hold starts after five seconds, to get into position. One side at a time counts down twice.
   */
  function timer(e, state) {
    const item = known.get(e.exercise), lead = item.muscle === "cardio" ? 0 : 5000;
    const run = (goal, first = null) => { wakeSound(); draft.clock = { from: Date.now() + lead, goal, first, beeped: false }; draft.rest = null; keep(); draw(); tick(); };
    if (!draft.clock) return button([icon("timeline"), S("startClock")], () => run(state.seconds || e.item.min), "btn st-main");
    const { goal, first } = draft.clock, one = item.side && first == null;
    return button([h("b", { class: "st-clock" }, ""), " ", item.side ? S(one ? "sideOne" : "sideTwo") : S("stopClock")], () => {
      const done = Math.round((Date.now() - draft.clock.from) / 1000);
      // Stopped while getting ready: nothing was done yet.
      if (done < 1) { draft.clock = null; keep(); return draw(); }
      if (one) return run(goal, done);
      state.seconds = first == null ? done : Math.min(first, done);
      saveSet(state);
    }, "btn st-main");
  }

  function plateRow(total, kind, redraw) {
    let bars = {};
    try { bars = JSON.parse(localStorage.getItem(BAR)) ?? {}; } catch { /* The usual weight then. */ }
    const bar = Number.isFinite(bars[kind]) ? bars[kind] : BARS[kind], p = total === null || Number.isNaN(total) ? null : plates(total, bar);
    const pick = h("select", { "aria-label": S("barWeight"), onchange: () => { try { localStorage.setItem(BAR, JSON.stringify({ ...bars, [kind]: Number(pick.value) })); } catch { /* Only for this visit. */ } redraw(); } },
      [...new Set([0, 5, 7.5, 10, 15, 20, 25, bar])].sort((a, b) => a - b).map(w => h("option", { value: w, selected: w === bar }, S("bar", { kg: kg(w) }))));
    return h("div", { class: "st-plates" }, h("div", { class: "st-disks", "aria-hidden": "true" }, p?.side.map(w => h("i", { class: "st-disk st-p" + String(w).replace(".", "-") }))),
      h("span", {}, !p ? S("barOnly") : p.side.length ? S("perSide", { plates: p.side.map(kg).join(" + ") }) : S("emptyBar"), p?.left ? " " + S("platesLeft", { kg: kg(p.left) }) : ""), pick);
  }

  // ---------- the screen ----------

  const head = h("div", { class: "st-head" }), strip = h("nav", { class: "st-strip", "aria-label": S("exercises") }), body = h("div", { class: "st-body" }), rest = h("div", { class: "st-rest", role: "timer", hidden: true }), state = h("p", { class: "st-sync small", role: "status" });
  const elapsed = h("span", { class: "num" }), togo = h("span", {}), sugar = h("span", { class: "st-sugar" });
  root.replaceChildren(h("div", { class: "st-train", "aria-live": "off" }, head, strip, body, state, rest));
  head.append(h("a", { class: "st-back", href: "#/kracht", "aria-label": S("backKeep") }, icon("back")), h("div", {}, h("h1", {}, draft.name), h("p", {}, draft.past ? fmtStamp(draft.start, "weekday", d.timeZone) : [elapsed, togo], sugar)),
    button(S(draft.past ? "saveTraining" : "finish"), finish, "btn small st-finish"));

  function drawState() {
    state.replaceChildren(trouble ? notice(trouble, "error") : draft.past ? "" : draft.pending ? S("onDevice") : draft.id ? S("stored") : "");
  }
  function drawStrip() {
    strip.replaceChildren(...draft.entries.map((e, i) => {
      const done = working(e).length, x = known.get(e.exercise);
      return h("button", { type: "button", class: e.skipped ? "skipped" : complete(e) ? "done" : "", "aria-current": i === draft.at ? "step" : null, onclick: () => go(i) },
        h("span", { "aria-hidden": "true" }, complete(e) && !e.skipped ? "✓" : i + 1), x.name, h("small", {}, e.skipped ? S("skipped") : `${done}/${e.item.sets}`));
    }), button([icon("add", 18), S("add")], () => add(), "st-add"));
    // Only the strip itself scrolls; scrollIntoView would move the page too.
    const on = strip.querySelector("[aria-current]");
    if (on) strip.scrollLeft = on.offsetLeft - strip.clientWidth / 2 + on.clientWidth / 2;
  }

  function why(e, item) {
    const s = e.target;
    if (!s) return null;
    const goal = item.load === "time" ? clock(s.seconds) : s.reps;
    return h("div", { class: "st-target" },
      h("p", {}, h("strong", {}, `${e.item.sets} × ${range(item, e.item)}`), " ", h("span", { class: "muted" }, [item.side ? S("eachSide") : "", restText(e.item), e.item.rir !== undefined ? S("keepRir", { count: e.item.rir }) : ""].filter(Boolean).join(" · "))),
      h("p", {}, h("b", {}, s.kg !== null ? S("today", { kg: kg(s.kg), goal }) : S("todayNoKg", { goal: item.load === "time" ? goal : `${goal} ${S("repsUnit")}` })), " ", S(s.why === "first" && ["body", "time"].includes(item.load) ? "why.firstBody" : s.why === "cap" && item.needs.includes("bands") && item.key !== "band_pull_up" ? "why.capBand" : "why." + s.why)),
      s.last ? h("p", { class: "muted small" }, S("lastTime", { date: fmtDate(s.last.date) }), " ", s.last.sets.map(x => setText(item, x)).join(", ")) : null,
      e.item.note ? h("p", { class: "st-note" }, icon("speak", 18), h("span", {}, e.item.note)) : null);
  }

  function draw(focus) {
    const e = here();
    drawStrip(); drawState(); drawRest();
    if (!e) {
      body.replaceChildren(h("div", { class: "card st-empty" }, h("h2", {}, S("emptyTitle")), h("p", { class: "muted" }, S("emptyText")), button([icon("add"), S("addExercise")], () => add(), "btn st-main")));
      return;
    }
    const item = known.get(e.exercise), next = nextAt(draft), full = complete(e) && !e.extra && editing === null;
    // The drawing keeps moving while the sets around it change.
    if (drawn !== e.exercise) { drawn = e.exercise; drawing = moving(item); }
    const warmNow = !draft.past && !warm && editing === null && !e.sets.length ? warmups(item, e.target?.kg, item.needs.includes("barbell") ? 20 : 0) : [];
    let number = 0;
    body.replaceChildren(...[
      h("section", { class: "card st-now", "aria-labelledby": "st-now" },
        h("div", { class: "st-title" }, h("div", {}, h("h2", { id: "st-now" }, item.name), h("p", { class: "muted small" }, equipmentText(d, item), there(item, draft.place) ? "" : ` · ${goneText(draft.place)}`))),
        h("div", { class: "st-look" }, drawing ?? null, h("div", {}, why(e, item),
          h("button", { type: "button", class: "st-own", onclick: () => openNote(item, () => draw()) }, icon("note", 18), h("span", {}, item.note || S("addNote"))))),
        e.sets.length ? h("ol", { class: "st-sets" }, e.sets.map((s, i) => h("li", {}, h("button", { type: "button", "aria-pressed": String(editing === i), "aria-label": S("editSet", { set: setText(item, s) }), onclick: () => { editing = editing === i ? null : i; warm = editing === i && !!s.warmup; draw(); } },
          h("span", { class: "st-no" }, s.warmup ? S("warmShort") : ++number), h("strong", {}, setText(item, s)), h("small", { class: "muted" }, s.rir != null ? S("rirLeft", { count: s.rir }) : ""), icon("edit", 18))))) : null,
        warmNow.length ? h("div", { class: "st-warm" }, h("span", { class: "small muted" }, S("warmHint")), warmNow.map(w => button(`${kg(w.kg)} kg × ${w.reps}`, () => { warm = true; wakeSound(); saveSet({ kg: w.kg, reps: w.reps, seconds: null }); }, "chip"))) : null,
        full ? h("div", { class: "st-go" },
          next >= 0 ? button([S("next", { name: known.get(draft.entries[next].exercise).name }), icon("next")], () => go(next), "btn st-main") : button([icon("check"), S(draft.past ? "saveTraining" : "finishAll")], finish, "btn st-main"),
          button(S("extraSet"), () => { e.extra = true; e.skipped = false; draw(); }, "btn secondary"))
          : setForm(e, item),
        draft.past && !e.sets.length ? button(S("asPlanned"), () => { const v = ready(e); for (let i = 0; i < e.item.sets; i++) e.sets.push({ warmup: false, kg: v.kg, reps: item.load === "time" ? null : v.reps, seconds: item.load === "time" ? v.seconds : null, rir: null, doneAt: null }); keep(); draw(".st-main"); }, "btn secondary") : null),
      h("div", { class: "st-tools" },
        button([icon("swap", 20), S("swap")], swap), !full && !complete(e) ? button([icon("next", 20), S("skip")], () => { e.skipped = true; keep(); next >= 0 ? go(next) : draw(); }) : null,
        !e.sets.length ? button([icon("delete", 20), S("takeOut")], () => { draft.entries.splice(draft.at, 1); go(Math.max(0, Math.min(draft.at, draft.entries.length - 1))); }) : null,
        !draft.past && !draft.short && draft.entries.length > 2 ? button([icon("timeline", 20), S("short")], () => { shorten(draft, k => known.get(k).muscle === "cardio"); keep(); e.skipped && next >= 0 ? go(nextAt(draft)) : draw(); }) : null),
      e.sets.length ? h("div", { class: "st-rate" }, h("span", {}, S("thumb.exercise")), thumbs(draft.thumbs.by[e.exercise] ?? null, item.name, v => { v ? draft.thumbs.by[e.exercise] = v : delete draft.thumbs.by[e.exercise]; keep(); void sync(); })) : null,
      e.sets.length ? h("label", { class: "check st-pain" }, h("input", { type: "checkbox", checked: draft.pain.includes(e.exercise), onchange: ev => { draft.pain = draft.pain.filter(k => k !== e.exercise).concat(ev.target.checked ? [e.exercise] : []); keep(); void sync(); draw(ev.target.checked ? ".st-hurt" : null); } }), S("pain")) : null,
      draft.pain.includes(e.exercise) ? h("div", { class: "notice error st-hurt" }, h("b", {}, S("brake.now.title")), h("p", {}, S("painText")), button(S("swap"), swap, "btn secondary small"), redFlags()) : null,
      h("details", { class: "card st-how" }, h("summary", {}, S("how")), explain(d, item))].filter(Boolean));
    if (!focus) return;
    const main = body.querySelector(focus);
    main?.focus({ preventScroll: true });
    clear(main);
  }

  /** The rest bar lies over the bottom of the screen: brings what matters now above it. */
  function clear(el) {
    if (!el) return;
    const under = el.getBoundingClientRect().bottom + 12 - (rest.hidden ? innerHeight : rest.getBoundingClientRect().top);
    if (under > 0) scrollBy({ top: Math.min(under, el.getBoundingClientRect().top - 90) });
  }

  function add() {
    pickExercise(d, { title: S("addExercise"), home: draft.place === "home", skip: draft.entries.map(e => e.exercise), pick: (e, place) => { draft.place = place; draft.entries.push(entry(e, defaultItem(e), null, d.last[e.key])); go(draft.entries.length - 1); } });
  }
  function swap() {
    const old = here(), e = known.get(old.exercise);
    pickExercise(d, { title: S("swapTitle", { name: e.name }), swap: e, home: draft.place === "home", skip: draft.entries.map(x => x.exercise), pick: (x, place) => {
      draft.place = place;
      const same = (x.load === "time") === (e.load === "time"), item = same ? { ...old.item, exercise: x.key } : defaultItem(x);
      delete item.kg; delete item.note;
      const fresh = entry(x, item, null, d.last[x.key]);
      // Sets already done stay with the exercise they were done on.
      if (old.sets.length) { old.item = { ...old.item, sets: Math.max(1, working(old).length) }; draft.entries.splice(draft.at + 1, 0, fresh); go(draft.at + 1); }
      else { draft.entries[draft.at] = fresh; go(draft.at); }
    } });
  }

  // ---------- rest ----------

  let restShown = null;
  function drawRest() {
    const r = draft.rest, left = r ? (r.until - Date.now()) / 1000 : 0;
    if (!r) { rest.hidden = true; restShown = null; return; }
    if (left <= 0) { if (left > -5) beep(); draft.rest = null; keep(); rest.hidden = true; restShown = null; return; }
    const e = here(), s = e?.sets.at(-1), ask = s && !s.warmup && known.get(e.exercise).load !== "time" && editing === null, id = `${r.total}|${ask ? e.sets.length + e.exercise + s.rir : ""}`;
    if (restShown !== id) {
      restShown = id;
      const move = by => { r.until += by * 1000; r.total = Math.max(r.total + by, 1); keep(); drawRest(); };
      rest.replaceChildren(h("div", { class: "st-count" }, h("i", {}), h("strong", { class: "num" }), h("span", {}, S("rest"))),
        h("div", { class: "st-row" }, button("−15", () => move(-15), "chip", { "aria-label": S("restLess") }), button("+15", () => move(15), "chip", { "aria-label": S("restMore") }), button(S("restSkip"), () => { draft.rest = null; keep(); drawRest(); }, "chip")),
        ask ? h("div", { class: "st-ask" }, h("span", {}, S("rirAsk")), h("div", { class: "chips", role: "group", "aria-label": S("rirAsk") }, [0, 1, 2, 3, 4].map(x => h("button", { type: "button", class: "chip", "aria-pressed": String(s.rir === x), onclick: () => { s.rir = x; void sync(); draw(); } }, x === 4 ? "4+" : x)))) : "");
      rest.hidden = false;
    }
    rest.querySelector("strong").textContent = clock(Math.ceil(left));
    rest.querySelector("i").style.setProperty("width", `${Math.min(100, left / r.total * 100)}%`);
  }

  // ---------- finish ----------

  function finish() {
    const sets = draft.entries.reduce((a, e) => a + working(e).length, 0), end = draft.past ? draft.end : endOf(draft, Date.now()), open = draft.entries.filter(e => !complete(e)).length;
    let effort = draft.effort;
    const note = h("textarea", { rows: 2, maxlength: 500, value: draft.note, placeholder: S("finishNote") }), scale = h("div", { class: "chips scale st-effort", role: "group", "aria-label": S("effort") });
    const drawScale = () => scale.replaceChildren(...Array.from({ length: 10 }, (_, i) => h("button", { type: "button", class: "chip", "aria-pressed": String(effort === i + 1), onclick: () => { effort = i + 1; drawScale(); } }, i + 1)));
    drawScale();
    const drop = act(S(draft.past ? "dropChanges" : "drop"), async () => {
      if (!confirm(S(draft.past ? "dropChangesAsk" : "dropAsk"))) return;
      if (!draft.past && draft.id) await post({ action: "removeSession", id: draft.id });
      forget(); sheet.close(); location.hash = "#/kracht";
    }, "btn ghost small");
    const sheet = sheetForm(S(draft.past ? "saveTraining" : "finishTitle"), [
      h("p", {}, S("finishSum", { count: sets, time: clock((end - draft.start) / 1000) }), open && !draft.past ? " " + S("finishOpen", { count: open }) : ""),
      sets ? [h("div", { class: "st-rate" }, h("b", {}, S("thumb.session")), thumbs(draft.thumbs.all, S("thumb.whole"), v => { draft.thumbs.all = v; keep(); })), h("div", {}, h("b", {}, S("effort")), h("p", { class: "small muted" }, S("effortHint")), scale), h("label", { class: "field" }, S("noteLabel"), note)] : h("p", {}, S("finishNone"))],
    async () => {
      if (!sets) return;
      draft.effort = effort; draft.note = note.value.trim(); draft.end = end; draft.rest = null;
      // From here the device copy is a finished training: it waits for the server when there is no reception.
      if (!draft.past) { draft.pending = true; keep(); }
      while (syncing) await new Promise(done => setTimeout(done, 100));
      let id;
      try { id = await flush(draft); }
      catch (e) {
        if (e.status >= 400 && e.status < 500) { if (!draft.past) draft.end = null; keep(); throw e; }
        draft.waiting = true; keep(); location.hash = "#/kracht"; return;
      }
      const fresh = !draft.past;
      forget();
      location.hash = `#/kracht?sessie=${id}${fresh ? "&klaar=1" : ""}`;
    }, S("saveTraining"), [drop]);
  }

  // ---------- clock, glucose and screen ----------

  async function drawGlucose() {
    if (draft.past || !root.isConnected) return;
    try { glucose = await get("/api/v1/glucose/latest?range=3h"); } catch { /* The last value stays, with its age. */ }
    const l = glucose?.latest;
    sugar.replaceChildren();
    if (!l) return;
    const fresh = Date.now() - l.t < 20 * 60_000;
    sugar.className = "st-sugar " + (fresh ? gClass(l.v, glucose.settings) : "old");
    sugar.append(glu(l.v), fresh && hasTrend(glucose.trend) ? trendArrow(glucose.trend, "st-arrow") : "", h("small", {}, ago(l.t)));
  }
  let lock = null;
  const awake = async () => { if (draft.past || document.hidden || !root.isConnected || (lock && !lock.released)) return; try { lock = await navigator.wakeLock?.request("screen"); } catch { /* The phone decides. */ } };
  const back = () => { if (!root.isConnected) return stop(); void awake(); if (!document.hidden) { tick(); void drawGlucose(); if (draft.pending) void sync(); } };
  function tick() {
    if (!root.isConnected) return stop();
    if (draft.past) return;
    elapsed.textContent = clock((Date.now() - draft.start) / 1000);
    const left = remaining(draft, known);
    togo.textContent = left ? S("toGo", { minutes: left }) : "";
    drawRest();
    const run = body.querySelector(".st-clock"), e = here();
    if (run && draft.clock) {
      const s = (Date.now() - draft.clock.from) / 1000;
      const goal = draft.clock.goal ?? e.item.min, left = goal - s;
      run.textContent = s < 0 ? S("getReady", { count: Math.ceil(-s) }) : left > 0 ? clock(Math.ceil(left)) : "+" + clock(Math.floor(-left));
      if (!draft.clock.beeped && left <= 0) { draft.clock.beeped = true; beep(); keep(); }
    }
  }
  const ticker = setInterval(tick, 500), sugarTimer = setInterval(drawGlucose, 60_000);
  function stop() { clearInterval(ticker); clearInterval(sugarTimer); document.removeEventListener("visibilitychange", back); removeEventListener("online", back); lock?.release().catch(() => {}); lock = null; }
  document.addEventListener("visibilitychange", back);
  addEventListener("online", back);
  draw(); tick(); void awake(); void drawGlucose();
}
