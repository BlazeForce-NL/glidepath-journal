// Browser regression for the Today shortcut and the exercise deep link.
// Uses only the local server, an in-memory journal and synthetic sensor data.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import { updateSettings } from "../src/settings.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const browser = process.env.GP_WEBKIT ? await pw.webkit.launch() : await pw.chromium.launch({channel:"chrome"});
const db = openDb(":memory:");
const timeZone = "Europe/Amsterdam";
const app = createApp(db, {
  dataDir:"", dbPath:":memory:", rawDir:"", host:"127.0.0.1", port:0, timeZone,
  targetLow:3.9, targetHigh:10, authUser:null, authPassword:null, llu:null, access:null, mcp:null
});
const server = createServer((req, res) => void app(req, res));
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port;

async function check(width, height, colorScheme, value, level, english = false) {
  updateSettings(db, { language:english ? "en" : "nl", glucoseUnit:english ? "mgdl" : "mmol" });
  const phone = width <= 480;
  const page = await browser.newPage({ viewport:{width,height}, colorScheme, timeZoneId:timeZone, hasTouch:phone, isMobile:phone });
  page.setDefaultTimeout(6000);
  const errors = [], writes = [];
  const journalSize = () => db.prepare("SELECT COUNT(*) AS n FROM log_entry").get().n;
  const initialSize = journalSize();
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    // Today asks for interval suggestions with a read-only POST; opening a screen is counted.
    if (r.method() !== "GET" && path !== "/api/v1/glucose/interval-match" && path !== "/api/v1/usage") writes.push(path);
  });
  let age = 12000, failed = false, trend = "falling_fast";
  await page.route("**/api/v1/glucose/latest?*", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const at = Date.now();
    await route.fulfill({response, json:{...data,
      latest:{ t:at-age, v:value }, live:{ staleMinutes:15, failed, lastSuccessAt:at },
      trend, trendMinutes:10, ratePerMin:-0.12,
      changes:[5,15,30,60].map((minutes,i)=>({minutes, delta:[-1,-0.5,0,1.3][i], trend:i?"stable":trend})),
      heart:english ? undefined : { watch:[], hours:[], training:[], latest:{t:at-1200000, v:117, source:"watch"} },
      lastFood:{ at:at-3600000, description:"Banaan", carbs:24, quality:"estimated" }
    }});
  });
  const sport = page.locator("dialog.gp-sport[open]");
  const home = page.locator(".gp-hero .now");
  const refresh = async () => {
    const next = page.waitForResponse(r => r.url().includes("/api/v1/glucose/latest?"));
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await next;
  };
  const fits = async () => assert.ok(await sport.evaluate(d => d.scrollWidth <= d.clientWidth + 1 &&
    [...d.querySelectorAll(".now-panel,.gp-change,.gp-session,.gp-sport-nutrition")].every(el=>el.scrollWidth<=el.clientWidth+1)),
    "horizontal overflow at " + width);
  try {
    await page.goto(base + "/#/vandaag" + "?mode=sport");
    await sport.locator(".now."+level+" .now-panel").waitFor();
    for (const selector of [".now-range",".now-value",".now-unit",".now-trend",".now-age",".gp-change-detail"]) {
      assert.equal(await sport.locator(selector).textContent(),await home.locator(selector).textContent(),selector);
    }
    for (const selector of [".now-panel",".now-caption"]) {
      const bg = el => getComputedStyle(el).backgroundColor;
      assert.equal(await sport.locator(selector).evaluate(bg),await home.locator(selector).evaluate(bg));
    }
    assert.equal(await sport.locator(".now-arrow path").getAttribute("transform"), "rotate(90 24 24)");
    assert.equal(await sport.locator(".gp-change").count(),4);
    assert.equal(await sport.locator(".gp-latest-pulse").count(), english ? 0 : 1);
    assert.match(await sport.locator(".now-unit").textContent(),english ? /mg\/dL/ : /mmol\/L/);
    assert.equal(await page.locator("#now-title").count(),1);
    await page.evaluate(()=>document.fonts.ready);
    await fits();
    if (process.env.GP_SCREENSHOTS) await page.screenshot({path:process.env.GP_SCREENSHOTS + "/" +
      browser.browserType().name() + "-" + width + ".png"});
    if (width === 390) {
      await sport.locator('.gp-change[data-minutes="30"]').click();
      await sport.locator(".gp-session button").click();
      await sport.locator(".gp-sport-nutrition summary").click();
      const fuel = sport.getByRole("textbox", { name:"Koolhydraten (g)" });
      const phase = sport.getByRole("combobox", { name:"Moment" });
      assert.equal(await phase.inputValue(), "Tijdens sport");
      await fuel.fill("14");
      if (process.env.GP_SCREENSHOTS) await page.screenshot({path:process.env.GP_SCREENSHOTS + "/" +
        browser.browserType().name() + "-fuel.png"});
      value = 11;
      await refresh();
      await sport.locator(".now.hi").waitFor();
      assert.match(await sport.locator(".gp-since").textContent(), /4,3/);
      assert.equal(await sport.locator(".gp-change[aria-pressed=true]").getAttribute("data-minutes"), "30");
      assert.equal(await fuel.inputValue(), "14");
      await fits();
      age = 6 * 60000; // Still fresh on Today in this fixture, never in exercise mode.
      await refresh();
      await sport.locator(".notice").waitFor();
      assert.equal(await sport.locator(".now-value,.now-arrow,.gp-change,.gp-sport-rate").count(),0);
      assert.equal(await sport.locator(".gp-since strong").textContent(),"–");
      age = 1000;
      trend = null;
      await refresh();
      await sport.locator(".now-panel").waitFor();
      assert.equal(await sport.locator(".now-arrow,.now-trend").count(),0);
      assert.equal(await sport.locator(".gp-since strong").textContent(),"–");
      failed = true;
      await refresh();
      await sport.locator(".notice").waitFor();
      assert.equal(await sport.locator(".now-value").count(),0);
      await sport.locator(".gp-session button").click();
      assert.equal(await sport.locator(".gp-elapsed").textContent(),"00:00:00");
      assert.equal(await phase.inputValue(), "Na sport");
      await phase.click();
      await page.getByRole("option", {name:"Vóór sport"}).click();
      await sport.locator(".gp-session button").click();
      assert.equal(await phase.inputValue(), "Vóór sport");
      await sport.locator(".gp-session button").click();
      assert.deepEqual(writes,[]);
      assert.equal(journalSize(),initialSize);
      const saved = page.waitForResponse(r => r.url() === base + "/api/v1/logbook" && r.request().method() === "POST");
      await sport.locator("form button[type=submit]").click();
      assert.ok((await saved).ok());
      assert.equal(db.prepare("SELECT sport_phase FROM log_entry ORDER BY id DESC LIMIT 1").get().sport_phase,"before");
    }
    await sport.locator(".card-head button").click();
    await sport.waitFor({state:"detached"});
    assert.deepEqual(writes, width === 390 ? ["/api/v1/logbook"] : []);
    assert.equal(journalSize(),initialSize + (width === 390 ? 1 : 0));
    assert.deepEqual(errors,[]);
    console.log("OK",width,height,colorScheme,level);
  } finally { await page.close(); }
}
try {
  await check(390,844,"dark",6.7,"within");
  await check(320,568,"light",12.5,"hi");
  await check(768,1024,"dark",3.3,"lo");
  await check(844,390,"light",7.5,"within");
  await check(1366,800,"light",8.5,"within",true);
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  db.close();
}
