// Reference data cache (meals, ingredients, insulin types, factors, moments).
import { get } from "./lib.js";

let cache = null;
export async function ref(force = false) {
  if (!cache || force) cache = await get("/api/v1/reference");
  return cache;
}
export function invalidateRef() {
  cache = null;
}
