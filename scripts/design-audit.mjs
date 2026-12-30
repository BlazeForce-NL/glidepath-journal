// Real views and dialogs on loopback only. No account, external requests or production data.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium, webkit} from "playwright";
import {createApp} from "../src/server.ts";
import {CHATGPT_CALLBACK,CLAUDE_CALLBACK} from "../src/oauth.ts";
import {reviewFixture} from "../test/review-fixture.ts";
import {createEntry,parseEntryBody} from "../src/journal.ts";
import {toLocal, addDays} from "../src/analytics/time.ts";
import {seedReference} from "../src/reference.ts";
import {changeStrength} from "../src/strength.ts";
import {getSettings} from "../src/settings.ts";
import nav from "../public/i18n/nl/nav.json" with {type:"json"};
import {SECTIONS, DESTINATIONS, LOG_IDS, SPORT_TABS} from "../public/js/navigation.js";
import {checkChartViewer} from "./chart-viewer-check.mjs";

const full = process.argv.includes("--full");
const output = process.env.GP_AUDIT_DIR;
if (output) mkdirSync(output, {recursive:true});
const zone = "Europe/Amsterdam", today = toLocal(Date.now(),zone).date;
const f = reviewFixture(today,Date.now());
const dir = mkdtempSync(join(tmpdir(),"gp-design-"));
const cfg = {host:"127.0.0.1",port:0,rawDir:join(dir,"raw"),dataDir:dir,targetLow:3.9,targetHigh:10,timeZone:zone,
  mcp:{publicUrl:"https://glidepath.example.com"},authUser:null,authPassword:null,llu:null,
  access:{allowedEmails:["test@localhost"],teamDomain:"example.com",audience:"fixture"}};
seedReference(f.db);
const lastQuarter = Math.floor(Date.now()/900000)*900000;
for(let i=0;i<14*96;i++) f.glucose(lastQuarter-i*900000,7+(i%7)/10,"historic");
const id = f.training();
f.detail(); f.meal();
if(process.argv.includes("--charts")){
  const heart=f.db.prepare("INSERT INTO hr_sample(activity_id,seq,t_utc,bpm,source_value,source_unit) VALUES(?,?,?,?,?,'bpm')");
  for(let i=0;i<16*12;i++){
    const bpm=Math.round(115+18*Math.sin(i/26));
    heart.run(id,i,f.start+i*5000,bpm,bpm);
  }
  f.db.prepare("UPDATE activity_all SET hr_samples=192,hr_source='suunto_api' WHERE id=?").run(id);
}
const session=changeStrength({db:f.db,tz:zone,settings:getSettings(f.db)},{
  action:"session", key:"test-session", name:"Krachttraining", start:f.time(f.previous,420), end:f.time(f.previous,465),
  sets:[{exercise:"leg_press",kg:40,reps:10}]
},Date.now());
for(let i=0;i<9;i++){
  const date = addDays(today,-i), end = Math.min(Date.now()-1000,f.time(date,420));
  f.sleep(date,end-(i===0?5:8)*3600000,end);
  if(i>1){ const at=f.time(date,18*60);f.training(at);f.detail(at); }
}
for(let i=0;i<50;i++) f.glucose(Date.now()-i*60000,6+Math.sin(i/9));
const app = createApp(f.db,cfg,async()=>({email:"test@localhost",sub:"fixture"}));
const server = createServer((req,res)=>{
  req.headers["cf-access-jwt-assertion"]="fixture";
  void app(req,res);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const base = "http://127.0.0.1:"+server.address().port+"/";
const routes = SECTIONS.flatMap(s=>s.routes);
const paths = [...new Set([...routes,...Object.values(DESTINATIONS).map(h=>h.slice(2)),
  ...SPORT_TABS.slice(1).map(tab=>"sport?tab="+tab),
  ...["programma","oefeningen","voortgang","programma&kort=nieuw","oefeningen&deel=apparatuur"].map(tab=>"kracht?tab="+tab),
  ...["recovery","compare","food"].map(view=>"trainingen?id="+id+"&view="+view),
  "inzichten?tab=timeline&mode=day","inzichten?tab=timeline&session="+id,
  "coach?profile=1","coach?check=1","coach?workout="+id,"lichaam?new=1","lichaam?new=bp","lichaam?apple=1",
  "kracht?sessie="+session.id,"rapport?consult=1","vandaag?mode=focus","vandaag?mode=screen"])];
if(!process.argv.includes("--charts")){
  const endUtc=Date.now()-20*60000;
  const entry=createEntry(f.db,parseEntryBody({kind:"note",startUtc:endUtc-8*60000,endUtc,text:"Douchen na de training en een korte pauze voor het ontbijt"},zone),zone);
  paths.push("vandaag?interval="+entry);
}
const editors=[
  ["maaltijden","maaltijdassistent",".browse-head .btn:not(.secondary)","dialog.meal-assistant[open]"],
  ["maaltijden","nieuw",".browse-head .btn.secondary","form.editor"],
  ["ingredienten","nieuw",".browse-head .btn:not(.secondary)","form.ingredient-editor"],
  ["ingredienten","nevo",".browse-head .btn.secondary",".nevo"],
  ["insuline","nieuw",".page-head .btn","dialog.gp-insulin[open]"],
  ["insuline","historie",".gp-insulin-history-link",".gp-insulin-history"],
  ["factoren","nieuw",".page-head .btn.secondary","form.editor"],
  ["onderzoek","nieuw",".research header .btn",".rs-panel"],
  ["lichaam","profiel",".body-profile button.btn",".body-profile form"],
  ["instellingen","help",".gp-guide-btn","dialog.gp-guide[open]"],
  ["vandaag","help",".gp-guide-btn","dialog.gp-guide[open]"],
  ["vandaag","menu",".gp-menu-btn","dialog.gp-menu[open]"],
  ["vandaag","hartslag",".gp-pulse-chip","dialog.gp-pulse-sheet[open]"],
  ["vandaag","grafiek",".gp-history .gp-more > summary",".gp-more[open] .gp-layer-picks"],
  ...["vandaag","trainingen?id="+id+"&view=during","vergelijken","inzichten?tab=timeline&mode=day"]
    .map(route=>[route,"volledig-scherm",".gp-chart-expand","dialog.gp-chart-full[open] .gp-chart-track"])
];
// Only generate the permission screens. Never submit consent, mint tokens or follow a callback.
async function consentUrl(uri,scope){
  const res=await fetch(base+"oauth/register",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({client_name:"Test",redirect_uris:[uri]})});
  assert.equal(res.status,201);
  const query=new URLSearchParams({response_type:"code",redirect_uri:uri,client_id:(await res.json()).client_id,
    code_challenge:"a".repeat(43),code_challenge_method:"S256",state:"fixture",...(scope?{scope}:{})});
  return base+"oauth/authorize?"+query;
}
const consent=new Map();
const runs = [], failures = [];
const rules = ["button-name","link-name","label","select-name","aria-dialog-name","aria-input-field-name",
  "color-contrast","aria-hidden-focus","image-alt","duplicate-id-aria","nested-interactive","scrollable-region-focusable"];
const axe = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

async function sweep(browser, width, height, zoom=100){
  const engine=browser.browserType().name(), mobile=width<760;
  const accessibility=engine==="chromium"&&width===320;
  const profile=theme=>[engine,width,theme,zoom].join("-");
  let key=profile("light");
  const p=await browser.newPage({viewport:{width,height},locale:"nl-NL",timezoneId:zone,hasTouch:width<1000,
    colorScheme:"light",reducedMotion:"reduce",serviceWorkers:"block"});
  p.setDefaultTimeout(20000);
  if(accessibility) await p.addInitScript({path:axe});
  let name="init";
  const issue=msg=>{failures.push([key,name,msg]);console.log("ISSUE",key,name,msg);};
  p.on("pageerror",e=>issue(e.message));
  p.on("response",r=>{
    const path=new URL(r.url()).pathname;
    if(r.status()===403 && path==="/api/v1/entries/sgv.json" && name==="vandaag?mode=screen") return;
    if(r.status()>=400) issue(r.status()+" "+path);
  });
  await p.route("**/*",route=>route.request().url().startsWith(base)?route.continue():route.abort());
  async function visit(path){
    name=path;
    await p.evaluate(path=>{
      document.querySelector("#view>.view")?.setAttribute("data-previous","");
      location.hash="#/"+path;
    },path);
    await p.waitForFunction(()=>{
      const view=document.querySelector("#view>.view:not([data-previous])");
      return view?.innerText.trim() && view.innerText.trim()!=="Laden…";
    });
    if(/^vandaag\?mode=(sport|focus)$/.test(path)) await p.locator("dialog.gp-sport[open]").waitFor();
    if(path.startsWith("vandaag?interval="))await p.locator("dialog.gp-chart-fitted[open] .ti-entry").waitFor();
    if(path.startsWith("trainingen"))await p.locator(".review-evidence strong").waitFor({state:"attached"});
    if(path.startsWith("coach?"))await p.locator("dialog.coach-sheet[open]").waitFor();
    if(path==="vandaag?mode=screen")await p.getByText("Tweede scherm staat uit",{exact:true}).waitFor();
    if(path==="gegevens")await p.locator("#mcp").waitFor({state:"attached"});
  }
  async function inspect(label){
    name=label;
    if(routes.includes(label))assert.equal(await p.locator("#top-title").textContent(),nav.route[label]);
    if(label==="maaltijden/maaltijdassistent"){
      const firstField=p.locator("dialog.meal-assistant input:not([type=hidden])").first();
      assert.equal(await firstField.evaluate(el=>el===document.activeElement),true,"the first field must have focus");
    }
    if(label==="log/speak")assert.equal(await p.locator(".gp-log-form .actions button:visible").count(),0);
    if(label==="kracht?do=1")await p.locator(".st-sugar small").waitFor();
    // Both first paint and changes to the system appearance are exercised.
    for (const theme of ["light","dark"]){
      key=profile(theme);
      await p.emulateMedia({colorScheme:theme});
      await p.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
      await measure(label,theme);
    }
  }
  async function measure(label,theme){
    await p.evaluate(async()=>{
      await document.fonts.ready;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    const data=await p.evaluate(()=>{
      const modal=document.querySelector("dialog[open]");
      const host=modal||document.querySelector("main");
      if (modal?.matches(".gp-chart-full")) {
        const chart=modal.querySelector(".gp-chart-track");
        const rect=chart.getBoundingClientRect();
        if(!chart.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)))
          throw new Error("Fullscreen chart is obscured");
      }
      const title=host.querySelector("h1,h2")?.innerText || document.title;
      const x=document.documentElement.scrollWidth-innerWidth;
      const overflow=x>1?Array.from(host.querySelectorAll("*")).filter(el=>{
        const rect=el.getBoundingClientRect();
        return rect.width && rect.right>innerWidth+1 && !el.closest(".table-wrap");
      }).slice(0,6).map(el=>el.tagName+"."+el.getAttribute("class")):[];
      const visible=el=>el.getClientRects().length && el.getBoundingClientRect().height>0 && el.checkVisibility();
      const inputs=[...host.querySelectorAll("input:not([type=checkbox],[type=radio],[type=range]),select,textarea")]
        .filter(el=>visible(el)&&parseFloat(getComputedStyle(el).fontSize)<16);
      const small=[...document.querySelectorAll(".btn:not(.small),.gp-icon-btn,.gp-task,.tab-add,.top-btn,.consent button,.st-tabs a,.fx-tabs a")].filter(
        el=>visible(el)&&Math.min(el.offsetWidth,el.offsetHeight)<44);
      const describe=els=>[...new Set(els.map(el=>el.tagName+"."+el.className+"@"+el.parentElement.className))].slice(0,8);
      // The sticky strength header deliberately extends to the viewport edges.
      const clipped=[...document.querySelectorAll("nav a,nav button,button,.btn,.tile,.card,summary,.gp-panel-content,.quick-body,body:not(.st-live) .view")]
        .filter(el=>visible(el)&&el.scrollWidth>el.clientWidth+2&&el.clientWidth>0&&getComputedStyle(el).overflowX!=="auto");
      return {title,theme:document.documentElement.dataset.theme,x,overflow,clipped:describe(clipped),
        invalid:/Laden mislukt|\b(undefined|NaN|null)\b/.test(host.innerText),
        modal:modal?Math.max(modal.scrollWidth-modal.clientWidth,modal.getBoundingClientRect().right-innerWidth):0,
        inputs:describe(inputs),small:describe(small)};
    });
    if(data.x>1 || data.modal>1 || data.invalid || data.theme!==theme ||
      data.clipped.length || data.small.length || (mobile && data.inputs.length))issue(JSON.stringify(data));
    const violations=accessibility?await p.evaluate(async rules=>{
      const result=await window.axe.run(document,{runOnly:{type:"rule",values:rules},resultTypes:["violations"]});
      return result.violations.map(v=>({rule:v.id,count:v.nodes.length,
        nodes:v.nodes.slice(0,12).map(n=>[n.target.join(" "),n.failureSummary])}));
    },rules):[];
    for(const entry of violations)issue(entry.rule+" "+JSON.stringify(entry.nodes[0]));
    const file=output ? key+"-"+runs.length+".jpg" : undefined;
    runs.push({key,label,...data,violations,accessibility,file});
    if(file) await p.screenshot({path:join(output,file),quality:75,animations:"disabled",type:"jpeg"});
    console.log("CHECK",key,label);
  }
  try{
    await p.goto(base+"#/vandaag");
    await p.locator(".gp-hero").waitFor();
    if(zoom!==100) await p.evaluate(z=>document.documentElement.style.fontSize=z+"%",zoom);
    for(const path of paths){
      if(path!=="vandaag") await visit(path);
      await inspect(path);
      await closeDialog();
      if(path.startsWith("vandaag?interval=")){
        await p.locator("main .ti-zoom").waitFor();
        await inspect("vandaag/tijdvak-bewaard");
      }
    }
    for(const [path,state,action,ready] of editors){
      if(p.url()!==base+"#/"+path)await visit(path);
      name=path+"/"+state;
      await p.locator(action).first().click();
      await p.locator(ready).first().waitFor();
      await inspect(name);
      if(name==="vandaag/help"){
        await p.locator(".gp-guide-actions button").click();
        await p.locator("dialog.feedback-box[open]").waitFor();
        await inspect("feedback");
      }
      await closeDialog();
    }
    const log=p.locator("dialog.gp-log-menu[open]");
    for(const task of ["kiezer",...LOG_IDS.filter(id=>!DESTINATIONS[id])]){
      name="log/"+task;
      await p.locator(mobile?"#tabbar .tab-add":width<1024?".rail-add":".top-btn.primary").click();
      await log.waitFor();
      await log.locator("details.gp-disclosure summary").click();
      if(task!=="kiezer"){
        await log.locator('[data-task="'+task+'"]').click();
        await p.locator("dialog.gp-log-form[open]").waitFor();
      }
      await inspect(name);
      await closeDialog();
    }
    await visit("kracht");
    await p.locator(".st-other button").first().click();
    await p.locator(".st-train button").first().waitFor();
    await inspect("kracht?do=1");
    for(const [label,url] of consent){
      name=label;
      await p.goto(url);
      await p.locator("main.consent form").first().waitFor({state:"attached"});
      await p.evaluate(z=>{
        document.documentElement.style.fontSize=z+"%";
        document.querySelectorAll("details").forEach(el=>el.open=true);
      },zoom);
      await inspect(label);
    }
    for (const theme of ["light","dark"]){
      const opened=new Set(runs.filter(r=>r.key===profile(theme)).map(r=>r.label));
      for (const route of routes)assert.ok(opened.has(route),"Missing route "+route);
      for (const logId of LOG_IDS)assert.ok(opened.has(DESTINATIONS[logId]?.slice(2)??"log/"+logId),"Missing log "+logId);
    }
  }catch(e){issue(String(e).slice(0,750));}
  finally{
    await p.close();
    if(output)writeFileSync(join(output,"results.json"),JSON.stringify(runs));
  }
  async function closeDialog(){
    const dialog=p.locator("dialog[open]");
    if(await dialog.count()){
      await p.keyboard.press("Escape");
      await dialog.waitFor({state:"detached"});
    }
  }
}

try{
  if(process.argv.includes("--charts")){
    for (const engine of [chromium,webkit]){
      const browser=await engine.launch();
      try{await checkChartViewer(browser,{base,id,output});}finally{await browser.close();}
    }
  }else{
  consent.set("koppelen/chatgpt",await consentUrl(CHATGPT_CALLBACK));
  consent.set("koppelen/standaard",await consentUrl(CLAUDE_CALLBACK));
  consent.set("koppelen/selectie",await consentUrl(CLAUDE_CALLBACK,"glucose:read workouts:read"));
  for(const engine of full?[chromium,webkit]:[chromium]){
    const browser=await engine.launch();
    try{
      const sizes=engine===webkit?[[390,844],[390,844,150],[820,1180],[320,700]]:full?[[320,700],[1440,940]]:[[320,700]];
      for(let i=0;i<sizes.length;i+=2)await Promise.all(sizes.slice(i,i+2).map(args=>sweep(browser,...args)));
    }finally{await browser.close();}
  }
  console.log("AUDIT",routes.length,"routes",runs.length,"checks",failures.length,"failures");
  assert.deepEqual(failures,[]);
  }
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  f.db.close();
  rmSync(dir,{recursive:true,force:true});
}
