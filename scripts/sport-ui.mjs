// End-to-end test of the actual protected API with synthetic LibreLinkUp and workout records.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium,webkit} from "playwright";
import {createApp} from "../src/server.ts";
import {reviewFixture} from "../test/review-fixture.ts";
import {toLocal} from "../src/analytics/time.ts";
import {importLluGraph} from "../src/importers/librelinkup.ts";
import {updateSettings} from "../src/settings.ts";
import {mgdlToMmol} from "../src/importers/libreview.ts";
import {toMgdl} from "../public/js/i18n.js";
import {checkInterface} from "./interface-ui.mjs";
const zone="Europe/Amsterdam", today=toLocal(Date.now(),zone).date;
const f=reviewFixture(today,Date.now());
const dir=mkdtempSync(join(tmpdir(),"gp-sport-ui-"));
const cfg={host:"127.0.0.1",port:0,rawDir:join(dir,"raw"),dataDir:dir,targetLow:3.9,targetHigh:10,timeZone:zone,
  authUser:null,authPassword:null,llu:null,access:{allowedEmails:["test@localhost"],teamDomain:"example.com",audience:"fixture"}};
const at=Date.now()-65*60000, id=f.training(at,12);
for(let i=-1;i<=10;i++)f.glucose(at+i*60000,7+i/10);
f.glucose(at+30000,7);
f.meal(at+6*60000);
for(let i=0;i<16;i++)f.db.prepare("INSERT INTO hr_sample(activity_id,seq,t_utc,bpm,source_value,source_unit) VALUES(?,?,?,?,?,'bpm')").run(id,i,at+i*60000,120+i,120+i);
const last=Math.floor(Date.now()/1000)*1000-15000;
function ingest(t,value){
  const FactoryTimestamp=new Date(t).toLocaleString("en-US",{timeZone:"UTC",hour12:true}).replace(",","");
  const body={data:{connection:{glucoseMeasurement:{FactoryTimestamp,type:1,ValueInMgPerDl:value}}}};
  importLluGraph(f.db,body,dir,zone,t);
}
const latestMg=127;
for(let i=46;i>=0;i--)if(i<22||i>27)ingest(last-i*60000,i===0?latestMg:Math.round(128+Math.sin(i/5)*24));
let broken=false;
const service={status:()=>({enabled:true,managed:true,intervalMin:1,state:{lastAttemptAt:last+1000,
  lastSuccessAt:last+1000,nextAttemptAt:last+61000,lastError:broken?"test failure":null}})};
const app=createApp(f.db,cfg,async()=>({email:"test@localhost",sub:"fixture"}),service);
const server=createServer((req,res)=>{req.headers["cf-access-jwt-assertion"]="fixture";void app(req,res);});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
try{
  const base="http://127.0.0.1:"+server.address().port+"/";
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch({headless:true});
    try{
      for(const width of [320,390,1440]){
        const mg=width===1440;
        updateSettings(f.db,{glucoseUnit:mg?"mgdl":"mmol"});
        const expected=mg?String(latestMg):mgdlToMmol(latestMg).toFixed(1).replace(".",",");
        const p=await browser.newPage({viewport:{width,height:844},locale:"nl-NL",timezoneId:zone,colorScheme:width===390?"dark":"light"});
        p.setDefaultTimeout(15000);
        const errors=[];
        p.on("pageerror",e=>errors.push([p.url(),e.message]));
        p.on("response",r=>{if(r.status()>=400 && !r.url().includes("entries/sgv.json"))errors.push([r.status(),new URL(r.url()).pathname]);});
        await p.route("**/*",route=>route.request().url().startsWith(base)?route.continue():route.abort());
        const fits=async(selector,shot)=>{
          const node=p.locator(selector).first();
          await node.waitFor();
          await p.evaluate(()=>document.fonts.ready);
          assert.doesNotMatch(await node.innerText(),/\b(null|undefined|NaN)\b/);
          const excess=await node.evaluate(el=>Math.max(el.scrollWidth-el.clientWidth,document.documentElement.scrollWidth-innerWidth));
          assert.ok(excess<=1,"overflow "+shot+" "+width+" "+excess);
          if(process.env.GP_CAPTURE && engine===chromium && width===390)
            await p.screenshot({path:join(process.env.GP_CAPTURE,shot+".png")});
        };
        try{
          await p.goto(base+"#/vandaag?mode=focus");
          const dialog=p.locator("dialog.gp-sport");
          await dialog.locator(".now-value").waitFor();
          assert.equal(await dialog.locator(".now-value").innerText(),expected);
          assert.ok(await dialog.locator(".gp-movement").isHidden());
          const path=dialog.locator(".gp-sport-graph path");
          assert.equal((await path.getAttribute("d")).split("M").length,3);
          await fits("dialog.gp-sport","focus");
          await dialog.locator(".gp-session button").click();
          await dialog.locator(".gp-sport-curve button").last().click();
          assert.ok((await dialog.locator(".gp-since").innerText()).includes(mg?"0 mg/dL":"0,0 mmol/L"));
          await dialog.locator(".gp-screen-tools button").first().click();
          await dialog.locator(".gp-movement").waitFor();
          await dialog.locator(".gp-connection summary").click();
          broken=true;
          await dialog.locator(".gp-connection button").click();
          await dialog.locator(".gp-connection[data-state=sync_failed]").waitFor();
          assert.equal(await dialog.locator(".now-value").count(),0);
          assert.equal(await dialog.locator(".gp-sport-graph path").count(),0);
          broken=false;
          await dialog.locator(".gp-connection button").click();
          await dialog.locator(".now-value").waitFor();
          assert.match(await dialog.locator(".gp-since").innerText(),/–/);
          await dialog.locator(".gp-session button").click();
          await dialog.locator(".gp-screen-tools button").last().click();
          await p.goto(base+"#/trainingen?id="+id);
          await p.locator(".review-details").filter({has:p.locator(".gp-splits")}).locator("summary").click();
          await p.locator(".gp-splits li").first().scrollIntoViewIfNeeded();
          await fits(".gp-splits","training");
          const splitText=await p.locator(".gp-splits").innerText();
          assert.match(splitText,/125 bpm/);
          assert.match(splitText,/10\/10 min \(100%\)/);
          assert.match(splitText,/11 glucosemetingen/);
          assert.match(splitText,/1\/2 min \(50%\)/);
          assert.match(splitText,/1 glucosemeting ·/);
          assert.match(splitText,/Eén meting is te weinig/);
          await p.goto(base+"#/experiment?sport=1");
          await fits(".gp-study-grid","validation");
          await p.locator(".gp-validation .review-actions button").last().click();
          assert.equal(await p.locator(".gp-study-result").count(),3);
          await p.locator(".gp-validation .fc-switch button").first().click();
          await p.locator(".gp-study-grid").waitFor();
          await p.goto(base+"#/instellingen?section=screen");
          const controls=p.locator(".gp-screen-settings");
          await controls.getByText("Vier uur aanzetten").click();
          await controls.getByText("Open tweede scherm").click();
          await fits(".gp-screen-glucose","secondary");
          assert.equal(await p.locator(".gp-screen-glucose strong").innerText(),expected);
          assert.equal(await p.locator(".gp-screen-panel svg path").evaluate(el=>getComputedStyle(el).strokeDasharray),"none");
          assert.equal(await p.locator(".gp-screen-panel svg text").first().evaluate(el=>getComputedStyle(el).stroke),"none");
          await p.goto(base+"#/instellingen?section=screen");
          await controls.getByText("Nu uitzetten").click();
          await controls.getByText("Vier uur aanzetten").waitFor();
          await p.goto(base+"#/vandaag?mode=screen");
          await p.getByText("Tweede scherm staat uit").waitFor();
          assert.equal(await p.locator(".gp-screen-glucose").count(),0);
          // Today receives the resolved mmol/L reading, whereas the external
          // screen above displays the original integer provided by the sensor.
          const todayValue = mg ? String(toMgdl(mgdlToMmol(latestMg))) : expected;
          await checkInterface(p,base,width,todayValue);
          assert.deepEqual(errors,[]);
          console.log("Sport OK",engine.name(),width);
        }catch(e){console.error(engine.name(),width,p.url(),errors,(await p.locator("body").innerText()).slice(-700));throw e;}
        finally{await p.close();}
      }
    }finally{await browser.close();}
  }
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  f.db.close();
  rmSync(dir,{recursive:true,force:true});
}
