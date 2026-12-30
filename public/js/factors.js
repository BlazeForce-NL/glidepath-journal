// Shared helpers for factors (what moves glucose): effect direction, search and ordering.
// Used by the Factoren screen and by the factor form in Snel loggen.
import { fold } from "./combobox.js";

/** Direction from the free-text effect. Startlist texts are Dutch, own factors may be English. */
export function effectKind(effect) {
  if (!effect) return "other";
  if (/daalt|lower|drops?\b|falls?\b|decreas/i.test(effect)) return "down";
  if (/stijgt|rais|rises?\b|increas/i.test(effect)) return "up";
  return "other";
}

/** Pill class: green for lowering, orange for raising. */
export const effectClass = (effect) => ({ down: "rustig", up: "matig" })[effectKind(effect)] ?? "";

/** Every word of the query must appear in name, category, effect, explanation, tip or own experience. */
export function factorMatches(f, query) {
  const words = fold(query ?? "").split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold([f.name, f.category, f.effect, f.timing, f.explanation, f.tip, f.experience].filter(Boolean).join(" "));
  return words.every((w) => hay.includes(w));
}

/** Most recently logged first, then most often, then the list order. Does not change the input. */
export function byUse(factors) {
  return [...factors].sort((a, b) => (b.lastLoggedUtc ?? 0) - (a.lastLoggedUtc ?? 0) || (b.timesLogged ?? 0) - (a.timesLogged ?? 0) || a.id - b.id);
}
