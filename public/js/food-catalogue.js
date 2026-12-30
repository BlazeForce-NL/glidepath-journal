// The NEVO catalogue for the meal assistant and the quick photo meal. Loaded once per page,
// only when one of them is used.
import { get, t } from "./lib.js";
import { fold } from "./combobox.js";
import { catalogue } from "./food-text.js";

let pending;
export function loadCatalogue() {
  pending ??= (async () => {
    const result = await get("/api/v1/nevo/catalogue");
    if (!Array.isArray(result.foods)) throw new Error(t("library.mealUi.catalogueFailed"));
    const foods = catalogue(result.foods);
    const byCode = new Map(foods.map((food) => [food.code, food]));
    const choices = foods.map((f) => ({
      key: fold(`${f.name} ${f.code} ${f.key}`), labelKey: fold(f.name), alias: fold(f.title),
      option: { value: String(f.code), label: `${f.name} · ${f.code}` },
    }));
    return { ...result, foods, byCode, choices };
  })();
  pending.catch(() => { pending = undefined; });
  return pending;
}
