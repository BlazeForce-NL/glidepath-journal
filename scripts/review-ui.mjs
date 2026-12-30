// End-to-end acceptance without production access, user credentials or external AI.
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {chromium,webkit} from "playwright";
import {createApp} from "../src/server.ts";
import {reviewFixture} from "../test/review-fixture.ts";
import {toLocal,addDays} from "../src/analytics/time.ts";
import {seedReference} from "../src/reference.ts";

const zone="Europe/Amsterdam", today=toLocal(Date.now(),zone).date;
const f=reviewFixture(today,Date.now());
const dir=mkdtempSync(join(tmpdir(),"gp-ui-"));
const cfg={host:"127.0.0.1",port:0,rawDir:join(dir,"raw"),dataDir:dir,targetLow:3.9,targetHigh:10,timeZone:zone,
  authUser:null,authPassword:null,llu:null,access:{allowedEmails:["test@localhost"],teamDomain:"example.com",audience:"fixture"}};
seedReference(f.db);
const lastQuarter=Math.floor(Date.now()/900000)*900000;
for(let i=0;i<14*96;i++)f.glucose(lastQuarter-i*900000,7+(i%7)/10,"historic");
const id=f.training();
f.detail(); f.meal();
for(let i=0;i<9;i++){
  const date=addDays(today,-i);
  const end=Math.min(Date.now()-1000,f.time(date,420));
  f.sleep(date,end-(i===0?5:8)*3600000,end);
  if(i>1){ const at=f.time(date,18*60);f.training(at);f.detail(at); }
}
const app=createApp(f.db,cfg,async()=>({email:"test@localhost",sub:"fixture"}));
const server=createServer((req,res)=>{
  req.headers["cf-access-jwt-assertion"]="fixture";
  void app(req,res);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
try{
  const base="http://127.0.0.1:"+server.address().port+"/";
  for(const engine of [chromium,webkit]){
    const browser=await engine.launch({headless:true});
    try{
      for(const width of [320,390,1440]){
        const p=await browser.newPage({viewport:{width,height:844},locale:"nl-NL",timezoneId:zone,colorScheme:width===390?"dark":"light"});
        p.setDefaultTimeout(15000);
        const errors=[];
        p.on("pageerror",e=>errors.push([p.url(),e.message]));
        p.on("response",r=>{if(r.status()>=400)errors.push([r.status(),new URL(r.url()).pathname]);});
        await p.route("**/*",route=>route.request().url().startsWith(base)?route.continue():route.abort());
        const fits=async()=>{
          await p.evaluate(()=>document.fonts.ready);
          await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
          assert.doesNotMatch(await p.locator("main").innerText(),/\b(null|undefined|NaN)\b/);
          const excess=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
          if(excess>0)console.log(await p.evaluate(()=>[...document.querySelectorAll("body *")].filter(e=>e.getBoundingClientRect().right>innerWidth+0.3).slice(0,6).map(e=>[e.tagName,e.className,Math.round(e.getBoundingClientRect().right)])));
          assert.ok(excess<=0,"horizontal overflow "+width+" "+p.url());
        };
        const tab=label=>p.locator(".review-tabs").getByRole("button",{name:label,exact:true});
        await p.goto(base+"#/vandaag");
        const home=p.locator(".day-brief");
        await home.locator("a[href*='trainingen']").first().waitFor();
        await fits();
        if(width===320){
          await home.locator("details.review-question summary").click();
          await home.getByText("Overslaan",{exact:true}).click();
          await p.reload();
          await home.locator("a[href*='trainingen']").first().waitFor();
          assert.equal(await home.locator(".review-question").count(),0);
        }
        await home.locator("a[href*='trainingen']").first().click();
        await p.locator(".review-body .review-grid").waitFor();
        assert.match(p.url(),new RegExp("id="+id+"&view=recovery"));
        await fits();
        await tab("Tijdens").click();
        await p.locator(".review-during .chart").first().waitFor();
        assert.match(await p.locator(".review-evidence").innerText(),/Detailmetingen/);
        await fits();
        await tab("Vergelijk").click();
        await p.locator(".review-actions").getByText("90 dagen").click();
        await p.locator(".review-actions [aria-pressed=true]").waitFor();
        assert.match(p.url(),/view=compare&days=90/);
        await fits();
        await p.locator(".review-picker .moment-arrow").first().click();
        await p.waitForURL(/id=2&view=compare&days=90/);
        await p.locator(".review-actions [aria-pressed=true]").waitFor();
        await p.goto(base+"#/inzichten?days=28");
        await p.locator(".ov-summary").waitFor();
        assert.match(await p.locator(".ov-summary").innerText(),/te weinig/);
        await fits();
        await p.goBack();
        await p.locator(".review-actions [aria-pressed=true]").waitFor();
        assert.match(p.url(),/id=2&view=compare&days=90/);
        await p.goto(base+"#/sport?from="+addDays(today,-181)+"&to="+addDays(today,1));
        await p.locator('.hub-views a[href*="tab=sports"]').click();
        await p.locator(".hub-fallback").waitFor();
        assert.match(await p.locator(".hub-fallback").innerText(),/182/);
        assert.equal(await p.locator(".hub-themes").evaluate(el=>el.scrollWidth-el.clientWidth),0);
        await p.goto(base+"#/gegevens");
        await p.locator(".release-id").waitFor({state:"attached"});
        assert.deepEqual(errors,[]);
        console.log("OK",engine.name(),width);
        await p.close();
      }
    }finally{await browser.close();}
  }
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  f.db.close();
  rmSync(dir,{recursive:true,force:true});
}
