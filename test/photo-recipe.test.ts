import {test} from "node:test";
import assert from "node:assert/strict";
import {openDb} from "../src/db.ts";
import {mealCatalogue} from "../src/nevo.ts";
import {createAssistedMeal,listMeals,saveMeal} from "../src/reference.ts";
import {getSettings,updateSettings} from "../src/settings.ts";
import {getEntry,saveEntry} from "../src/logbook.ts";
import {loadEvents} from "../src/analytics/events.ts";

const client=(name:string)=>import(`../public/js/${name}.js`);
const {photoRecipeDraft}=await client("views/meal-ai");
const {catalogue}=await client("food-text");
const {recipeBook,recipeAlternatives}=await client("recipe-match");
const settings={provider:"openai",photoRecipe:true,quickSave:true};
const dish="Bruine bonen soep";
const answer={recipeServings:4,cookedRecipeGrams:2800,portionGrams:320,source:"https://www.jumbo.com/recepten/oud-hollandse-bruine-bonensoep-839826-7",
  ingredients:[{product:"bruine bonen",source:"description",grams:125}]};

test("Meal preferences are opt-in, independent and revocable",()=>{
  const db=openDb(":memory:");
  try {
    assert.equal(getSettings(db).mealAssistant.photoRecipe,false);
    assert.equal(getSettings(db).mealAssistant.quickSave,false);
    for(const invalid of [{provider:"anthropic"},{photoRecipe:"true"},{quickSave:1},{apiKey:"bad"},{provider:"other"}]){
      assert.throws(()=>updateSettings(db,{mealAssistant:{...settings,...invalid}}));
    }
    const before=getSettings(db);
    updateSettings(db,{mealAssistant:settings});
    assert.deepEqual(getSettings(db),{...before,mealAssistant:settings});
    updateSettings(db,{language:"en"});
    assert.deepEqual(getSettings(db).mealAssistant,settings);
    updateSettings(db,{mealAssistant:{...settings,photoRecipe:false}});
    assert.equal(getSettings(db).mealAssistant.quickSave,true);
  } finally {db.close()}
});

test("Photo scales recipe weights once, including a regional source variant, and saves an estimate, never a measured yield",()=>{
  const db=openDb(":memory:");
  try {
    const catalog=mealCatalogue(db);
    const foods=catalogue(catalog.foods);
    const byCode=new Map(foods.map((f:{code:number})=>[f.code,f]));
    const book=recipeBook({byCode,foods},[],"nl");
    const {base}=recipeAlternatives(book,dish,answer.source);
    assert.equal(base.details.servings,4);
    assert.equal(recipeAlternatives(book,dish,answer.source+"0").base,undefined);
    assert.equal(recipeAlternatives(book,dish,answer.source.replace(".com",".com.other.org")).base,undefined);
    const draft=photoRecipeDraft(answer,base,foods,dish);
    assert.equal(draft.rows.length,9);
    assert.equal(draft.batchGrams,4000);
    assert.equal(draft.rows[0].grams,40);
    for(const cookedRecipeGrams of [1680,2400,2800]){
      assert.deepEqual(photoRecipeDraft({...answer,cookedRecipeGrams},base,foods,dish),draft);
    }
    assert.equal(photoRecipeDraft(answer,base,foods,dish,350).rows[0].grams,43.75);
    assert.equal(photoRecipeDraft(answer,base,foods,dish,350,2800).rows[0].grams,62.5);
    assert.equal(photoRecipeDraft(answer,base,foods,dish,700,2800).rows[0].grams,125);
    for(const total of [0,310,NaN,2800.5,200001])assert.equal(photoRecipeDraft(answer,base,foods,dish,320,total),null);
    assert.equal(photoRecipeDraft(answer,base,foods,dish,0),null);
    const other=photoRecipeDraft({...answer,ingredients:[{product:"ui",grams:30,source:"description"}]},null,foods,"Ui",350);
    assert.equal(other.rows[0].grams,15);
    const body={name:dish,confirmed:false,quickSave:true,version:catalog.version,estimatedPortionGrams:320,
      items:draft.rows.map((r:{food:{code:number},grams:number})=>({code:r.food.code,grams:r.grams})),
      recipe:{servings:1,source:answer.source}};
    assert.throws(()=>createAssistedMeal(db,body));
    updateSettings(db,{mealAssistant:settings});
    for (const bad of [{quickSave:false},{estimatedPortionGrams:0},{items:[{code:117,grams:null}]},{version:"no"}]){
      assert.throws(()=>createAssistedMeal(db,{...body,...bad}));
    }
    const id=createAssistedMeal(db,body);
    const meal=listMeals(db)[0]!;
    assert.equal(meal.recipe?.estimated,true);
    assert.equal(meal.recipe?.estimatedPortionGrams,320);
    assert.equal(meal.recipe?.yieldGrams,null);
    // Per-ingredient rounding produces 24.05 g before the final 0.1 g rounding.
    assert.equal(meal.carbs,24.1);
    const tz="Europe/Amsterdam";
    const e=saveEntry(db,null,{mealId:id,date:"2026-01-03",time:"12:00",portion:1},tz);
    assert.ok(getEntry(db,e,tz)?.mealItems?.every(i=>i.estimated));
    assert.equal(loadEvents(db,tz,Date.UTC(2026,0,2),Date.UTC(2026,0,4),{includeLibre:false,insulinUse:()=>null})[0]?.carbsQuality,"estimated");
    saveMeal(db,id,{...meal,name:"Bijgewerkt"});
    assert.equal(listMeals(db)[0]?.recipe?.estimated,true);
    updateSettings(db,{mealAssistant:{...settings,quickSave:false}});
    assert.throws(()=>createAssistedMeal(db,body));
  } finally {db.close()}
});
