// End-to-end check of the heart rate sheet on Vandaag: syncing stays possible when the status is late, fails or never answers.
// Synthetic data, in memory, no network services.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const { chromium } = pw.default ?? pw, out = process.env.GP_SCREENSHOTS, timeZone = "Europe/Amsterdam", MIN = 60_000;
const db = openDb(":memory:"), now = Date.now(), errors = [];
db.prepare("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,imported_at,importer_version,status) VALUES (1,'libreview_csv','demo','x','',?,'1','ok')").run(now);
const source = db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')");
const reading = db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'historic',?,'',?,'explicit','exact',?,?,'mmol/L','demo')");
for (let x = now - 26 * 60 * MIN; x < now; x += 15 * MIN) { const v = Math.round((7 + 2 * Math.sin(x / 9e6)) * 10) / 10; reading.run(source.run(String(x)).lastInsertRowid, x, timeZone, v, String(v)); }

const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: { teamDomain: "demo.invalid", audience: "demo", allowedEmails: ["demo@example.com"] } }, async (x) => (x ? { sub: "demo", email: x } : null));
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch();


// `reply` decides per scenario how the status request behaves: "ok", "fail" or "hang" (iOS suspends the app halfway).
async function scenario(name, reply, run) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", extraHTTPHeaders: { "cf-access-jwt-assertion": "demo@example.com" } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  const state = { reply, runs: 0, status: { available: true, connected: true, busy: false, lastSuccess: now - 40 * MIN, lastAttempt: now - 40 * MIN, next: now + 20 * MIN, error: null } };
  await page.route("**/api/v1/suunto-sync**", (route) => {
    if (route.request().method() === "POST") {
      state.runs++;
      state.status = { ...state.status, lastAttempt: Date.now(), lastSuccess: Date.now() };
    }
    if (state.reply === "hang") return;
    return state.reply === "fail" ? route.abort() : route.fulfill({ json: state.status });
  });
  await page.goto(base + "/#/vandaag");
  await page.locator(".gp-plot svg").first().waitFor();
  await page.locator(".gp-pulse-chip").click();
  const button = page.locator(".gp-pulse-sheet .watch-status .btn.secondary");
  const shot = (what) => (out ? page.screenshot({ path: `${out}/${name}-${what}.png` }) : null);
  await shot("open");
  await run({ page, button, state, shot });
  await context.close();
  console.log("ok", name);
}

try {
  await scenario("gewoon", "ok", async ({ page, button, state, shot }) => {
    await button.click();
    await page.getByText("Binnen een minuut kun je opnieuw synchroniseren.").waitFor();
    assert.equal(state.runs, 1);
    assert.equal(await button.isDisabled(), true);
    await shot("na-sync");
    await page.clock.runFor(MIN + 1000);
    assert.equal(await button.isEnabled(), true, "the button comes back after a minute");
  });
  await scenario("mislukt", "fail", async ({ page, button, state }) => {
    await page.getByText("Synchronisatie niet gecontroleerd").waitFor();
    state.reply = "ok";
    await button.click();
    await page.getByText("Laatste geslaagde synchronisatie").waitFor();
    assert.equal(state.runs, 1);
  });
  await scenario("geen-antwoord", "hang", async ({ page, button, state }) => {
    assert.equal(await button.isEnabled(), true);
    state.reply = "ok";
    await button.click();
    await page.getByText("Laatste geslaagde synchronisatie").waitFor();
    assert.equal(state.runs, 1);
  });
  await scenario("sync-zonder-antwoord", "ok", async ({ page, button, state }) => {
    await page.getByText("Volgende controle").waitFor();
    state.reply = "hang";
    await button.click();
    await page.getByText("Ophalen en controleren").waitFor();
    state.reply = "ok";
    await page.clock.runFor(32_000);
    await page.clock.runFor(MIN);
    await page.waitForTimeout(300);
    assert.equal(await button.isEnabled(), true, "a request without an answer does not block the button");
  });
  await scenario("niet-gekoppeld", "ok", async ({ page, button, state }) => {
    state.status = { ...state.status, connected: false, lastSuccess: null };
    await page.reload();
    await page.locator(".gp-pulse-chip").click();
    await page.getByText("Koppel je horloge").waitFor();
    assert.equal(await button.isVisible(), false);
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
