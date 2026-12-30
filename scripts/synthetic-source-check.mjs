// End-to-end check of Broncontrole and the research overview in a browser. Synthetic data, in memory, no network services.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { addDays, localStartUtc, toLocal } from "../src/analytics/time.ts";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import { updateSettings } from "../src/settings.ts";

const pw = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const { chromium } = pw.default ?? pw, out = process.env.GP_SCREENSHOTS, timeZone = "Europe/Amsterdam", MIN = 60_000;
const db = openDb(":memory:"), today = toLocal(Date.now(), timeZone).date, at = (k, minute) => localStartUtc(addDays(today, k), timeZone, minute);
db.prepare("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,imported_at,importer_version,status) VALUES (1,'libreview_csv','demo','x','',?,'1','ok')").run(at(-20, 0));
let seq = 0;
const src = () => db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')").run(String(++seq)).lastInsertRowid;
const reading = db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'historic',?,'',?,'explicit','exact',?,?,'mmol/L','demo')");
for (let x = at(-20, 0); x < Date.now(); x += 15 * MIN) {
  if ((x >= at(-3, 600) && x < at(-3, 780)) || (x >= at(-9, 60) && x < at(-9, 105))) continue;
  const v = Math.round((6.5 + 2 * Math.sin(x / 9e6)) * 10) / 10;
  reading.run(src(), x, timeZone, v, String(v));
}
const workout = (start, min, sport, hr) => {
  const id = db.prepare("INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,elapsed_s,hr_samples) VALUES (?,?,?,'',60,?,?,?)").run(src(), sport, start, min * 60, min * 60, hr ? min + 1 : 0).lastInsertRowid;
  if (hr) for (let i = 0; i <= min; i++) db.prepare("INSERT INTO hr_sample(activity_id,seq,t_utc,bpm,source_value,source_unit) VALUES (?,?,?,?,?,'bpm')").run(id, i, start + i * MIN, 140, 140);
};
workout(at(-2, 600), 45, "running", true); workout(at(-2, 610), 40, "crossfit", true); workout(at(-6, 1080), 50, "cycling", false);
for (let k = -14; k < 1; k++) if (k !== -5) db.prepare("INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,updated_at) VALUES (?,?,?,60,?,?,?)").run(src(), at(k, -30), at(k, 420), addDays(today, k), 7 * 3600, at(k, 420));
const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: { teamDomain: "demo.invalid", audience: "demo", allowedEmails: ["demo@example.com"] } }, async (x) => (x ? { sub: "demo", email: x } : null));
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch(), errors = [];

async function screen(name, width, height, isMobile, colorScheme = "light") {
  const context = await browser.newContext({ viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", colorScheme, extraHTTPHeaders: { "cf-access-jwt-assertion": "demo@example.com" } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const shot = async (what, fullPage = false) => {
    const [content, view] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(content <= view + 1, `${name} ${what} is wider than the screen`);
    assert.equal(await page.evaluate(() => document.querySelector("#view").innerText.match(/\b(sources|research|nav)\.[a-z][\w.]+|\{\w+\}/)), null, `${name} ${what} shows a text key`);
    if (out) await page.screenshot({ path: `${out}/${name}-${what}.png`, fullPage });
  };
  return { page, shot, button: (label) => page.getByRole("button", { name: label }),
    choose: async (label, option) => { const box = page.getByLabel(label, { exact: true }).locator("visible=true").first(); await box.click(); await page.getByRole("option", { name: option, exact: true }).locator("visible=true").click(); } };
}

try {
  const { page, shot, button, choose } = await screen("computer", 1280, 900, false);
  await page.goto(base + "/#/broncontrole");
  await page.getByText("Er is nog niet gecontroleerd.").first().waitFor();
  await button("Nu controleren").click();
  await page.getByText(/Controle klaar/).waitFor();
  await page.locator(".source-row").first().waitFor();
  assert.equal(await page.locator(".source-row").count(), 5);
  await shot("1-broncontrole");
  await shot("1-broncontrole-heel", true);
  await page.getByText("Dekking per dag").click();
  await page.locator("td").first().waitFor();
  await shot("2-dekking-per-dag", true);

  // Set aside with a reason, find it back and open it again.
  const row = page.locator(".source-row", { hasText: "Trainingen overlappen" });
  await row.getByText("Wegleggen", { exact: true }).click();
  await row.getByLabel(/Reden/).fill("Dubbel bewaard door de app");
  await row.getByRole("button", { name: "Leg weg" }).click();
  await choose("Status", "Weggelegd");
  await row.waitFor();
  await row.getByText("Verloop", { exact: true }).click();
  await row.getByText(/door jou weggelegd · Dubbel/).waitFor();
  await row.getByRole("button", { name: "Weer openzetten" }).click();
  await choose("Status", "Open");
  await row.waitFor();

  // From a finding to a question with that finding as its source, then two analyses, a repeated result and a comparison.
  await row.getByRole("link", { name: "Neem mee in onderzoek" }).click();
  await page.getByLabel("Korte titel").fill("Dubbele trainingen");
  await page.getByLabel("Wat wil je onderzoeken?").fill("Hoeveel trainingen staan dubbel in mijn gegevens?");
  await page.getByLabel("Waarom wil je dit weten?").fill("Mijn belasting goed kunnen lezen");
  await button("Eerst controleren").click();
  await button("Akkoord en bewaren").click();
  await page.getByText("Opgeslagen in je dossier.").waitFor();
  assert.match(String(db.prepare("SELECT data FROM research_current WHERE kind='project'").get().data), /issue:\d+/);
  const open = async () => { await page.getByRole("button", { name: "Bekijken" }).first().click(); await page.getByRole("heading", { name: "Analyses" }).waitFor(); };
  const panel = page.locator(".rs-panel");
  const runs = [];
  await open();
  for (const [from, to] of [[-14, -8], [-7, -1]]) {
    await panel.getByLabel("Van", { exact: true }).fill(addDays(today, from));
    await panel.getByLabel("Tot en met", { exact: true }).fill(addDays(today, to));
    await button("Analyse uitvoeren").click();
    await panel.getByRole("button", { name: "Bevinding toevoegen" }).first().waitFor();
    runs.push(db.prepare("SELECT id FROM research_run ORDER BY seq DESC LIMIT 1").get().id);
    if (runs.length === 1) { await button("Terug").first().click(); await page.getByRole("heading", { name: "Analyses" }).waitFor(); }
  }
  await button("Vergelijk met andere berekening").first().click();
  await page.locator("td").first().waitFor();
  await page.locator("table.data").last().scrollIntoViewIfNeeded();
  await shot("3-vergelijken");
  const add = async (claim, direction) => {
    await panel.getByRole("button", { name: "Bevinding toevoegen" }).first().click();
    await panel.getByLabel("Wat zie je in de gegevens?").fill(claim);
    await panel.getByLabel("Maatstaf").fill("Trainingen per week");
    await choose("Richting", direction);
    await panel.getByLabel("Toelichting op zekerheid").fill("Twee weken gegevens");
    await panel.getByLabel("Wat weten we nog niet?").fill("Eén week met drie trainingen");
    await button("Eerst controleren").click();
    await button("Akkoord en bewaren").click();
    await page.getByText("Opgeslagen in je dossier.").waitFor();
  };
  await add("In de laatste week staan er meer trainingen", "Hoger");
  await open();
  await add("Zonder de dubbele training zijn het er minder", "Lager");
  await page.getByRole("heading", { name: /Spreken elkaar tegen/ }).waitFor();
  await shot("4-onderzoek");
  await choose("Soort", "Tijdlijn, alles");
  await button("Toon resultaten").click();
  await page.locator(".rs-entry").nth(4).waitFor();

  const phone = await screen("telefoon", 390, 844, true, "dark");
  await phone.page.goto(base + "/#/broncontrole");
  await phone.page.locator(".source-row").first().waitFor();
  await phone.shot("1-broncontrole");
  await phone.page.getByText("Dekking per dag").click();
  await phone.page.locator("td").first().waitFor();
  await phone.page.locator("table.data").scrollIntoViewIfNeeded();
  await phone.shot("2-dekking-per-dag");
  await phone.page.goto(base + "/#/onderzoek");
  await phone.page.getByRole("heading", { name: "Waar je nu staat" }).waitFor();
  await phone.shot("3-onderzoek");
  updateSettings(db, { language: "en" });
  const english = await screen("english", 390, 844, true);
  for (const [route, text] of [["broncontrole", "Findings"], ["onderzoek", "Where you are now"]]) {
    await english.page.goto(base + "/#/" + route);
    await english.page.getByRole("heading", { name: text, exact: true }).waitFor();
    if (route === "broncontrole") await english.page.locator(".source-row").first().waitFor();
    await english.shot(route, true);
  }
  assert.deepEqual(errors, []);
  console.log("Broncontrole en onderzoek: alle stappen gelukt");
} finally {
  await browser.close();
  server.close();
}
