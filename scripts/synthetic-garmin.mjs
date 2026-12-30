// Browser check for the Garmin screens: connecting, both brands side by side, one training on two watches,
// disconnecting and removing. Only a local server, made-up measurements and a made-up Garmin.
//   node scripts/synthetic-garmin.mjs [folder for screenshots]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { importFile } from "../src/importers/index.ts";
import { importSuuntoData } from "../src/importers/suunto-api.ts";
import { createApp } from "../src/server.ts";
import { updateSettings } from "../src/settings.ts";
import { createGarminSync } from "../src/wearables/garmin/service.ts";
import { daily, fakeGarmin, fit, KEY, training, zip } from "../test/garmin-fixtures.ts";
import { libreCsv } from "../test/helpers.ts";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const shots = process.argv[2] ?? null, tz = "Europe/Amsterdam", HOUR = 3_600_000, DAY = 24 * HOUR;
const dir = mkdtempSync(join(tmpdir(), "gp-garmin-ui-")), dataDir = join(dir, "data"), keys = join(dir, "keys");
mkdirSync(join(dataDir, "raw"), { recursive: true }); mkdirSync(keys);
if (shots) mkdirSync(shots, { recursive: true });
const cfg = { dataDir, rawDir: join(dataDir, "raw"), dbPath: join(dataDir, "ui.db"), timeZone: tz, host: "127.0.0.1", port: 0, authUser: null, authPassword: null, access: null,
  mcp: null, llu: null, lluKeyDir: keys, garmin: { key: null, intervalMin: 60 }, targetLow: 3.9, targetHigh: 10 };
const db = openDb(cfg.dbPath), today = Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
const date = (back) => new Date(today - back * DAY).toISOString().slice(0, 10), gmt = (t) => new Date(t).toISOString().slice(0, 19);
const local = (t) => t + HOUR; // Only used for made-up winter-style text; the server reads both fields.

// Suunto until three days ago, with the training of day 4 also on the Garmin.
const wave = (i, a, b) => Math.round(a + b * Math.sin(i * 1.7));
const at = (back, h) => today - back * DAY + h * HOUR;
const suunto = importSuuntoData(db, { workouts: [4, 8, 12].map((b, i) => ({ workout_key: String(i).repeat(24), sport: "Running", activity_id: 1, start: gmt(at(b, 17)) + "+00:00", end: gmt(at(b, 17.75)) + "+00:00", duration_s: 2700, distance: 8.1,
  avg_hr: 148, max_hr: 172, energy_kcal: 520, summary: { pte: 3.1, feeling: 4 }, samples: { heart_rate: { unit: "bpm", points: Array.from({ length: 46 }, (_, k) => ({ t: k * 60, v: 125 + k % 30 })) } } })),
  daily_activity: Array.from({ length: 12 }, (_, i) => ({ date: date(i + 3), steps: wave(i, 8000, 2500), energy_kcal: 2400 })),
  activity_hours: Array.from({ length: 12 * 24 }, (_, i) => ({ start: gmt(at(3, 0) - i * HOUR) + "+00:00", end: gmt(at(3, 1) - i * HOUR) + "+00:00", hr_avg: wave(i, 70, 12), steps: 300 })),
  recovery_days: Array.from({ length: 12 }, (_, i) => ({ start: date(i + 3) + "T00:00:00+01:00", balance_pct_avg: wave(i, 60, 15) })),
  sleeps: Array.from({ length: 12 }, (_, i) => ({ date: date(i + 3), is_nap: false, bedtime_start: gmt(at(i + 4, 22)) + "+00:00", bedtime_end: gmt(at(i + 3, 5.5)) + "+00:00", duration_s: 26_000, deep_s: 5000, hr_avg: 50, hr_min: 44, hrv_avg_ms: wave(i, 48, 5), quality_score: 82 })) },
  { rawDir: cfg.rawDir, timeZone: tz, fileName: "synthetic" });
assert.equal(suunto.status, "ok", JSON.stringify(suunto));
const csv = join(dir, "libre.csv"), pad = (x) => String(x).padStart(2, "0");
writeFileSync(csv, libreCsv(Array.from({ length: 14 * 96 }, (_, i) => { const d = new Date(today - 14 * DAY + i * 15 * 60_000); return { ts: `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`, type: 0, historic: (7 + 2 * Math.sin(i / 9)).toFixed(1).replace(".", ",") }; })));
importFile(db, csv, { rawDir: cfg.rawDir, timeZone: tz });

const within = (rows) => (u) => rows.filter((r) => r.calendarDate >= u.searchParams.get("startDate") && r.calendarDate <= u.searchParams.get("endDate"));
const trainings = [training(9001, at(4, 17) + 40_000, 45), training(9002, at(1, 16), 50, { activityName: "Duurloop" })];
const fake = fakeGarmin(Date.now, {
  "/usersummary-service/": (u) => ({ data: within(Array.from({ length: 30 }, (_, i) => daily(date(i), { bodyBattery: { minValue: wave(i, 22, 6), maxValue: wave(i, 86, 9), chargedValue: 62, drainedValue: 58 }, stress: { avgLevel: wave(i, 31, 7), maxLevel: 90 } })))(u) }),
  "/activitylist-service/": (u) => trainings.filter((a) => a.startTimeLocal.slice(0, 10) >= u.searchParams.get("startDate") && a.startTimeLocal.slice(0, 10) <= u.searchParams.get("endDate")).slice(Number(u.searchParams.get("start"))),
  "/sleep-service/": within(Array.from({ length: 30 }, (_, i) => ({ calendarDate: date(i), sleepStartTimestampGMT: at(i + 1, 22), sleepEndTimestampGMT: at(i, 5.6), sleepEndTimestampLocal: local(at(i, 5.6)), sleepTimeSeconds: 26_400, deepSleepSeconds: 5400, lightSleepSeconds: 15_000, remSleepSeconds: 6000, avgHeartRate: 49, sleepScores: { overall: { value: wave(i, 80, 8) } }, avgSleepStress: 17 }))),
  "/hrv-service/": (u) => { const d = u.pathname.slice(-10); return { hrvSummary: { calendarDate: d, lastNightAvg: 62, weeklyAvg: 60, status: "BALANCED", baseline: { balancedLow: 52, balancedUpper: 70 } }, hrvReadings: [] }; },
  "/wellness-service/wellness/dailyHeartRate": (u) => { const d = Date.parse(u.searchParams.get("date") + "T00:00:00Z"); return { heartRateValueDescriptors: [{ index: 0, key: "timestamp" }, { index: 1, key: "heartrate" }], heartRateValues: Array.from({ length: 720 }, (_, i) => [d + i * 120_000, 55 + (i % 40)]).filter(([t]) => t < Date.now() - HOUR) }; },
  "/metrics-service/": (u) => [{ generic: { calendarDate: u.pathname.slice(-10), vo2MaxPreciseValue: 47.3 }, cycling: null }],
  "/biometric-service/": [{ sport: "DEFAULT", trainingMethod: "HR_MAX", zone1Floor: 95, zone2Floor: 114, zone3Floor: 133, zone4Floor: 152, zone5Floor: 171, maxHeartRateUsed: 190 }],
  "/download-service/": (u) => { const id = Number(u.pathname.split("/").at(-1)), a = trainings.find((x) => x.activityId === id); return zip(id + "_ACTIVITY.fit", fit(Date.parse(a.startTimeGMT.replace(" ", "T") + "Z"), a.duration / 60)); },
});
// The key store asks for a sign-in with one owner; this local page has none.
const garmin = createGarminSync(db, { ...cfg, access: { teamDomain: "synthetic.example", audience: "x", allowedEmails: ["owner@example.org"] }, mcp: { publicUrl: "https://glidepath.example" } }, fake.http, Date.now, async () => {});
const app = createApp(db, cfg, undefined, undefined, undefined, undefined, garmin), server = createServer((q, r) => void app(q, r));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + server.address().port, browser = await chromium.launch();
const problems = [];
let page;
const open = async (language, width, height, colorScheme = "light") => {
  updateSettings(db, { language });
  await page?.context().close();
  page = await (await browser.newContext({ viewport: { width, height }, colorScheme, timezoneId: tz, deviceScaleFactor: shots ? 2 : 1, hasTouch: width < 500, isMobile: width < 500 })).newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/status of (409|422)/.test(m.text())) problems.push(m.text()); });
  page.on("dialog", (d) => void d.accept());
};
const go = async (hash) => { await page.goto(base + "/#/" + hash); await page.waitForLoadState("networkidle"); };
const shot = async (name, target) => { if (shots) await (target ?? page).screenshot({ path: join(shots, name + ".png"), ...(target ? {} : { fullPage: true }) }); };
const fits = async (name) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "too wide: " + name);
const noKeys = async () => { const text = await page.locator("body").innerText(); assert.doesNotMatch(text, /\bwatch\.[a-z]+|\{[a-z]+\}|undefined|\bNaN\b/i); assert.ok(!text.includes(KEY)); };
// The app draws its own list over a select, so the value is set on the select itself.
const choose = (select, value) => select.evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); }, value);
const card = () => page.locator("#garmin");
const idle = async () => { for (let i = 0; i < 600 && garmin.status().busy; i++) await new Promise((r) => setTimeout(r, 50)); };
try {
  await open("nl", 1280, 900);
  await go("instellingen");
  await card().waitFor(); await fits("form"); await noKeys();
  assert.equal(await page.locator("#main-watch").count(), 0, "no choice without a second watch");
  await shot("1-koppelen", card());
  // Without the acknowledgement the browser itself refuses the form.
  await card().locator("input[type=password]").fill("wrong-key-wrong-key");
  await card().locator("button[type=submit]").click();
  assert.equal(fake.calls.length, 0);
  await card().locator("input[type=checkbox][required]").check();
  await card().locator("button[type=submit]").click();
  await card().locator(".notice.error, .notice").filter({ hasText: "accepteert deze sleutel niet" }).waitFor();
  assert.equal(await card().locator("input[type=password]").inputValue(), "", "the key does not stay in the field");
  await card().locator("input[type=password]").fill(KEY);
  await choose(card().locator("select").first(), "365");
  await card().locator("button[type=submit]").click();
  await card().getByText("Garmin is gekoppeld").waitFor();
  // Two runs are enough for the last weeks; the rest of the history follows hourly.
  await idle();
  db.prepare("UPDATE wearable_dataset SET retry_at=NULL").run();
  await garmin.tick(true); await idle();
  await go("vandaag"); await go("instellingen");
  await card().locator("summary").first().click();
  await noKeys(); await fits("connected");
  await shot("2-gekoppeld", card());
  await page.locator("#main-watch").waitFor();
  await shot("3-hoofdhorloge", page.locator("#main-watch"));
  await choose(page.locator("#main-watch select"), "garmin");
  await page.locator("#main-watch input[type=checkbox]").check();
  await page.locator("#main-watch button[type=submit]").click();
  await page.locator("#main-watch").getByText("Je keuze is opgeslagen").waitFor();
  assert.equal(db.prepare("SELECT provider FROM watch_choice").get().provider, "garmin");
  await page.locator("#main-watch").getByText("Laatste keuze ongedaan maken").click();
  await page.locator("#main-watch li").first().waitFor();
  await page.waitForFunction(() => !document.querySelector("#main-watch .btn.ghost"));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM watch_choice").get().n, 0);

  // One training on two watches: counts once, can be split and put back.
  const id = db.prepare("SELECT id FROM activity WHERE provider='suunto' ORDER BY start_utc DESC").get().id;
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity_all WHERE duplicate_of=?").get(id).n, 1);
  await go("trainingen?id=" + id);
  const pair = page.locator(".card", { hasText: "Opgenomen met twee horloges" });
  await pair.waitFor(); await noKeys(); await fits("training");
  await shot("4-dubbele-training", pair);
  await pair.getByText("Dit zijn twee trainingen").click();
  await pair.getByText("Door jou beslist").waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity").get().n, 5);
  await pair.getByText("Weer automatisch").click();
  await pair.getByText("dit telt als één training").waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity").get().n, 4);

  await go("sport?from=" + date(13) + "&to=" + date(-1));
  await page.getByText("Alleen van Garmin").waitFor(); await noKeys(); await fits("sport");
  await page.getByText(/nachten van het andere horloge tellen niet mee/).waitFor();
  const table = page.locator("[data-watch]");
  assert.equal(await table.count(), 4);
  await choose(page.locator("section.card:has([data-watch]) .toolbar select").first(), "garmin");
  assert.equal(await page.locator("[data-watch]:not([hidden])").count(), 1);
  await choose(page.locator("section.card:has([data-watch]) .toolbar select").first(), "");
  await shot("5-sport-en-herstel");
  await shot("6-alleen-garmin", page.locator(".card", { hasText: "Alleen van Garmin" }));
  for (const route of ["vandaag", "gegevens", "broncontrole", "inzichten", "logboek", "coach", "uitleg", "kracht"]) { await go(route); await noKeys(); await fits(route); }

  await open("en", 390, 844, "dark");
  for (const route of ["sport?from=" + date(13) + "&to=" + date(-1), "trainingen?id=" + id, "instellingen"]) { await go(route); await noKeys(); await fits("phone " + route); }
  await shot("7-telefoon-donker-engels", card());

  await open("nl", 390, 844);
  await go("instellingen");
  await card().getByText("Ontkoppelen", { exact: true }).click();
  await card().getByText("Garmin is ontkoppeld").waitFor();
  await card().getByText("Garmin-gegevens verwijderen").click();
  const gone = card().getByText("Definitief verwijderen");
  assert.ok(await gone.isDisabled());
  await shot("8-ontkoppeld", card());
  await card().locator("details input").fill("Garmin");
  await gone.click();
  await card().getByText("De Garmin-gegevens zijn verwijderd").waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity_all WHERE provider='garmin'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity").get().n, 3, "Suunto stays");
  assert.deepEqual(problems, []);
  console.log("garmin screens ok");
} finally { garmin.stop(); await browser.close(); server.closeAllConnections(); server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
