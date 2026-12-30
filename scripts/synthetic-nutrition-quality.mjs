// End-to-end check of Voedingsdata in a browser. Synthetic data, in memory, no network services.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openDb } from "../src/db.ts";
import { getEntry, saveEntry } from "../src/logbook.ts";
import { listIngredients, saveIngredient, saveMeal } from "../src/reference.ts";
import { createApp } from "../src/server.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const { chromium } = pw.default ?? pw, out = process.env.GP_SCREENSHOTS, timeZone = "Europe/Amsterdam";
const db = openDb(":memory:"), before = Date.now() - 9e8;
const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: null });
const product = (name, carbsPer100g) => saveIngredient(db, null, { name, carbsPer100g }, before);
const beans = product("Bruine bonen (gekookt, demo)", 15), broth = product("Bouillon demo", 0.5);
const soup = saveMeal(db, null, { name: "Zelfgemaakte bruine bonensoep", items: [{ ingredientId: beans, grams: 800 }, { ingredientId: broth, grams: 850 }], recipe: { servings: 1, yieldMl: 1600 } }, before);
const entry = saveEntry(db, null, { date: "2026-12-21", time: "18:30", mealId: soup, portion: 1, note: "Kom van 400 ml" }, timeZone, before);
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch(), errors = [];

async function screen(width, height, isMobile) {
  const page = await browser.newPage({ viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const shot = async (name) => {
    const [content, view] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(content <= view + 1, `${name} is wider than the screen`);
    assert.equal(await page.evaluate(() => document.querySelector("#view").innerText.match(/\b(quality|data\.food|library|logbook)\.[a-z][\w.]+/)), null, `${name} shows a text key`);
    if (out) await page.screenshot({ path: `${out}/${isMobile ? "telefoon" : "computer"}-${name}.png` });
  };
  return { page, shot };
}

try {
  const { page, shot } = await screen(1280, 900, false), button = (name) => page.getByRole("button", { name });
  await page.goto(base + "/#/voedingsdata");
  await page.locator(".quality-row").first().waitFor();
  await shot("1-overzicht");
  await button(/Kies alle zekere/).click();
  await button(/Maak lijst/).click();
  await page.locator(".quality-row .food-fields").first().waitFor();
  await shot("2-lijst");
  assert.equal(getEntry(db, entry, timeZone).portion, 1, "nothing changes before approval");
  await button(/^Toepassen/).click();
  await page.getByText(/wijzigingen toegepast\./).waitFor();
  await shot("3-toegepast");
  assert.equal(getEntry(db, entry, timeZone).portion, 0.25);
  await button(/Alles terugdraaien/).click();
  await button(/Zeker weten/).click();
  await page.getByText(/wijzigingen teruggedraaid\./).waitFor();
  assert.equal(getEntry(db, entry, timeZone).portion, 1);

  await page.goto(base + "/#/ingredienten?q=" + encodeURIComponent("Bouillon demo"));
  await button("Bewerken").first().click();
  const label = page.locator(".label-fields");
  await label.locator("summary").click();
  const basis = label.getByLabel("De waarden gelden per");
  await basis.fill("100 ml");
  await basis.press("Enter");
  await label.getByLabel("Gewicht daarvan (g)").fill("102");
  await label.getByLabel("Zout (g)").fill("0,9");
  await label.scrollIntoViewIfNeeded();
  await shot("4-etiket");
  await button("Opslaan").click();
  await label.waitFor({ state: "detached" });
  const saved = listIngredients(db).find((i) => i.id === broth);
  assert.deepEqual([saved.carbsPer100g, saved.label.salt.source, saved.label.salt.printed, saved.label.fat], [0.5, "package", { value: 0.9, basis: "100ml", grams: 102 }, undefined]);

  const phone = await screen(390, 844, true);
  await phone.page.goto(base + "/#/voedingsdata");
  await phone.page.locator(".quality-row").first().waitFor();
  await phone.shot("1-overzicht");
  await phone.page.goto(base + "/#/voedingsdata?batch=1");
  await phone.page.locator(".quality-row").first().waitFor();
  await phone.shot("2-lijst");
  for (const s of [{ page, shot }, phone]) {
    await s.page.goto(`${base}/#/logboek?date=2026-12-21&edit=${entry}`);
    const versions = s.page.getByText("Eerdere versies");
    await versions.click();
    await s.page.getByText(/Tot .*0,25×/).waitFor();
    await versions.scrollIntoViewIfNeeded();
    await s.shot("5-versies");
  }
  assert.deepEqual(errors, []);
  console.log("ok");
} finally {
  await browser.close();
  server.close();
  db.close();
}
