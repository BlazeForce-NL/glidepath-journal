/** Logging dextrose tablets: RIVM values, own count, and when Vandaag shows the shortcut. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { dextroseMeal, dextroseTablet, offerDextrose } from "../src/dextrose.ts";
import { deleteEntry, getEntry, saveEntry } from "../src/logbook.ts";
import { localStartUtc } from "../src/analytics/time.ts";

const tz = "Europe/Amsterdam", MIN = 60_000, now = localStartUtc("2026-12-08", tz, 5 * 60);
function setup(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const log = (count: unknown, time: string, o: Record<string, unknown> = {}) => {
    const body = { date: "2026-12-08", time, moment: "Tussendoor", dextroseTablets: count, nutritionPurpose: "correction", ...o };
    return saveEntry(db, null, body, tz, now, dextroseMeal(db, body, "nl", now));
  };
  return { db, log };
}

test("the count is the user's, the weight and carbs come from RIVM", (t) => {
  const { db, log } = setup(t);
  assert.equal(dextroseTablet(db)!.grams, 3);
  const e = getEntry(db, log(3, "04:50"), tz)!;
  assert.equal(e.mealName, "3 dextrose tabletten");
  assert.equal(e.carbsTotal, 8.2);
  assert.equal(e.nutritionPurpose, "correction");
  assert.equal(e.mealItems![0]!.nevo!.food.code, 5558);
  assert.equal(e.mealItems![0]!.estimated, true, "the weight per tablet is a standard measure");
  assert.equal(getEntry(db, log("1,5", "04:51"), tz)!.mealName, "1,5 dextrose tabletten");
  assert.equal(dextroseMeal(db, { dextroseTablets: 1 }, "en", now).name, "1 dextrose tablet");
  for (const bad of [null, "", 0, -1, 0.3, 31, "veel"]) assert.throws(() => log(bad, "04:52"), String(bad));
  assert.throws(() => log(2, "04:52", { mealId: 1 }));
  assert.throws(() => log(2, "04:52", { carbsExtra: 5 }));
});

test("the shortcut shows below 4.5 and goes away once logged", (t) => {
  const { db, log } = setup(t), at = (min: number, v: number) => ({ t: now - min * MIN, v });
  assert.equal(offerDextrose(db, [], now), false);
  assert.equal(offerDextrose(db, [at(1, 4.5)], now), false);
  assert.equal(offerDextrose(db, [at(1, 4.46)], now), false, "shown as 4.5");
  assert.equal(offerDextrose(db, [at(1, 4.4)], now), true);
  assert.equal(offerDextrose(db, [at(30, 4.1), at(1, 6.2)], now), true, "still there after recovering");
  assert.equal(offerDextrose(db, [at(61, 4.1), at(1, 6.2)], now), false);
  const low = [at(20, 4.2), at(8, 4.3), at(1, 5.1)];
  saveEntry(db, null, { date: "2026-12-08", time: "04:50", carbsExtra: 20 }, tz, now);
  assert.equal(offerDextrose(db, low, now), true, "an ordinary meal does not count");
  const id = log(3, "04:50");
  assert.equal(offerDextrose(db, low, now), false);
  assert.equal(offerDextrose(db, [...low, { t: now + 10 * MIN, v: 4 }], now + 10 * MIN), true, "a later low is a new one");
  deleteEntry(db, id);
  assert.equal(offerDextrose(db, low, now), true, "undoing brings it back");
});
