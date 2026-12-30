// Text from the phone keyboard, typed or dictated. Only propose one exact
// saved recipe. Never turn speech into a medication, treatment or automatic save.
export function mealFromText(text, meals) {
  const clean = s => s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]$/, "");
  const input = clean(text);
  const match = input.match(/^(\d{1,2}(?:[.,]\d{1,2})?|een|één|anderhalf|anderhalve|twee|one|two)\s+(?:porties?|servings?)\s+(?:van |of )?(.+)$/u);
  const label = match?.[2] ?? input;
  const amount = match?.[1] ?? "1";
  const portion = ({ een: 1, "één": 1, anderhalf: 1.5, anderhalve: 1.5, twee: 2, one: 1, two: 2 })[amount] ?? Number(amount.replace(",", "."));
  if (!label || !(portion >= 0.1 && portion <= 10)) return null;
  const exact = meals.filter(m => clean(m.name) === label);
  return exact.length === 1 ? { meal: exact[0], portion } : null;
}
