// End-to-end check of the day calendar, the curves around meals and the average day. Synthetic data, in memory.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { addDays, localStartUtc, toLocal, weekday } from "../src/analytics/time.ts";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const { chromium } = pw.default ?? pw;
const timeZone = "Europe/Amsterdam", out = process.env.GP_SCREENSHOTS, db = openDb(":memory:"), now = Date.now(), today = toLocal(now, timeZone).date;
const at = (date, minute = 0) => localStartUtc(date, timeZone, minute);
let state = 7;
const rnd = (a, b) => { state = (state * 16807) % 2147483647; return a + (b - a) * (state / 2147483647); };
db.prepare("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,imported_at,importer_version,status) VALUES (1,'libreview_csv','demo','x','',?,'1','ok')").run(now);
let seq = 0;
const src = db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')");
const reading = db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'historic',?,'',?,'explicit','exact',?,?,'mmol/L','demo')");
const meal = db.prepare("INSERT INTO log_entry(occurred_utc,time_zone,meal_name,carbs_meal_g,created_at,updated_at) VALUES (?,?,'Demomaaltijd',45,1,1)");
const bump = (m, from, rise, peak) => (m <= from ? 0 : rise * ((m - from) / peak) * Math.exp(1 - (m - from) / peak));
db.exec("BEGIN");
for (let k = -60; k <= 0; k++) {
  const date = addDays(today, k), free = weekday(date) > 5, base = rnd(6, 7.2);
  const eaten = [[free ? 570 : 450, free ? rnd(3, 6) : rnd(1.5, 4)], [750, rnd(.6, 3)], [free ? 1140 : 1110, rnd(2.5, free ? 7 : 5.5)]].map(([m, rise]) => [Math.round(m + rnd(-20, 20)), rise, rnd(50, 80)]);
  if (k % 13 === 0) eaten.push([1290, rnd(1, 2), 60]);
  if (k % 9 === 0) eaten.push([eaten[1][0] + 45, .5, 40]);
  for (const [m] of eaten) if (k !== -4 && at(date, m) < now) meal.run(at(date, m), timeZone);
  for (let m = 0; m < 1440; m += 15) {
    const t = at(date, m);
    if (t > now || (k === -12 && m > 500) || k === -20) continue;
    let v = base + .3 * Math.sin(m / 70 + k) + eaten.reduce((a, [from, rise, peak]) => a + bump(m, from, rise, peak), 0);
    if (k % 11 === 0 && m >= 180 && m < 240) v = 3.4;
    v = Math.round(v * 10) / 10;
    reading.run(src.run(String(++seq)).lastInsertRowid, t, timeZone, v, String(v));
  }
}
db.exec("COMMIT");
const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: { teamDomain: "demo.invalid", audience: "demo", allowedEmails: ["demo@example.com"] } }, async x => (x ? { sub: "demo", email: x } : null));
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`, browser = await chromium.launch(), errors = [];

async function screen(name, width, height, colorScheme, lang = "nl") {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 760, hasTouch: width < 760, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", colorScheme, reducedMotion: "reduce", serviceWorkers: "block", extraHTTPHeaders: { "cf-access-jwt-assertion": "demo@example.com" } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(`${name}: ${e.message}`));
  page.on("console", m => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  if (lang === "en") { const r = await context.request.put(base + "/api/v1/settings", { data: { language: "en", glucoseUnit: "mgdl" }, headers: { "X-Glidepath-Action": "1" } }); assert.ok(r.ok(), await r.text()); }
  // Element shots only: the fixed bars would cover part of a card.
  const shot = async (locator, part) => { if (!out) return; await page.evaluate(() => document.querySelectorAll(".tabbar,.top").forEach(el => { el.style.visibility = "hidden"; })); await locator.screenshot({ path: `${out}/${name}-${part}.png`}); };
  const fits = async () => { const [a, b] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]); assert.ok(a <= b + 1, `${name} is wider than the screen`); };

  await page.goto(`${base}/#/dagen?from=${addDays(today, -27)}&to=${addDays(today, 1)}`);
  const card = page.locator(".dcal"), plot = card.locator(".dcal-plot"), detail = card.locator(".dcal-detail");
  await plot.locator("svg").waitFor();
  assert.equal(await plot.locator(".dcal-mean").count(), 28);
  assert.ok(await plot.locator("circle.mini-low").count() >= 2);
  await fits();
  await shot(card, "1-kalender");
  const before = await detail.innerText();
  await plot.focus();
  await page.keyboard.press("ArrowUp");
  assert.notEqual(await detail.innerText(), before, "arrow up goes to the same weekday a week earlier");
  await page.keyboard.press("Home");
  assert.equal(await plot.getAttribute("aria-valuenow"), "1");
  const box = await plot.boundingBox();
  await plot.click({ position: { x: box.width / 7 * 2.5, y: 18 + 84 * 1.5 } });
  assert.equal(await plot.locator(".dcal-cursor").count(), 1);
  assert.notEqual(await plot.getAttribute("aria-valuenow"), "1");
  await page.goto(`${base}/#/dagen?from=${addDays(today, -59)}&to=${addDays(today, 1)}`);
  await card.locator("button[aria-expanded]").click();
  assert.equal(await plot.locator(".dcal-mean").count(), 60);

  await page.goto(`${base}/#/dashboard?period=last28&date=${today}`);
  const meals = page.locator(".card", { has: page.locator(".mcurves") });
  await meals.locator("svg .mini-line").first().waitFor();
  assert.equal(await meals.locator(".mcurves > div").count(), 4);
  assert.equal(await meals.locator(".food").count(), 4);
  await fits();
  await shot(meals, "2-maaltijden");
  const day = page.locator(".gpic .card", { has: page.locator(".gpic-profile") });
  assert.equal(await day.locator(".profile-block").count(), 8);
  assert.equal(await day.locator(".profile-block.top").count(), 1);
  await shot(day, "3-gemiddelde-dag");
  await meals.locator(".mcurves a").first().click();
  await page.locator("#view .m-momenten").waitFor({ state: "attached" });
  assert.match(page.url(), /kind=meal&part=breakfast/);

  // One day, and a period without anything.
  await page.goto(`${base}/#/dashboard?period=day&date=${addDays(today, -1)}`);
  await page.locator(".mcurves").waitFor();
  await page.goto(`${base}/#/dashboard?period=last7&date=2025-03-01`);
  await page.waitForFunction(() => document.querySelector("#view .tiles") && !document.querySelector("#view .gpic") && !document.querySelector(".mcurves"));
  await page.goto(`${base}/#/dagen?from=2025-02-01&to=2025-03-01`);
  await page.waitForFunction(() => document.querySelector("#view .m-dagen") && !document.querySelector(".dcal"));
  await context.close();
}
try {
  await Promise.all([screen("telefoon", 390, 844, "light"), screen("telefoon-donker", 320, 700, "dark"), screen("computer", 1440, 1000, "light")]);
  await screen("english", 390, 844, "light", "en");
  assert.deepEqual(errors, []);
  console.log("curves: ok");
} finally {
  await browser.close();
  server.close();
}
