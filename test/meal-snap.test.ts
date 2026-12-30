/**
 * Quick photo meal in Snel loggen (2026-12-19): photo + a few words become product rows. A plain
 * roll ("broodje", "bolletje") is a bread roll, never the koffiebroodje or the puff-pastry cheese
 * roll that the food table lists first; weights the AI estimated from the photo are kept.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { mealCatalogue } from "../src/nevo.ts";

const client = (name: string) => import(`../public/js/${name}.js`);
const { catalogue } = await client("food-text");
const { fromText, fromAi, breadRoll } = await client("meal-snap-rows");
const db = openDb(":memory:");
const foods = catalogue(mealCatalogue(db).foods);
db.close();
const data = { foods, byCode: new Map(foods.map((f: { code: number }) => [f.code, f])) };
type Row = { food?: { code: number; name: string }; grams?: number | null; estimatedGrams?: boolean };

test("a plain roll maps to a bread roll by colour and texture", () => {
  const code = (s: string) => breadRoll(s, data)?.code;
  assert.equal(code("broodje"), 2797);
  assert.equal(code("wit bolletje"), 230);
  assert.equal(code("volkoren broodje"), 2798);
  assert.equal(code("bruin bolletje"), 2797);
  assert.equal(code("harde witte bol"), 2795);
  assert.equal(code("meergranen broodje"), 2800);
  assert.equal(code("koffiebroodje"), undefined);
  assert.equal(code("saucijzenbroodje"), undefined);
  assert.equal(code("kaas"), undefined);
});

test("typed 'broodje kaas' is a roll with cheese, not a puff-pastry cheese roll", () => {
  const rows: Row[] = fromText("broodje kaas", data);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.food?.code, 2797);
  assert.equal(rows[0]!.grams, 50);
  assert.ok(rows[0]!.estimatedGrams);
  assert.match(rows[1]!.food!.name, /^Kaas/);
  assert.equal(rows[1]!.grams, 20); // "voor 1 snee"
  const veg: Row[] = fromText("broodje met kaas en komkommer", data);
  assert.ok((veg[2]!.grams ?? 0) < 100, "not a whole cucumber");
  assert.ok(!rows.some((r) => /bladerdeeg|koffie/i.test(r.food?.name ?? "")));
  // An explicit amount and count stay.
  const two: Row[] = fromText("2 bolletjes met 30 g kaas", data);
  assert.equal(two[0]!.grams, 100);
  assert.equal(two[1]!.grams, 30);
});

test("AI rows keep the photo weights; possible extras are optional; unknown names fall back to the text parser", () => {
  const { rows, optional } = fromAi({ title: "Broodje kaas", ingredients: [
    { product: "wit bolletje", grams: 60, source: "photo", estimated: true },
    { product: "Goudse kaas 48+", grams: 25, source: "description", estimated: true },
    { product: "komkommer", grams: 15, source: "photo", estimated: true },
    { product: "roomboter", grams: 5, source: "possible", estimated: true },
  ] }, data);
  assert.deepEqual(rows.map((r: Row) => r.food?.code), [230, rows[1].food!.code, rows[2].food!.code]);
  assert.equal(rows[0].grams, 60);
  assert.ok(rows[0].estimatedGrams);
  assert.match(rows[1].food.name, /^Kaas Goudse 48\+/);
  assert.equal(optional.length, 1);
  assert.equal(optional[0].food.code, 310);
});

test("a dish name alone can yield a complete editable proposal when all AI ingredients are possible", () => {
  const answer = { title: "Chili con carne", ingredients: [
    { product: "kidneybonen", grams: 120 }, { product: "rundergehakt", grams: 90 },
    { product: "tomatenblokjes", grams: 100 }, { product: "olie", grams: 5 },
  ].map(p => ({ ...p, source: "possible", estimated: true })) };
  for (const text of ["Chiliconcarne", "chili con carne"]) {
    const { rows, optional, inferred } = fromAi(answer, data, text);
    assert.equal(inferred, true);
    assert.equal(optional.length, 0);
    assert.deepEqual(rows.map((r: Row) => r.grams), [120,90,100,5]);
    assert.ok(rows.every((r: Row) => r.food && r.estimatedGrams));
    assert.equal(rows[2].food.code, 2293);
    assert.equal(rows[2].approximate, true);
    assert.equal(rows[3].food.code, 5041);
    assert.equal(fromText(text, data)[0].food.code, 1595);
  }
  const weighted = fromAi(answer, data, "350 g chiliconcarne");
  assert.equal(weighted.weighed, true);
  assert.equal(weighted.rows.length, 1);
  assert.equal(weighted.rows[0].grams, 350);
  assert.equal(weighted.optional.length, 0);
  assert.equal(fromAi(answer, data).rows.length, 0, "photos never turn guesses into observed ingredients");
  assert.equal(fromAi({ingredients:[]}, data, "Geen eten").rows.length, 0);
});

test("AI preparation and packaging survive punctuation and never match an unrelated compound", () => {
  const examples: [string,number | undefined][] = [
    ["kidneybonen, gedroogd",1894], ["gekookte kidneybonen",5173], ["rode kidneybonen (uit blik, uitgelekt)",3184],
    ["maïs uit blik",2900], ["maïs (uitgelekt)",2900], ["bruine bonen (uitgelekt)",660],
    ["tomatenblokjes (uit blik)",2293], ["tomaten uit blik",2293], ["tomatensaus",1524],
    ["tomatenpassata",2498], ["plantaardige olie",5041], ["rundergehakt (rauw)",1405],
    ["rundergehakt, bereid",1540], ["mager rundergehakt gebakken",3035], ["paprika gebakken",2743],
    ["gemalen komijn",827], ["chilikruiden",2613], ["kruiden",undefined], ["ui, geheime saus",undefined],
  ];
  for (const [product, code] of examples) {
    const { rows } = fromAi({ ingredients: [{ product, source: "possible", grams: 35 }] }, data, "Chiliconcarne");
    assert.equal(rows[0].food?.code, code, product);
    assert.equal(rows[0].grams, 35, product);
    if ([5041,1524,2613].includes(code ?? 0)) assert.equal(rows[0].approximate, true, product);
  }
});

test("text proposals fill only missing known weights, without importing sides or converting dried beans", () => {
  const proposal = { ingredients: ["kidneybonen gekookt","tomatenblokjes (blik)","maïs","knoflook","komijnpoeder","onbekende mix"]
    .map(product => ({ product, source: "possible", grams: product === "maïs" ? 65 : null })) };
  const draft = fromAi(proposal, data, "Chiliconcarne");
  assert.deepEqual(draft.rows.map((r: Row) => r.grams), [100,120,65,3,1,undefined]);
  assert.ok(draft.rows.every((r: Row) => r.estimatedGrams));
  assert.ok(!draft.rows.some((r: Row) => r.food?.code === 658));
  const dry = fromAi({ ingredients: [{ product:"gedroogde kidneybonen", source:"possible", grams:null }] }, data, "Chili con carne");
  assert.equal(dry.rows[0].grams, 75);
  assert.equal(fromAi(proposal, data, "Chili con carne zonder mais").rows[1].grams, undefined);
  assert.equal(fromAi(proposal, data).rows.length, 0);
});

test("mixed suggestions keep extras optional and favour a named ingredient over its possible duplicate", () => {
  const meal = fromAi({ ingredients: [
    { product: "roomboter", grams: 5, source: "possible" },
    { product: "ui", grams: 50, source: "possible" },
    { product: "ui", grams: 100, source: "description" },
  ] }, data, "100 g ui");
  assert.equal(meal.rows.length, 1);
  assert.equal(meal.rows[0].grams, 100);
  assert.equal(meal.optional.length, 1);
  assert.equal(meal.optional[0].food.code, 310);
  const other = fromAi({ ingredients: [{product:"onbekende mix", grams:null, source:"possible"}] }, data, "Gerecht");
  assert.equal(other.rows.length, 1);
  assert.equal(other.rows[0].grams, undefined);
});

test("Safari-style canvas JPEG with Exif and a comment is cleaned so the server accepts it", async () => {
  const { jpeg } = await import("../src/meal-ai.ts");
  const { cleanJpeg } = await client("jpeg-clean");
  // 16x12 JPEG with an APP1 Exif segment and a COM segment, as iPhone Safari's canvas can produce.
  const raw = "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAuRXhpZgAATU0AKgAAAAgAAgESAAMAAAABAAEAAKACAAMAAAABABAAAAAAAAD//gAHaGVsbG//2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAMABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwC5RRRXxx9mf//Z";
  assert.equal(jpeg(raw), false, "the server refuses metadata");
  const cleaned = cleanJpeg(Uint8Array.from(Buffer.from(raw, "base64")));
  assert.ok(cleaned);
  const b64 = Buffer.from(cleaned).toString("base64");
  assert.equal(jpeg(b64), true);
  assert.equal(Buffer.from(cleaned).includes(Buffer.from("Exif")), false);
});

test("lunch items the food table lacks get a marked stand-in and an amount", () => {
  const rows: (Row & { approximate?: boolean })[] = fromText("zalm roomkaas bagel", data);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.food && typeof r.grams === "number" && r.grams > 0));
  const bagel = rows.find((r) => r.food?.code === 2795)!;
  assert.ok(bagel.approximate);
  assert.ok(!rows.some((r) => /cheesecake/i.test(r.food?.name ?? "")));
});

test("AI extras without grams count lightly; a wholemeal bagel stands in as a brown hard roll", () => {
  const { rows } = fromAi({ title: "Bagel", ingredients: [
    { product: "bagel volkoren geroosterd", grams: 110, source: "photo", estimated: true },
    { product: "kappertjes", grams: null, source: "photo", estimated: true },
  ] }, data);
  assert.equal(rows[0].food.code, 2796);
  assert.equal(rows[0].grams, 110);
  assert.equal(rows[1].grams, 10);
});
