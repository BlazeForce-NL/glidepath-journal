import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { mealCatalogue } from "../src/nevo.ts";
import { createAssistedMeal, createIngredient, listIngredients, listMeals, saveMeal } from "../src/reference.ts";

const client = (name: string) => import(`../public/js/${name}.js`);
const { recipeBook, findRecipes, recipeDraft, perServing } = await client("recipe-match");
const { recipes } = await client("recipe-book");
const { catalogue, parseMeal } = await client("food-text");
const db = openDb(":memory:");
const { foods: raw, version } = mealCatalogue(db);
db.close();
const foods = catalogue(raw);
const byCode = new Map(foods.map((f: { code: number }) => [f.code, f]));
const book = recipeBook({ byCode, foods }, [], "nl");
const plate = [1536, 658, 920, 60].map((code, cell) => ({ code, cell, area: 0.1 }));
type Row = { food: { code: number }; grams: number; origin: string };

test("Every recipe uses known gram products and a unique title in both languages", () => {
  for (const lang of ["nl", "en"]) {
    const all = recipeBook({ byCode, foods }, [], lang);
    assert.equal(all.length, recipes.length);
    assert.equal(new Set(all.map((r: { name: string }) => r.name)).size, all.length);
    for (const r of all) {
      assert.equal(findRecipes(all, r.name, [])[0].recipe.name, r.name);
      assert.ok(r.name.length <= 120 && r.parts.length <= 40);
      assert.ok(r.parts.every((p: Row) => p.food && p.grams >= 0.1 && p.grams <= 5000));
    }
  }
});

test("Photo evidence ranks ambiguous searches and only reviewed ingredients enter the proposal", () => {
  const best = findRecipes(book, "rijst", plate)[0];
  assert.equal(best.recipe.name, "Biefstuk met rijst en broccoli");
  assert.equal(best.visible.length, 3);
  assert.equal(findRecipes(book, "", plate)[0].recipe.name, best.recipe.name);
  assert.equal(findRecipes(book, "onvindbaarxyz", []).length, 0);
  assert.equal(findRecipes(book, "poke bowl zalm", [])[0].recipe.name, "Pokébowl met zalm");
  const typed = parseMeal("150 g rijst", foods);
  const draft = recipeDraft(best.recipe, typed, plate, 26, 2);
  assert.deepEqual(draft.rows.map((r: Row) => [r.food.code, r.grams, r.origin]),
    [[1536, 70, "photo"], [658, 150, "typed"], [920, 50, "photo"], [601, 10, "base"]]);
  assert.deepEqual(draft.extras, plate.slice(-1));
  assert.equal(recipeDraft(best.recipe, typed, plate, 26).rows[3].grams, 5);
  assert.equal(recipeDraft(best.recipe, parseMeal("150 ml rijst", foods), plate, 26).rows[1].grams, undefined);
});

test("A whole dish is not counted twice and unrecognised additions stay visible", () => {
  const photo = [{ code: 5531, area: 0.6 }];
  const best = findRecipes(book, "", photo)[0];
  assert.equal(best.recipe.name, "Spaghetti bolognese");
  const draft = recipeDraft(best.recipe, parseMeal("Spaghetti bolognese, 175 g pasta, onbekendproduct", foods), photo, 26);
  assert.equal(draft.rows.length, best.recipe.parts.length);
  assert.equal(draft.rows[0].grams, 175);
  const dry = recipeDraft(best.recipe, parseMeal("80 g pasta witte rauw", foods), photo, 26);
  assert.equal(dry.rows.length, best.recipe.parts.length);
  assert.equal(dry.rows[0].food.code, 4);
  assert.equal(dry.rows[0].grams, 80);
  assert.deepEqual(draft.notes, ["onbekendproduct"]);
  assert.deepEqual(draft.extras, []);
});

test("Divide explicit ingredient amounts once and keep unsupported units unresolved", () => {
  const typed = parseMeal("600 g rijst, 320 g kipfilet, 250 ml melk, 2 sneetjes volkorenbrood", foods);
  const rows = perServing(typed, 4);
  assert.deepEqual(rows.map((r: Row) => r.grams), [150, 80, undefined, 17.5]);
  assert.equal(rows[3].measure, undefined);
  assert.equal(typed[0].grams, 600);
  for (const bad of [0, -1, 1.5, 101, Infinity]) assert.throws(() => perServing(typed, bad));
});

test("Reuse existing ingredients only from the chosen meal, preserve user values and the original", () => {
  const local = openDb(":memory:");
  try {
    const ingredientId = createIngredient(local, { name: "Witte rijst (gekookt)", carbsPer100g: 23 });
    const outside = createIngredient(local, { name: "Ander product", carbsPer100g: 60 });
    const recipeId = saveMeal(local, null, { name: "Mijn rijst", items: [{ ingredientId, grams: 100 }] });
    const all = recipeBook({ byCode, foods }, listMeals(local), "nl");
    const best = findRecipes(all, "Mijn rijst", plate)[0];
    assert.equal(best.recipe.id, recipeId);
    assert.equal(best.visible.length, 1);
    const draft = recipeDraft(best.recipe, [], [], 26);
    assert.equal(draft.rows[0].food.per100.carbs, 23);
    assert.equal(draft.rows[0].food.ingredientId, ingredientId);
    const request = { name: "Variant", recipeId, version, confirmed: true, items: [
      { ingredientId, grams: 150, carbs: 9999 }, { code: 1392, grams: 100 },
    ] };
    for (const invalid of [{ confirmed: false }, { recipeId: 999 }, { recipeId: null },
      { items: [{ code: 658, grams: 55 }, { ingredientId: outside, grams: 100 }] },
      { items: [{ code: 658, ingredientId, grams: 100 }] }]) {
      assert.throws(() => createAssistedMeal(local, { ...request, ...invalid }));
    }
    assert.equal(listIngredients(local).length, 2);
    const id = createAssistedMeal(local, request);
    const saved = listMeals(local);
    assert.equal(saved.find(m => m.id === recipeId)?.carbs, 23);
    assert.equal(saved.find(m => m.id === id)?.carbs, 34.5);
    assert.equal(saved.find(m => m.id === id)?.items.length, 2);
  } finally { local.close(); }
});
