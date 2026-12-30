import {test} from "node:test";
import assert from "node:assert/strict";
import {openDb} from "../src/db.ts";
import {mealCatalogue} from "../src/nevo.ts";
import {createAssistedMeal,listMeals} from "../src/reference.ts";
import {updateSettings} from "../src/settings.ts";

const client=(name:string)=>import(`../public/js/${name}.js`);
const {missingField,adultPortions,differentState}=await client("meal-review");
const {recipeBook,recipeAlternatives}=await client("recipe-match");
const {catalogue}=await client("food-text");
const {preparePhotoRecipe}=await client("views/meal-ai");
test("Give a specific reason for each incomplete row and count zero carbs normally",()=>{
  const food={per100:{carbs:0}};
  assert.equal(missingField({food,grams:100}),"");
  assert.equal(missingField({food,grams:null}),"needGrams");
  assert.equal(missingField({food,grams:0.111}),"badGrams");
  assert.equal(missingField({food,grams:0}),"badGrams");
  assert.equal(missingField({grams:40}),"needProduct");
  assert.equal(missingField({}),"needBothFields");
  assert.equal(differentState({name:"Rijst ongekookt"},{name:"Rijst gekookt"}),true);
  assert.equal(differentState({name:"Prei rauw"},{name:"Prei rauw"}),false);
});
test("Adult defaults share an allowance across vegetables and preserve known, typed and ambiguous inputs",()=>{
  const row=(code:number)=>({food:{code},origin:"aiText"});
  const [leek,carrot,fish,rice,unknown,typed]=adultPortions([
    {...row(562),grams:60},row(71),row(2296),row(5),{source:"mix"}, {...row(1),origin:"typed",grams:null}]);
  assert.equal(leek.grams,60);
  assert.equal(carrot.grams,90);
  assert.ok(carrot.adultEstimate&&carrot.estimatedGrams);
  assert.equal(fish.grams,120);
  assert.equal(rice.grams,75);
  assert.equal(unknown.grams,undefined);
  assert.equal(typed.grams,null);
  assert.equal(adultPortions([{food:{code:9999,measures:[{label:"portie",grams:90}]}}])[0].grams,90);
  assert.equal(adultPortions([{food:{code:9999,measures:[{label:"zak",grams:1500}]}}])[0].grams,undefined);
});
test("An older AH photo proposal resolves all six ingredients locally, scales once and saves source and method",()=>{
  const db=openDb(":memory:");
  try{
    const catalog=mealCatalogue(db),foods=catalogue(catalog.foods);
    const book=recipeBook({foods,byCode:new Map(foods.map((f:{code:number})=>[f.code,f]))},[],"nl");
    const title="Koolvis met aardappel en prei",source="https://www.ah.nl/allerhande/recept/R-R237838/koolvis-met-aardappel-en-prei";
    const original={title,source,vessel:"plate",fill:"regular",recipeServings:2,portionGrams:240,cookedRecipeGrams:480,
      ingredients:[{product:"boter",grams:25},{product:"citroensap",grams:12},{product:"panklare prei",grams:null}]};
    const {base}=recipeAlternatives(book,title,source);
    assert.ok(base);
    assert.equal(recipeAlternatives(book,title,source+"/").base,base);
    assert.equal(recipeAlternatives(book,title,source.replace("237838","2378389")).base,undefined);
    assert.equal(recipeAlternatives(book,title,source.replace("ah.nl","ah.nl.other.org")).base,undefined);
    const draft=preparePhotoRecipe(original,base,foods,title,{});
    assert.equal(draft.rows.length,6);
    assert.ok(draft.rows.every((r:unknown)=>!missingField(r)));
    assert.equal(draft.batchGrams,900);
    assert.equal(draft.estimated.plan.grams,290);
    assert.equal(draft.rows[0].grams,145);
    assert.ok(draft.rows[0].estimatedGrams && draft.rows[4].approximate);
    updateSettings(db,{mealAssistant:{provider:"openai",photoRecipe:true,quickSave:true}});
    const id=createAssistedMeal(db,{name:title,quickSave:true,confirmed:false,version:catalog.version,
      estimatedPortionGrams:290,recipe:{servings:1,source,preparation:base.details.preparation},
      items:draft.rows.map((r:{food:{code:number},grams:number})=>({code:r.food.code,grams:r.grams}))});
    const saved=listMeals(db).find(m=>m.id===id)!;
    assert.equal(saved.items.length,6);
    assert.equal(saved.recipe?.source,source);
    assert.ok(saved.recipe?.preparation?.includes("Kruid de koolvis"));
    assert.equal(saved.carbs,28.7);
    assert.equal(saved.recipe?.estimated,true);
  }finally{db.close()}
});
