import { h, field, select, numVal } from "../lib.js";
import { locale, t } from "../i18n.js";

const U = (key, params) => t("library.mealUi." + key, params);

const fmt = (v) => v.toLocaleString(locale(), { maximumFractionDigits: 6 });
export const hasWeight = (i) => i?.portionG > 0 && !/(?:^|[^a-z])(?:ml|cl|dl|liter|litre|l)\b/i.test(i.portionLabel ?? "");

/** The linked gram field remains the source of truth. Typing in it cancels any measure. */
export function portionPicker({ ingredient, weight, recalc, meta, initial = false, suggested }) {
  const measures = ingredient?.measures ?? [];
  const own = hasWeight(ingredient);
  const options = [["", U("weighYourself")]];
  if (own) options.push(["own", `${ingredient.portionLabel || U("ownPortion")} · ${fmt(ingredient.portionG)} g`]);
  measures.forEach((m, index) => {
    options.push([String(index), `${m.label} · ${fmt(m.grams)} g${m.note ? " · " + m.note : ""}`]);
  });
  const units = select(options, "", { "aria-label": U("portionMeasure") });
  const count = h("input", { inputmode: "decimal", value: "1", disabled: true, "aria-label": U("count") });
  const hint = h("div", { class: "small muted portion-hint", "aria-live": "polite" });
  const node = h("div", { class: "portion-picker", hidden: options.length === 1 },
    field(U("portionMeasure"), units), field(U("count"), count), hint);
  function reset() {
    units.value = "";
    units.dispatchEvent(new Event("selectionrefresh"));
    count.value = "1";
    count.disabled = true;
    count.removeAttribute("aria-invalid");
    hint.replaceChildren();
  }
  function calculate() {
    if (!units.value) {
      reset();
      recalc();
      return;
    }
    count.disabled = false;
    const m = units.value === "own" ? null : measures[Number(units.value)];
    const times = numVal(count);
    const size = m?.grams ?? ingredient.portionG;
    const grams = typeof times === "number" && times > 0 ? Math.round(times * size * 100) / 100 : null;
    weight.value = grams > 0 && Number.isFinite(grams) ? String(grams).replace(".", ",") : "";
    const source = m ? `Portie-online · ${m.product}${m.note ? " · " + m.note : ""}` : U("ownStandard");
    hint.textContent = weight.value ? `${fmt(times)} × ${fmt(size)} g = ${fmt(grams)} g · ${source}` : U("positiveCount");
    recalc();
  }
  units.addEventListener("change", calculate);
  count.addEventListener("input", calculate);
  if (suggested?.measure != null) {
    units.value = String(suggested.measure);
    count.value = String(suggested.count).replace(".", ",");
    calculate();
  } else if (initial && own) {
    units.value = "own";
    calculate();
  }
  const measure = () => !units.value || units.value === "own" ? undefined :
    { index: Number(units.value), count: numVal(count), release: meta.version };
  return { node, reset, measure };
}

export function portieCredit(meta) {
  if (!meta) return null;
  return h("div", { class: "muted small nevo-credit" },
    h("a", { href: meta.url, target: "_blank", rel: "noreferrer" }, meta.attribution), " · ",
    h("a", { href: meta.license, target: "_blank", rel: "noreferrer" }, "CC BY 4.0"), " · ", meta.changes);
}
