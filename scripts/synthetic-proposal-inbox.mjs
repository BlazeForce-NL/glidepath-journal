// End-to-end check of confirming assistant proposals on Vandaag and in Gegevens. Synthetic data, in memory, no network services.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { openDb } from "../src/db.ts";
import { proposeFood } from "../src/food-proposal.ts";
import { createProposal } from "../src/journal.ts";
import { createIngredient, saveMeal, seedReference } from "../src/reference.ts";
import { createApp } from "../src/server.ts";
import { updateSettings } from "../src/settings.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const { chromium } = pw.default ?? pw, out = process.env.GP_SCREENSHOTS, timeZone = "Europe/Amsterdam", MIN = 60_000;
const db = openDb(":memory:"), now = Date.now(), errors = [];
seedReference(db);
db.prepare("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,imported_at,importer_version,status) VALUES (1,'libreview_csv','demo','x','',?,'1','ok')").run(now);
const source = db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')");
const reading = db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'historic',?,'',?,'explicit','exact',?,?,'mmol/L','demo')");
for (let x = now - 26 * 60 * MIN; x < now; x += 15 * MIN) { const v = Math.round((7 + 2 * Math.sin(x / 9e6)) * 10) / 10; reading.run(source.run(String(x)).lastInsertRowid, x, timeZone, v, String(v)); }
const bread = createIngredient(db, { name: "Demobrood", carbsPer100g: 42 }, now), cheese = createIngredient(db, { name: "Demokaas", carbsPer100g: 1 }, now);
const recipe = saveMeal(db, null, { name: "Demotosti", items: [{ ingredientId: bread, grams: 70 }, { ingredientId: cheese, grams: 30 }] }, now);
const journal = (kind, minutes, text, data) => createProposal(db, { kind, occurredUtc: now - minutes * MIN, timeZone, text, data, proposedBy: "mcp:demo" }, now);
const food = (kind, payload, targetId = null, minutes = null) => proposeFood(db, timeZone, { kind, targetId, occurredUtc: minutes === null ? null : now - minutes * MIN, payload, reason: null }, "mcp:demo", now).id;
const journalRows = () => db.prepare("SELECT text FROM journal_entry ORDER BY id").all().map((r) => r.text);
const status = (table, id) => db.prepare(`SELECT status FROM ${table} WHERE id = ?`).get(id).status;

const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: { teamDomain: "demo.invalid", audience: "demo", allowedEmails: ["demo@example.com"] } }, async (x) => (x ? { sub: "demo", email: x } : null));
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch();

async function screen(name, width, height, isMobile, colorScheme = "light") {
  const context = await browser.newContext({ viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", colorScheme, extraHTTPHeaders: { "cf-access-jwt-assertion": "demo@example.com" } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  const shot = async (what, target = page.locator(".inbox")) => {
    const [content, view] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(content <= view + 1, `${name} ${what} is wider than the screen`);
    assert.equal(await page.evaluate(() => document.querySelector(".inbox")?.innerText.match(/\bdata\.[a-z][\w.]+|\{\w+\}|NaN|undefined/) ?? null), null, `${name} ${what} shows a text key or a broken number`);
    if (out) await (target ?? page).screenshot({ path: `${out}/${name}-${what}.png` });
  };
  return { page, shot, row: (text) => page.locator(".inbox-row", { hasText: text }) };
}

try {
  const phone = await screen("telefoon", 390, 844, true), { page, row, shot } = phone;
  await page.goto(base + "/#/vandaag");
  await page.locator(".gp-plot svg").first().waitFor();
  assert.equal(await page.locator(".inbox-row").count(), 0);

  // A proposal that arrives while the screen is open shows up by itself.
  const shower = journal("note", 50, "Douchen", { intervalEndUtc: now - 41 * MIN });
  await row("Douchen").waitFor();
  const weight = journal("weight", 700, "Gewogen", { weightKg: 78.4 }), feeling = journal("wellbeing", 90, "Lekker geslapen", { score: 4 });
  const items = [{ ingredientId: bread, grams: 80, estimated: true }, { ingredientId: cheese, grams: 30, estimated: true }];
  const meal = food("meal", { name: "Broodje kaas", items }, null, 30);
  const change = food("recipe", { items: [{ ingredientId: bread, grams: 105 }, { ingredientId: cheese, grams: 30 }] }, recipe);
  await page.locator(".inbox h2", { hasText: "(5)" }).waitFor();
  assert.equal(await page.locator(".inbox > section > .inbox-list > .inbox-row").count(), 3, "at most three rows before the fold");
  await shot("1-vandaag", null);
  await page.getByRole("button", { name: "5 te bevestigen" }).click();
  await page.waitForTimeout(300);
  const seen = await page.locator(".inbox h2").boundingBox();
  assert.ok(seen.y > 60 && seen.y < 300, "the line above the curve leads to the card");
  await shot("2-kaart");

  // One tap saves one proposal; a quick second tap does not decide the row that moved up.
  const yes = page.locator(".inbox-row").first().getByRole("button", { name: "Klopt" }), box = await yes.boundingBox();
  await page.touchscreen.tap(box.x + 10, box.y + 10);
  await page.locator(".inbox h2", { hasText: "(4)" }).waitFor();
  await page.touchscreen.tap(box.x + 10, box.y + 10);
  await page.waitForTimeout(800);
  assert.equal(journalRows().length, 1);

  // Discarding asks once more and can be taken back.
  await row("Gewogen").getByRole("button", { name: "Weggooien" }).click();
  await page.waitForTimeout(700);
  await shot("3-weggooien");
  await row("Gewogen").getByRole("button", { name: "Toch houden" }).click();
  assert.equal(status("journal_proposal", weight), "pending");
  await row("Gewogen").getByRole("button", { name: "Weggooien" }).click();
  await page.waitForTimeout(700);
  await row("Gewogen").getByRole("button", { name: "Weggooien" }).click();
  await row("Gewogen").waitFor({ state: "detached" });
  assert.equal(status("journal_proposal", weight), "rejected");

  // A change to something that exists is shown in full first, and a live update leaves it open.
  await page.waitForTimeout(700);
  const recipeRow = row("Demotosti");
  assert.equal(await recipeRow.getByRole("button", { name: "Klopt" }).count(), 0);
  await recipeRow.getByRole("button", { name: "Bekijken" }).click();
  await recipeRow.getByText("70 g → 105 g").waitFor();
  const late = journal("note", 5, "Later binnen", {});
  await row("Later binnen").waitFor({ state: "attached" });
  assert.ok(await recipeRow.getByText("70 g → 105 g").isVisible());
  await page.waitForTimeout(700);
  await shot("4-aanpassing");
  await recipeRow.getByRole("button", { name: "Klopt" }).click();
  await recipeRow.waitFor({ state: "detached" });
  assert.equal(status("food_proposal", change), "accepted");

  // Decided on another device: say so and read the list again.
  await page.waitForTimeout(700);
  await page.route("**/api/v1/food-proposals/*", (r) => r.fulfill({ status: 409, contentType: "application/json", body: '{"error":"proposal is not pending"}' }), { times: 1 });
  await row("Broodje kaas").getByRole("button", { name: "Klopt" }).click();
  await row("Broodje kaas").getByText("al verwerkt").waitFor();
  errors.splice(0, errors.length, ...errors.filter((e) => !/409/.test(e)));
  await row("Broodje kaas").getByRole("button", { name: "Lijst opnieuw laden" }).click();
  await row("Broodje kaas").getByText("al verwerkt").waitFor({ state: "detached" });

  const desk = await screen("computer", 1280, 900, false, "dark");
  await desk.page.goto(base + "/#/vandaag");
  await desk.row("Broodje kaas").waitFor();
  await desk.shot("1-vandaag", null);
  await desk.page.goto(base + "/#/gegevens");
  await desk.row("Broodje kaas").waitFor();
  await desk.shot("2-gegevens", null);
  await desk.row("Broodje kaas").getByRole("button", { name: "Klopt" }).click();
  await desk.row("Broodje kaas").waitFor({ state: "detached" });
  assert.equal(status("food_proposal", meal), "accepted");
  // The phone follows without a reload.
  await row("Broodje kaas").waitFor({ state: "detached" });

  updateSettings(db, { language: "en" });
  const english = await screen("english", 390, 844, true, "dark");
  await english.page.goto(base + "/#/vandaag");
  await english.page.locator(".inbox").getByRole("button", { name: "Correct" }).first().waitFor();
  await english.shot("1-card");
  assert.deepEqual([shower, feeling, late].map((id) => status("journal_proposal", id)).sort(), ["accepted", "pending", "pending"]);
  assert.deepEqual(errors, []);
  console.log("Bevestigen op Vandaag: gelukt");
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
