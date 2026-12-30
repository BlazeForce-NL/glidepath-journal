import { factorEvents, type Occurrence } from "../../factor-context.ts";
import { MIN } from "../compute.ts";
import { toLocal } from "../time.ts";
import { type Query, type Layer, iso, layers, text } from "./model.ts";

export function overlaps(f: Occurrence, a: number, b: number) {
  return f.start < b && (f.end ?? f.start + 1) > a;
}
function category(code: string): Layer {
  if (["illness", "stress", "sideEffect", "symptom"].includes(code)) return "symptoms";
  if (code === "alcohol") return "meals";
  if (code === "change") return "medication";
  return "notes";
}
// An interval code itself contains the entered name. Keep names and comments
// behind notes access even if the category has been granted separately.
export function occurrences(q: Query) {
  return factorEvents(q.db, q.tz, q.a, q.b, q.now).filter((f) => {
    const layer = category(f.code);
    return q.allow.includes(layers[layer]) && (layer !== "notes" || q.allow.includes("notes:read"));
  });
}
export function legacyFactors(q: Query) {
  return occurrences(q)
    .filter((f) => f.source === "log")
    .map((f) => ({
      at: iso(f.start)!,
      localDate: toLocal(f.start, q.tz).date,
      ref: f.key,
      source: "log",
      kind: "factor",
      layer: category(f.code),
      factorCode: f.code,
      factorLabel: text(q, f.label),
      condition: f.code === "illness" ? "illness" : null,
      allDay: false,
      ongoing: false,
      until: null,
      end: null,
      durationMin: null,
      note: null,
      severity: null,
      topic: f.code === "alcohol" ? "alcohol" : null,
    }));
}
export function timing(q: Query, t: number, end: number | null) {
  return {
    end: iso(end),
    durationMin: end == null ? null : (end - t) / MIN,
    overlapMin: end == null ? null : Math.max(0, Math.min(end, q.b) - Math.max(t, q.a)) / MIN,
  };
}
