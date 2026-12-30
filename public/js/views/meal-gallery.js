import { h, t, n, fmtStamp, send, notice } from "../lib.js";
import { findMeals, libraryIndex } from "../library-search.js";
import { sortableTable, dataRow } from "../sorting.js";
import { info } from "../help.js";
import { invalidateRef } from "../ref.js";
import { recipePhotos, recipeInfo } from "./recipe-details.js";
import { sourceLabel } from "./nevo.js";
import { browse, libraryTools, noResults, icon } from "./library-tools.js";
import { mealCover } from "./meal-cover.js";

const M = (key, params) => t("library.meals." + key, params);
const grams = value => n(value, Number.isInteger(value) ? 0 : 2);
const quantity = m => M("ingredientCount", { count: m.items.length });
export const mealTotal = m => !m.items.length || m.unknownItems === m.items.length ? M("carbsUnknown")
  : M(m.unknownItems ? "carbsAtLeast" : "carbsTotal", { carbs: n(m.carbs, 1) });

function ingredientTable(m) {
  const values = [M("colIngredient"), M("colGrams"), M("colPer100"), M("colCarbs")];
  const head = h("thead", {}, h("tr", {}, values.map((value, i) =>
    h("th", { class: i ? "n" : "" }, value, i === 2 ? info("library.carbsPer100", value) : null))));
  const body = h("tbody", {}, m.items.map(i => dataRow([i.ingredient, i.grams, i.carbsPer100g, i.carbs],
    h("td", {}, i.ingredient, sourceLabel(i.nevo)),
    h("td", { class: "n" }, grams(i.grams)),
    h("td", { class: "n" }, i.carbsPer100g == null ? h("span", { class: "hi" }, t("library.carbsUnknownShort")) : n(i.carbsPer100g, 1)),
    h("td", { class: "n" }, n(i.carbs, 1)))));
  return h("div", { class: "table-wrap" }, sortableTable({ class: "data meal-items" }, head, body));
}

export function mealGallery(meals, state, edit) {
  const index = libraryIndex(meals, true);
  const draw = recipePhotos();
  const tiles = new Map();
  const output = h("div", {});
  const error = h("div", {});
  const tools = libraryTools({ state, total: meals.length, render });
  const node = h("div", {}, tools.node, error, output);
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      observer.unobserve(target);
      draw(mealsById.get(Number(target.dataset.id)), target, true);
    }
  }, { rootMargin: "150px" });
  const mealsById = new Map(meals.map(m => [m.id, m]));

  function details(m) {
    const photo = m.recipe?.hasPhoto ? h("div", { class: "meal-full-photo" }, t("common.loading")) : null;
    const dialog = h("dialog", { class: "meal-detail", "aria-labelledby": "dish-title" },
      h("div", { class: "dish-head" }, h("h2", { id: "dish-title" }, m.name),
        h("button", { type: "button", class: "btn secondary small", onclick: () => dialog.close() }, t("common.close"))),
      h("div", { class: "dish-body" },
        h("div", { class: "dish-recipe" }, photo, h("div", {},
          h("div", { class: "dish-total" }, mealTotal(m), m.unknownItems ? info("library.lowerBound") : null),
          h("p", { class: "muted small" }, [quantity(m), m.lastUsedUtc ? M("lastUsed", { date: fmtStamp(m.lastUsedUtc, "date") }) : null,
            m.origin === "excel" ? M("fromStarter") : null].filter(Boolean).join(" · ")),
          m.unknownItems ? notice(M("unknownItems", { count: m.unknownItems }), "warn") : null, recipeInfo(m))),
        h("h3", {}, browse("ingredientsPerServing")), ingredientTable(m)),
      h("div", { class: "dish-actions" },
        h("button", { class: "btn secondary", type: "button", onclick: () => { dialog.close(); edit(m); } }, t("common.edit")),
        h("a", { class: "btn", href: "#/logboek?new=1&meal=" + m.id, onclick: () => dialog.close() }, t("library.recipe.logMeal"))));
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    node.append(dialog);
    dialog.showModal();
    if (photo) draw(m, photo, false);
  }

  function build(m) {
    const cover = h("span", { class: "dish-cover", "data-id": m.id }, m.recipe?.hasPhoto ? icon("photo") : mealCover(m.name));
    const favorite = h("button", { class: "dish-favorite", type: "button", onclick: async () => {
      if (favorite.disabled) return;
      favorite.disabled = true;
      error.replaceChildren();
      try {
        const updated = await send("PUT", "/api/v1/meal-favorite/" + m.id, { favorite: !m.favorite });
        m.favorite = updated.favorite;
        invalidateRef();
        refresh();
        if (state.favorite && !m.favorite) {
          tools.update();
          tools.search.focus({ preventScroll: true });
        }
      } catch {
        error.replaceChildren(notice(browse("saveError"), "error"));
        error.scrollIntoView({ block: "nearest" });
      } finally { favorite.disabled = false; }
    } }, icon("favorite"));
    function refresh() {
      const label = browse("favoriteFor", { name: m.name });
      favorite.setAttribute("aria-label", label);
      favorite.title = label;
      favorite.setAttribute("aria-pressed", String(m.favorite));
    }
    refresh();
    const open = h("button", { class: "dish-open", type: "button", "aria-haspopup": "dialog", onclick: () => details(m) },
      cover, h("span", { class: "dish-copy" }, h("strong", {}, m.name),
        h("span", { class: "dish-meta" }, h("b", {}, mealTotal(m)),
          m.recipe?.estimated ? h("span", { class: "dish-estimate" }, browse("estimate")) : null),
        h("span", { class: "muted small" }, quantity(m), m.timesUsed ? " · " + browse("times", { count: m.timesUsed }) : "",
          m.lastUsedUtc ? h("span", { class: "dish-last" }, " · " + M("lastUsed", { date: fmtStamp(m.lastUsedUtc, "date") })) : null)));
    return { cover, open, tile: h("article", { class: "dish-tile" }, open, favorite) };
  }

  function render(valid) {
    observer.disconnect();
    const hits = findMeals(index, state);
    output.className = "dish-grid" + (state.mode === "list" ? " dish-list" : "");
    const cards = hits.map(m => {
      if (!tiles.has(m.id)) tiles.set(m.id, build(m));
      const { cover, tile } = tiles.get(m.id);
      if (m.recipe?.hasPhoto && !cover.querySelector("canvas")) observer.observe(cover);
      return tile;
    });
    if (!cards.length && valid) cards.push(meals.length ? noResults(tools.reset) : notice(M("empty")));
    output.replaceChildren(...cards);
    return hits.length;
  }
  tools.update();
  return { node, focus(m) { (tiles.get(m?.id)?.open ?? tools.search).focus(); } };
}
