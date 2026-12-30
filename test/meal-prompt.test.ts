import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { createEntry,parseEntryBody } from "../src/journal.ts";
import { saveEntry } from "../src/logbook.ts";
import { listMeals,seedReference } from "../src/reference.ts";
import { updateSettings,getSettings } from "../src/settings.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { mealPrompt } from "../src/meal-prompt.ts";
import { importFile } from "../src/importers/index.ts";
import { libreCsv } from "./helpers.ts";

const tz="Europe/Amsterdam";
const date="2026-12-10";
function setup(){
  const db=openDb(":memory:");
  seedReference(db);
  const [a,b,c]=listMeals(db);
  const defaults={breakfast:a!.name,lunch:b!.name,dinner:c!.name};
  const get=(hour:number,minute=0,day=date)=>mealPrompt({db,tz,settings:getSettings(db)},localStartUtc(day,tz,hour*60+minute));
  return {db,get,defaults};
}

test("meal suggestions follow three separate half-open local windows including DST, without logging",()=>{
  const {db,get,defaults}=setup();
  updateSettings(db,{defaultMeals:{breakfast:null}});
  assert.equal(get(8),null);
  updateSettings(db,{defaultMeals:defaults});
  for(const day of [date,"2026-03-29","2026-10-25"]){
    for(const [h,m] of [[5,59],[10,30],[11,29],[14,30],[16,59],[20,30],[23,59]] as const)assert.equal(get(h,m,day),null);
    for(const [h,m,p] of [[6,0,"breakfast"],[10,29,"breakfast"],[11,30,"lunch"],[14,29,"lunch"],[17,0,"dinner"],[20,29,"dinner"]] as const){
      const entry=get(h,m,day);
      assert.equal(entry?.name,defaults[p]);
      assert.equal(entry?.date,day);
      assert.equal(entry?.part,p);
      assert.equal(entry?.time,[h,m].map(x=>String(x).padStart(2,"0")).join(":"));
    }
  }
  assert.equal(db.prepare("SELECT COUNT(*) n FROM log_entry").get()?.n,0);
  db.close();
});

test("per-meal opt-out, custom times, removed meal and conflicting settings",()=>{
  const {db,get,defaults}=setup();
  updateSettings(db,{defaultMeals:{...defaults,dinner:null},mealWindows:{
    breakfast:{enabled:false,from:"05:00",to:"08:00"},lunch:{enabled:true,from:"11:00",to:"12:00"}}});
  assert.equal(get(7),null);
  assert.equal(get(11)?.part,"lunch");
  assert.equal(get(12),null);
  assert.equal(get(18),null);
  for(const [from,to] of [["10:00","09:00"],["12:00","12:00"],["06:00","12:00"],["xx","10:00"]]){
    assert.throws(()=>updateSettings(db,{mealWindows:{breakfast:{enabled:true,from,to}}}));
  }
  assert.equal(get(11)?.part,"lunch");
  updateSettings(db,{defaultMeals:{lunch:"Unavailable recipe"}});
  assert.equal(get(11),null);
  db.close();
});

test("explicit meal elsewhere today suppresses repeat, snack does not, journal and previous day stay distinct",()=>{
  const {db,get,defaults}=setup();
  updateSettings(db,{defaultMeals:defaults});
  saveEntry(db,null,{date,time:"05:30",moment:"Voor ontbijt",carbsExtra:12},tz);
  assert.equal(get(8),null);
  saveEntry(db,null,{date,time:"11:55",moment:"Tussendoor",carbsExtra:11},tz);
  assert.equal(get(12)?.part,"lunch");
  createEntry(db,parseEntryBody({kind:"meal",date,time:"12:01",text:"Meal",carbsG:13},tz),tz);
  assert.equal(get(12,2),null);
  const meal=get(18)!;
  saveEntry(db,null,{date,time:meal.time,mealId:meal.id,portion:1.5,moment:"Voor avondeten"},tz);
  assert.equal(get(18),null);
  assert.equal(get(18,0,"2026-12-11")?.part,"dinner");
  db.close();
});

test("an imported Libre food registration also suppresses the prompt",()=>{
  const {db,get,defaults}=setup();
  const dir=mkdtempSync(join(tmpdir(),"gp-prompt-"));
  try{
    updateSettings(db,{defaultMeals:defaults});
    const file=join(dir,"test.csv");
    writeFileSync(file,libreCsv([{ts:"10-12-2026 12:08",type:5,note:"Tostie"}]));
    importFile(db,file,{rawDir:join(dir,"raw"),timeZone:tz});
    assert.equal(get(12,7)?.part,"lunch");
    assert.equal(get(12,9),null);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
