import type { Db } from "./db.ts";
import type { EatenMeal } from "./logbook.ts";
import { NEVO, nevoFood } from "./nevo.ts";
import { measuresFor } from "./portions.ts";
import { optNum, RefDataError } from "./reference.ts";

// A shortcut to write down dextrose tablets that were taken. It never fills in an amount, never says to take
// something and is no alarm: the sensor app does that.
const NEVO_CODE = 5558;
const MIN = 60_000;
export const DEXTROSE_BELOW = 4.5;
/** Treating a low comes first; the shortcut stays this long after the last low reading. */
const OFFER_MS = 60 * MIN;
/** Tablets are logged around the low, often a little before its last reading. */
const COVERS_MS = 15 * MIN;

/** Weight (RIVM Portie-online) and carbs (NEVO) of one tablet. Null when the RIVM table has no such product. */
export function dextroseTablet(db: Db): { grams: number; carbs: number } | null {
  const grams = measuresFor(NEVO_CODE, NEVO.version).find((m) => m.label === "tablet")?.grams;
  const per100 = nevoFood(db, NEVO_CODE)?.per100.carbs;
  return grams && per100 != null ? { grams, carbs: (grams * per100) / 100 } : null;
}

/** What goes in the logbook for a number of tablets. The count is exact, the weight per tablet is a standard measure. */
export function dextroseMeal(db: Db, body: Record<string, unknown>, lang: string, now: number): EatenMeal {
  const count = optNum(body, "dextroseTablets", 0.5, 30);
  if (count === null || !Number.isInteger(count * 2)) throw new RefDataError("dextroseTablets must be a number of whole or half tablets");
  if (body.mealId != null || body.carbsExtra != null || body.portion != null) throw new RefDataError("dextroseTablets cannot be combined with a meal");
  const food = nevoFood(db, NEVO_CODE), tablet = dextroseTablet(db);
  if (!food || !tablet) throw new RefDataError("the RIVM weight of a dextrose tablet is not available", 503);
  const amount = Math.round(count * tablet.grams * 100) / 100;
  const label = String(count).replace(".", lang === "en" ? "." : ",");
  return {
    name: lang === "en" ? `${label} dextrose tablet${count > 1 ? "s" : ""}` : `${label} dextrose tablet${count > 1 ? "ten" : ""}`,
    items: [{ estimated: true, ingredient: food.name, amount, unit: "g", carbsPer100: food.per100.carbs, carbs: Math.round(count * tablet.carbs * 100) / 100,
      nevo: { version: NEVO.version, confirmedAt: now, food, carbsEdited: false } }],
  };
}

/** Whether Vandaag shows the shortcut: a reading under the limit in the past hour, and nothing logged for it yet. */
export function offerDextrose(db: Db, readings: { t: number; v: number }[], now: number): boolean {
  // Same rounding as on screen, so a shown 4.5 is never "below 4.5".
  const low = readings.findLast((r) => r.t <= now && r.t >= now - OFFER_MS && Math.round(r.v * 10) / 10 < DEXTROSE_BELOW);
  if (!low) return false;
  return !db.prepare(`SELECT 1 FROM log_entry WHERE occurred_utc > ? AND occurred_utc <= ?
    AND (meal_name IS NOT NULL OR carbs_extra_g IS NOT NULL)
    AND (nutrition_purpose = 'correction' OR meal_name LIKE '%dextro%' OR meal_name LIKE '%druivensuiker%') LIMIT 1`).get(low.t - COVERS_MS, now);
}
