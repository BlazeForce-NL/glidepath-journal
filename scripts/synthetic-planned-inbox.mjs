// End-to-end check of the usual meal and the scheduled insulin as rows in the card on Vandaag. Synthetic data, in memory, no network services.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { addDays, localStartUtc, toLocal } from "../src/analytics/time.ts";
import { openDb } from "../src/db.ts";
import { selectTypes } from "../src/insulin.ts";
import { createProposal } from "../src/journal.ts";
import { createIngredient, saveMeal, seedReference } from "../src/reference.ts";
import { createApp } from "../src/server.ts";
import { updateSettings } from "../src/settings.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const { chromium } = pw.default ?? pw, out = process.env.GP_SCREENSHOTS, now = Date.now();
// A time zone where it is evening right now, so the check works at any hour. "Etc/GMT-3" is three hours ahead of UTC.
const ahead = ((21 - new Date(now).getUTCHours() + 36) % 24) - 12, timeZone = "Etc/GMT" + (ahead > 0 ? "-" : "+") + Math.abs(ahead);
const db = openDb(":memory:"), today = toLocal(now, timeZone).date, errors = [];
seedReference(db);
const bread = createIngredient(db, { name: "Demobrood", carbsPer100g: 42 }, now);
saveMeal(db, null, { name: "Demo-avondeten", items: [{ ingredientId: bread, grams: 150 }] }, now);
const insulin = db.prepare("SELECT id FROM insulin_type WHERE use_kind = 'basal' LIMIT 1").get().id;
selectTypes(db, { ids: [insulin], revision: 0 });
const since = localStartUtc(addDays(today, -1), timeZone, 12 * 60);
updateSettings(db, { defaultMeals: { dinner: "Demo-avondeten" }, mealWindows: { dinner: { enabled: true, from: "20:00", to: "23:00" } },
  basalSchedule: { enabled: true, insulinTypeId: insulin, units: 20, time: "23:30" } }, {}, since);
for (const [i, text] of ["Eerste", "Tweede", "Derde"].entries()) createProposal(db, { kind: "note", occurredUtc: now - (i + 1) * 60_000, timeZone, text, data: {}, proposedBy: "mcp:demo" }, now);
const day = (date) => db.prepare("SELECT status FROM basal_day WHERE date = ?").get(date)?.status;
const meals = () => db.prepare("SELECT meal_name AS name, portion, moment, occurred_utc AS at FROM log_entry WHERE meal_name IS NOT NULL").all();

const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: { teamDomain: "demo.invalid", audience: "demo", allowedEmails: ["demo@example.com"] } }, async (x) => (x ? { sub: "demo", email: x } : null));
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch();
async function open(name, width, isMobile) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile, hasTouch: isMobile, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", extraHTTPHeaders: { "cf-access-jwt-assertion": "demo@example.com" } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  await page.goto(base + "/#/vandaag");
  const shot = async (what) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), what + " is wider than the screen");
    assert.equal(await page.evaluate(() => document.querySelector(".gp-hero").innerText.match(/\b(data|today)\.[a-z][\w.]+|\{\w+\}|NaN|undefined/)), null, what + " shows a text key");
    if (out) await page.locator(".inbox").screenshot({ path: `${out}/${name}-${what}.png` });
  };
  return { page, shot, row: (text) => page.locator(".inbox-row", { hasText: text }), settle: () => page.waitForTimeout(700) };
}

try {
  const { page, row, shot, settle } = await open("telefoon", 390, true);
  const planned = row("gepland om 23:30"), yesterday = row("automatisch gelogd"), dinner = row("Demo-avondeten");
  await dinner.waitFor({ state: "attached" });
  await yesterday.waitFor();
  await planned.waitFor();
  // Insulin comes first whatever arrived first; the planned dose does not count as waiting.
  assert.match(await page.locator(".inbox-row").first().innerText(), /automatisch gelogd/);
  await page.getByRole("button", { name: "5 te bevestigen" }).waitFor();
  await settle();
  await shot("5-gepland");

  await yesterday.getByRole("button", { name: "Niet gezet" }).click();
  await settle();
  await shot("6-niet-gezet");
  await yesterday.getByRole("button", { name: "Toch houden" }).click();
  await settle();
  await yesterday.getByRole("button", { name: "Ja, gezet" }).click();
  await yesterday.waitFor({ state: "detached" });
  assert.equal(day(addDays(today, -1)), "confirmed");
  await settle();
  await planned.getByRole("button", { name: "Nu gezet" }).click();
  await planned.waitFor({ state: "detached" });
  await page.locator(".basal-done").waitFor();
  assert.equal(day(today), "confirmed");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry WHERE insulin_units > 0").get().n, 2, "one dose per evening");

  // "Aanpassen" opens the form without logging; "Gegeten" logs one portion now.
  await settle();
  if (!await dinner.isVisible()) await page.locator(".inbox-more > summary").click();
  await dinner.getByRole("button", { name: "Aanpassen" }).click();
  await page.locator("dialog[open] .gp-quick-fields").waitFor();
  await page.locator("dialog[open] .gp-panel-head button").click();
  assert.equal(meals().length, 0);
  await dinner.getByRole("button", { name: "Gegeten" }).click();
  await dinner.waitFor({ state: "detached" });
  const [meal, ...more] = meals();
  assert.deepEqual([meal.name, meal.portion, meal.moment, more.length], ["Demo-avondeten", 1, "Voor avondeten", 0]);
  assert.ok(Math.abs(meal.at - Date.now()) < 2 * 60_000);
  await page.locator(".moment-notice.saved .moment-action.edit").waitFor();

  // Skipping the meal logs nothing and stays away after a reload.
  db.prepare("DELETE FROM log_entry WHERE meal_name IS NOT NULL").run();
  const desk = await open("computer", 1280, false);
  await desk.row("Demo-avondeten").waitFor({ state: "attached" });
  await desk.settle();
  await desk.page.evaluate(() => { const d = document.querySelector(".inbox-more"); if (d) d.open = true; });
  await desk.shot("5-gepland");
  await desk.row("Demo-avondeten").getByRole("button", { name: "Vandaag overslaan" }).click();
  await desk.settle();
  await desk.row("Demo-avondeten").getByRole("button", { name: "Vandaag overslaan" }).click();
  await desk.row("Demo-avondeten").waitFor({ state: "detached" });
  await desk.page.reload();
  await desk.row("Derde").waitFor({ state: "attached" });
  await desk.settle();
  assert.equal(await desk.row("Demo-avondeten").count(), 0);
  assert.equal(meals().length, 0);
  assert.deepEqual(errors, []);
  console.log("Geplande insuline en maaltijd: gelukt");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
