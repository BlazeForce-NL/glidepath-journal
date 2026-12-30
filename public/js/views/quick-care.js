// One tap to record a medicine you logged before, two taps to repeat a strength exercise. Both only repeat
// your own earlier entries: nothing is suggested, and insulin always goes through its own form.
import { h, t, get, send, n, notice, field, numVal, fmtDate, todayLocal, nowHHMM } from "../lib.js";
import { panel } from "../panel.js";
import { savedMoment } from "./moment-actions.js";

const Q = (key, params) => t("plan.quick." + key, params);

export function medicationCard(items, reload) {
  if (!items.length) return null;
  const status = h("div", { role: "status" });
  const rows = items.map(m => {
    const save = state => async () => {
      for (const b of buttons) b.disabled = true;
      const date = todayLocal(), time = nowHHMM();
      try {
        const result = await send("POST", "/api/v1/journal", { kind: "note", topic: "medication", state, text: m.name, date, time,
          ...(m.quantity != null ? { quantity: m.quantity, unit: m.unit } : {}) });
        savedMoment(Q(state, { name: m.name }), { store: "journal", ...result }, Date.now(), reload);
        reload();
      } catch {
        status.replaceChildren(notice(Q("failed"), "warn"));
        for (const b of buttons) b.disabled = false;
      }
    };
    const buttons = [
      h("button", { type: "button", class: "btn small", onclick: save("confirmed"), "aria-label": Q("takenLabel", { name: m.name }) }, Q("taken")),
      h("button", { type: "button", class: "btn secondary small", onclick: save("skipped"), "aria-label": Q("skippedLabel", { name: m.name }) }, Q("skip")),
    ];
    return h("div", { class: "plan-row" }, h("div", {}, h("strong", {}, m.name),
      m.quantity != null ? " " + n(m.quantity, m.quantity % 1 ? 1 : 0) + " " + t("personal." + m.unit) : null,
      h("small", { class: "muted" }, m.today ? Q("today." + m.today) : Q("notToday"))), h("div", { class: "plan-actions" }, buttons));
  });
  return h("section", { class: "card plan-card" }, h("h2", {}, Q("medication")), rows, status);
}

/** Today: the medicines you logged before, or nothing. */
export function medicationToday(reload) {
  const host = h("div", { class: "plan-today" });
  get("/api/v1/care").then(d => host.replaceChildren(...[medicationCard(d.medication, reload)].filter(Boolean))).catch(() => {});
  return host;
}

export function strengthCard(items, reload) {
  return h("section", { class: "card plan-card" }, h("h2", {}, Q("strength")),
    items.length ? items.map(e => h("button", { type: "button", class: "plan-repeat", onclick: () => repeat(e, reload) },
      h("strong", {}, e.exercise), h("span", {}, Q("set", { sets: e.sets, reps: e.reps, kg: n(e.kg, e.kg % 1 ? 1 : 0) })),
      h("small", { class: "muted" }, e.today ? Q("doneToday") : fmtDate(e.date)))) : h("p", { class: "muted" }, Q("noStrength")),
    h("p", {}, h("a", { class: "btn secondary small", href: "#/kracht" }, Q("newExercise"))));
}

function repeat(e, reload) {
  const sheet = panel(e.exercise, "", () => saving);
  let saving = false;
  const input = (value, step, max) => h("input", { type: "number", inputmode: "decimal", min: 0, max, step, value });
  const sets = input(e.sets, 1, 100), reps = input(e.reps, 1, 1000), kg = input(e.kg, 0.1, 1500);
  const status = h("div", { role: "alert" });
  const save = h("button", { type: "submit", class: "btn" }, Q("saveSet"));
  const form = h("form", { class: "editor", onsubmit: async event => {
    event.preventDefault();
    if (saving) return;
    saving = save.disabled = true;
    try {
      await send("POST", "/api/v1/coach", { action: "record", kind: "strength", date: todayLocal(),
        values: { exercise: e.exercise, muscle: e.muscle, sets: numVal(sets), reps: numVal(reps), kg: numVal(kg) } });
      saving = false;
      sheet.close();
      reload();
    } catch {
      saving = save.disabled = false;
      status.replaceChildren(notice(Q("failed"), "warn"));
    }
  } }, h("div", { class: "plan-fields" }, field(Q("sets"), sets), field(Q("reps"), reps), field(Q("kg"), kg)), status, h("div", { class: "actions" }, save));
  sheet.content.append(form);
  sheet.open(save);
}
