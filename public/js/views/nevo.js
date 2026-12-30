import { portionPicker, portieCredit, hasWeight } from "./portions.js";
import { h, get, send, field, select, n, signed, numVal, notice, t } from "../lib.js";
import { info } from "../help.js";

const action = (label, onclick, style = "secondary") => h("button", { class: `btn ${style}`, type: "button", onclick }, label);
const group = (s) => s.unit === "g" ? t("nevo.per100g") : t("nevo.per100ml");
const amount = (grams, per100) => per100 == null ? null : Math.round(grams * per100) / 100;
const delta = (a, b) => signed(Math.round((a - b) * 100) / 100, 2);

export function sourceLabel(source) {
  if (!source) return null;
  return h("div", { class: "muted small" }, t(source.carbsEdited ? "nevo.sourceEdited" : "nevo.source", { version: source.version, code: source.food.code }));
}

function credit(meta) {
  const link = (url, name) => h("a", { href: url, target: "_blank", rel: "noreferrer" }, name);
  // The attribution is the licence's required credit line and stays exactly as the server delivers it.
  return h("footer", { class: "nevo-credit muted small" }, meta.attribution, " ", info("nevo.source", t("nevo.help.source.title")), " · ",
    link(meta.url, t("nevo.credit.file")), " · ", link(meta.license, t("nevo.credit.license")), h("div", {}, t("nevo.credit.changes")));
}

// The comparison never mutates the selected ingredient, its recipes or a saved entry.
export function nevoPanel(ref, initialQuery, current, onClose, onSaved) {
  const query = h("input", { type: "search", placeholder: t("nevo.search.placeholder"), maxlength: 120, value: initialQuery });
  const result = h("div", { class: "nevo-list" });
  const status = h("p", { class: "muted small", role: "status" });
  const detail = h("div", { class: "nevo-detail", hidden: true });
  const credits = h("div", {});
  let timer, seq = 0;
  let active;
  const clear = () => {
    detail.hidden = true;
    detail.replaceChildren();
    active?.removeAttribute("aria-current");
    panel.classList.remove("chosen");
  };
  const lookup = async (id) => {
    try {
      const data = await get(`/api/v1/nevo/search?q=${encodeURIComponent(query.value.trim())}`);
      if (id !== seq) return;
      credits.replaceChildren(credit(data), portieCredit(data.portie) ?? "");
      status.textContent = !data.total ? t("nevo.search.none")
        : data.total > data.foods.length ? t("nevo.search.first", { shown: data.foods.length, count: data.total })
        : t("nevo.search.results", { count: data.total });
      for (const f of data.foods) {
        const button = h("button", { type: "button", class: "nevo-hit", onclick: () => {
          clear();
          active = button;
          button.setAttribute("aria-current", "true");
          panel.classList.add("chosen");
          detail.hidden = false;
          detail.replaceChildren(comparison(f, data, ref, current, onSaved, () => {
            clear();
            button.focus();
          }));
          detail.querySelector("h3").focus({ preventScroll: true });
          if (matchMedia("(max-width: 760px)").matches) detail.scrollIntoView({ block: "start" });
        } }, h("span", {}, h("b", {}, f.name), h("small", {}, `${f.code} · ${f.group}`)),
        h("span", {}, t("nevo.carbsG", { carbs: n(f.per100.carbs) }), h("small", {}, t("nevo.perBasis", { basis: group(f) }))));
        result.append(button);
      }
    } catch (e) {
      if (seq === id) status.replaceChildren(notice(t("nevo.search.failed", { detail: e.message }), "error"));
    }
  };
  function refresh() {
    clearTimeout(timer);
    const id = ++seq;
    clear();
    result.replaceChildren();
    status.textContent = t("nevo.search.hint");
    if (!query.value.trim()) return;
    status.textContent = t("nevo.search.busy");
    timer = setTimeout(() => lookup(id), 180);
  }
  query.addEventListener("input", refresh);
  const panel = h("section", { class: "card nevo", "aria-label": t("nevo.title") },
    h("div", { class: "nevo-top" }, h("div", {}, h("div", { class: "kicker" }, t("nevo.kicker")),
      h("h2", {}, t("nevo.title"), " ", info("nevo.panel", t("nevo.title")))), action(t("common.close"), () => { ++seq; clearTimeout(timer); onClose(); }, "ghost small")),
    field(t("nevo.search.label"), query), status, h("div", { class: "nevo-grid" }, result, detail), credits);
  refresh();
  requestAnimationFrame(() => { panel.scrollIntoView({ block: "start" }); query.focus({ preventScroll: true }); query.select(); });
  return panel;
}

function comparison(food, meta, ref, current, onSaved, back) {
  const { per100, code, name, unit, traces } = food;
  const summary = h("div", {}, action(t("nevo.back"), back, "ghost small"),
    h("h3", { tabindex: "-1" }, name), h("p", { class: "small muted" }, t("nevo.foodMeta", { version: meta.version, code, basis: group(food) })),
    food.note ? h("p", { class: "small" }, food.note) : null);
  const nutrients = h("div", { class: "nevo-nutrients" });
  function values(weight) {
    nutrients.replaceChildren(...[
      ["energy", per100.kcal, "ENERCC"], ["protein", per100.protein, "PROT"], ["fat", per100.fat, "FAT"],
      ["fibre", per100.fibre, "FIBT"], ["sugars", per100.sugars, "SUGAR"], ["polyols", per100.polyols, "POLYL"],
    ].map(([label, value, key]) => h("div", {}, h("span", { class: "muted small" }, t(`nevo.nutrient.${label}`)),
      h("b", {}, value == null ? t("nevo.unknown") : traces.includes(key) ? t("nevo.traces") : key === "ENERCC" ?
        t("nevo.kcal", { value: n(amount(weight, value), 0) }) : t("nevo.grams", { value: n(amount(weight, value)) })))));
  }
  const note = h("p", { class: "small muted" }, t("nevo.nutrientNote"), " ", info("nevo.nutrients", t("nevo.help.nutrients.title")));
  if (unit !== "g") {
    values(100);
    return h("div", {}, summary, notice(t("nevo.mlOnly")),
      h("b", {}, t("nevo.carbsPer100ml", { carbs: n(per100.carbs) })), nutrients, note);
  }
  const own = select([["", t("nevo.compare.none")], ...ref.ingredients.map((i) => [i.id, i.name])], current?.id ?? "");
  const weight = h("input", { inputmode: "decimal", value: "100", required: true });
  const compared = h("div", { "aria-live": "polite" });
  const recipes = h("div", { class: "small" });
  const saveName = h("input", { value: ref.ingredients.some((i) => i.name.toLowerCase() === name.toLowerCase()) ? t("nevo.save.duplicateName", { name, code }) : name,
    required: true, maxlength: 120 });
  const remember = h("input", { type: "checkbox" });
  const confirmed = h("input", { type: "checkbox", required: true });
  const msg = h("div", {});
  const submit = h("button", { type: "submit", class: "btn", disabled: true }, t("nevo.save.submit"));
  const selected = () => ref.ingredients.find((i) => String(i.id) === own.value);
  const valid = () => {
    const g = numVal(weight);
    return typeof g === "number" && g >= 0.1 && g <= 2000;
  };
  const enable = () => { submit.disabled = !confirmed.checked || !valid() || !saveName.value.trim(); };
  function recalc() {
    confirmed.checked = false;
    enable();
    const g = numVal(weight);
    const i = selected();
    recipes.replaceChildren();
    nutrients.replaceChildren();
    if (!valid()) {
      compared.replaceChildren(notice(t("nevo.compare.weightInvalid", { min: n(0.1), max: n(2000, 0) }), "error"));
      return;
    }
    const a = amount(g, per100.carbs);
    const b = amount(g, i?.carbsPer100g);
    const stat = (title, value) => h("div", {}, h("span", { class: "small" }, title), h("strong", {}, value));
    compared.replaceChildren(h("div", {}, h("div", { class: "nevo-stats" },
      stat(t("nevo.compare.nevo"), n(a, 2)), i ? stat(t("nevo.compare.own"), b === null ? t("nevo.unknown") : n(b, 2)) : null,
      b !== null ? stat(t("nevo.compare.diff"), delta(a, b)) : null),
      traces.includes("CHO") ? notice(t("nevo.compare.carbTraces")) : null,
      i && /\bml\b/i.test(i.portionLabel ?? "") ? notice(t("nevo.compare.mlPortion")) : null));
    values(g);
    if (!i) return;
    for (const meal of ref.meals) {
      const matches = meal.items.filter((item) => item.ingredientId === i.id);
      if (!matches.length) continue;
      const sum = meal.items.reduce((s, item) => s + (item.ingredientId === i.id ? amount(item.grams, per100.carbs) : item.carbs ?? 0), 0);
      const partial = meal.items.some((item) => item.ingredientId !== i.id && item.carbs === null);
      const label = (v, incomplete) => t(incomplete ? "nevo.recipes.atLeast" : "nevo.recipes.carbs", { carbs: n(v) });
      if (!recipes.childElementCount) recipes.append(h("b", {}, t("nevo.recipes.title"), " ", info("nevo.recipes", t("nevo.recipes.title"))));
      recipes.append(h("p", {}, t("nevo.recipes.line", { meal: meal.name, grams: n(matches.reduce((s, x) => s + x.grams, 0), 1),
        before: label(meal.carbs, meal.unknownItems), after: label(Math.round(sum * 10) / 10, partial) })));
    }
  }
  const picker = portionPicker({ ingredient: food, weight, recalc, meta: meta.portie });
  function changeOwn() {
    picker.reset();
    const i = selected();
    weight.value = hasWeight(i) ? i.portionG : 100;
    recalc();
  }
  own.addEventListener("change", changeOwn);
  weight.addEventListener("input", () => { picker.reset(); recalc(); });
  confirmed.addEventListener("change", enable);
  for (const input of [remember, saveName]) input.addEventListener("input", () => { confirmed.checked = false; enable(); });
  changeOwn();
  async function save(e) {
    e.preventDefault();
    if (submit.disabled || !confirmed.checked || !valid()) return;
    submit.disabled = true;
    msg.replaceChildren();
    const chosenName = saveName.value.trim();
    try {
      await send("POST", "/api/v1/nevo/ingredients", {
        code, unit, version: meta.version, name: chosenName, confirmed: true, measure: remember.checked ? picker.measure() : undefined, portionG: remember.checked ? numVal(weight) : null,
      });
      if (e.target.isConnected) await onSaved(chosenName);
    } catch (e) {
      msg.replaceChildren(notice(e.message, "error"));
      enable();
    }
  }
  return h("div", {}, summary, h("div", { class: "nevo-fields" },
    field(t("nevo.compare.with"), own), field(t("nevo.compare.weight"), weight)),
    picker.node, food.measures?.length ? null : h("p", { class: "small muted" }, t("nevo.compare.noMeasure")),
    compared, nutrients, note, recipes, h("form", { class: "nevo-save", onsubmit: save },
      h("h3", {}, t("nevo.save.title"), " ", info("nevo.save", t("nevo.save.title"))), field(t("nevo.save.name"), saveName),
      h("label", {}, remember, " ", t("nevo.save.remember")),
      h("label", {}, confirmed, " ", t("nevo.save.confirm")),
      h("p", { class: "small muted" }, t("nevo.save.note")),
      msg, submit));
}
