/** How meals went down, and recipes that count as one meal in the ranking. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { inTransaction, openDb } from "../src/db.ts";
import { decideFoodProposal, foodProposals } from "../src/food-proposal.ts";
import { deleteEntry, getEntry, saveEntry } from "../src/logbook.ts";
import { foodTools } from "../src/mcp/food-tools.ts";
import type { ToolContext } from "../src/mcp/tools.ts";
import { changeGroup, changeRating, groupOverview, mealGroups, ratingPrompt, tolerance } from "../src/meal-rating.ts";
import { createLogRemoval } from "../src/moment-removal.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { createIngredient, deleteMeal, saveMeal } from "../src/reference.ts";
import { mealCards } from "../src/trials.ts";
import { localStartUtc } from "../src/analytics/time.ts";

const tz = "Europe/Amsterdam", now = localStartUtc("2026-12-08", tz, 20 * 60);

function setup(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  const bread = createIngredient(db, { name: "Testbrood", carbsPer100g: 40 }, now), cheese = createIngredient(db, { name: "Testkaas", carbsPer100g: 0 }, now), rice = createIngredient(db, { name: "Testrijst", carbsPer100g: 30 }, now);
  const meal = (name: string, items: [number, number][]) => saveMeal(db, null, { name, items: items.map(([ingredientId, grams]) => ({ ingredientId, grams })) }, now);
  const a = meal("Boterham kaas", [[bread, 70], [cheese, 30]]), b = meal("Brood met kaas", [[bread, 75], [cheese, 25]]), big = meal("Vier boterhammen kaas", [[bread, 140], [cheese, 60]]), other = meal("Rijst", [[rice, 100]]);
  const log = (mealId: number, time = "17:00", o: Record<string, unknown> = {}) => saveEntry(db, null, { date: "2026-12-08", time, mealId, portion: 1, ...o }, tz, now);
  const group = (body: Record<string, unknown>) => inTransaction(db, () => changeGroup(db, body, now));
  const ctx = { db, cfg: { timeZone: tz }, clientId: "test", now: () => now } as unknown as ToolContext;
  const call = (name: string, args: Record<string, unknown> = {}) => foodTools("glidepath.read", "glidepath.propose").find((x) => x.name === name)!.run(args, ctx).result as any;
  const accept = (id: number, at = now + 1000) => decideFoodProposal(db, tz, id, true, at);
  return { db, a, b, big, other, log, group, call, accept };
}

test("a rating is stored per logged meal, checked, and can be taken back", (t) => {
  const { db, a, log } = setup(t), id = log(a);
  changeRating(db, { entryId: id, score: "bad", complaints: ["tired", "bloated"] }, now);
  assert.deepEqual(getEntry(db, id, tz)!.rating, { score: "bad", complaints: ["bloated", "tired"] });
  for (const bad of [{ entryId: id, score: "great" }, { entryId: id, score: "ok", complaints: ["insulin"] }, { entryId: 999, score: "ok" }, { entryId: id, score: "ok", x: 1 }]) assert.throws(() => changeRating(db, bad, now));
  changeRating(db, { entryId: id, score: null }, now);
  assert.equal(getEntry(db, id, tz)!.rating, null);
});

test("Today asks once, about the last meal, after it had time to settle", (t) => {
  const { db, a, other, log } = setup(t), at = (hhmm: number) => localStartUtc("2026-12-08", tz, hhmm);
  log(other, "12:00");
  const id = log(a, "17:00");
  assert.equal(ratingPrompt(db, at(18 * 60 + 29))!.name, "Rijst");
  assert.equal(ratingPrompt(db, at(18 * 60 + 30))!.entryId, id);
  changeRating(db, { entryId: id, score: "good" }, now);
  assert.equal(ratingPrompt(db, now), null, "an older unrated meal is not brought up again");
  log(other, "18:00", { sportPhase: "during" });
  log(other, "18:10", { nutritionPurpose: "correction" });
  assert.equal(ratingPrompt(db, now), null);
  assert.equal(ratingPrompt(db, now + 24 * 3_600_000), null);
});

test("few ratings weigh less", () => {
  const of = (...s: ("good" | "ok" | "bad")[]) => tolerance(s.map((score) => ({ score, complaints: [] }))).score;
  assert.equal(of(), null);
  assert.ok(of("good", "good", "good", "good")! > of("good")!);
  assert.ok(of("ok")! > of("bad")!);
});

test("look-alikes are suggested, never grouped by themselves, and a refusal is remembered", (t) => {
  const { db, a, b, big, other, log, group } = setup(t);
  for (const [i, m] of [a, b, big, other].entries()) log(m, `1${i}:00`);
  const pairs = () => groupOverview(db, now).suggestions.map((s) => s.meals.map((m) => m.id).sort());
  assert.deepEqual(pairs(), [[a, b]], "another amount of carbohydrates is another meal");
  assert.equal(mealGroups(db).length, 0);
  group({ action: "skip", mealIds: [b, a] });
  assert.deepEqual(pairs(), []);
  group({ action: "group", mealIds: [a, b], name: "Brood kaas" });
  group({ action: "group", mealIds: [b, other] });
  assert.deepEqual(mealGroups(db).map((g) => [g.name, g.members.length]), [["Brood kaas", 3]]);
  group({ action: "leave", mealId: other });
  assert.deepEqual(mealGroups(db)[0]!.members.map((m) => m.id), [a, b]);
  deleteMeal(db, b);
  assert.equal(mealGroups(db).length, 0);
  assert.throws(() => group({ action: "group", mealIds: [a] }));
  assert.throws(() => group({ action: "group", mealIds: [a, 999] }), /no longer exists/);
});

test("grouped recipes share a card, with ratings from times without usable glucose too", () => {
  const row = (entryId: number, recipe: number, rise: number, reasons: string[] = []) => ({ ref: "log:" + entryId, entryId, t: entryId, date: "2026-12-01", name: "M" + recipe, recipe, part: "lunch", carbs: 30 + entryId, start: 6, rise, peakMin: 60, aboveMin: 0, active: false, basal: null, low: false, reasons }) as unknown as Parameters<typeof mealCards>[0][number];
  const found = [row(1, 1, 2), row(2, 2, 4), row(3, 1, 3), row(4, 2, 9, ["rapid_insulin"]), row(5, 3, 1)];
  assert.ok(mealCards(found).every((c) => c.n < 3));
  const [card, rest] = mealCards(found, [{ id: 1, name: "Samen", members: [{ id: 1, name: "M1" }, { id: 2, name: "M2" }] }], new Map([[4, { score: "bad", complaints: ["bloated"] }], [1, { score: "good", complaints: [] }]]));
  assert.deepEqual([card!.name, card!.times, card!.n, card!.rise, card!.carbsMin, card!.carbsMax], ["Samen", 4, 3, 3, 31, 34]);
  assert.deepEqual([card!.tolerance.good, card!.tolerance.bad, card!.tolerance.complaints], [1, 1, [{ key: "bloated", count: 1 }]]);
  assert.equal(rest!.tolerance.score, null);
});

test("an assistant proposes a rating or a group; the owner decides and a newer own rating wins", (t) => {
  const { db, a, b, log, call, accept } = setup(t), id = log(a, "17:00", { note: "Blijft" });
  const rate = () => call("propose_meal", { entry: `log:${id}`, rating: { score: "bad", complaints: ["bloated"] } });
  const first = rate(), before = getEntry(db, id, tz)!;
  assert.equal(before.rating, null);
  assert.deepEqual(foodProposals(db, tz, now)[0]!.preview!.fields, [{ field: "rating", now: "bad:bloated", was: null }]);
  accept(first.proposalId);
  assert.deepEqual(getEntry(db, id, tz), { ...before, rating: { score: "bad", complaints: ["bloated"] } });
  assert.throws(rate, /nothing would change/);
  const later = call("propose_meal", { entry: `log:${id}`, rating: { score: "ok" } });
  changeRating(db, { entryId: id, score: "good" }, now + 5000);
  assert.throws(() => accept(later.proposalId), /changed since/);
  const fresh = accept(call("propose_meal", { occurred_at: "2026-12-08T12:00", recipe_id: a, rating: { score: "good" } }).proposalId);
  assert.equal(getEntry(db, fresh.id!, tz)!.rating!.score, "good");
  assert.throws(() => call("propose_meal", { entry: `log:${id}`, rating: { score: "ok", complaints: ["maagzweer"] } }));
  accept(call("propose_recipe", { recipe_id: b, count_with: a }).proposalId);
  assert.deepEqual(mealGroups(db)[0]!.members.map((m) => m.id), [a, b]);
  assert.throws(() => call("propose_recipe", { recipe_id: b, count_with: a }), /nothing would change/);
});

test("a variant is not suggested as the same meal as its original", (t) => {
  const { db, b, log, call, accept } = setup(t);
  const v = accept(call("propose_recipe", { variant_of: b, name: "Brood kaas light", amounts_for: "portion", adjust: [{ ingredient: "Testkaas", grams: 20 }] }).proposalId).id!;
  log(b, "12:00"); log(v, "13:00");
  assert.deepEqual(groupOverview(db, now).suggestions, []);
});

test("ratings follow the meal: export, deletion and undo", (t) => {
  const { db, a, log } = setup(t), id = log(a);
  changeRating(db, { entryId: id, score: "good" }, now);
  assert.match(JSON.stringify(exportData(db, tz, { from: "2026-12-08", to: "2026-12-09" }, now)), /"meal_rating":\[\{/);
  const removals = createLogRemoval(db), undo = removals.remove(id, { version: getEntry(db, id, tz)!.updatedAt }) as { undo: string };
  assert.equal(db.prepare("SELECT COUNT(*) n FROM meal_rating").get()!.n, 0);
  removals.restore(id, undo.undo);
  assert.equal(getEntry(db, id, tz)!.rating!.score, "good");
  deleteEntry(db, id);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM meal_rating").get()!.n, 0);
  changeRating(db, { entryId: log(a), score: "good" }, now);
  assert.equal((deleteRange(db, tz, "/tmp", { from: "2026-12-08", to: "2026-12-09" }, now) as any).rows.meal_rating, 1);
});
