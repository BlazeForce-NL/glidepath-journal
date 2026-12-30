/** Vertel het: one sentence becomes separate proposals, and medication or insulin amounts never do. Screen counts. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { SCREENS, changeScreenUse, screenUse } from "../src/usage.ts";
const file = "../public/js/speak.js";
const { proposals } = await import(file);
const nav = "../public/js/navigation.js";
const { SECTIONS } = await import(nav);
const meals = [{ id: 1, name: "Bagel zalm" }, { id: 2, name: "Bagel zalm en roomkaas" }, { id: 3, name: "Kwark met muesli en banaan" }];
const read = (text: string, minute = 17 * 60) => proposals(text, { meals, insulins: ["Testinsuline"], minute }) as Record<string, any>[];

test("a sentence with food and a walk gives two proposals and keeps one meal together", () => {
  const [meal, walk] = read("Lunch, bagel zalm, twintig minuten gewandeld");
  assert.deepEqual([meal!.type, meal!.part, meal!.saved.meal.id], ["meal", "lunch", 1]);
  assert.deepEqual([walk!.type, walk!.sport, walk!.minutes], ["exercise", "walking", 20]);
  assert.deepEqual(read("brood en kaas gegeten en 20 min gefietst").map((x) => x.text ?? x.sport), ["brood en kaas", "cycling"]);
  assert.equal(read("ontbijt: havermout, een banaan")[0]!.text, "havermout, een banaan");
  assert.equal(read("kwark muesli banaan gegeten")[0]!.saved.meal.id, 3);
  // Two saved meals fit, so no choice is made.
  assert.equal(read("zalm bagel gegeten")[0]!.saved, null);
});

test("spoken times, numbers and measurements are read in Dutch and English", () => {
  const time = (s: string) => read(s)[0]!.time;
  assert.equal(time("om half een geluncht met soep"), "12:30");
  assert.equal(time("anderhalf uur gewandeld om kwart over drie"), "15:15");
  assert.equal(time("een half uur geleden soep gegeten"), "16:30");
  assert.equal(time("dinner at half past six, pasta"), "18:30");
  assert.equal(read("anderhalf uur gewandeld")[0]!.minutes, 90);
  const run = read("Gisteren om 7 uur hardgelopen, vijfendertig minuten");
  assert.deepEqual([run.length, run[0]!.minutes, run[0]!.time, run[0]!.yesterday], [1, 35, "07:00", true]);
  const [kg, bp] = read("Gewicht 80,4 kilo en bloeddruk 121 over 76");
  assert.deepEqual([kg!.weightKg, bp!.systolic, bp!.diastolic], [80.4, 121, 76]);
  const [feel] = read("Ik voel me een 4, energie 3");
  assert.deepEqual([feel!.score, feel!.energy], [4, 3]);
});

test("insulin and medication only point to their own form, without the amount that was heard", () => {
  for (const s of ["6 eenheden gespoten", "Testinsuline 12 genomen", "zes novorapid bij de lunch", "500 mg metformine genomen", "2 tabletten"]) {
    const found = read(s);
    assert.equal(found.length, 1, s);
    assert.ok(["insulin", "medication"].includes(found[0]!.type), s);
    assert.deepEqual(Object.keys(found[0]!).sort(), ["time", "type", "yesterday"]);
  }
  assert.deepEqual(read("6 eenheden gespoten bij het avondeten, soep").map((x) => x.type), ["insulin", "meal"]);
});

test("screens are counted per day by fixed name only, can be switched off, cleared and expire", () => {
  assert.deepEqual([...SCREENS].sort(), SECTIONS.flatMap((s: { routes: string[] }) => s.routes).sort());
  const db = openDb(":memory:"), tz = "Europe/Amsterdam", now = Date.parse("2026-12-10T12:00:00Z"), day = 86_400_000;
  const use = (b: Record<string, unknown>, at = now) => changeScreenUse(db, tz, b, at);
  use({ screen: "controles" }, now - 200 * day);
  use({ screen: "controles" }); use({ screen: "controles" }); use({ screen: "vandaag" }, now - day);
  const seen = screenUse(db, tz, now);
  assert.deepEqual({ ...seen.screens[0] }, { screen: "controles", opens: 2, days: 1, last: "2026-12-10" });
  assert.equal(seen.since, "2026-12-09");
  for (const bad of [{ screen: "controles?x=1" }, { screen: "controles", note: "x" }, {}, { clear: false }]) assert.throws(() => use(bad));
  use({ enabled: false }); use({ screen: "sport" });
  assert.equal(screenUse(db, tz, now).screens.find((s) => s.screen === "sport")!.opens, 0);
  use({ clear: true });
  assert.equal(screenUse(db, tz, now).since, null);
  db.close();
});
