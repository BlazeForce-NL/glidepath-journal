import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { NEVO, mealCatalogue } from "../src/nevo.ts";
import { createAssistedMeal, createIngredient, listIngredients, listMeals, updateIngredient } from "../src/reference.ts";
import { getEntry, saveEntry } from "../src/logbook.ts";

const request = {
  confirmed: true, name: "Rijst met kip", version: NEVO.version,
  items: [{ code: 658, grams: 90 }, { code: 1392, grams: 120 }],
};

test("Assisted recipes resolve NEVO on the server, keep existing food and reuse only unedited copies", () => {
  const db = openDb(":memory:");
  try {
    const original = createIngredient(db, { name: "Rijst witte gekookt", carbsPer100g: 1 });
    const id = createAssistedMeal(db, { ...request, items: request.items.map((row) => ({ ...row, carbs: 900 })) });
    const meal = listMeals(db).find((m) => m.id === id)!;
    assert.equal(meal.carbs, 29);
    const rice = meal.items[0]!;
    assert.notEqual(rice.ingredientId, original);
    assert.equal(rice.carbsPer100g, 32.2);
    assert.equal(rice.nevo!.food.code, 658);
    assert.equal(listIngredients(db).length, 3);
    const entryId = saveEntry(db, null, { date: "2026-12-10", time: "12:00", mealId: id }, "Europe/Amsterdam");
    createAssistedMeal(db, { ...request, name: "Recept twee" });
    assert.equal(listIngredients(db).length, 3);
    const ingredient = listIngredients(db).find((item) => item.id === rice.ingredientId)!;
    updateIngredient(db, ingredient.id, { ...ingredient, carbsPer100g: 20 });
    const other = createAssistedMeal(db, { ...request, name: "Recept drie" });
    assert.equal(listIngredients(db).length, 4);
    assert.equal(listMeals(db).find((m) => m.id === other)!.carbs, 29);
    assert.equal(getEntry(db, entryId, "Europe/Amsterdam")!.carbsTotal, 29);
    assert.throws(() => createAssistedMeal(db, request), /bestaat al/);
  } finally { db.close(); }
});

test("Assisted recipe rollback leaves no partial products or meals behind", () => {
  const db = openDb(":memory:");
  try {
    for (const bad of [{ confirmed: false }, { version: "old" }, { items: [] }, { items: [null] },
      { items: Array(41).fill(request.items[0]) }, { items: [{ code: 3129, grams: 100 }] },
      { items: [{ code: 999999, grams: 5 }] }, { items: [{ ingredientId: 7, grams: 100 }] },
      ...[null, -2, 0, 0.001, 10.321, 5001, Infinity, NaN, "20"].map((grams) => ({ items: [{ code: 658, grams }] }))]) {
      assert.throws(() => createAssistedMeal(db, { ...request, ...bad }));
    }
    db.exec("CREATE TRIGGER stop_meal BEFORE INSERT ON meal_item BEGIN SELECT RAISE(ABORT, 'stop'); END");
    assert.throws(() => createAssistedMeal(db, request), /stop/);
    assert.equal(listIngredients(db).length, 0);
    assert.equal(listMeals(db).length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ingredient_source").get()!.n, 0);
  } finally { db.close(); }
});

test("Dutch matching and normalisation use the actual client functions and gram catalogue", async () => {
  const db = openDb(":memory:");
  const client = (name: string) => import(`../public/js/${name}.js`);
  try {
    const { foods } = mealCatalogue(db);
    const { catalogue, parseMeal, photoDraft } = await client("food-text");
    const { labels } = await client("food-vectors");
    const { matches, fold } = await client("combobox");
    assert.equal(foods.length, 2275);
    const index = catalogue(foods);
    for (const [code, , vector] of labels) {
      if (code) assert.ok(foods.some((f) => f.code === code));
      assert.equal(vector.length, 512);
    }
    type Row = { food?: { code: number }; grams?: number };
    const parse = (s: string) => parseMeal(s, index).map((r: Row) => [r.food?.code, r.grams]);
    assert.deepEqual(parse("2 sneetjes volkorenbrood met 30 g pindakaas en een banaan"), [[246, 70], [455, 30], [151, 130]]);
    assert.deepEqual(parse("150 g magere kwark, 40 g havermout en 100 g aardbeien"), [[305, 150], [213, 40], [148, 100]]);
    assert.deepEqual(parse("1,5 opscheplepel gekookte witte rijst + 120 g kipfilet + 200 g broccoli"), [[658, 90], [1392, 120], [920, 200]]);
    assert.deepEqual(parse("2 boterhammen,30 g pindakaas"), [[246, 70], [455, 30]]);
    assert.deepEqual(parse("een halve banaan"), [[151, 65]]);
    assert.deepEqual(parse("½ banaan, 0,25 kg kwark\n1 el pindakaas"), [[151, 65], [305, 250], [455, 20]]);
    assert.deepEqual(parse("250 ml halfvolle melk, onbekendproduct, broccoli 100 g"), [[286, undefined], [undefined, undefined], [920, 100]]);
    assert.equal(photoDraft(foods.find((f) => f.code === 151)).grams, 130);
    assert.equal(photoDraft(foods.find((f) => f.code === 920)).grams, undefined);
    const list = ["Café met melk", "Vóór sport"].map((s) => ({ key: fold(s) }));
    assert.equal(matches(list, "VOOR").length, 1);
    assert.deepEqual(matches(list, "melk cafe"), [list[0]]);
    assert.deepEqual(matches(list, "appel"), []);
    const options = ["bakmix voor kwarktaart", "kwark volle", "kwark magere"].map((key) => ({ key }));
    assert.equal(matches(options, "kwark")[0].key, "kwark volle");
    assert.deepEqual(matches(options, ""), options);
  } finally { db.close(); }
});
