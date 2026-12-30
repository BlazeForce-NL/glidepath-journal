import {test} from "node:test";
import assert from "node:assert/strict";
import {openDb} from "../src/db.ts";
import {mealCatalogue} from "../src/nevo.ts";

const client = (name:string)=>import(`../public/js/${name}.js`);
const {aiDraft,photoRecipeDraft}=await client("views/meal-ai");
const {catalogue,parseMeal}=await client("food-text");
const {matchIngredient}=await client("recipe-ingredient");
const db=openDb(":memory:");
const foods=catalogue(mealCatalogue(db).foods);
db.close();
const match=(product:string)=>matchIngredient({product},foods,2);

test("All six AH ingredients resolve without a base recipe, with visible approximations and an adult fallback for unknown packet size",()=>{
  const ingredients = [
    {product:"boter",grams:25},
    {product:"fijne aardappeltjes",recipeMeasure:"1 zak",grams:null},
    {product:"panklare prei",grams:150},
    {product:"koolvisfilet",grams:100},
    {product:"gedroogde Italiaanse keukenkruiden",grams:1.5,recipeMeasure:"1 el",estimated:true},
    {product:"citroensap",grams:null,recipeMeasure:"2 el"},
  ];
  const answer={ingredients,recipeServings:2,portionGrams:225,cookedRecipeGrams:900};
  const {rows}=aiDraft(answer,[],foods);
  assert.deepEqual(rows.map((r:{food:{code:number}})=>r.food.code),[310,3333,562,2296,1228,1127]);
  assert.equal(rows[1].recipeMeasure,"1 zak");
  assert.equal(rows[1].grams,200);
  assert.ok(rows[1].estimatedGrams && rows[1].adultEstimate);
  assert.equal(match("fijne aardappeltjes").grams,undefined);
  assert.ok(rows[1].approximate && rows[3].approximate && rows[4].approximate);
  assert.ok(rows[4].estimatedGrams && rows[5].estimatedGrams);
  assert.equal(rows[5].grams,12);
  const draft=photoRecipeDraft(answer,null,foods,"Koolvis");
  assert.equal(draft.rows[5].grams,6);
  assert.equal(draft.rows[5].recipeMeasure,"2 el");
  assert.equal(draft.rows[2].grams,75);
});

test("Match whole ingredient labels, preserving preparation, variety and composition",()=>{
  const cases:Record<string,number>={
    "verse prei in ringen":562,"prei gekookt":37,"koolvisfilet rauw":2296,"koolvisfilet diepvries rauw":2296,
    "Alaska koolvisfilet gestoomd":3319,"aardappelblokjes voorgekookt":3333,"aardappelblokjes rauw":1,
    "zoete aardappel rauw":671,"gekookte zoete aardappel":2112,"gekookte aardappelen":982,
    "Italiaanse kruiden gedroogd":1228,"citroensap vers":1127,"knoflookteentje":830,"peper":823,
    "peterselie gehakt":128,"fijngehakte peterselie":128,"gedroogde bruine bonen":117,
    "bruine bonen uit blik uitgelekt":660,"bruine bonen gekookt":5168,
    "witte rijst droog":5,"witte rijst gekookt":658,"zilvervliesrijst ongekookt":712,
    "volkoren pasta droog":811,"spaghetti ongekookt":4,"gekookte spaghetti":659,
  };
  for (const [label,code] of Object.entries(cases)) assert.equal(match(label).food?.code,code,label);
  for (const label of ["tomatensaus","koolvisfilet in kruidenkorst","Italiaanse kruidenmix met zout",
    "kruidenzout","rauwe prei gekookt","koolvis met aardappel","tomaten met prei"]) {
    assert.equal(match(label).food,undefined,label);
  }
});

test("Respect stated weights, typed servings and unresolved rows; never count a whole dish on top of its components",()=>{
  const ingredient={product:"citroensap",recipeMeasure:"2 el"};
  assert.equal(matchIngredient({...ingredient,grams:15},foods,2).grams,15);
  assert.equal(matchIngredient(ingredient,foods,undefined).grams,undefined);
  const draft=aiDraft({ingredients:[
    {product:"prei gekookt",grams:100},{product:"soepkip",grams:50},
    {product:"lasagnebladen",grams:75},{product:"lasagne",grams:200},
  ]},parseMeal("125 g prei rauw",foods),foods);
  assert.equal(draft.rows[0].grams,125);
  assert.equal(draft.rows[0].food.code,562);
  assert.equal(draft.rows.length,3);
  assert.equal(draft.optional[0].source,"lasagne");
});
