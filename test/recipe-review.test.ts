import {test} from "node:test";
import assert from "node:assert/strict";
import {openDb} from "../src/db.ts";
import {mealCatalogue} from "../src/nevo.ts";
import {createAssistedMeal, listMeals, saveMeal, deleteMeal} from "../src/reference.ts";
import {getEntry, saveEntry} from "../src/logbook.ts";

const client=(name:string)=>import(`../public/js/${name}.js`);
const {aiDraft}=await client("views/meal-ai");
const {parseMeal,catalogue}=await client("food-text");
const {recipeBook,findRecipes,perServing,recipeDraft,recipeAlternatives}=await client("recipe-match");
const {portionForGrams}=await client("views/recipe-details");
const db=openDb(":memory:");
const catalog=mealCatalogue(db);
const foods=catalogue(catalog.foods);
const byCode=new Map(foods.map((f:{code:number})=>[f.code,f]));
const dish="Bruine bonen soep";
const pan="500 g Bonen witte/bruine gedroogd\n500 g Knolselderij rauw\n250 g Aardappelen rauw\n95 g Ui rauw\n40 g Boter ongezouten\n3000 g Water gem\n15 g Zout z toegevoegd jodium\n2 g Peterselie vers\n0,4 g Peper zwarte/witte";
const input=perServing(parseMeal(pan,foods),4);
const answer={ingredients:[
  {product:"bruine bonen gekookt",grams:170,source:"possible"},
  {product:"runderbouillon",grams:220,source:"possible"},
  {product:"aardappel gekookt",grams:45,source:"photo"},
  {product:"spekblokjes gebakken",grams:30,source:"photo"},
  {product:"tomaat",grams:15,source:"photo"},
  {product:"Peper zwarte/witte",grams:null,source:"description"},
]};
type Row={food?:{code:number},grams:number};

test("Soup: main beans first, prepared potato matched correctly, hidden additions kept aside",()=>{
  const {rows,optional}=aiDraft(answer,[],foods,dish);
  assert.equal(rows[0].food.code,5168);
  assert.equal(rows[0].main,true);
  assert.equal(rows[1].food.code,982);
  assert.equal(parseMeal("45 g aardappel gekookt",foods)[0].food.code,982);
  assert.equal(parseMeal("45 g zoete aardappel gekookt",foods)[0].food.code,2112);
  assert.equal(optional.length,3);
  assert.equal(aiDraft({ingredients:[answer.ingredients[1]]},[],foods,"Bruinebonensoep").rows[0].main,true);
});

test("A web hit uses only a matching source, estimates a missing onion serving and preserves ambiguous beans",()=>{
  const book=recipeBook({byCode,foods},[],"nl");
  const source="https://www.jumbo.com/nl-be/recepten/oud-hollandse-bruine-bonensoep-839826-7";
  const query="Oud Hollandse bruine bonensoep Jumbo";
  const {base}=recipeAlternatives(book,query,source);
  assert.equal(base.details.servings,4);
  assert.ok(base.details.preparation);
  const local=recipeDraft(base,[],[],26);
  assert.equal(local.rows.length,9);
  assert.equal(local.rows[0].food.code,117);
  assert.equal(local.rows[0].grams,125);
  assert.equal(recipeDraft(base,perServing(parseMeal("600 g Bonen witte/bruine gedroogd",foods),4),[],26).rows[0].grams,150);
  for(const other of [null,undefined,source+"0",source.replace("jumbo.com","example.com")])
    assert.equal(recipeAlternatives(book,query,other).base,undefined);
  const own={...base,id:42,name:"Ander gerecht"};
  assert.equal(recipeAlternatives([own,...book],query,source).saved.id,42);
  const {rows}=aiDraft({source,ingredients:[
    {product:"bruine bonen",grams:125,source:"description"},
    {product:"ui",grams:null,source:"description"},
    {product:"peterselie gehakt",grams:2,source:"description"},
  ]},[],foods,query);
  assert.equal(rows[0].food,undefined);
  assert.equal(rows[1].grams,40);
  assert.ok(rows[1].estimatedGrams && rows[1].adultEstimate);
  assert.equal(rows[2].food.code,128);
});

test("Weighed recipe survives conflicting photo weights and sub-gram errors",()=>{
  const draft=aiDraft(answer,input,foods,dish);
  const items=draft.rows.map((r:Row)=>({code:r.food?.code,grams:r.grams}));
  assert.equal(items.length,9);
  for(const [code,grams] of [[117,125],[558,125],[1,62.5],[63,23.75],[310,10],[1885,750],[2819,3.75],[128,0.5],[823,0.1]]){
    assert.ok(items.some((i:{code:number,grams:number})=>i.code===code&&i.grams===grams));
  }
  const id=createAssistedMeal(db,{name:dish,confirmed:true,version:catalog.version,items});
  const meal=listMeals(db).find(m=>m.id===id)!;
  assert.equal(meal.carbs,75.1);
  const book=recipeBook({byCode,foods},[meal],"nl");
  for(const term of [dish,"Bruinebonensoep","Bruine bonensoep"]){
    const first=findRecipes(book,term,[{code:5062}])[0].recipe;
    assert.equal(first.id,id);
    const rows=recipeDraft(first,[],[{code:982,area:0.02},{code:63,area:0.08}],26).rows;
    assert.deepEqual(rows.map((r:Row)=>r.grams),meal.items.map(i=>i.grams));
  }
});

test("Recipe details, snapshot, optional photo and measured yield are independent and atomic",()=>{
  const local=openDb(":memory:");
  const photo=Buffer.from([255,216,255,224,0,6,74,70,73,70,255,192,0,11,8,0,64,0,64,1,1,17,0,255,218,0,8,1,1,0,0,63,0,22,255,217]).toString("base64");
  const recipe={servings:4,yieldGrams:3700,source:"https://www.jumbo.com/recepten/test",preparation:"Test",photo};
  const b={name:"Test",version:catalog.version,items:[{code:117,grams:125}],confirmed:true};
  for(const bad of [{photo:"broken"},{source:"javascript:alert(1)"},{source:"https://user:pw@example.com"},{servings:1.5},{yieldGrams:0}]){
    assert.throws(()=>createAssistedMeal(local,{...b,recipe:{...recipe,...bad}}));
    assert.equal(listMeals(local).length,0);
    assert.equal(local.prepare("SELECT COUNT(*) AS n FROM ingredient").get()!.n,0);
  }
  const id=createAssistedMeal(local,{...b,recipe});
  const m=listMeals(local)[0]!;
  assert.ok(m.recipe?.hasPhoto);
  assert.ok(!JSON.stringify(m).includes(photo));
  const portion=portionForGrams(m.recipe,350);
  assert.equal(portion,0.378378);
  assert.equal(portionForGrams(m.recipe,4000),null);
  assert.equal(portionForGrams({servings:4,yieldGrams:null},350),null);
  const e=saveEntry(local,null,{mealId:id,date:"2025-04-04",time:"12:00",portion},"Europe/Amsterdam");
  const before=getEntry(local,e,"Europe/Amsterdam")!;
  assert.equal(before.portion,portion);
  saveMeal(local,id,{...m,recipe:{...m.recipe,yieldGrams:2400}});
  assert.equal(listMeals(local)[0]?.recipe?.hasPhoto,true);
  assert.deepEqual(getEntry(local,e,"Europe/Amsterdam"),before);
  saveMeal(local,id,{...m,recipe:{...m.recipe,photo:null}});
  assert.equal(listMeals(local)[0]?.recipe?.hasPhoto,false);
  deleteMeal(local,id);
  assert.equal(local.prepare("SELECT COUNT(*) AS n FROM recipe_details").get()!.n,0);
  local.close();
});
