import assert from "node:assert/strict";
import {join} from "node:path";

// Use the same synthetic HTTP server and fixture as the design audit.
export async function checkChartViewer(browser,{base,id,output}){
  const engine=browser.browserType().name();
  const phone={width:390,height:844}, landscape={width:844,height:390};
  const page=await browser.newPage({viewport:phone,hasTouch:true,locale:"nl-NL",timezoneId:"Europe/Amsterdam",
    reducedMotion:"reduce",serviceWorkers:"block"});
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(7500);
  await page.route("**/*",route=>route.request().url().startsWith(base)?route.continue():route.abort());
  // The open attribute clears before the close event returns the plot to its
  // card. Wait for the dialog itself to be removed before checking that card.
  const full=page.locator("dialog.gp-chart-full");
  const track=full.locator(".gp-chart-track");
  const svg=track.locator("> svg");
  const shot=async label=>{
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
    if(output)await page.screenshot({path:join(output,engine+"-"+label+".png"),animations:"disabled"});
  };
  async function checkSize(label){
    await track.waitFor();
    await shot(label);
    const g=await track.evaluate(el=>{
      const r=el.getBoundingClientRect(), d=el.closest("dialog");
      const plot=el.querySelector("svg"), box=plot.getBoundingClientRect();
      const front=el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      return {width:r.width,height:r.height,bottom:r.bottom,view:innerHeight,overflow:d.scrollWidth-d.clientWidth,
        front,
        controls:[...d.querySelectorAll(".gp-panel-head button")].every(b=>b.offsetHeight>=44&&b.offsetWidth>=44&&b.getBoundingClientRect().top>=-1),
        head:d.querySelector(".gp-panel-head").getBoundingClientRect().top,dialogScroll:d.scrollTop,
        aspect:Math.abs(box.width/box.height-plot.viewBox.baseVal.width/plot.viewBox.baseVal.height)};
    });
    assert.ok(g.front&&g.controls&&g.overflow<=1&&g.aspect<.01&&g.bottom<=g.view+1&&g.height>=180,label+" "+JSON.stringify(g));
    console.log("CHART",engine,label,Math.round(g.width),Math.round(g.height));
  }
  async function checkInlineRotation(){
    // The largest iPhones used to cross the 900px desktop grid threshold.
    // Exercise the regular page before pressing the fullscreen button.
    const hero=page.locator(".gp-hero");
    const selectedRange=()=>hero.locator(".gp-ranges [aria-pressed=true]").getAttribute("data-range");
    const badge=()=>hero.locator(".tl-badges text").allTextContents();
    const initial=await selectedRange();
    await hero.locator(".gp-extreme").first().click();
    const selected=await badge();
    assert.match(selected[1],/\d\d:\d\d/);
    for (const [width,height] of [[932,430],[844,390],[956,440],[667,320],[1024,768],[phone.width,phone.height]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>window.scrollTo(0,0));
      await shot("inline-"+width);
      const m=await hero.evaluate(el=>{
        const bounds=sel=>document.querySelector(sel).getBoundingClientRect();
        const now=bounds(".gp-hero .now"), chart=bounds(".gp-hero .gp-history"), tabs=bounds("#tabbar");
        const svg=el.querySelector(".tl-probe").ownerSVGElement.getBoundingClientRect();
        return {width:chart.width,svg:svg.width,below:chart.top>=now.bottom,
          aligned:Math.abs(now.left-chart.left)<1&&Math.abs(now.right-chart.right)<1,
          rail:bounds("#side").width, tabs:tabs.top, overflow:document.documentElement.scrollWidth-innerWidth,
          after:bounds(".gp-hero .gp-ranges").top>=svg.bottom-1&&bounds(".gp-hero .tl-info.on").top>=svg.bottom-1};
      });
      assert.ok(m.overflow<=1,JSON.stringify(m));
      if(width===1024) assert.ok(!m.below && m.rail>0,"Keep tablet columns");
      else if(width<height) assert.ok(m.below&&m.aligned&&m.tabs>height/2,"Restore phone layout");
      else assert.ok(m.below&&m.aligned&&m.after&&m.width>=width-32&&m.svg>=m.width-92&&m.rail===0&&m.tabs===0,
        "Landscape home "+width+" "+JSON.stringify(m));
      assert.equal(await selectedRange(),initial);
      assert.deepEqual(await badge(),selected);
      if(width===932){
        await hero.locator(".gp-chart-expand").tap();
        await checkSize("from-landscape");
        assert.deepEqual(await svg.locator(".tl-badges text").allTextContents(),selected);
        // A compatibility mouse event on the newly opened chart must not
        // replace the tapped observation with a nearby hover preview.
        const area=await svg.boundingBox();
        await svg.dispatchEvent("pointermove",{pointerType:"mouse",isPrimary:true,buttons:0,
          clientX:area.x+area.width*.55,clientY:area.y+area.height*.5,movementX:0,movementY:0});
        assert.deepEqual(await svg.locator(".tl-badges text").allTextContents(),selected);
        await full.locator(".gp-panel-head > button").tap();
        await full.waitFor({state:"detached"});
        assert.deepEqual(await badge(),selected);
      }
      console.log("INLINE",engine,width,Math.round(m.width));
    }
    await hero.locator(".tl-info.on .tl-close").click();
  }
  async function checkSavedZoom(){
    // The local design fixture is disposable. Save through the actual editor
    // and follow the logbook link, without granting the browser network access.
    const hero=page.locator(".gp-hero");
    const start=hero.locator(".ti-zoom");
    await hero.locator("[data-control=ti-close]").tap();
    await hero.locator(".gp-ranges [data-range='1h']").tap();
    await hero.locator(".gp-ranges [data-range='1h'][aria-pressed=true]").waitFor();
    await hero.locator(".ti-toggle").tap();
    await start.waitFor({state:"hidden"});
    const plot=hero.locator("svg.ti-selecting");
    await plot.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
    const box=await plot.boundingBox();
    const at=engine==="chromium" ? .43 : .63;
    for (const x of [at,at+.10]) await page.touchscreen.tap(box.x+x*box.width,box.y+box.height*.52);
    await start.waitFor();
    const originalStats=await hero.locator(".ti-info").innerText();
    const bounds=()=>svg.locator(".ti-area").evaluate(el=>[el.getAttribute("x"),el.getAttribute("width")]);
    const saved=engine==="chromium" ? "Na de wandeling" : "Douchen";
    await shot("interval");
    await start.tap();
    await checkSize("interval-unsaved");
    await full.locator(".ti-name").tap();
    const editor=page.locator("dialog[open] .ti-editor");
    await editor.locator("input").fill(saved);
    const posted=page.waitForResponse(r=>r.url()===base+"api/v1/journal"&&r.request().method()==="POST");
    await editor.locator("button[type=submit]").tap();
    const response=await posted;
    assert.ok(response.ok());
    const {id}=await response.json();
    const {startUtc}=response.request().postDataJSON();
    const day=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Amsterdam"}).format(new Date(startUtc));
    await full.locator(".ti-entry strong").filter({hasText:saved}).waitFor();
    const close=full.locator(".gp-panel-head > button");
    await close.tap();
    await full.waitFor({state:"detached"});
    await start.tap();
    await checkSize("interval-saved");
    assert.ok((await full.locator(".gp-chart-name").innerText()).includes(saved));
    assert.equal(await full.locator(".ti-toggle").count(),0);
    const interval=full.locator(".ti-info");
    assert.equal(await interval.innerText(),originalStats);
    const before=await bounds();
    assert.ok(Number(before[1])>(await svg.boundingBox()).width*.42,"Expand even a few minutes");
    const rect=await svg.boundingBox();
    await page.touchscreen.tap(rect.x+rect.width*.6,rect.y+rect.height*.5);
    await full.locator(".tl-info.on").waitFor();
    assert.deepEqual(await bounds(),before,"Inspect a reading without moving the selection");
    await page.setViewportSize(landscape);
    await checkSize("interval-rotated");
    assert.equal(await interval.innerText(),originalStats);
    await full.getByRole("button",{name:"Overzicht",exact:true}).tap();
    await full.locator(".ti-edges").waitFor();
    assert.equal(await interval.innerText(),originalStats);
    assert.ok(Number((await bounds())[1])<(await svg.boundingBox()).width*.22);
    await close.tap();
    await full.waitFor({state:"detached"});
    await page.setViewportSize(phone);
    await hero.locator("[data-control=ti-close]").tap();
    await hero.locator(".gp-more > summary").tap();
    await hero.locator("[data-control=ti-chip-"+id+"]").tap();
    await checkSize("interval-chip");
    assert.equal(await interval.innerText(),originalStats);
    await close.tap();
    await full.waitFor({state:"detached"});
    await page.evaluate(()=>localStorage.setItem("glidepath.today.range","24h"));
    await page.goto(base+"#/logboek?date="+day,{waitUntil:"commit"});
    await page.locator("main [data-journal='"+id+"'] a[href='#/vandaag?interval="+id+"']").tap();
    await full.locator(".ti-entry strong").filter({hasText:saved}).waitFor();
    await checkSize("interval-journal");
    assert.equal(await interval.innerText(),originalStats);
    assert.ok(Number((await bounds())[1])>(await svg.boundingBox()).width*.42);
    assert.equal(await page.evaluate(()=>localStorage.getItem("glidepath.today.range")),"24h");
    await page.keyboard.press("Escape");
    await full.waitFor({state:"detached"});
    await start.waitFor();
    await page.locator("main .gp-fold").filter({has:page.locator("[data-control=ti-open-"+id+"]")}).locator("summary").first().tap();
    await page.locator("main [data-control=ti-open-"+id+"]").first().tap();
    await checkSize("interval-logged");
    assert.equal(await interval.innerText(),originalStats);
    await close.tap();
    await full.waitFor({state:"detached"});
    await page.goto(base+"#/vandaag?interval=99999999",{waitUntil:"commit"});
    await page.getByText("Dit tijdvak is niet meer beschikbaar.",{exact:true}).waitFor();
    assert.equal(await full.count(),0);
    return day;
  }
  try{
    await page.goto(base+"#/vandaag");
    const start=page.locator(".gp-chart-expand").first();
    await start.waitFor();
    await shot("normal");
    await checkInlineRotation();
    // Test native fullscreen separately. The desktop Chromium window manager
    // cannot emulate an orientation change on a native fullscreen window.
    if(await page.evaluate(()=>document.fullscreenEnabled)){
      await start.click();
      await page.waitForFunction(()=>document.fullscreenElement===document.documentElement);
      await checkSize("native");
      await full.locator(".gp-chart-actions > button").first().tap();
      await checkSize("native-zoom");
      await page.evaluate(()=>document.exitFullscreen());
      await full.waitFor({state:"detached"});
    }
    // Permission refused, e.g. inside an embedded browser.
    await page.evaluate(()=>{
      Object.defineProperty(document,"fullscreenEnabled",{value:true,configurable:true});
      document.documentElement.requestFullscreen=()=>Promise.reject(new Error("not allowed"));
    });
    await start.click();
    await checkSize("denied");
    await full.locator(".gp-panel-head > button").click();
    await full.waitFor({state:"detached"});
    await page.evaluate(()=>Object.defineProperty(document,"fullscreenEnabled",{value:false,configurable:true}));
    const zoom=full.locator(".gp-chart-actions > button").first();
    const layers=full.locator(".gp-chart-actions button[aria-expanded]");
    const close=full.locator(".gp-panel-head > button");
    const interval=full.locator(".ti-toggle");
    const selected=()=>svg.locator(".tl-badges text").allTextContents();
    const range=page.locator(".gp-ranges [aria-pressed=true]").first();
    const original=await range.getAttribute("data-range");
    await start.click();
    await checkSize("portrait");
    const bounds=await svg.boundingBox();
    await page.touchscreen.tap(bounds.x+bounds.width*.68,bounds.y+bounds.height*.55);
    await full.locator(".tl-info.on").waitFor();
    const clock=await selected();
    assert.match(clock[1],/\d\d:\d\d/);
    await page.setViewportSize(landscape);
    await checkSize("landscape");
    assert.deepEqual(await selected(),clock);
    await zoom.click();
    await checkSize("zoom");
    assert.deepEqual(await selected(),clock);
    assert.equal(await track.evaluate(el=>el.scrollWidth/el.clientWidth),2);
    await page.setViewportSize({width:667,height:320});
    await checkSize("compact");
    assert.deepEqual(await selected(),clock);
    await page.setViewportSize(landscape);
    await checkSize("rotated-back");
    await full.locator(".gp-chart-pan input").focus();
    await page.keyboard.press("Home");
    assert.equal(await track.evaluate(el=>el.scrollLeft),0);
    await page.keyboard.press("End");
    await shot("panned");
    assert.ok(await track.evaluate(el=>Math.abs(el.querySelector(".gp-chart-axis text").getBoundingClientRect().left-el.getBoundingClientRect().left)<35));
    await full.locator(".gp-scrub").focus();
    await page.keyboard.press("Home");
    await page.waitForFunction(()=>document.querySelector(".gp-chart-track")?.scrollLeft===0);
    await zoom.click();
    assert.equal(await track.evaluate(el=>el.scrollWidth/el.clientWidth),4);
    await zoom.click();
    await layers.click();
    await shot("layers");
    await full.locator(".gp-raw-layer input").check();
    await layers.click();
    await interval.click();
    const r=await svg.boundingBox();
    for(const fraction of [.3,.64])await page.touchscreen.tap(r.x+r.width*fraction,r.y+r.height*.5);
    const summary=await full.locator(".ti-info").innerText();
    await full.locator(".ti-edges:visible").waitFor();
    await page.setViewportSize(phone);
    await checkSize("selection");
    assert.equal(await full.locator(".ti-info").innerText(),summary);
    await zoom.click();
    await checkSize("selection-zoom");
    assert.equal(await full.locator(".ti-info").innerText(),summary);
    await full.locator(".gp-chart-actions > button").last().click();
    await shot("details");
    await close.click();
    await full.waitFor({state:"detached"});
    assert.equal(await page.locator("main .ti-info").innerText(),summary);
    assert.equal(await page.locator("main .gp-raw-layer input").isChecked(),true);
    assert.equal(await range.getAttribute("data-range"),original);
    assert.ok(await start.evaluate(el=>el===document.activeElement));
    const loggedDate=await checkSavedZoom();
    await page.setViewportSize(landscape);
    for(const [name,path] of [["workout","trainingen?id="+id+"&view=during"],["timeline","inzichten?tab=timeline&mode=day&date="+loggedDate],["compare","vergelijken"]]){
      await page.goto(base+"#/"+path,{waitUntil:"commit"});
      await page.waitForFunction(path=>document.querySelector("#view .view .gp-chart-expand")&&
        document.querySelector("#view .view")?.querySelector(path.startsWith("inzichten")?".sg-plot":".moment-history"),path);
      const show=page.locator("main .gp-chart-expand").first();
      if(name==="timeline"){
        // Tablet WebKit can focus <main> between pointerdown and pointerup.
        // Keep the intended target in place even across a frame boundary.
        await page.setViewportSize({width:820,height:1180});
        await show.scrollIntoViewIfNeeded();
        const box=await show.boundingBox();
        const x=box.x+box.width/2, y=box.y+box.height/2;
        await page.mouse.move(x,y);
        await page.mouse.down();
        const hit=await show.evaluate(async (btn,{x,y})=>{
          document.querySelector("main").focus({preventScroll:true});
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
          return btn.contains(document.elementFromPoint(x,y));
        },{x,y});
        await page.mouse.up();
        assert.ok(hit,"Timeline expand button moved during the first press");
        await checkSize("tablet");
        await page.setViewportSize(landscape);
      }else await show.click();
      await checkSize(name);
      if(name==="workout"){
        assert.ok(await svg.locator(".sg-heart").count()>0);
        await zoom.click();
        await checkSize("workout-zoom");
        assert.ok(await svg.locator(".gp-chart-axis .sg-heart-text").count()>=3);
        assert.ok(await track.evaluate(el=>{
          const pulse=el.querySelector(".sg-heart").getBoundingClientRect(),box=el.getBoundingClientRect();
          return pulse.left >= box.left && pulse.right <= box.right;
        }),"Keep the workout itself in view on zoom");
      }
      if(name!=="timeline"){
        await interval.tap();
        await full.locator(".ti-preset[data-kind=exercise]").first().tap();
        const stats=await full.locator(".ti-info").innerText();
        await full.locator(".ti-zoom").tap();
        await checkSize(name+"-fit");
        assert.equal(await full.locator(".ti-info").innerText(),stats);
        assert.ok(await svg.locator(".sg-heart").count()>0);
        assert.ok(await svg.locator(".gp-chart-axis .sg-heart-text").count()>=3);
        assert.ok(await svg.evaluate(el=>el.querySelector(".ti-area").width.baseVal.value>el.viewBox.baseVal.width*.5));
      }else{
        await interval.tap();
        await full.locator(".ti-preset[data-kind=named]").first().tap();
        await checkSize("timeline-fit");
        assert.ok(await full.evaluate(el=>el.classList.contains("gp-chart-fitted")));
      }
      await close.click();
      await full.waitFor({state:"detached"});
    }
    assert.deepEqual(errors,[]);
  }catch(e){
    await shot("error");
    console.error("CHART ERRORS",engine,errors);
    throw e;
  }finally{await page.close()}
}
