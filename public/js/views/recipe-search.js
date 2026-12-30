import { h, field, select, n, t, notice } from "../lib.js";
import { getLang } from "../i18n.js";
import { findRecipes, recipeBook, recipeDraft } from "../recipe-match.js";
import { fold } from "../combobox.js";

export const R = (key, params) => t("library.recipe." + key, params);
const button = (text, onclick, style = "secondary") => h("button", { type: "button", class: "btn " + style, onclick }, text);

// No photo labels, meal names or private descriptions in third-party URLs.
export function onlineSearch() {
  const term = h("input", { type: "search", maxlength: 100, autocomplete: "off", spellcheck: "false" });
  const link = h("a", { target: "_blank", rel: "noreferrer noopener", hidden: true }, R("onlineOpen"));
  term.addEventListener("input", () => {
    link.hidden = !term.value.trim();
    if (link.hidden) link.removeAttribute("href");
    else link.href = "https://www.google.com/search?q=" + encodeURIComponent("recept " + term.value.trim());
  });
  return h("details", {}, h("summary", {}, R("online")), h("p", { class: "small" }, R("onlineHelp")),
    field(R("term"), term), link);
}

export function recipeSearch({ data, meals, text, typed, result, preview, diameter, error, edit, plain, choose }) {
  const found = findRecipes(recipeBook(data, meals, getLang()), text, result?.items ?? []);
  const filter = h("input", { type: "search", placeholder: R("hint"), maxlength: 120 });
  const scale = select([0.5, 0.75, 1, 1.25, 1.5, 2].map(x => [String(x), n(x, 2) + " ×"]), "1");
  const count = h("p", { class: "small muted", role: "status" });
  const items = h("div", { class: "recipe-list" });
  const more = button(R("more"), () => { limit += 6; render(); });
  const problem = h("div", { role: "alert" });
  let limit = 6;
  function render() {
    const terms = fold(filter.value).split(/\s+/).filter(Boolean);
    const matches = found.filter(({ recipe }) => {
      const key = fold([...recipe.titles, recipe.tags, ...recipe.parts.map(p => p.food.title)].join(" "));
      return terms.every(q => key.includes(q) || key.replace(/\s/g,"").includes(q));
    });
    count.textContent = matches.length ? R("found", { count: matches.length }) : R("none");
    problem.replaceChildren();
    more.hidden = limit >= matches.length;
    items.replaceChildren(...matches.slice(0, limit).map(({ recipe, visible, matches, whole }) => {
      const draft = recipeDraft(recipe, typed, result?.items ?? [], diameter, Number(scale.value));
      const pick = button(R(recipe.id ? "chooseSaved" : "choose", { name: recipe.name }), () => {
        if (draft.rows.length > 40) {
          problem.replaceChildren(notice(R("max"), "error"));
          problem.scrollIntoView({ block: "nearest" });
          return;
        }
        choose(recipe, draft);
      }, "small");
      return h("article", { class: "recipe-match" },
        h("div", { class: "kicker" }, R(recipe.id ? "own" : "base")),
        h("h4", {}, recipe.name),
        recipe.details?.source ? h("a", {href:recipe.details.source, rel:"noreferrer noopener", target:"_blank"}, R("sourceLink")) : null,
        h("p", { class: "small" }, recipe.parts.map(p => p.food.title).join(" · ")),
        matches.length ? h("p", { class: "small muted" }, R("support"), " · ", matches.join(", ")) : null,
        whole ? h("p", { class: "small recipe-seen" }, R("whole")) : null,
        visible.length ? h("p", { class: "small recipe-seen" }, R("seen"), " · ", visible.join(", ")) : null,
        pick);
    }));
  }
  filter.addEventListener("input", () => { limit = 6; render(); });
  scale.addEventListener("change", render);
  render();
  const heading = h("h3", { tabindex: -1 }, R("pick"));
  const screen = h("div", {},
    h("div", { class: "assistant-head" }, heading, button(R("adjust"), edit)),
    error ? notice(error, "error") : null,
    h("div", { class: "photo-review" }, preview,
      h("div", {}, h("p", { class: "small" }, R("based")), h("p", { class: "small muted" }, R("without")))),
    h("div", { class: "recipe-controls" }, field(R("filter"), filter), field(R("scale"), scale)),
    h("p", { class: "small muted" }, R("scaleHelp")), count, problem, items,
    h("div", { class: "actions" }, more, button(R("plain"), plain)));
  return { screen, heading };
}
