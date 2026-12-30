/**
 * Server texts in two languages and glucose in two units (docs/i18n-server.md). Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { importFile } from "../src/importers/index.ts";
import { nl } from "../src/i18n/nl.ts";
import { en } from "../src/i18n/en.ts";
import { fmtGlucose, fmtGlucoseDelta, fmtGmi, fromMgdl, glucoseUnitLabel, toMgdl, tr } from "../src/i18n.ts";
import { DEFAULT_SETTINGS, getSettings, SettingsError, updateSettings, type Settings } from "../src/settings.ts";
import { analyseEvents, MIN } from "../src/analytics/compute.ts";
import { classifyLibre, type RawEvent } from "../src/analytics/events.ts";
import { buildDashboard } from "../src/analytics/dashboard.ts";
import { sportLabel } from "../src/wellness.ts";
import { computeDose } from "../src/dose.ts";
import { suggestMeal } from "../src/logbook.ts";
import { sportInsights, type SportOverview } from "../src/analytics/sport.ts";
import { deletePreview, inventory } from "../src/privacy.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const TZ = "Europe/Amsterdam";

function tmpDb(): { db: Db; dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-i18n-"));
  const db = openDb(join(dir, "t.db"));
  return { db, dir, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

test("i18n: both catalogs have the same keys and the same placeholders", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(nl).sort());
  for (const k of Object.keys(nl) as (keyof typeof nl)[]) {
    assert.deepEqual(placeholders(en[k]), placeholders(nl[k]), `placeholders of ${k}`);
    assert.ok(en[k].length > 0, k);
  }
});

test("i18n: tr fills placeholders and leaves unknown ones visible", () => {
  assert.equal(tr("nl", "exclusion.few_readings", { n: 3, minutes: 40 }), "te weinig metingen erna (3 in 40 min)");
  assert.equal(tr("en", "exclusion.few_readings", { n: 3, minutes: 40 }), "too few readings afterwards (3 in 40 min)");
  assert.equal(tr("en", "exclusion.overlap"), "other food within {hours} hours");
});

test("units: consensus thresholds map to fixed values both ways; other values use the factor", () => {
  const pairs: [number, number][] = [[3.0, 54], [3.9, 70], [7.8, 140], [10.0, 180], [13.9, 250]];
  for (const [mmol, mgdl] of pairs) {
    assert.equal(toMgdl(mmol), mgdl);
    assert.equal(fromMgdl(mgdl), mmol);
    assert.equal(fmtGlucose(mmol, "mgdl", "en"), String(mgdl));
  }
  // Plain conversion would give 141 for 7.8; the published threshold is 140.
  assert.equal(Math.round(7.8 * 18.016), 141);
  assert.equal(toMgdl(5.5), 5.5 * 18.016);
  assert.equal(fmtGlucose(5.5, "mgdl", "en"), "99");
  assert.equal(fromMgdl(100), 100 / 18.016);
  assert.equal(fmtGlucose(5.55, "mmol", "nl"), "5,6");
  assert.equal(fmtGlucose(7, "mmol", "en"), "7.0");
  assert.equal(glucoseUnitLabel("mgdl"), "mg/dL");
  assert.equal(glucoseUnitLabel("mmol"), "mmol/L");
});

test("units: rises and SD convert with the factor only, never through the threshold table", () => {
  // A rise of 7.8 mmol/L is 141 mg/dL, not the 140 of the threshold.
  assert.equal(fmtGlucoseDelta(7.8, "mgdl", "en"), "141");
  assert.equal(fmtGlucoseDelta(3.9, "mgdl", "en", true), "+70");
  assert.equal(fmtGlucoseDelta(-1.26, "mmol", "nl", true), "−1,3");
  assert.equal(fmtGlucoseDelta(0.01, "mmol", "nl", true), "0");
  assert.equal(fmtGlucoseDelta(2, "mmol", "en"), "2.0");
});

test("units: GMI leads with percent in mg/dL mode and with mmol/mol in mmol/L mode", () => {
  assert.equal(fmtGmi(7.06, 53.6, "mgdl", "en"), "7.1% (54 mmol/mol)");
  assert.equal(fmtGmi(7.06, 53.6, "mmol", "nl"), "54 mmol/mol (7,1%)");
});

test("settings: language and glucose unit default to nl/mmol and are validated", () => {
  const { db, done } = tmpDb();
  try {
    const s = getSettings(db);
    assert.equal(s.language, "nl");
    assert.equal(s.glucoseUnit, "mmol");
    const next = updateSettings(db, { language: "en", glucoseUnit: "mgdl" });
    assert.equal(next.language, "en");
    assert.equal(getSettings(db).glucoseUnit, "mgdl");
    // The unit is display only: thresholds stay in mmol/L.
    assert.equal(getSettings(db).low, DEFAULT_SETTINGS.low);
    assert.throws(() => updateSettings(db, { language: "de" }), SettingsError);
    assert.throws(() => updateSettings(db, { glucoseUnit: "mg/dL" }), SettingsError);
    assert.throws(() => updateSettings(db, { language: null }), SettingsError);
  } finally {
    done();
  }
});

test("settings: default meals stored with the old Dutch keys are read and saved under the new keys", () => {
  const { db, done } = tmpDb();
  try {
    db.prepare("INSERT INTO app_setting (key, value_json, updated_at) VALUES ('settings', ?, 0)")
      .run(JSON.stringify({ defaultMeals: { Ontbijt: "Kwark", Lunch: "Brood", Avondeten: null } }));
    assert.deepEqual(getSettings(db).defaultMeals, { breakfast: "Kwark", lunch: "Brood", dinner: null });
    // Old keys are still accepted on save; only new keys are written.
    updateSettings(db, { defaultMeals: { Avondeten: "Rijst" } });
    const stored = JSON.parse((db.prepare("SELECT value_json FROM app_setting WHERE key = 'settings'").get() as { value_json: string }).value_json);
    assert.deepEqual(stored.defaultMeals, { breakfast: "Kwark", lunch: "Brood", dinner: "Rijst" });
    updateSettings(db, { defaultMeals: { breakfast: null } });
    assert.equal(getSettings(db).defaultMeals.breakfast, null);
    assert.throws(() => updateSettings(db, { defaultMeals: { Tussendoor: "x" } }), SettingsError);
    assert.throws(() => updateSettings(db, { defaultMeals: { snack: "x" } }), SettingsError);
    // The suggestion for a breakfast-time Libre row uses the new key.
    const s = getSettings(db);
    const meals = [{ id: 1, name: "Rijst", carbs: 60 }];
    assert.equal(suggestMeal(meals, s, "", 18 * 60)?.name, "Rijst");
    assert.equal(suggestMeal(meals, s, "", 16 * 60), null);
  } finally {
    done();
  }
});

test("classify: English and Dutch notes both apply, words must start (and short ones end) a word", () => {
  assert.equal(classifyLibre("6", "Went for a run"), "exercise");
  assert.equal(classifyLibre("6", "Morning running 5k"), "exercise");
  assert.equal(classifyLibre("6", "Bike ride to work"), "exercise");
  assert.equal(classifyLibre("6", "Gym session"), "exercise");
  assert.equal(classifyLibre("6", "Swim"), "exercise");
  assert.equal(classifyLibre("6", "Had breakfast"), "meal");
  assert.equal(classifyLibre("6", "Ate a sandwich"), "meal");
  assert.equal(classifyLibre("6", "Supper"), "meal");
  assert.equal(classifyLibre("6", "late snack"), "meal");
  assert.equal(classifyLibre("6", "Insulin forgotten"), "note");
  assert.equal(classifyLibre("6", "Medicijn vergeten"), "note");
  assert.equal(classifyLibre("6", "Hardlopen"), "exercise");
  assert.equal(classifyLibre("6", "Ontbijt"), "meal");
  // Short English words must not catch Dutch words that start with them.
  assert.equal(classifyLibre("6", "Rundvlees gegeten"), "meal");
  assert.equal(classifyLibre("6", "Atelier"), "note");
  assert.equal(classifyLibre("6", "Ridderzaal"), "note");
});

const ev = (key: string, t: number, kind: RawEvent["kind"] = "meal"): RawEvent => ({
  key, source: "log", t, kind, description: key, carbs: 30, bolus: null, basal: null, otherInsulin: null,
  exerciseMin: null, libreRecordId: null, logEntryId: null, loggedGlucose: null,
});

test("events: exclusion is a code with numbers plus a text in the user's language", () => {
  const t0 = Date.UTC(2026, 11, 10, 11, 0);
  const rs = [];
  for (let k = -2; k <= 12; k++) rs.push({ t: t0 + k * 15 * MIN, v: k <= 2 ? 5 : 9 });
  const s: Settings = { ...structuredClone(DEFAULT_SETTINGS), language: "en", overlapHours: 1.5 };
  const [a] = analyseEvents([ev("a", t0), ev("b", t0 + 30 * MIN)], rs, s, TZ);
  assert.deepEqual(a!.exclusion, { code: "overlap", params: { hours: 1.5 } });
  assert.equal(a!.exclusionText, "other food within 1.5 hours");
  assert.equal(a!.assessment, "overlap");
  const [b] = analyseEvents([ev("a", t0), ev("b", t0 + 30 * MIN)], rs, { ...s, language: "nl" }, TZ);
  assert.equal(b!.exclusionText, "ander eten binnen 1,5 uur");
  const [c] = analyseEvents([ev("c", t0)], rs.filter((r) => r.t > t0 + 5 * MIN), s, TZ);
  assert.deepEqual(c!.exclusion, { code: "no_start", params: {} });
  const [d] = analyseEvents([ev("d", t0, "note")], rs, s, TZ);
  assert.equal(d!.exclusion, null);
  assert.equal(d!.exclusionText, null);
  assert.equal(analyseEvents([ev("e", t0)], rs, s, TZ)[0]!.dayPart, "lunch");
});

test("sport labels follow the language; unknown Suunto names stay as sent", () => {
  assert.equal(sportLabel("Running", null, "nl"), "Hardlopen");
  assert.equal(sportLabel("Running", null, "en"), "Running");
  assert.equal(sportLabel("cross-country skiing", null, "en"), "Cross-country skiing");
  assert.equal(sportLabel("Kitesurfing", null, "en"), "Kitesurfing");
  assert.equal(sportLabel(null, 7, "en"), "Workout (type 7)");
  assert.equal(sportLabel(null, null), "Training");
});

const pad = (n: number) => String(n).padStart(2, "0");

test("dashboard: insights in English and mg/dL, the same facts as in Dutch and mmol/L", () => {
  const { db, dir, done } = tmpDb();
  try {
    const rows: Row[] = [];
    for (let day = 1; day <= 15; day++) {
      for (let k = 0; k < 96; k++) {
        const v = k === 30 && day % 3 === 0 ? "3,5" : k >= 50 && k < 56 ? "11,0" : "6,5";
        rows.push({ ts: `${pad(day)}-12-2026 ${pad(Math.floor(k / 4))}:${pad((k % 4) * 15)}`, type: 0, historic: v });
      }
      rows.push({ ts: `${pad(day)}-12-2026 12:30`, type: 5, carbs: "40", note: day % 2 ? "Lunch" : "" });
    }
    const p = join(dir, "l.csv");
    writeFileSync(p, libreCsv(rows));
    importFile(db, p, { rawDir: join(dir, "raw"), timeZone: TZ });
    const now = localStartUtc("2026-12-16", TZ);

    const nlD = buildDashboard({ db, tz: TZ, settings: getSettings(db) }, "last14", "2026-12-15", now);
    updateSettings(db, { language: "en", glucoseUnit: "mgdl" });
    const enD = buildDashboard({ db, tz: TZ, settings: getSettings(db) }, "last14", "2026-12-15", now);

    assert.equal(enD.settings.language, "en");
    assert.equal(enD.settings.glucoseUnit, "mgdl");
    assert.equal(enD.insights.length, nlD.insights.length);
    // Same numbers underneath: units only change the text.
    assert.equal(enD.stats.mean, nlD.stats.mean);
    assert.deepEqual(enD.meals.byPart.map((b) => b.part), ["breakfast", "lunch", "dinner", "snack"]);
    assert.ok(enD.events.every((e) => e.kind === "meal"));
    assert.ok(enD.events.some((e) => e.description === "(food, no note)"), "generated description in English");
    assert.ok(nlD.events.some((e) => e.description === "(eten, geen notitie)"));

    const enText = enD.insights.join("\n");
    const nlText = nlD.insights.join("\n");
    assert.match(enText, /Time in Range \(TIR\)/);
    assert.match(enText, /Time Below Range/);
    assert.match(enText, /mg\/dL/);
    assert.doesNotMatch(enText, /mmol\/L/);
    assert.doesNotMatch(enText, /Tijd in bereik|gemeten|dagen/);
    assert.match(nlText, /Tijd in bereik/);
    assert.match(nlText, /mmol\/L/);
    assert.doesNotMatch(nlText, /mg\/dL/);
    // The tight range 3.9-7.8 is shown with the consensus values 70-140 (plain conversion gives 141).
    assert.match(enText, /Time in Tight Range \(70–140\)/);
    assert.match(nlText, /Tijd in strak bereik \(3,9–7,8\)/);
    assert.match(enText, /Of 14 fully measured days: .* on 2\/12/);
  } finally {
    done();
  }
});

test("dose helper: reasons and warnings follow the language and the glucose unit", () => {
  const s: Settings = { ...structuredClone(DEFAULT_SETTINGS), language: "en", dose: { ...structuredClone(DEFAULT_SETTINGS.dose), enabled: true } };
  const base = { minuteOfDay: 8 * 60, carbs: 40, enteredGlucose: 7, sensorGlucose: null, sensorLowest: null, recentBolus: [], carbsComplete: true, minutesFromNow: 0 };
  const missing = computeDose(s, base);
  assert.deepEqual(missing, { status: "missing_settings", missing: ["carb ratio from 06:00", "correction factor from 06:00", "target glucose"] });
  const ready: Settings = {
    ...s, glucoseUnit: "mgdl",
    dose: { ...s.dose, targetGlucose: 6, maxDose: 2, ratios: s.dose.ratios.map((r) => ({ ...r, carbRatio: 10, correction: 2 })) },
  };
  const blocked = computeDose(ready, base);
  assert.equal(blocked.status, "blocked");
  assert.match((blocked as { reasons: string[] }).reasons[0]!, /above your maximum of 2 U per dose.*unit mg\/dL/);
  const nlBlocked = computeDose({ ...ready, language: "nl", glucoseUnit: "mmol" }, base);
  assert.match((nlBlocked as { reasons: string[] }).reasons[0]!, /maximum van 2 EH per keer.*eenheid mmol\/L/);
});

test("sport insights and the data screen follow the language", () => {
  const o = { from: "2026-12-01", to: "2026-12-02", workouts: [], days: [], bySport: [], insights: [] } as unknown as SportOverview;
  assert.deepEqual(sportInsights(o, 3.9), ["Nog te weinig dagen met zowel sensor- als horlogegegevens voor vergelijkingen."]);
  assert.deepEqual(sportInsights(o, 3.9, undefined, { lang: "en", unit: "mgdl" }), ["Not enough days with both sensor and watch data for comparisons yet."]);
  const { db, dir, done } = tmpDb();
  try {
    for (const lang of ["nl", "en"] as const) {
      const inv = inventory(db, join(dir, "raw"), 0, lang);
      assert.ok(inv.tables.every((t) => t.label && !t.label.startsWith("privacy.")), lang);
      assert.equal(inv.outsideCopies.length, 6);
      const p = deletePreview(db, TZ, { from: "2026-12-01", to: "2026-12-02" }, lang);
      assert.ok(p.rows.every((r) => r.label && !r.label.startsWith("privacy.")), lang);
    }
    assert.equal(inventory(db, join(dir, "raw"), 0, "en").tables.find((t) => t.table === "meal")!.label, "Meals");
  } finally {
    done();
  }
});
