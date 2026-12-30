// Values from a label or the maker's site, with their source (src/nutrients.ts). Empty means unknown, never zero.
import { h, t, field, select, numVal } from "../lib.js";
import { info } from "../help.js";

const L = (key, params) => t("library.label." + key, params);
const KEYS = ["kcal", "carbs", "sugars", "protein", "fat", "saturatedFat", "fibre", "salt"];
const nameOf = (k) => (k === "carbs" ? t("library.ingredients.per100") : t("data.food.nutrient." + k));

export function labelFields(item) {
  const known = item?.label ?? {}, first = KEYS.map((k) => known[k]).find(Boolean);
  // Show what was printed only when every value was printed the same way; otherwise per 100 g.
  const same = first && KEYS.every((k) => !known[k] || (known[k].printed?.basis === first.printed?.basis && known[k].printed?.grams === first.printed?.grams));
  const printed = same ? first.printed : null;
  const shown = (k) => (known[k] ? (printed ? known[k].printed.value : known[k].value) : "");
  const f = Object.fromEntries(KEYS.map((k) => [k, h("input", { inputmode: "decimal", value: shown(k) })]));
  const source = select(["package", "manufacturer", "user", "estimate"].map((s) => [s, t("data.food.source." + s)]), first?.source ?? "package");
  const basis = select(["100g", "100ml", "serving"].map((b) => [b, L("basis." + b)]), printed?.basis ?? "100g", { onchange: () => sync() });
  const weight = h("input", { inputmode: "decimal", value: printed?.grams ?? "", placeholder: "g" });
  const reference = h("input", { type: "url", maxlength: 1024, value: first?.reference ?? "", placeholder: "https://…" });
  const weightField = field(L("basisGrams"), weight);
  const all = [...Object.values(f), source, basis, weight, reference], start = () => all.map((x) => x.value).join("|");
  const box = h("details", { class: "label-fields", open: Boolean(first) }, h("summary", {}, L("title"), " ", info("library.label")),
    h("p", { class: "small muted" }, L("hint")),
    h("div", { class: "form-grid" }, field(L("source"), source), field(L("basisLabel"), basis), weightField, field(L("reference"), reference, "wide"),
      KEYS.map((k) => field(nameOf(k) + (k === "carbs" ? "" : k === "kcal" ? " (kcal)" : " (g)"), f[k]))));
  function sync() {
    weightField.hidden = basis.value === "100g";
    f.carbs.closest(".field").firstChild.textContent = L(basis.value === "100g" ? "carbs100" : "carbs");
  }
  sync();
  const before = start();
  /** Only sent when something was changed here, so saving a name does not make a label out of old values. */
  function value(carbsChanged) {
    if (start() === before) return {};
    const values = Object.fromEntries(KEYS.flatMap((k) => { const v = numVal(f[k]); return v !== null ? [[k, v]] : known[k] ? [[k, null]] : []; }));
    // The field at the top was changed and this one was not: that one counts.
    if (carbsChanged && f.carbs.value === String(shown("carbs"))) delete values.carbs;
    if (!Object.keys(values).length) return {};
    return { label: { ...values, basis: basis.value, ...(basis.value === "100g" ? {} : { basisGrams: numVal(weight) }), source: source.value, reference: reference.value.trim() || null } };
  }
  return { box, value };
}
