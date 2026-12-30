// The programme: training days, exercises, sets, repetitions, rest and an optional weight. Changes are kept in
// this screen until they are saved as a new version; an earlier version can always be put back.
import { h, t, n, field, fmtStamp } from "../lib.js";
import { info } from "../help.js";
import { icon } from "../panel.js";
import { S, act, brakeCard, button, byKey, goneText, itemText, muscleBars, pickExercise, post, restText, sheetForm, there, thumb } from "./strength-parts.js";
import { proposalCard, templates } from "./strength.js";
import { defaultItem, minutes } from "../strength-session.js";

/** Unsaved work survives a look at another tab, not a reload of the page. */
let work = null;

export async function programView(root, d, reload) {
  // ?kort= opens a short session next to the programme in the same editor; "nieuw" starts an empty one.
  const params = new URLSearchParams(location.hash.split("?")[1]), which = params.get("kort"), short = which !== null, fresh = which === "nieuw";
  const p = short ? d.shorts.find(x => String(x.id) === which) ?? null : d.program, known = byKey(d);
  if (short && !p && !fresh) return void (location.hash = "#/kracht");
  if (work && work.short !== short) work = null;
  if (fresh) work ??= { short, id: null, version: null, name: "", days: [{ name: S("brief.name"), weekday: null, place: "home", items: [] }], at: 0, dirty: true };
  if (work && (work.id !== (p?.id ?? null) || (work.id !== null && work.version !== p.version))) work = null;
  if (!p && !work) return root.replaceChildren(...[proposalCard(d, reload), h("h2", { class: "life-title" }, S("chooseStart")), templates(d, reload),
    h("p", {}, button(S("fromScratch"), () => { work = { short, id: null, version: null, name: S("myProgram"), days: [{ name: S("dayName", { n: 1 }), weekday: null, items: [] }], at: 0, dirty: true }; reload(); }))].filter(Boolean));
  work ??= { short, id: p.id, version: p.version, name: p.name, days: structuredClone(p.days), at: Math.min(p.next?.day ?? 0, p.days.length - 1), dirty: false };
  const host = h("div", {});
  const touch = () => { work.dirty = true; draw(); };
  const move = (list, i, by) => { const [x] = list.splice(i, 1); list.splice(i + by, 0, x); };

  function editItem(day, i) {
    const item = day.items[i], e = known.get(item.exercise), timed = e.load === "time";
    const num = (v, min, max, step = 1) => h("input", { type: "number", inputmode: "decimal", min, max, step, value: v ?? "" });
    const sets = num(item.sets, 1, 12), min = num(item.min, 1, timed ? 7200 : 100), max = num(item.max, 1, timed ? 7200 : 100), rest = num(item.rest, 0, 900, 5), kilo = num(item.kg, 0, 600, "any"), rir = num(item.rir, 0, 5), note = h("input", { maxlength: 200, value: item.note ?? "" });
    for (const x of [sets, min, max, rest]) x.required = true;
    const pair = (...x) => h("div", { class: "life-pair" }, x);
    sheetForm(e.name, [pair(field(S("sets"), sets), field(S("restSeconds"), rest)), pair(field(S(timed ? "secondsMin" : "repsMin"), min), field(S(timed ? "secondsMax" : "repsMax"), max)),
      h("p", { class: "small muted" }, S("rangeHint")), pair(field(S("kgFixed"), kilo), field(S("rirField"), rir)), h("p", { class: "small muted" }, S("kgHint")), field(S("itemNote"), note)], async () => {
      const v = x => x.value === "" ? undefined : Number(x.value.replace(",", "."));
      if (v(max) < v(min)) throw new Error(S("rangeError"));
      const next = { exercise: item.exercise, sets: v(sets), min: v(min), max: v(max), rest: v(rest), kg: v(kilo), rir: v(rir), note: note.value.trim() || undefined };
      day.items[i] = Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined));
      touch();
    }, S("apply"), [button(S("swap"), ev => { ev.currentTarget.closest("dialog").close(); pickExercise(d, { title: S("swapTitle", { name: e.name }), home: day.place === "home", swap: e, skip: day.items.map(x => x.exercise), pick: x => {
      const { kg: _kg, note: _note, ...same } = item;
      day.items[i] = (x.load === "time") === timed ? { ...same, exercise: x.key } : defaultItem(x);
      touch();
    } }); })]);
  }
  const addExercise = day => pickExercise(d, { title: S("addExercise"), home: day.place === "home", skip: day.items.map(i => i.exercise), pick: e => { day.items.push(defaultItem(e)); touch(); } });

  function dayBox() {
    const day = work.days[work.at];
    const name = h("input", { maxlength: 60, value: day.name, onchange: () => { day.name = name.value.trim() || S("dayName", { n: work.at + 1 }); touch(); } });
    const on = h("select", { onchange: () => { day.weekday = on.value ? Number(on.value) : null; touch(); } }, h("option", { value: "" }, S("anyDay")), [1, 2, 3, 4, 5, 6, 7].map(w => h("option", { value: w, selected: w === day.weekday }, S("weekday." + w))));
    const where = h("select", { onchange: () => { if (where.value === "home") day.place = "home"; else delete day.place; touch(); } }, ["gym", "home"].map(x => h("option", { value: x, selected: x === (day.place ?? "gym") }, S("place." + x))));
    return h("section", { class: "card st-day" }, field(S("training"), name), h("div", { class: "life-pair" }, field(S("where"), where), field(S("fixedDay"), on)),
      day.items.length ? h("p", { class: "muted small" }, S("daySum", { count: day.items.length, minutes: minutes(day.items, known) })) : h("p", { class: "muted" }, S("noItems")),
      h("ol", { class: "st-items" }, day.items.map((i, j) => { const e = known.get(i.exercise), ok = there(e, day.place); return h("li", { class: ok ? "" : "st-gone" },
        h("button", { type: "button", class: "st-pick", onclick: () => editItem(day, j) }, thumb(e), h("span", {}, h("strong", {}, e.name), h("small", { class: "muted" }, [itemText(e, i), restText(i)].filter(Boolean).join(" · ")), i.note ? h("small", { class: "muted" }, i.note) : null, ok ? null : h("small", { class: "st-warn" }, goneText(day.place)))),
        h("span", { class: "st-move" }, button(icon("up", 18), () => { move(day.items, j, -1); touch(); }, "gp-icon-btn", { "aria-label": S("up", { name: e.name }), disabled: j === 0 }), button(icon("down", 18), () => { move(day.items, j, 1); touch(); }, "gp-icon-btn", { "aria-label": S("down", { name: e.name }), disabled: j === day.items.length - 1 }),
          button(icon("delete", 18), () => { day.items.splice(j, 1); touch(); }, "gp-icon-btn", { "aria-label": S("removeItem", { name: e.name }) }))); })),
      h("div", { class: "st-row" }, button([icon("add"), S("addExercise")], () => addExercise(day), "btn"), work.days.length > 1 ? button(S("removeDay"), () => { if (!day.items.length || confirm(S("removeDayAsk", { name: day.name }))) { work.days.splice(work.at, 1); work.at = Math.max(0, work.at - 1); touch(); } }, "btn ghost small") : null));
  }

  function balance() {
    const sets = {};
    for (const i of work.days.flatMap(x => x.items)) { const e = known.get(i.exercise); for (const [m, share] of [[e.muscle, 1], ...e.also.map(a => [a, .5])]) sets[m] = (sets[m] ?? 0) + i.sets * share; }
    // The same rule as after a session: at least 4 sets and 30% more than the highest of the last four weeks.
    const name = k => d.muscles.find(m => m.key === k).name.toLowerCase(), much = d.usual ? Object.entries(sets).filter(([k, v]) => k !== "cardio" && v - d.usual[k] >= 4 && v > d.usual[k] * 1.3) : [];
    return Object.keys(sets).length ? h("section", { class: "card" }, h("h2", {}, S("balance"), " ", info("strength.muscle")), h("p", { class: "muted small" }, S("balanceText")), much.map(([k, v]) => h("p", { class: "notice" }, h("b", {}, S("brake.sets.title", { muscle: name(k) })), " ", S("brake.sets.text", { new: n(v, v % 1 ? 1 : 0), old: n(d.usual[k], d.usual[k] % 1 ? 1 : 0) }))), muscleBars(d, sets)) : null;
  }

  async function save() {
    if (work.days.some(x => !x.items.length)) throw new Error(S("emptyDay"));
    await post({ action: "program", ...(work.id === null ? { kind: short ? "short" : "program" } : { id: work.id, version: work.version }), name: short ? work.days[0].name : work.name, days: work.days });
    work = null;
    if (short) location.hash = "#/kracht"; else reload();
  }
  function draw() {
    const name = h("input", { maxlength: 60, value: work.name, onchange: () => { work.name = name.value.trim() || S("myProgram"); touch(); } });
    host.replaceChildren(...[
      short ? h("p", {}, h("a", { class: "btn ghost small", href: "#/kracht", onclick: () => { work = null; } }, "‹ " + S("brief.title"))) : h("section", { class: "card" }, field(S("programName"), name), p ? h("p", { class: "muted small" }, S("version", { n: p.version, when: fmtStamp(p.since, "dateLong", d.timeZone) }), p.author === "coach" ? " · " + S("byCoach") : "", p.reason ? h("span", { class: "st-reason" }, p.reason) : null) : null,
        h("div", { class: "chips", role: "group", "aria-label": S("trainings") }, work.days.map((x, i) => h("button", { type: "button", class: "chip", "aria-pressed": String(i === work.at), onclick: () => { work.at = i; draw(); } }, x.name, x.weekday ? h("small", {}, " " + S("weekday." + x.weekday).slice(0, 2)) : "")),
          work.days.length < 7 ? h("button", { type: "button", class: "chip", onclick: () => { work.days.push({ name: S("dayName", { n: work.days.length + 1 }), weekday: null, items: [] }); work.at = work.days.length - 1; touch(); } }, "+ " + S("addDay")) : null)),
      dayBox(), short ? null : balance(),
      work.dirty ? h("div", { class: "st-savebar" }, act(S(short ? "brief.save" : "saveProgram"), save, "btn"), button(S("undo"), () => { work = null; if (fresh) location.hash = "#/kracht"; else reload(); }, "btn secondary")) : null,
      p && !short ? more() : null,
      p && short ? h("p", {}, act(S("brief.remove"), async () => { if (confirm(S("removeProgramAsk", { name: p.name }))) { await post({ action: "removeProgram", id: p.id }); work = null; location.hash = "#/kracht"; } }, "btn ghost small")) : null,
    ].filter(Boolean));
  }
  function more() {
    const others = d.programs.filter(x => !x.active);
    return h("details", { class: "card more" }, h("summary", {}, S("moreProgram")),
      d.versions.length > 1 ? h("div", {}, h("h3", {}, S("versions")), d.versions.map(v => h("div", { class: "st-version" }, h("span", {}, h("strong", {}, S("versionShort", { n: v.version })), " ", h("small", { class: "muted" }, fmtStamp(v.createdAt, "dateLong", d.timeZone), " · ", S(v.author === "coach" ? "byCoach" : "byYou")), v.reason ? h("small", { class: "muted" }, v.reason) : null),
        v.version === p.version ? h("small", {}, S("active")) : act(S("putBack"), async () => { await post({ action: "restore", id: p.id, version: v.version }); work = null; reload(); }, "btn secondary small")))) : null,
      others.length ? h("div", {}, h("h3", {}, S("otherPrograms")), others.map(x => h("div", { class: "st-version" }, h("strong", {}, x.name), h("span", { class: "st-row" }, act(S("activate"), async () => { await post({ action: "activate", id: x.id }); work = null; reload(); }, "btn secondary small"),
        act(t("common.delete"), async () => { if (confirm(S("removeProgramAsk", { name: x.name }))) { await post({ action: "removeProgram", id: x.id }); reload(); } }, "btn ghost small"))))) : null,
      h("h3", {}, S("newProgram")), h("p", { class: "muted small" }, S("newProgramText")), templates(d, () => { work = null; reload(); }));
  }
  draw();
  const hurting = d.brakes.filter(b => b.id === "pain");
  root.replaceChildren(...[brakeCard(d, hurting, reload), short ? null : proposalCard(d, () => { work = null; reload(); }), host].filter(Boolean));
}
