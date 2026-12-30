import {test} from "node:test";
import assert from "node:assert/strict";
import {openDb} from "../src/db.ts";
import {changePortionProfile, portionProfile} from "../src/portion-profile.ts";
import {mealCatalogue} from "../src/nevo.ts";

const client=(name:string)=>import(`../public/js/${name}.js`);
const {estimatePortion,recipeChecks,resolveIngredientBasis}=await client("photo-portions");
const {preparePhotoRecipe}=await client("views/meal-ai");
const {recipeBook,recipeAlternatives}=await client("recipe-match");
const {catalogue}=await client("food-text");
const dish="Bruine bonen soep";
const source="https://www.jumbo.com/recepten/oud-hollandse-bruine-bonensoep-839826-7";
const answer={source,title:dish,portionGrams:360,cookedRecipeGrams:4000,recipeServings:4,vessel:"bowl",fill:"regular",
  ingredients:[{product:"water",grams:750},{product:"bruine bonen",grams:125}]};
const add={action:"save",id:null,kind:"bowl",name:"Blauw",diameter:17.5,capacity:500,preferred:true};
const weigh={action:"weigh",source,title:dish,vessel:"bowl",fill:"regular",grams:390};

test("Personal sizes, one default per kind, strict fields, no stale measurements on removal",()=>{
  const db=openDb(":memory:");
  try{
    const doIt=(input:Record<string,unknown>)=>changePortionProfile(db,input);
    assert.deepEqual(portionProfile(db),{vessels:[],weights:[]});
    for(const bad of [{kind:"pan"},{capacity:0},{diameter:1},{diameter:20.55},{name:"  "},{id:"unknown"},
      {capacity:1e6},{extra:"x"},{name:"x".repeat(41)},{preferred:42},{kind:"plate"}])
      assert.throws(()=>doIt({...add,...bad}));
    const first=doIt(add).vessels[0]!;
    const p=doIt({...add,name:"White"});
    assert.deepEqual(p.vessels.map(v=>v.preferred),[false,true]);
    const edit={...add,id:first.id};
    assert.equal(doIt({...edit,name:"Blue"}).vessels[0]!.name,"Blue");
    for(const bad of [{source:"file:///secret"},{source:source+"?x=3"},{vessel:"unknown"},{grams:-5},
      {grams:340.5},{fill:"arbitrary"},{title:""},{image:"bad"}])
      assert.throws(()=>doIt({...weigh,...bad}));
    doIt({...weigh,vessel:first.id});
    assert.throws(()=>doIt({...edit,diameter:23}));
    assert.equal(doIt({action:"remove",id:first.id}).weights.length,0);
    const series=doIt(weigh).weights[0]!;
    assert.equal(doIt({action:"forget",id:series.id}).weights.length,0);
    assert.equal(portionProfile(db).vessels.length,1);
  } finally {db.close()}
});

test("Only explicit weighings transfer across regional variants of the same source, size and fill",()=>{
  const db=openDb(":memory:");
  try{
    const vessel=changePortionProfile(db,add).vessels[0]!.id;
    const estimate=(a:object=answer,id?:string)=>estimatePortion(a,null,portionProfile(db),id);
    assert.equal(estimate().vessel.id,vessel);
    assert.equal(estimate().grams,400);
    assert.equal(estimate(answer,"bowl").grams,360);
    assert.equal(portionProfile(db).weights.length,0);
    for(const grams of [310,430,450,420,435,440]) changePortionProfile(db,{...weigh,vessel,grams});
    assert.equal(estimate().grams,435);
    assert.equal(estimate().samples,5);
    assert.equal(estimate({...answer,source:source.replace("/recepten","/nl-be/recepten")}).learned,true);
    assert.equal(estimate({...answer,source:source+"2"}).learned,false);
    assert.equal(estimate({...answer,fill:"light"}).learned,false);
    assert.equal(estimate(answer,"bowl").learned,false);
    changePortionProfile(db,{...weigh,vessel,grams:1900});
    assert.equal(estimate().learned,false);
    assert.ok(estimate().issues.includes("measureConflict"));
  }finally{db.close()}
});

test("Visual defaults, capacity and plate diameter affect estimates without sending tableware to AI",()=>{
  const plate={...answer,title:"Nasi",vessel:"plate"};
  const glass={...answer,title:"Smoothie",vessel:"glass",portionGrams:210};
  const p={vessels:[{id:"large",kind:"plate",diameter:30,preferred:true},{id:"cup",kind:"glass",capacity:400,preferred:true}]};
  assert.ok(estimatePortion(plate,null,p).grams>estimatePortion(plate,null).grams);
  assert.ok(estimatePortion(glass,null,p).grams>estimatePortion(glass,null).grams);
  assert.ok(estimatePortion(glass,null,p,"cup","light").grams<estimatePortion(glass,null,p).grams);
  const old=estimatePortion({...answer,vessel:undefined,fill:undefined},null);
  assert.equal(old.vessel.kind,"bowl");
  assert.equal(old.confidence,"low");
  assert.ok(estimatePortion({...answer,portionGrams:900},null).issues.includes("sizeConflict"));
  assert.equal(estimatePortion({...answer,cookedRecipeGrams:250},null).grams,250);
});

test("Unexpected pan/serving conflicts require clarification except for a matched base recipe",()=>{
  const whole={...answer,ingredients:[{product:"water",grams:3000},{product:"bonen",grams:500}]};
  assert.equal(recipeChecks(whole,null).needsReview,true);
  assert.equal(resolveIngredientBasis(whole,true).ingredients[0].grams,750);
  assert.equal(resolveIngredientBasis(whole,true).ingredients[1].grams,125);
  assert.equal(resolveIngredientBasis(whole,false).ingredients[0].grams,3000);
  assert.equal(resolveIngredientBasis({...answer,ingredients:[{grams:null}]},true).ingredients[0].grams,null);
  assert.equal(recipeChecks(answer,null).needsReview,false);
  assert.equal(recipeChecks({...answer,ingredients:[{product:"ui",grams:null}]},null).issues.includes("missingAmounts"),true);
  const db=openDb(":memory:");
  try{
    const foods=catalogue(mealCatalogue(db).foods);
    const book=recipeBook({foods,byCode:new Map(foods.map((f:{code:number})=>[f.code,f]))},[],"nl");
    const {base}=recipeAlternatives(book,dish,source);
    const original=preparePhotoRecipe(answer,base,foods,dish,{});
    const conflict=preparePhotoRecipe({...whole,cookedRecipeGrams:1440},base,foods,dish,{});
    assert.deepEqual(conflict.rows,original.rows);
    assert.equal(conflict.estimated.plan.needsReview,false);
    assert.deepEqual(conflict.estimated.plan.issues,["yieldConflict","ingredientConflict"]);
    const runs=[360,320,420].map(portionGrams=>preparePhotoRecipe({...answer,portionGrams},base,foods,dish,{}));
    assert.deepEqual(runs.map(r=>r.estimated.plan.grams),[360,350,370]);
    assert.ok(runs.every(r=>r.batchGrams===4000&&r.rows.length===9));
    const measured=preparePhotoRecipe(answer,base,foods,dish,changePortionProfile(db,weigh));
    assert.equal(measured.estimated.plan.confidence,"personal");
    assert.equal(measured.rows[0].grams,48.75);
  }finally{db.close()}
});
