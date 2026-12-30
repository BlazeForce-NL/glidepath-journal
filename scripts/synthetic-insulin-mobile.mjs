// Standalone browser acceptance. Only an in-memory store on random loopback / no external services.
import { createServer } from "node:http";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import { saveInsulinType } from "../src/reference.ts";
import { library, selectTypes } from "../src/insulin.ts";
import { linkIndex } from "../src/meal-insulin.ts";
import { saveEntry } from "../src/logbook.ts";
import { toLocal } from "../src/analytics/time.ts";

const pw = await import(
  process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright"
);
const browser = process.env.GP_WEBKIT ? await pw.webkit.launch() : await pw.chromium.launch({ channel: "chrome" });
const db = openDb(":memory:"),
  timeZone = "Europe/Amsterdam";
const app = createApp(db, {
  dataDir: "",
  dbPath: ":memory:",
  rawDir: "",
  host: "127.0.0.1",
  port: 0,
  timeZone,
  targetLow: 3.9,
  targetHigh: 10,
  authUser: null,
  authPassword: null,
  llu: null,
  access: null,
  mcp: null,
});
const bolus = saveInsulinType(db, null, { name: "Test Product Q", useKind: "bolus" });
const basal = saveInsulinType(db, null, { name: "Test Product R", useKind: "basal" });
const server = createServer((req, res) => void app(req, res));
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port;
const page = await browser.newPage({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  timeZoneId: timeZone,
});
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));
page.setDefaultTimeout(5000);
const route = async (name) => {
  await page.goto(base + "/#/" + name);
  await page.reload();
};
const width = async () =>
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth + 1 &&
        [...document.querySelectorAll("dialog[open] .gp-panel-content")].every(
          (d) => d.scrollWidth <= d.clientWidth + 1,
        ),
    ),
  );
const sw = (n) => page.locator('.gp-insulin-row[data-id="' + n + '"] input[role=switch]');
const quick = async (kind) => {
  await page.locator("button:has(.add-dot):visible").first().click();
  const menu = page.locator(".gp-log-menu[open]");
  const item = menu.locator('[data-task="' + kind + '"]');
  if (!(await item.isVisible())) await menu.locator("summary").click();
  await item.click();
  await page.locator(".gp-log-form[open] .gp-link-btn").waitFor();
};
const names = (el) => el.locator('option:not([value=""])').allTextContents();
const type = async (id, value) => {
  const wait = page.waitForResponse((r) => r.url().endsWith("/insulin-list"));
  await sw(id).press("Space");
  assert.equal((await wait).ok(), true);
  await page.waitForFunction(
    ([id, v]) => document.querySelector('[data-id="' + id + '"] input')?.checked === v,
    [id, value],
  );
};
const panel = page.locator("dialog.gp-insulin[open]");
const save = async (path) => {
  const done = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === "POST");
  await panel.locator('[type="submit"]').click();
  const res = await done;
  assert.equal(res.status(), 201, (await res.text()).slice(0, 100));
  await panel.waitFor({ state: "detached" });
};
try {
  await route("insuline");
  await sw(bolus).waitFor();
  assert.equal(await sw(bolus).isChecked(), false);
  await width();
  await page.route("**/api/v1/insulin-list", (r) => r.fulfill({ status: 409, json: { error: "insulin_changed" } }), {
    times: 1,
  });
  await sw(bolus).click();
  await page.getByText(/lijst of afspraak is gewijzigd/).waitFor();
  assert.equal(await sw(bolus).isChecked(), false);
  await type(bolus, true);
  await type(basal, true);
  await page.reload();
  await sw(basal).waitFor();
  assert.ok((await sw(basal).isChecked()) && (await sw(bolus).isChecked()));
  await page.getByRole("button", { name: "Aan", exact: true }).click();
  assert.equal(await page.locator(".gp-insulin-row").count(), 2);
  await width();
  console.log("PASS mobile library / failed save / keyboard / reload / filter");
  await route("instellingen?section=insulin");
  await page.locator("#set-basalType").waitFor({ state: "attached" });
  assert.deepEqual(await names(page.locator("#set-basalType")), ["Test Product R"]);
  await page.getByRole("button", { name: "Nieuwe afspraak" }).click();
  await panel.getByLabel("Naam van de afspraak").fill("Test dinner");
  await panel.getByLabel("Situatie").fill("Group A");
  const selections = panel.locator("select");
  await selections.first().selectOption(String(bolus), { force: true });
  await selections.last().selectOption("main", { force: true });
  await panel.getByLabel(/Vast aantal/).fill("1,25");
  await panel.getByLabel(/Maximum bij/).fill("3");
  await panel.getByLabel(/Geldig vanaf/).fill("2025-01-01");
  await width();
  await save("/meal-agreements");
  await page
    .getByText(/Vóór het hoofdgerecht/)
    .first()
    .waitFor();
  console.log("PASS basal only / optional reference / null minutes");
  await route("logboek?new=1&date=2025-01-09");
  const form = page.locator(".log-editor");
  await form.locator(".gp-link-btn").click();
  await panel.getByRole("button", { name: "Test dinner" }).click();
  const amount = panel.getByLabel(/Werkelijk gespoten/);
  assert.equal(await amount.inputValue(), "");
  assert.equal(await panel.locator("input[type=checkbox]").isChecked(), false);
  assert.equal(await panel.locator("input[type=time]").first().inputValue(), "");
  await panel.locator("input[type=time]").nth(0).fill("18:50");
  await panel.locator("input[type=time]").nth(1).fill("18:30");
  await panel.locator("input[type=time]").nth(2).fill("19:00");
  await panel.getByLabel("Naam van de maaltijd").fill("Test meal");
  await amount.fill("3,25");
  await panel.locator("input[type=checkbox]").check();
  await width();
  await save("/meal-insulin");
  await page
    .locator(".gp-link-actions")
    .getByText(/\+10 min/)
    .first()
    .waitFor();
  assert.equal(linkIndex(db, 0, Date.now()).dose(2).leadMinutes, 10);
  await width();
  console.log("PASS extended log / blank dose / main course +10 / different actual amount");
  await quick("meal");
  await page.locator(".gp-log-form[open] .gp-link-btn").click();
  await panel.locator("input[type=date]:visible").nth(0).fill("2025-01-09");
  await panel.locator("input[type=date]:visible").nth(1).fill("2025-01-09");
  await panel.locator("input[type=time]").nth(0).fill("11:45");
  await panel.locator("input[type=time]").nth(1).fill("12:00");
  await panel.getByLabel("Naam van de maaltijd").fill("Test meal B");
  await panel.getByRole("combobox", { name: "Insulinesoort" }).click();
  await panel.getByRole("option", { name: "Test Product Q" }).click();
  await amount.fill("1,75");
  await panel.locator("input[type=checkbox]").check();
  await save("/meal-insulin");
  await page
    .locator(".gp-link-actions")
    .getByText(/\+15 min/)
    .first()
    .waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM log_entry WHERE insulin_units>0").get().n, 2);
  await page
    .locator(".gp-link-actions")
    .filter({ hasText: "+10 min" })
    .getByRole("button", { name: "Situatie en hoofdgerecht aanpassen" })
    .first()
    .click();
  await panel.getByRole("button", { name: "Tijd hoofdgerecht wissen" }).click();
  await save("/meal-insulin");
  await page
    .locator(".gp-link-actions")
    .getByText(/Tijdverschil onbekend/)
    .first()
    .waitFor();
  await quick("insulin");
  await page.locator(".gp-log-form[open] .gp-link-btn").click();
  await panel.locator("input[type=date]:visible").first().fill("2025-01-09");
  await panel.locator("input[type=time]:visible").first().fill("08:00");
  await panel.getByRole("combobox", { name: "Insulinesoort" }).click();
  await panel.getByRole("option", { name: "Test Product Q" }).click();
  await amount.fill("1,25");
  await panel.locator("input[type=checkbox]").check();
  await save("/meal-insulin");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM log_entry WHERE meal_name IS NOT NULL").get().n, 2);
  await page.locator(".gp-link-actions").getByRole("button", { name: "Later maaltijd koppelen" }).click();
  const later = panel.locator("input[type=time]:visible").first();
  assert.equal(await later.inputValue(), "");
  await later.fill("08:12");
  await panel.getByLabel("Naam van de maaltijd").fill("Test meal C");
  await save("/meal-insulin");
  await page
    .locator(".gp-link-actions")
    .getByText(/\+12 min/)
    .first()
    .waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM log_entry WHERE insulin_units>0").get().n, 3);
  console.log("PASS quick insulin first / add meal later / no copied time / cleared main timestamp");
  await route("rapport?date=2025-01-09");
  await page.locator(".gp-meal-report>summary").click();
  await page.locator(".gp-meal-report details summary").first().click();
  await width();
  console.log("PASS quick meal / +15 / comparison report");
  await quick("insulin");
  const q = page.locator(".gp-log-form[open]");
  const product = q.locator("select").first();
  assert.equal(await product.inputValue(), "");
  assert.deepEqual((await names(product)).sort(), ["Test Product Q", "Test Product R"]);
  await product.selectOption(String(basal), { force: true });
  const qty = q.locator("input[inputmode=decimal]").first();
  await qty.fill("1,25");
  selectTypes(db, { ids: [bolus], revision: library(db).insulinList.revision });
  await q.locator('[type="submit"]').click();
  await q.getByText(/niet meer beschikbaar/).waitFor();
  assert.equal(await qty.inputValue(), "1,25");
  assert.equal(await product.inputValue(), String(basal));
  await width();
  const api = async (path, payload) =>
    page.request.post(base + "/api/v1/" + path, {
      data: payload,
      headers: { Origin: base, "X-Glidepath-Action": "1" },
    });
  const paused = await api("meal-agreements", { id: 1, version: 1, status: "paused" });
  assert.ok(paused.ok());
  selectTypes(db, { ids: [], revision: library(db).insulinList.revision });
  await route("logboek?date=2025-01-09&edit=2");
  await form.getByText(/Alleen te vervangen/).waitFor();
  assert.ok(await form.locator("input[readonly]").count());
  await form.locator("textarea").last().fill("Edited historical note");
  await form.locator('[type="submit"]').click();
  await form.waitFor({ state: "detached" });
  assert.equal(db.prepare("SELECT note FROM log_entry WHERE id=2").get().note, "Edited historical note");
  await quick("insulin");
  await q.getByText(/Geen insuline geselecteerd/).waitFor();
  await width();
  await route("logboek?date=2025-01-09");
  await quick("meal");
  assert.ok(await q.locator('[type="submit"]').isEnabled());
  await q.locator(".gp-link-btn").click();
  await panel.locator("input[type=date]:visible").first().fill("2025-01-09");
  await panel.locator("input[type=time]:visible").first().fill("09:00");
  await panel.getByLabel("Naam van de maaltijd").fill("Test meal D");
  await save("/meal-insulin");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM log_entry WHERE meal_name IS NOT NULL").get().n, 4);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM log_entry WHERE insulin_units>0").get().n, 3);
  console.log("PASS all off / historical note / meal remains available");
  await route("insuline");
  await page.getByRole("button", { name: "+ Insuline", exact: true }).click();
  const custom = panel.getByRole("switch");
  assert.equal(await custom.isChecked(), false);
  await panel.getByLabel("Merk", { exact: true }).fill("Test Product S");
  await panel.locator("select").first().selectOption("other", { force: true });
  await custom.press("Space");
  await save("/insulins");
  const created = library(db).insulins.find((i) => i.name === "Test Product S");
  assert.equal(created?.enabledForEntry, true);
  await page.getByRole("searchbox", { name: "Zoek op naam, stof of gebruik" }).fill("product s");
  await sw(created.id).waitFor();
  assert.equal(await page.locator(".gp-insulin-row").count(), 1);
  await width();
  console.log("PASS custom product off by default / explicit opt-in / search");
  // Two ways to log an injection, then attach either a new or an existing meal
  // without leaving Today. Only synthetic records in the disposable database.
  const rapid = library(db).insulins.find(i => i.name === "NovoRapid").id;
  selectTypes(db, {ids:[rapid],revision:library(db).insulinList.revision});
  const previous = db.prepare("SELECT COUNT(*) n FROM log_entry WHERE insulin_units>0").get().n;
  const count = () => db.prepare("SELECT COUNT(*) n FROM log_entry WHERE insulin_units>0").get().n - previous;
  const prompt = page.locator(".fp-link-meal").first();
  const linkMeal = async () => {
    await prompt.getByRole("button", {name:"Maaltijd koppelen"}).click();
    await panel.getByText(/Bestaande injectie · NovoRapid/).waitFor();
    assert.equal(await panel.getByLabel("Werkelijk gespoten (EH)").isVisible(),false);
    assert.equal(await panel.getByText("Nieuwe injectie",{exact:true}).count(),0);
    await width();
  };
  await route("vandaag");
  await quick("insulin");
  const formQuick = page.locator(".gp-log-form[open]");
  await formQuick.locator("select").first().selectOption(String(rapid), {force:true});
  await formQuick.locator("input[placeholder='0']").fill("1,25");
  await formQuick.locator("[type=submit]").click();
  await prompt.getByText(/NovoRapid gelogd om .*1,25 EH/).waitFor();
  await width();
  assert.equal(count(),1);
  if (process.env.GP_PROMPT_SHOT) await prompt.screenshot({path:process.env.GP_PROMPT_SHOT});
  await linkMeal();
  const mealTime = panel.locator("input[type=time]:visible").first();
  assert.equal(await mealTime.inputValue(),"");
  const clock = () => new Intl.DateTimeFormat("nl-NL",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date());
  await mealTime.fill(clock());
  await panel.getByLabel("Naam van de maaltijd").fill("Test meal E");
  await save("/meal-insulin");
  await page.getByText("Maaltijd gekoppeld",{exact:true}).first().waitFor();
  await prompt.waitFor({state:"detached"});
  const linked = db.prepare("SELECT m.meal_name food FROM meal_injection i JOIN log_entry m ON m.id=i.meal_id JOIN log_entry d ON d.id=i.injection_id WHERE d.insulin_type_id=? ORDER BY d.id").all(rapid);
  assert.deepEqual(linked.map(i=>i.food),["Test meal E"]);
  assert.equal(count(),1);

  const today = toLocal(Date.now(),timeZone).date;
  const mealRef = saveEntry(db,null,{date:today,time:clock(),carbsExtra:23},timeZone);
  await quick("insulin");
  await formQuick.locator(".gp-link-btn").click();
  await panel.getByRole("combobox",{name:"Insulinesoort"}).click();
  await panel.getByRole("option",{name:"NovoRapid",exact:true}).click();
  await amount.fill("1,75");
  await panel.locator("input[type=checkbox]").check();
  await save("/meal-insulin");
  await prompt.getByText(/NovoRapid gelogd om .*1,75 EH/).waitFor();
  await linkMeal();
  await panel.locator("select").first().selectOption("existing",{force:true});
  await panel.locator("select").filter({has:page.locator('option[value="log:'+mealRef+'"]')}).selectOption("log:"+mealRef,{force:true});
  await save("/meal-insulin");
  await prompt.waitFor({state:"detached"});
  assert.equal(count(),2);
  assert.equal(db.prepare("SELECT count(*) n FROM meal_injection WHERE meal_id=?").get(mealRef).n,1);
  assert.equal(new URL(page.url()).hash,"#/vandaag");
  console.log("PASS Today / both injection paths / new and existing meals / no repeated injection");
  for (const insulinUnits of [2,3])
    saveEntry(db,null,{date:today,time:clock(),insulinTypeId:rapid,insulinUnits},timeZone);
  await page.reload();
  await page.getByText("Meer losse injecties (1)").waitFor();
  await prompt.getByRole("button",{name:"Verbergen"}).click();
  await prompt.getByRole("button",{name:"Maaltijd koppelen"}).waitFor();
  await page.reload();
  await prompt.waitFor();
  assert.equal(await page.locator(".fp-link-meal").count(),1);
  assert.equal(count(),4);
  await width();
  console.log("PASS Today / multiple pending injections / dismiss one only / survives reload");
  await linkMeal();
  await mealTime.fill(clock());
  await panel.getByLabel("Naam van de maaltijd").fill("Stale meal");
  const pendingId = db.prepare("SELECT id FROM log_entry WHERE insulin_type_id=? AND insulin_units=2").get(rapid).id;
  saveEntry(db,pendingId,{date:today,time:clock(),insulinTypeId:rapid,insulinUnits:2.5},timeZone);
  const refused = page.waitForResponse(r => r.url().endsWith("/meal-insulin") && r.request().method()==="POST");
  await panel.locator('[type="submit"]').click();
  assert.equal((await refused).status(),409);
  await panel.getByText(/Deze registratie is gewijzigd/).waitFor();
  assert.equal(await panel.locator('[type="submit"]').isDisabled(),true);
  assert.equal(db.prepare("SELECT count(*) n FROM log_entry WHERE meal_name='Stale meal'").get().n,0);
  await panel.getByRole("button",{name:"Sluiten"}).click();
  await prompt.getByText(/2,5 EH/).waitFor();
  console.log("PASS Today / conflicting edit on another device leaves no partial meal");
  await page.setViewportSize({ width: 1366, height: 840 });
  await width();
  await route("insuline");
  await sw(bolus).waitFor();
  await width();
  assert.deepEqual(errors, []);
  console.log("PASS stale draft / empty initial product / desktop layout / no page errors");
} catch (e) {
  console.error(
    errors,
    await page
      .locator("dialog[open],main")
      .last()
      .innerText()
      .then((x) => x.slice(-450))
      .catch(() => ""),
  );
  throw e;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  db.close();
}
