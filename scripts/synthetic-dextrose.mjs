// End-to-end check of logging dextrose from Vandaag. Synthetic data, in memory, no network services.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright";
import { reviewFixture } from "../test/review-fixture.ts";
import { toLocal } from "../src/analytics/time.ts";
import { seedReference } from "../src/reference.ts";
import { createApp } from "../src/server.ts";
import { updateSettings } from "../src/settings.ts";

const timeZone = "Europe/Amsterdam", MIN = 60_000, now = Date.now(), out = process.env.GP_SCREENSHOTS, errors = [];
const { db, glucose } = reviewFixture(toLocal(now, timeZone).date, now);
seedReference(db);
for (let i = 1; i < 100; i++) glucose(now - i * 15 * MIN, i < 3 ? 5 - 0.15 * (3 - i) : 7 + Math.sin(i / 7), "historic");
const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null,
  access: { teamDomain: "example.com", audience: "fixture", allowedEmails: ["test@localhost"] } }, async () => ({ email: "test@localhost", sub: "fixture" }));
const server = createServer((q, r) => { q.headers["cf-access-jwt-assertion"] = "fixture"; void app(q, r); }).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch();
async function open(width, height, mobile, colorScheme = "light") {
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", colorScheme, serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + "/#/vandaag");
  await page.locator(".gp-plot svg").first().waitFor();
  return page;
}
const shot = (page, name) => out && page.screenshot({ path: `${out}/${name}.png` });
const logged = () => db.prepare("SELECT meal_name AS name, nutrition_purpose AS purpose, carbs_meal_g AS carbs FROM log_entry WHERE meal_name LIKE '%dextrose%'").all().map((r) => ({ ...r }));
try {
  const page = await open(390, 844, true), offer = page.locator(".gp-dextrose");
  assert.equal(await offer.isVisible(), false, "nothing below 4.5 yet");
  glucose(now - MIN, 4.3);
  await page.reload();
  await offer.waitFor();
  await shot(page, "1-vandaag");
  const desk = await open(1280, 900, false, "dark");
  await desk.locator(".gp-dextrose").waitFor();
  await shot(desk, "3-computer");

  await offer.click();
  const sheet = page.locator("dialog.gp-log-form[open]"), count = sheet.getByLabel("Aantal tabletten");
  assert.equal(await count.inputValue(), "", "no amount is suggested");
  await sheet.getByRole("button", { name: "Opslaan" }).click();
  await sheet.getByText("Vul het aantal tabletten in").waitFor();
  assert.deepEqual(logged(), []);
  for (let i = 0; i < 3; i++) await sheet.getByRole("button", { name: "Meer", exact: true }).click();
  await sheet.getByText("≈ 8,2 g koolhydraten").waitFor();
  await shot(page, "2-loggen");
  await sheet.getByRole("button", { name: "Opslaan" }).click();
  await sheet.waitFor({ state: "detached" });
  assert.deepEqual(logged(), [{ name: "3 dextrose tabletten", purpose: "correction", carbs: 8.2 }]);
  await offer.waitFor({ state: "hidden" });
  await desk.locator(".gp-dextrose").waitFor({ state: "hidden" });

  updateSettings(db, { language: "en" });
  db.exec("DELETE FROM log_entry WHERE meal_name LIKE '%dextrose%'");
  const english = await open(320, 640, true);
  await english.getByRole("button", { name: "Took dextrose? Log it" }).waitFor();
  assert.ok(await english.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors, []);
  console.log("Dextrose loggen: gelukt");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
