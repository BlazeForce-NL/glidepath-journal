// Proeven: compare two ways of eating or moving on your own glucose, in a drawn order, with a fixed measure
// and no verdict before both have been done often enough.
import { h, t, get, send, n, gl, gdelta, gdiff, unitLabel, pageHead, notice, field, select, fmtStamp } from "../lib.js";
import { complaintLabel } from "./meal-rating.js";
import { info } from "../help.js";

const X = (key, params) => t("plan.trial." + key, params);
const TEMPLATES = { food: "lunch", order: "order", walk: "walk" };
const REASONS = ["other_portion", "extra_food", "ill", "stress", "sensor", "other"];
const rise = v => (v == null ? "–" : gdelta(v) + " " + unitLabel());
const reason = r => X("reason." + r.replace("manual:", "manual_"));

export function verdictText(tr) {
  if (tr.verdict === "collecting") return X("collecting");
  const d = tr.difference, range = { low: gdelta(d.low), high: gdelta(d.high), unit: unitLabel() };
  if (tr.verdict === "unclear") return X("unclear", range);
  return X("clear", { name: tr.verdict === "a_lower" ? tr.a : tr.b, value: gdiff(Math.abs(d.value)), ...range });
}

export async function trialsView(root) {
  const [d, grouping] = await Promise.all([get("/api/v1/trials"), get("/api/v1/meal-groups").catch(() => null)]), reload = () => trialsView(root);
  const status = h("div", { role: "alert" });
  const run = async (body, button) => {
    if (button) button.disabled = true;
    try { await send("POST", "/api/v1/trials", body); await reload(); } catch (e) {
      if (button) button.disabled = false;
      status.replaceChildren(notice(e.message || X("failed"), "warn"));
      status.scrollIntoView({ block: "center" });
    }
  };
  const active = d.trials.find(x => !x.closedAt), done = d.trials.filter(x => x.closedAt);
  const start = active ? null : startForm(run);
  root.replaceChildren(pageHead(X("kicker"), t("nav.route.proeven"), X("intro")), status,
    active ? activeCard(active, d, run) : start.node,
    cardsCard(d.cards, start, grouping, reload), ...(done.length ? [h("section", { class: "card plan-card" }, h("h2", {}, X("finished")), done.map(x => h("details", {},
      h("summary", {}, x.title, " · ", X("decision." + x.decision)), h("p", {}, verdictText(x)), sides(x), x.decisionNote ? h("p", {}, x.decisionNote) : null)))] : []),
    h("p", { class: "small muted" }, X("disclaimer")));
}

const sides = x => h("div", { class: "plan-sides" }, ["a", "b"].map(k => {
  const s = x.sides[k];
  return h("div", {}, h("small", {}, k.toUpperCase()), h("strong", {}, x[k]), h("span", {}, X("count", { n: s.n, total: x.perVariant })),
    x.ready ? [h("b", {}, rise(s.rise)), h("small", { class: "muted" }, X("spread", { low: gdelta(s.min), high: gdelta(s.max), start: gl(s.start) }))]
      : h("progress", { max: x.perVariant, value: Math.min(s.n, x.perVariant), "aria-label": x[k] }));
}));

function activeCard(x, d, run) {
  const meals = d.meals.filter(m => m.date >= x.start);
  const meal = select(meals.map(m => [m.entryId, fmtStamp(m.t, "weekday") + " · " + (m.name || X("unnamed"))]), meals[0]?.entryId, {});
  const variant = select([["a", "A · " + x.a], ["b", "B · " + x.b]], x.next ?? "a", {});
  const note = h("input", { maxlength: 300 });
  return h("section", { class: "card plan-card" }, h("p", { class: "kicker" }, X("running")), h("h2", {}, x.title, " ", info("plan.trial")),
    x.next ? h("p", { class: "plan-next" }, X("next"), " ", h("strong", {}, x.next.toUpperCase() + " · " + x[x.next])) : h("p", { class: "plan-next" }, X("enough")),
    x.kind === "walk" ? notice(X("walkSafety")) : null,
    x.lows ? notice(X("lows", { count: x.lows }), "warn") : null,
    sides(x), h("p", {}, verdictText(x)),
    h("h3", {}, X("link")), meals.length ? h("div", { class: "plan-link" }, field(X("meal"), meal), field(X("done"), variant),
      h("button", { type: "button", class: "btn", onclick: e => run({ action: "run", id: x.id, entryId: Number(meal.value), variant: variant.value }, e.currentTarget) }, X("linkButton")))
      : h("p", { class: "muted" }, X("noMeals"), " ", h("a", { href: "#/logboek?new=1" }, X("logMeal"))),
    x.runs.length ? h("details", { open: x.runs.length < 4 }, h("summary", {}, X("runs", { count: x.runs.length })), x.runs.map(r => h("div", { class: "plan-row" },
      h("div", {}, h("strong", {}, r.variant.toUpperCase() + " · " + (r.response ? fmtStamp(r.response.t, "weekday") : "–")),
        h("small", { class: "muted" }, r.counted ? X("counted") : r.reasons.map(reason).join(" · "), r.noWalk ? " · " + X("noWalk") : "", r.planned !== r.variant ? " · " + X("swapped") : "")),
      h("div", { class: "plan-actions" }, select([["", X("keepRun")], ...REASONS.map(k => [k, X("reason.manual_" + k)])], r.excluded ?? "",
        { "aria-label": X("exclude"), onchange: e => run({ action: "exclude", runId: r.id, reason: e.target.value || null }) }),
      h("button", { type: "button", class: "btn ghost small", onclick: e => run({ action: "unlink", runId: r.id }, e.currentTarget) }, X("unlink")))))) : null,
    h("details", {}, h("summary", {}, X("close")), !x.ready ? h("p", { class: "small muted" }, X("early")) : null, field(X("closeNote"), note),
      h("div", { class: "plan-actions" }, ["a", "b", "none"].map(k => h("button", { type: "button", class: "btn secondary small",
        onclick: e => { if (confirm(X("confirmClose"))) run({ action: "close", id: x.id, decision: k, note: note.value }, e.currentTarget); } }, X("choose." + k))))));
}

function startForm(run) {
  const title = h("input", { maxlength: 80, required: true }), a = h("input", { maxlength: 120, required: true }), b = h("input", { maxlength: 120, required: true });
  const per = select([5, 6, 7, 8, 10].map(k => [k, X("times", { count: k })]), 5);
  const safety = h("div", {});
  let kind = "food";
  const buttons = Object.keys(TEMPLATES).map(k => h("button", { type: "button", class: "btn secondary small", "aria-pressed": "false", onclick: () => fill(k) }, X("template." + TEMPLATES[k] + ".name")));
  function fill(k, first, second) {
    kind = k;
    const text = key => X("template." + TEMPLATES[k] + "." + key);
    title.value = text("title");
    a.value = first ?? text("a");
    b.value = second ?? text("b");
    safety.replaceChildren(...(k === "walk" ? [notice(X("walkSafety"))] : []));
    buttons.forEach((el, i) => el.setAttribute("aria-pressed", String(Object.keys(TEMPLATES)[i] === k)));
  }
  fill("food");
  const node = h("section", { class: "card plan-card" }, h("h2", {}, X("startTitle"), " ", info("plan.trial")), h("p", {}, X("startHelp")), h("div", { class: "plan-actions" }, buttons),
    h("form", { onsubmit: e => { e.preventDefault(); run({ action: "start", kind, title: title.value, a: a.value, b: b.value, perVariant: Number(per.value) }, e.submitter); } },
      field(X("question"), title), h("div", { class: "plan-variants" }, field("A", a), field("B", b)), field(X("howOften"), per), safety, h("button", { type: "submit", class: "btn" }, X("start"))));
  return { node, fill };
}

function cardsCard(cards, start, grouping, reload) {
  const ranked = cards.filter(c => c.n >= 3), rest = cards.filter(c => c.n < 3);
  const rated = cards.filter(c => c.tolerance.rated).sort((a, b) => b.tolerance.score - a.tolerance.score || b.tolerance.rated - a.tolerance.rated);
  const chosen = new Map();
  const pick = c => h("button", { type: "button", class: "btn ghost small", "aria-pressed": "false", onclick: e => {
    if (chosen.has(c.recipe)) chosen.delete(c.recipe); else chosen.set(c.recipe, c.name);
    e.currentTarget.setAttribute("aria-pressed", String(chosen.has(c.recipe)));
    if (chosen.size === 2) { start.fill("food", ...chosen.values()); start.node.scrollIntoView({ behavior: "smooth" }); }
  } }, X("compare"));
  const extra = c => [c.members.length ? h("small", { class: "muted" }, X("together", { names: c.members.map(m => m.name).join(", ") })) : null,
    c.carbsMin != null && c.carbsMax - c.carbsMin > Math.max(10, .3 * c.carbsMax) ? h("small", { class: "muted" }, X("carbsRange", { low: n(c.carbsMin, 0), high: n(c.carbsMax, 0) })) : null];
  const verdict = c => { const v = c.tolerance; return v.rated ? h("small", { class: "muted" }, X("rated", { good: v.good, ok: v.ok, bad: v.bad }),
    v.complaints.length ? " · " + v.complaints.map(k => `${complaintLabel(k.key).toLowerCase()} ${k.count}×`).join(", ") : "") : null; };
  const list = h("div", {});
  const byGlucose = () => [h("p", { class: "small muted" }, X("cardsHelp")),
    ranked.map(c => h("div", { class: "plan-row" }, h("div", {}, h("strong", {}, c.name),
      h("small", { class: "muted" }, X("cardDetail", { count: c.n, low: gdelta(c.min), high: gdelta(c.max), peak: c.peakMin == null ? "–" : n(c.peakMin, 0) }), " · ", t("plan.compass.certainty." + c.certainty)), verdict(c), extra(c)),
      h("div", { class: "plan-actions" }, h("b", {}, rise(c.rise)), start ? pick(c) : null))),
    !ranked.length ? h("p", { class: "muted" }, X("noCards")) : null,
    rest.length ? h("details", {}, h("summary", {}, X("few", { count: rest.length })), rest.slice(0, 30).map(c => h("div", { class: "plan-row" }, h("div", {}, c.name, verdict(c), extra(c)), h("small", { class: "muted" }, X("usable", { n: c.n, times: c.times }))))) : null];
  const byTolerance = () => [h("p", { class: "small muted" }, X("toleranceHelp")),
    rated.length ? rated.map(c => h("div", { class: "plan-row" }, h("div", {}, h("strong", {}, c.name), verdict(c), extra(c)), c.n >= 3 ? h("b", {}, rise(c.rise)) : null)) : h("p", { class: "muted" }, X("noRatings"))];
  const views = [["sortGlucose", byGlucose], ["sortTolerance", byTolerance]];
  const tabs = views.map(([key, view], i) => h("button", { type: "button", class: "chip", "aria-pressed": String(!i), onclick: () => show(i) }, X(key)));
  const show = i => { chosen.clear(); tabs.forEach((b, k) => b.setAttribute("aria-pressed", String(k === i))); list.replaceChildren(...views[i][1]().flat(9).filter(Boolean)); };
  show(0);
  return h("section", { class: "card plan-card" }, h("h2", {}, X("cards"), " ", info("plan.cards")),
    h("div", { class: "chips", role: "group", "aria-label": X("sortLabel") }, tabs), list, groupPart(grouping, reload));
}

/** Recipes that count as one meal. Look-alikes are only suggested; the owner decides. */
function groupPart(g, reload) {
  if (!g || g.meals.length < 2) return null;
  const status = h("div", { role: "alert" });
  const post = async (body, button) => {
    button.disabled = true;
    try { await send("POST", "/api/v1/meal-groups", body); await reload(); } catch (e) {
      button.disabled = false;
      status.replaceChildren(notice(e.message || X("failed"), "warn"));
    }
  };
  const label = m => `${m.name} (${m.complete === false ? "≥ " : ""}${X("carbs", { grams: n(m.carbs, 0) })})`;
  const boxes = g.meals.map(m => h("input", { type: "checkbox", value: m.id }));
  const name = h("input", { maxlength: 120 });
  return h("div", { class: "plan-group" }, h("h3", {}, X("group")), h("p", { class: "small muted" }, X("groupHelp")), status,
    g.suggestions.map(s => h("div", { class: "plan-row" }, h("div", {}, h("small", { class: "muted" }, X("suggest")), s.meals.map(m => h("div", {}, label(m)))),
      h("div", { class: "plan-actions" }, h("button", { type: "button", class: "btn small", onclick: e => post({ action: "group", mealIds: s.meals.map(m => m.id) }, e.currentTarget) }, X("yes")),
        h("button", { type: "button", class: "btn ghost small", onclick: e => post({ action: "skip", mealIds: s.meals.map(m => m.id) }, e.currentTarget) }, X("no"))))),
    g.groups.map(x => h("div", { class: "plan-row" }, h("strong", {}, x.name), h("div", { class: "plan-actions" },
      x.members.map(m => h("button", { type: "button", class: "btn ghost small", "aria-label": X("leave", { name: m.name }), onclick: e => post({ action: "leave", mealId: m.id }, e.currentTarget) }, m.name + " ×"))))),
    h("details", {}, h("summary", {}, X("choose")),
      h("div", { class: "plan-choices" }, g.meals.map((m, i) => h("label", { class: "check" }, boxes[i], label(m)))), field(X("groupName"), name),
      h("button", { type: "button", class: "btn secondary small", onclick: e => {
        const ids = boxes.filter(b => b.checked).map(b => Number(b.value));
        if (ids.length < 2) return status.replaceChildren(notice(X("groupNeed"), "warn"));
        void post({ action: "group", mealIds: ids, name: name.value }, e.currentTarget);
      } }, X("yes"))));
}
