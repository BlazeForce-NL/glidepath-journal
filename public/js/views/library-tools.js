import { h, t, field, select } from "../lib.js";
import { carbRange, ingredientColumns } from "../library-search.js";

export const browse = (key, params) => t("library.browse." + key, params);
const icons = {
  search: "M20.5 20.5 16 16 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  list: "M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12",
  favorite: "M12 21 3.6 12.6C-1 7 6.1-.6 12 5.7 17.9-.6 25 7 20.4 12.6Z",
  photo: "M3 6h4l2-3h6l2 3h4v14H3z M16 12.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  method: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  filters: "M3 7h3m5 0h10M3 17h10m5 0h3 M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0 M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0",
};

export const icon = key => h("svg:svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", width: 18, height: 18 },
  h("svg:path", { d: icons[key] }));

const button = (cls, label, fn, ...body) => h("button", { type: "button", class: cls,
  "aria-label": label, title: label, onclick: fn }, body.length ? body : label);

export function libraryTools({ state, total, render, categories, columnLabels }) {
  const meals = !categories;
  const initialSort = meals ? "smart" : "";
  const sync = (control, value) => {
    control.value = value;
    control.dispatchEvent(new Event("selectionrefresh"));
  };
  const search = h("input", { type: "search", placeholder: browse(meals ? "mealHint" : "ingredientHint"),
    "aria-label": browse(meals ? "mealSearch" : "ingredientSearch"), value: state.q ?? "", autocomplete: "off" });
  const sortOptions = meals
    ? ["smart", "recent", "frequent", "name", "-name", "carbs", "-carbs", "count"].map(key => [key, browse(key)])
    : [["", browse("relevance")], ...ingredientColumns.flatMap((key, i) =>
      [[key, columnLabels[i] + " ↑"], ["-" + key, columnLabels[i] + " ↓"]])];
  const sort = select(sortOptions, state.sort ?? initialSort, { "aria-label": browse("sort") });
  const category = meals ? null : select([["", t("library.ingredients.allCategories")], ...categories.map(c => [c,c])],
    state.cat ?? "", { "aria-label": t("library.ingredients.category") });
  const count = h("span", { class: "small muted", role: "status" });
  const flagButtons = new Map();
  function flag(key) {
    const b = button("browse-chip", browse(key), () => {
      state[key] = !state[key];
      update();
    }, icons[key] ? icon(key) : null, browse(key));
    flagButtons.set(key, b);
    return b;
  }
  const mainFlags = meals ? ["favorite", "photo", "method"] : ["nevo", "used", "incomplete", "noPortion"];
  const extraFlags = meals ? ["estimated", "incomplete"] : [];
  const input = key => h("input", { inputmode: "decimal", autocomplete: "off", value: state[key] ?? "", placeholder: "—" });
  const min = input("min"), max = input("max");
  const error = h("span", { class: "small hi", role: "alert" });
  const extra = h("div", { class: "browse-extra", id: "browse-extra", hidden: true },
    h("fieldset", {}, h("legend", {}, browse(meals ? "perMeal" : "per100")),
      field(browse("min"), min), field(browse("max"), max)), extraFlags.map(flag), error);
  const number = h("span");
  const more = button("browse-chip", browse("filters"), () => {
    extra.hidden = !extra.hidden;
    more.setAttribute("aria-expanded", String(!extra.hidden));
  }, icon("filters"), browse("filters"), number);
  more.setAttribute("aria-controls", extra.id);
  if (state.min || state.max || extraFlags.some(k => state[k])) extra.hidden = false;
  more.setAttribute("aria-expanded", String(!extra.hidden));
  const views = meals ? ["grid", "list"].map(key =>
    button("browse-mode", browse(key), () => {
      state.mode = key;
      try { localStorage.setItem("glidepath.mealMode", key); } catch { /* preference is optional */ }
      update();
    }, icon(key))) : [];
  function reset() {
    for (const key of Object.keys(state)) if (key !== "mode") delete state[key];
    search.value = min.value = max.value = "";
    if (category) sync(category, "");
    sync(sort, initialSort);
    extra.hidden = true;
    more.setAttribute("aria-expanded", "false");
    update();
    search.focus();
  }
  const clear = button("btn ghost small", browse("reset"), reset);
  const node = h("div", { class: "browse-tools" },
    h("div", { class: "browse-query" },
      h("div", { class: "browse-search" }, icon("search"), search),
      category && field(t("library.ingredients.category"), category),
      field(browse("sort"), sort),
      meals ? h("div", { class: "browse-modes", role: "group", "aria-label": browse("view") }, views) : null),
    h("div", { class: "browse-options" }, mainFlags.map(flag), more, clear, count), extra);
  function update() {
    flagButtons.forEach((b, key) => b.setAttribute("aria-pressed", String(Boolean(state[key]))));
    views.forEach((b, i) => b.setAttribute("aria-pressed", String(i === (state.mode === "list" ? 1 : 0))));
    const filters = Number(!!state.min) + Number(!!state.max) + extraFlags.filter(key => state[key]).length;
    number.textContent = filters ? String(filters) : "";
    more.classList.toggle("active", !!filters);
    clear.hidden = !(filters || state.q || state.cat || mainFlags.some(key => state[key]) || (state.sort && state.sort !== initialSort));
    const valid = carbRange(state.min, state.max) !== null;
    error.textContent = valid ? "" : browse("invalid");
    for (const el of [min,max]) el.setAttribute("aria-invalid", String(!valid));
    if (!valid) {
      extra.hidden = false;
      more.setAttribute("aria-expanded", "true");
    }
    const shown = render(valid);
    count.textContent = browse("results", { shown, total });
  }
  function bind(key, el, event = "change") {
    el?.addEventListener(event, () => { state[key] = el.value; update(); });
  }
  bind("q", search, "input");
  bind("cat", category);
  bind("sort", sort);
  bind("min", min, "input");
  bind("max", max, "input");
  return { node, search, update, reset, changeSort(key) { sync(sort, key); state.sort = key; update(); } };
}

export const noResults = reset => h("div", { class: "browse-empty" }, icon("search"),
  h("strong", {}, browse("none")), h("span", { class: "muted small" }, browse("try")),
  button("btn secondary small", browse("reset"), reset));
