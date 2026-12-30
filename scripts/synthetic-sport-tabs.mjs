// End-to-end check of the four tabs of Sport & herstel in a browser. Synthetic data, in memory, no network services.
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
const db = openDb(":memory:"), now = Date.now(), today = toLocal(now, timeZone).date;
const at = (k, minute = 0) => localStartUtc(addDays(today, k), timeZone, minute), date = (k) => addDays(today, k);
// The same "random" numbers on every run.
let state = 7;
const rnd = (a, b) => { state = (state * 16807) % 2147483647; return a + (b - a) * (state / 2147483647); };
db.prepare("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,imported_at,importer_version,status) VALUES (1,'suunto_api','demo','x','',?,'1','ok')").run(now);
let seq = 0;
const src = () => db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')").run(String(++seq)).lastInsertRowid;
const put = (table, row) => db.prepare(`INSERT INTO ${table}(${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
db.exec("BEGIN");
for (let k = -170; k <= 0; k++) {
  const lost = k === -40 || k === -41, trained = [1, 3, 6].includes(((k % 7) + 7) % 7) && k > -168, busy = k > -9 && k < -4;
  if (lost) continue;
  const share = k === 0 ? (now - at(0)) / 864e5 : 1, steps = Math.round(rnd(4500, 12500) * share);
  put("daily_wellness_all", { date: date(k), provider: "suunto", steps, energy_kcal: Math.round(steps * .055 + (trained ? 420 : 0) * share), hr_avg: rnd(62, 72), hr_min: rnd(46, 52), hr_max: trained ? rnd(150, 172) : rnd(105, 128),
    balance_min: rnd(15, 40), balance_avg: rnd(45, 65), balance_max: rnd(70, 95), stress_relaxing: 14, stress_active: 6, stress_passive: 26, stress_stressful: 1, import_job_id: 1, updated_at: 1 });
  const hours = busy ? rnd(5.2, 6.2) : rnd(6.4, 8.1);
  put("sleep_session_all", { source_record_id: src(), start_utc: at(k, -20), end_utc: at(k, -20) + hours * 60 * MIN, utc_offset_minutes: 60, wake_date: date(k), duration_s: Math.round(hours * 3600), deep_s: 4800, hr_avg: rnd(54, 62), hr_min: 47, hrv_avg_ms: busy ? rnd(44, 54) : rnd(50, 72), quality_score: rnd(55, 85), updated_at: 1 });
  if (trained && k < 0) {
    const min = Math.round(rnd(35, 75) + (170 + k) / 8), hard = min * .2;
    put("activity_all", { source_record_id: src(), sport: k % 2 ? "Running" : "CrossFit", start_utc: at(k, 1080), start_local: "", utc_offset_minutes: 60, duration_s: min * 60, elapsed_s: min * 60, distance_m: k % 2 ? min * 165 : null, energy_kcal: min * 9, avg_hr: 142, max_hr: 168, hr_samples: 0,
      feeling: k % 3 ? Math.round(rnd(2, 5)) : null, vo2max: k % 2 ? 38 + (170 + k) / 60 + rnd(-.6, .6) : null, details_json: JSON.stringify({ intensity: { heart_rate_zones: [[1, min * .15], [2, min * .35], [3, min * .3], [4, hard]].map(([zone, m]) => ({ zone, time_s: m * 60 })) } }) });
  }
  if (k > -60 && k % 4 === 0) db.prepare("INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at) VALUES ('wellbeing',?,?,'',?,'app',1)").run(at(k, 500), timeZone, JSON.stringify({ score: Math.round(rnd(2, 5)) }));
  if (k > -60 && k % 9) for (const [minute, grams] of k === 0 ? [[5, 90]] : [[480, 90], [750, 130], [1110, 190]]) {
    const label = { source: "label", carbs: { value: 40, basis: "100 g" }, kcal: { value: rnd(420, 640), basis: "100 g" } };
    const items = [{ ingredientId: 1, ingredient: "Demo", amount: grams, unit: "g", carbs: grams * .4, label }, ...(k % 5 || minute !== 750 ? [] : [{ ingredientId: 2, ingredient: "Zonder waarde", amount: 50, unit: "g", carbs: 5 }])];
    put("log_entry", { occurred_utc: at(k, minute), time_zone: timeZone, meal_name: "Demomaaltijd", carbs_meal_g: grams * .4, portion: 1, meal_items_json: JSON.stringify(items), created_at: 1, updated_at: 1 });
  }
}
for (let t = at(-1); t < now; t += 60 * MIN) {
  const hour = toLocal(t, timeZone).minute / 60, awake = hour >= 7;
  put("wellness_hour_all", { provider: "suunto", start_utc: t, local_date: toLocal(t, timeZone).date, local_hour: hour, hr_avg: awake ? rnd(66, 84) : rnd(50, 56), hr_min: awake ? 56 : 47, hr_max: awake ? rnd(95, 130) : 64, steps: awake ? Math.round(rnd(100, 1400)) : 0, import_job_id: 1, updated_at: 1 });
}
db.prepare("INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at) VALUES ('weight',?,?,'',?,'app',1)").run(at(-12, 480), timeZone, JSON.stringify({ weightKg: 78, bmrKcal: 1690 }));
const reading = db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,'historic',?,'',?,'explicit','exact',?,?,'mmol/L','demo')");
for (let x = at(-30); x < now; x += 15 * MIN) { const v = Math.round((7 + 2 * Math.sin(x / 9e6)) * 10) / 10; reading.run(src(), x, timeZone, v, String(v)); }
db.exec("COMMIT");

const app = createApp(db, { dataDir: "", dbPath: ":memory:", rawDir: "", host: "127.0.0.1", port: 0, timeZone, targetLow: 3.9, targetHigh: 10, authUser: null, authPassword: null, llu: null, mcp: null, access: { teamDomain: "demo.invalid", audience: "demo", allowedEmails: ["demo@example.com"] } }, async (x) => (x ? { sub: "demo", email: x } : null));
const server = createServer((q, r) => void app(q, r)).listen(0, "127.0.0.1");
await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch(), errors = [];

async function screen(name, width, height, isMobile, colorScheme = "light") {
  const context = await browser.newContext({ viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor: 2, timezoneId: timeZone, locale: "nl-NL", colorScheme, extraHTTPHeaders: { "cf-access-jwt-assertion": "demo@example.com" } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  const open = async (tab, days, what, extra = "") => {
    const t0 = Date.now();
    await page.goto(`${base}/#/sport?from=${date(1 - days)}&to=${date(1)}${tab === "training" ? "" : "&tab=" + tab}${extra}`);
    await page.locator(`.fx-tabs a[aria-current=page][href*="${tab === "training" ? "to=" : "tab=" + tab}"]`).waitFor();
    await page.locator(tab === "training" ? "#view .m-trainingen" : "#view .fx-chart").first().waitFor({ state: "attached" });
    await page.waitForLoadState("networkidle");
    const [content, view] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(content <= view + 1, `${name} ${what} is wider than the screen`);
    assert.equal(await page.evaluate(() => document.querySelector("#view").innerText.match(/\b(fitness|sport|nav)\.[a-z][\w.]+|\{\w+\}|NaN|undefined/)), null, `${name} ${what} shows a text key or a broken number`);
    if (out) await page.screenshot({ path: `${out}/${name}-${what}.png`, fullPage: true });
    return Date.now() - t0;
  };
  return { page, open };
}

try {
  const all = [["training", 28], ["progress", 90], ["recovery", 28], ["daily", 28]];
  await Promise.all([
    (async () => {
      const { page, open } = await screen("computer", 1280, 900, false);
      for (const [i, [tab, days]] of all.entries()) await open(tab, days, `${i + 1}-${tab}`);
      console.log("half a year:", await open("progress", 182, "5-progress-half-jaar"), "ms");
      await open("daily", 182, "6-daily-half-jaar");
      // The shared period keeps the tab, and a day of its own does not become the period of other screens.
      await page.getByRole("button", { name: "Dag", exact: true }).click();
      await page.getByRole("button", { name: "Dag", exact: true, pressed: true }).waitFor();
      assert.match(page.url(), /tab=daily/);
      assert.match(await page.locator(".hub-themes a").first().getAttribute("href"), /days=28/);
      await page.goto(base + "/#/sport?focus=recovery");
      await page.locator("#recovery-days").waitFor();
      assert.match(await page.locator(".fx-tabs a[aria-current=page]").innerText(), /Herstel/);
      const slider = page.locator(".fx-card input[type=range]").first(), text = page.locator(".fx-card .rc-readout").first(), before = await text.innerText();
      await slider.focus();
      await page.keyboard.press("ArrowLeft");
      assert.notEqual(await text.innerText(), before);
    })(),
    (async () => {
      const { open } = await screen("telefoon", 390, 844, true);
      for (const [i, [tab, days]] of all.entries()) await open(tab, days, `${i + 1}-${tab}`);
      await open("daily", 1, "5-daily-vandaag");
      await open("recovery", 1, "6-recovery-vandaag");
    })(),
    (async () => {
      const { open } = await screen("telefoon-donker", 390, 844, true, "dark");
      for (const [i, [tab, days]] of all.entries()) if (i) await open(tab, days, `${i + 1}-${tab}`);
    })(),
  ]);
  updateSettings(db, { language: "en" });
  const english = await screen("english", 390, 844, true);
  for (const [i, [tab, days]] of all.entries()) await english.open(tab, days, `${i + 1}-${tab}`);
  assert.deepEqual(errors, []);
  console.log("Sport & herstel: alle tabs gelukt");
} finally {
  await browser.close();
  server.close();
}
