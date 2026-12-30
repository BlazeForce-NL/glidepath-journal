// End-to-end synthetic regression. No network services, production data or persisted browser state.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import { listMeals, saveInsulinType } from "../src/reference.ts";
import { saveEntry } from "../src/logbook.ts";
import { periods } from "../src/insulin-history.ts";
import { updateSettings } from "../src/settings.ts";

const pw=await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const browser=process.env.GP_WEBKIT ? await pw.webkit.launch() : await pw.chromium.launch({channel:"chrome"});
const db=openDb(":memory:"),timeZone="Europe/Amsterdam",owner="fixture@example.test";
const app=createApp(db,{
  dataDir:"",dbPath:":memory:",rawDir:"",host:"127.0.0.1",port:0,timeZone,
  targetLow:3.9,targetHigh:10,authUser:null,authPassword:null,llu:null,mcp:null,
  access:{teamDomain:"test",audience:"fixture",allowedEmails:[owner]}
},async()=>({email:owner,sub:"fixture"}));
const server=createServer((req,res)=>void app(req,res));
server.listen(0,"127.0.0.1");
await once(server,"listening");
const base="http://127.0.0.1:"+server.address().port;
const errors=[];
const id=saveInsulinType(db,null,{name:"Test Alpha",useKind:"bolus"}); // intentionally disabled for entry
const date="2025-01-05",cutoff="2025-01-06";
const mealId=listMeals(db)[0].id;
const size=()=>db.prepare("SELECT * FROM log_entry").all();
saveEntry(db,null,{date,time:"12:00",mealId,portion:1},timeZone);
db.exec("INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES ('libreview_csv','demo','demo','','test',1,'ok')");
const src=db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')");
const add=db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'llu',?,'',?,'explicit','exact',?,'108','mg/dL','synthetic')");
for(let i=0;i<18;i++)add.run(src.run(String(i)).lastInsertRowid,Date.parse(date+"T10:45Z")+900000*i,timeZone,i===3?8:6);
const before=size();
const capture=async (page,key)=>{
  const width=await page.evaluate(()=>[document.documentElement.scrollWidth,innerWidth]);
  assert.ok(width[0]<=width[1]+1,key+" page overflow "+width);
  const el=page.locator("dialog[open] .gp-panel-content, section.card.gp-insulin-history").first();
  if(await el.isVisible())assert.ok(await el.evaluate(e=>e.scrollWidth<=e.clientWidth+1),key+" panel overflow");
  if(process.env.GP_SCREENSHOTS)await page.screenshot({path:process.env.GP_SCREENSHOTS+"/"+(process.env.GP_WEBKIT?"webkit-":"chrome-")+key+".png"});
};
const make=async (width,height,colorScheme)=>{
  const page=await browser.newPage({viewport:{width,height},colorScheme,timeZoneId:timeZone,isMobile:width<500,hasTouch:width<500});
  page.setDefaultTimeout(6000);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("response",r=>{if(r.status()>=400 && r.url().includes("/api/"))errors.push(r.status()+" "+r.url());});
  page.on("dialog",d=>d.accept());
  return page;
};
const click=(pane,label)=>pane.getByRole("button",{name:label,exact:true}).click();
const library=async page=>{
  await page.goto(base+"/#/insuline");
  await page.locator('.gp-insulin-row[data-id="'+id+'"] .gp-insulin-history-link').click();
  return page.getByRole("dialog",{name:"Gebruikshistorie"});
};
const phone=await make(375,812,"light");
let active=phone;
try{
  const panel=await library(phone);
  const picker=panel.locator('input[type=date]');
  await picker.first().fill(cutoff);
  await click(panel,"Alleen bezit opslaan");
  await panel.getByText("In bezit sinds · 6 januari 2025").waitFor();
  assert.equal(periods(db,owner,id)[0].state,"possession");
  await click(panel,"Eerder gebruik vastleggen");
  assert.equal(await picker.last().inputValue(),cutoff);
  await click(panel,"Bekijk eerst de maaltijden");
  await panel.getByText("Tot en met 5 januari 2025").waitFor();
  const consent=panel.getByRole("checkbox",{name:/Ik bevestig dat ik vóór 6 januari 2025 geen Test Alpha heb gebruikt/});
  assert.equal(await consent.isChecked(),false);
  assert.equal(await panel.getByRole("button",{name:"Bevestigen en opslaan"}).isDisabled(),true);
  await consent.check();
  await picker.last().fill("2025-01-07");
  assert.equal(await consent.count(),0);
  await click(panel,"Annuleren");
  assert.equal(periods(db,owner,id)[0].state,"possession");
  await click(panel,"Eerder gebruik vastleggen");
  await click(panel,"Bekijk eerst de maaltijden");
  await consent.scrollIntoViewIfNeeded();
  await capture(phone,"preview");
  await consent.check();
  await click(panel,"Bevestigen en opslaan");
  await panel.getByText(/Zelf bevestigd/).waitFor();
  assert.equal(periods(db,owner,id)[0].revision,2);
  await capture(phone,"confirmed");
  await phone.goto(base+"/#/logboek?date="+date);
  await phone.locator('.gp-insulin-history-badge[data-cohort="historical_baseline"]').waitFor();
  await phone.getByRole("checkbox",{name:"Nulmeting zonder Test Alpha"}).check();
  await phone.locator(".gp-insulin-history-badge summary").click();
  await capture(phone,"log");
  await phone.goto(base+"/#/inzichten?tab=meals&date=2025-02-05&days=7");
  await phone.getByText(/Nulmeting beschikbaar. Nog geen vergelijkbare maaltijd/).waitFor();
  await phone.locator(".gp-insulin-history .gp-insulin-history-row summary").first().click();
  await capture(phone,"compare");
  await phone.locator(".gp-insulin-history summary").filter({hasText:"Bekijk per maaltijd"}).click();
  await phone.locator(".gp-insulin-history .gp-insulin-history-badge").waitFor();

  const other=await make(1280,900,"dark");active=other;
  await other.goto(base+"/#/instellingen?section=insulin");
  await click(other,"Gebruikshistorie");
  const second=other.getByRole("dialog",{name:"Gebruikshistorie"});
  await second.getByText("Tot en met 5 januari 2025").waitFor();
  await click(second,"Corrigeren");
  await second.locator("input[type=date]").last().fill(date);
  await click(second,"Bekijk eerst de maaltijden");
  await second.getByRole("checkbox",{name:/Ik bevestig/}).check();
  await click(second,"Bevestigen en opslaan");
  await second.getByText("Tot en met 4 januari 2025").waitFor();
  await capture(other,"correction");
  await click(second,"Intrekken");
  await second.getByText(/Opgeslagen. Je oorspronkelijke/).waitFor();
  assert.equal(periods(db,owner,id)[0].state,"revoked");
  active=phone;
  await phone.goto(base+"/#/logboek?date="+date);
  await phone.locator(".log-list [data-key]").first().waitFor();
  assert.equal(await phone.locator('[data-cohort="historical_baseline"]').count(),0);
  assert.deepEqual(size(),before);
  updateSettings(db,{language:"en",glucoseUnit:"mgdl"});
  const compact=await make(320,680,"dark");active=compact;
  await compact.goto(base+"/#/insuline");
  await compact.locator('.gp-insulin-row[data-id="'+id+'"] .gp-insulin-history-link').click();
  await compact.getByText("First obtained",{exact:true}).waitFor();
  await capture(compact,"english");
  assert.deepEqual(errors,[]);
  console.log("OK · acquisition, cancel, recheck, save, log filter, independent periods, second session, correction, revoke, EN/NL. Source meals unchanged.");
}catch(e){
  console.error(errors,(await active.locator("body").innerText()).slice(-900));
  throw e;
}finally{
  await browser.close();server.closeAllConnections();server.close();db.close();
}
