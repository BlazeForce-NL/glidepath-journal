import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { listMeals, saveMeal, seedReference, setMealFavorite } from "../src/reference.ts";
import { getEntry, saveEntry } from "../src/logbook.ts";

const client = (name: string) => import(`../public/js/${name}.js`);
const { libraryIndex, findMeals, findIngredients, carbRange } = await client("library-search");
const { compareValues, localTimeKey } = await client("sorting");
const ids = (rows: {id: number}[]) => rows.map(row => row.id);

test("multiple terms span name, ingredients, accents, recipe steps and source, without mutating the reference order", () => {
  const dishes = [
    { id: 1, name: "Stoof", items: [{ ingredient: "Koolvis" }], carbs: 10, createdAt: 10, timesUsed: 6 },
    { id: 2, name: "Koolvis met prei", items: [{ ingredient: "Oregano" }], favorite: true, carbs: 44.6, createdAt: 20,
      recipe: { source: "https://www.ah.nl/allerhande", preparation: "Bak de vis.", hasPhoto: true, estimated: true }, timesUsed: 1 },
    { id: 3, name: "Koolvis", items: [{ ingredient: "Prei" }], carbs: 0, unknownItems: 1, createdAt: 30, timesUsed: 0 },
  ];
  const index = libraryIndex(dishes, true);
  assert.deepEqual(ids(findMeals(index, { q: "KOOLVIS" })), [3,2,1]);
  assert.deepEqual(ids(findMeals(index, { q: "orégano prei ah.nl bak", favorite: true, photo: true, method: true, estimated: true })), [2]);
  assert.deepEqual(ids(findMeals(index, { q: "prei", incomplete: true })), [3]);
  assert.deepEqual(ids(findMeals(index, { sort: "smart" })), [3,2,1]);
  assert.deepEqual(ids(findMeals(index, { sort: "frequent" })), [1,2,3]);
  assert.deepEqual(ids(findMeals(index, { sort: "carbs" })), [1,2,3]);
  assert.deepEqual(ids(findMeals(index, { sort: "-carbs" })), [2,1,3]);
  assert.deepEqual(ids(findMeals(index, { min: "44,6", max: "44.6" })), [2]);
  assert.deepEqual(ids(findMeals(index, { max: "10" })), [1]);
  assert.deepEqual(ids(dishes), [1,2,3]);
});

test("ingredient search combines NEVO code, category, notes, measures and actual use. Unknown and zero are different", () => {
  const index = libraryIndex([
    { id: 1, name: "Koolvis", category: "Vis", note: "Filet", usedInMeals: 2, carbsPer100g: 0, portionG: 100,
      nevo: { food: { code: 2296, name: "Koolvis rauw" } }, measures: [{label:"stuk"}] },
    { id: 2, name: "Product 12", category: null, usedInMeals: 0, carbsPer100g: null, portionG: null },
    { id: 3, name: "Product 2", category: "Vis", usedInMeals: 0, carbsPer100g: 9.7, portionG: 25 },
  ], false);
  const find = (args: unknown) => ids(findIngredients(index, args, "Overig"));
  assert.deepEqual(find({ q: "filet 2296 rauw stuk", cat:"Vis", nevo:true, used:true }), [1]);
  assert.deepEqual(find({ incomplete: true, cat: "Overig", noPortion: true }), [2]);
  assert.deepEqual(find({ max: "0" }), [1]);
  assert.deepEqual(find({ sort: "name" }), [1,3,2]);
  assert.deepEqual(find({ sort: "carbsPer100g" }), [1,3,2]);
  assert.deepEqual(find({ sort: "-carbsPer100g" }), [3,1,2]);
  assert.deepEqual(find({ sort: "-portionG" }), [1,3,2]);
  assert.deepEqual(find({ min: "7", max: "5" }), []);
  for (const bad of ["-1","NaN","1.2.3","1,5g"]) assert.equal(carbRange(bad, ""), null);
});

test("sortable columns order raw values across years, times, negatives and missing data", () => {
  const values = [null, 100, -2.7, 0, 9.1, null];
  assert.deepEqual(values.toSorted((a,b) => compareValues(a,b,true)), [100,9.1,0,-2.7,null,null]);
  assert.deepEqual(values.toSorted((a,b) => compareValues(a,b)), [-2.7,0,9.1,100,null,null]);
  const key = (localDate:string, localMinute:number) => localTimeKey({localDate,localMinute});
  assert.ok(compareValues(key("2026-12-31",1439), key("2027-01-01",0)) < 0);
  assert.ok(compareValues(key("2026-12-31",1020), key("2026-12-31",90)) > 0);
});

test("favorite updates are idempotent and preserve recipes, log snapshots and per-meal use counts", () => {
  const db = openDb(":memory:");
  try {
    seedReference(db, 100);
    const original = listMeals(db)[0]!;
    const meal = () => listMeals(db).find(m => m.id === original.id)!;
    assert.equal(original.favorite, false);
    assert.equal(original.timesUsed, 0);
    assert.equal(original.createdAt, 100);
    const tz = "Europe/Amsterdam";
    const entryId = saveEntry(db, null, { date:"2026-10-02", time:"13:00", mealId:original.id, portion:1 }, tz);
    const log = getEntry(db, entryId, tz);
    const before = meal();
    assert.equal(before.timesUsed, 1);
    setMealFavorite(db, original.id, true);
    setMealFavorite(db, original.id, true);
    assert.deepEqual(meal(), { ...before, favorite:true });
    saveMeal(db, original.id, { ...original, name:"Andere naam" });
    assert.equal(meal().favorite, true);
    assert.deepEqual(getEntry(db, entryId, tz), log);
    assert.throws(() => setMealFavorite(db, original.id, "false"));
    assert.throws(() => setMealFavorite(db, 99999, true));
    setMealFavorite(db, original.id, false);
    assert.equal(meal().favorite, false);
  } finally { db.close(); }
});
