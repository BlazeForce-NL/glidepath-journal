// The library: every exercise with its moving drawing, and the equipment in the gym and at home.
// Switching equipment off hides its exercises here, in the pickers and for the coach.
import { h, t, field, fmtDate, numVal } from "../lib.js";
import { icon, panel } from "../panel.js";
import { S, act, button, explain, goneText, openNote, post, search, sheetForm, there, thumb } from "./strength-parts.js";

let filter = { query: "", muscle: null, all: false, home: false };

export async function libraryView(root, d, reload) {
  const part = new URLSearchParams(location.hash.split("?")[1]).get("deel");
  const list = h("div", { class: "st-library" }), count = h("p", { class: "muted small", role: "status" }), chips = h("div", { class: "chips small-chips", role: "group", "aria-label": S("muscles") });
  const find = h("input", { type: "search", autocomplete: "off", "aria-label": S("search"), placeholder: S("search"), value: filter.query, oninput: () => { filter.query = find.value; draw(); } });
  const used = new Set(d.program?.days.flatMap(x => x.items.map(i => i.exercise)) ?? []);
  function draw() {
    const place = filter.home ? "home" : "gym";
    chips.replaceChildren(...[null, ...d.muscles.map(m => m.key)].map(k => h("button", { type: "button", class: "chip", "aria-pressed": String(k === filter.muscle), onclick: () => { filter.muscle = k; draw(); } }, k ? d.muscles.find(m => m.key === k).name : S("all"))));
    chips.prepend(h("button", { type: "button", class: "chip", "aria-pressed": String(filter.home), onclick: () => { filter.home = !filter.home; draw(); } }, S("brief.home")));
    const found = search(d.exercises.filter(e => !e.hidden && (filter.all || there(e, place)) && (!filter.muscle || e.muscle === filter.muscle)), d, filter.query);
    count.textContent = S("found", { count: found.length });
    list.replaceChildren(...found.map(e => h("button", { type: "button", class: "st-card" + (there(e, place) ? "" : " st-gone"), onclick: () => detail(e) }, thumb(e), h("strong", {}, e.name), h("small", { class: "muted" }, d.muscles.find(m => m.key === e.muscle)?.name), used.has(e.key) ? h("small", { class: "st-tag" }, S("inProgram")) : null, e.thumb ? h("small", { class: "st-tag" }, S(e.thumb > 0 ? "thumb.liked" : "thumb.disliked")) : null, there(e, place) ? null : h("small", { class: "st-warn" }, goneText(place)))));
  }

  function detail(e) {
    const sheet = panel(e.name, "life-sheet st-sheet"), last = d.last[e.key];
    sheet.content.append(...[explain(d, e), last ? h("p", { class: "small muted" }, S("lastDone", { date: fmtDate(last.date) })) : null, h("div", { class: "st-row" },
      button([icon("note", 18), S("noteAndVideo")], () => { sheet.close(); openNote(e, () => detail(e)); }, "btn secondary small"),
      e.own ? [button(t("common.edit"), () => { sheet.close(); own(e); }, "btn secondary small"), act(t("common.delete"), async () => { if (confirm(S("removeOwnAsk", { name: e.name }))) { await post({ action: "removeExercise", key: e.key }); sheet.close(); reload(); } }, "btn ghost small")] : null)].filter(Boolean));
    sheet.open();
  }

  function own(e = null) {
    const name = h("input", { maxlength: 60, required: true, value: e?.name ?? "" }), muscle = h("select", {}, d.muscles.map(m => h("option", { value: m.key, selected: m.key === e?.muscle }, m.name)));
    const how = h("select", {}, ["kg", "hand", "body", "help", "time"].map(k => h("option", { value: k, selected: k === e?.load }, S("load." + k)))), step = h("input", { type: "number", inputmode: "decimal", min: 0, max: 25, step: "any", value: e?.step ?? 2.5 });
    const needs = h("select", {}, h("option", { value: "" }, S("noEquipment")), d.equipment.map(x => h("option", { value: x.key, selected: e?.needs[0] === x.key }, x.name)));
    sheetForm(S(e ? "editOwn" : "newOwn"), [field(S("name"), name), h("div", { class: "life-pair" }, field(S("mainMuscle"), muscle), field(S("equipmentShort"), needs)), field(S("counting"), how), field(S("step"), step)], async () => {
      await post({ action: "exercise", ...(e ? { key: e.key } : {}), note: e?.note ?? null, video: e?.video ?? null, custom: { name: name.value, muscle: muscle.value, also: e?.also ?? [], needs: [needs.value, ...(e?.needs.slice(1) ?? [])].filter(Boolean), load: how.value, step: numVal(step) ?? 0 } });
      reload();
    });
  }

  /** Switches for one place. The gym starts with everything on, home with only a mat. */
  function gear(place) {
    const key = place === "home" ? "home" : "available", state = h("p", { class: "small", role: "status" }), summary = h("small", { class: "muted" }), on = new Set(d.equipment.filter(x => x[key]).map(x => x.key));
    const tally = () => { summary.textContent = " " + S("gearCount", { on: on.size, total: d.equipment.length }); };
    let queue = Promise.resolve();
    function toggle(x, box) {
      on[box.checked ? "add" : "delete"](x.key);
      tally();
      // One after the other, so two quick taps cannot overwrite each other.
      const have = new Set(on);
      queue = queue.then(async () => {
        try {
          await post({ action: "equipment", ...(place === "home" ? { home: [...have] } : { off: d.equipment.filter(g => !have.has(g.key)).map(g => g.key) }) });
          for (const g of d.equipment) g[key] = have.has(g.key);
          for (const e of d.exercises) e[key] = !e.hidden && e.needs.every(k => have.has(k));
          state.textContent = S("gearSaved", { count: d.exercises.filter(e => e[key]).length });
          draw();
        } catch (e) { on[box.checked ? "delete" : "add"](x.key); box.checked = !box.checked; tally(); state.textContent = e.message || S("failed"); }
      });
    }
    tally();
    return h("details", { class: "card st-gear", open: part === (place === "home" ? "thuis" : "apparatuur") }, h("summary", {}, h("strong", {}, S(place === "home" ? "gearHome" : "gear")), summary), h("p", { class: "muted small" }, S(place === "home" ? "gearHomeText" : "gearText")), state,
      d.groups.map(g => h("fieldset", {}, h("legend", {}, S("group." + g)), d.equipment.filter(x => x.group === g).map(x => { const box = h("input", { type: "checkbox", role: "switch", checked: x[key], onchange: () => toggle(x, box) }); return h("label", { class: "gp-insulin-switch" }, box, h("span", {}, x.name)); }))));
  }
  draw();
  root.replaceChildren(gear("gym"), gear("home"), h("section", {}, h("div", { class: "st-find" }, find, button([icon("add", 18), S("newOwn")], () => own(), "btn secondary small")), chips,
    h("label", { class: "check small" }, h("input", { type: "checkbox", checked: filter.all, onchange: ev => { filter.all = ev.target.checked; draw(); } }), S("showAll")), count, list), h("p", { class: "small muted" }, S("disclaimer")));
}
