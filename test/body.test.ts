// Body measurements (src/body.ts, docs/body.md). Synthetic values only, no real person's data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { ageOn, bmiStatus, bodySummary, bpStatus, derive, fatBands, statuses } from "../src/body.ts";
import { createEntry, validateData } from "../src/journal.ts";
import { loadEvents } from "../src/analytics/events.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { DEFAULT_SETTINGS, getSettings, updateSettings } from "../src/settings.ts";
import { RefDataError } from "../src/reference.ts";

const client = (name: string) => import(`../public/js/${name}.js`);
const { parseBodyText } = await client("body-parse");
const TZ = "Europe/Amsterdam";
const NOW = Date.parse("2026-12-18T12:00:00Z");
const at = (date: string, hhmm: string) => localStartUtc(date, TZ, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));
const profile = { birthDate: "1990-06-15", heightCm: 180, sex: "male" as const, targetWeightKg: 78 };

test("body: weighing values are validated, unknown or impossible values refused", () => {
  assert.deepEqual(validateData("weight", { weightKg: 80, fatPct: 20.04, visceralFat: 9, bmrKcal: 1800, device: " Weegschaal thuis " }),
    { weightKg: 80, fatPct: 20, visceralFat: 9, bmrKcal: 1800, device: "Weegschaal thuis" });
  assert.throws(() => validateData("weight", { weightKg: 80, fatPct: 90 }), RefDataError);
  assert.throws(() => validateData("weight", { weightKg: 80, bmrKcal: 1800.5 }), /heel getal/);
  assert.throws(() => validateData("weight", { weightKg: 80, muscleMassKg: 85 }), /zwaarder/);
  assert.throws(() => validateData("weight", { weightKg: 80, fatPct: "20" }), RefDataError);
  assert.throws(() => validateData("weight", { weightKg: 80, iq: 140 }), /hoort niet bij/);
  assert.throws(() => validateData("note", { fatPct: 20 }), /hoort niet bij/);
  assert.throws(() => validateData("weight", { weightKg: 80, device: "x".repeat(41) }), /langer/);

  assert.deepEqual(validateData("blood_pressure", { systolic: 128, diastolic: 82, pulse: 61 }), { systolic: 128, diastolic: 82, pulse: 61 });
  assert.throws(() => validateData("blood_pressure", { systolic: 128 }), /onderdruk/);
  assert.throws(() => validateData("blood_pressure", { systolic: 80, diastolic: 90 }), /lager/);
  assert.throws(() => validateData("blood_pressure", { systolic: 128.5, diastolic: 80 }), /heel getal/);
});

test("body: derived values and indicative statuses", () => {
  const d = derive({ weightKg: 81, fatPct: 20, proteinPct: 18, waterPct: 55, muscleMassKg: 61, waistCm: 90, hipCm: 100,
    muscleArmRKg: 4, muscleArmLKg: 4, muscleLegRKg: 11, muscleLegLKg: 11, ecwKg: 18, icwKg: 27 }, 180);
  assert.equal(d.bmi, 25);
  assert.equal(d.fatMassKg, 16.2);
  assert.equal(d.fatFreeMassKg, 64.8);
  assert.equal(d.proteinKg, 14.6);
  assert.equal(d.waterKg, 44.6);
  assert.equal(d.muscleRatePct, 75.3);
  assert.equal(d.ffmi, 20);
  assert.equal(d.smi, 9.3);
  assert.equal(d.ecwPct, 40);
  assert.equal(d.waistToHeight, 0.5);
  assert.equal(d.waistToHip, 0.9);
  assert.equal(derive({ weightKg: 81 }, null).bmi, undefined); // no height, no BMI
  assert.equal(derive({ weightKg: 80, fatMassKg: 20 }, null).fatPct, 25); // fat % from fat mass

  assert.equal(bmiStatus(18), "low");
  assert.equal(bmiStatus(24.9), "ok");
  assert.equal(bmiStatus(27), "high");
  assert.equal(bmiStatus(31), "veryHigh");
  assert.deepEqual(fatBands("male", 45), [11, 22, 28]);
  assert.deepEqual(fatBands("female", 30), [21, 33, 39]);
  assert.equal(fatBands(null, 45), null);
  assert.equal(ageOn("1990-06-15", "2026-06-14"), 35);
  assert.equal(ageOn("1990-06-15", "2026-06-15"), 36);
  const st = statuses({ bmi: 26, fatPct: 23, visceralFat: 14, waistToHeight: 0.62, metabolicAge: 40 }, { sex: "male", age: 45 });
  assert.deepEqual(st, { bmi: "high", fatPct: "high", visceralFat: "high", waistToHeight: "veryHigh", metabolicAge: "ok" });
  assert.equal(bpStatus(118, 68), "ok");
  assert.equal(bpStatus(125, 75), "high");
  assert.equal(bpStatus(141, 85), "veryHigh");
});

test("body: summary compares composition within one device and averages blood pressure", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-body-"));
  const db = openDb(join(dir, "t.db"));
  try {
    const add = (date: string, kind: "weight" | "blood_pressure", data: Record<string, number | string>) =>
      createEntry(db, { kind, occurredUtc: at(date, "07:30"), text: "", data }, TZ, NOW);
    add("2026-11-20", "weight", { weightKg: 84, fatPct: 19, device: "Analyse sportcentrum" });
    add("2026-12-01", "weight", { weightKg: 83, fatPct: 24, device: "Weegschaal thuis" });
    add("2026-12-15", "weight", { weightKg: 82, fatPct: 23, muscleMassKg: 60, device: "Weegschaal thuis" });
    add("2026-12-10", "blood_pressure", { systolic: 130, diastolic: 80, pulse: 60 });
    add("2026-12-12", "blood_pressure", { systolic: 120, diastolic: 76 });
    const s = bodySummary(db, TZ, at("2026-11-01", "00:00"), at("2026-12-19", "00:00"), profile, "2026-12-18");
    assert.equal(s.profile.age, 36);
    assert.deepEqual(s.healthyWeight, { min: 59.9, max: 80.7 });
    assert.equal(s.measurements.length, 3);
    assert.equal(s.latest!.values.bmi, 25.3);
    assert.ok(s.latest!.derived.includes("bmi") && !s.latest!.derived.includes("fatPct"));
    assert.equal(s.latest!.values.fatMassKg, 18.9);
    assert.equal(s.latest!.status.fatPct, "high"); // men under 40: 8-20 healthy
    assert.equal(s.previousSameDevice!.date, "2026-12-01"); // not the clinic analysis
    assert.equal(s.previousWeight!.kg, 83);
    assert.deepEqual(s.devices.sort(), ["Analyse sportcentrum", "Weegschaal thuis"]);
    assert.deepEqual(s.bloodPressure.average, { systolic: 125, diastolic: 78, pulse: 60, count: 2, status: "high" });
    // Blood pressure is a state, not a moment with a glucose reaction.
    const ev = loadEvents(db, TZ, at("2026-12-09", "00:00"), at("2026-12-13", "00:00"), { includeLibre: true, insulinUse: () => "bolus" as const });
    assert.equal(ev.filter((e) => e.source === "journal").length, 0);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("body: profile setting is validated", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-body-"));
  const db = openDb(join(dir, "t.db"));
  try {
    assert.deepEqual(getSettings(db).profile, DEFAULT_SETTINGS.profile);
    const s = updateSettings(db, { profile: { birthDate: "1990-06-15", heightCm: 180.5, sex: "male", targetWeightKg: 78 } }, {}, NOW);
    assert.deepEqual(s.profile, { birthDate: "1990-06-15", heightCm: 180.5, sex: "male", targetWeightKg: 78 });
    assert.throws(() => updateSettings(db, { profile: { birthDate: "1990-02-30" } }, {}, NOW), /birthDate/);
    assert.throws(() => updateSettings(db, { profile: { birthDate: "2025-01-01" } }, {}, NOW), /birthDate/);
    assert.throws(() => updateSettings(db, { profile: { heightCm: 20 } }, {}, NOW), /heightCm/);
    assert.throws(() => updateSettings(db, { profile: { sex: "x" } }, {}, NOW), /sex/);
    assert.throws(() => updateSettings(db, { profile: { weight: 80 } }, {}, NOW), /unknown profile field/);
    assert.deepEqual(updateSettings(db, { profile: {} }, {}, NOW).profile, DEFAULT_SETTINGS.profile);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("body: pasted text from a scale app or report fills the fields", () => {
  const app = "Gewicht\n82.40kg\nHoog\nBMI\n25.4\nTe hoog\nLichaamsvet\n21.5%\nVetmassa\n17.7kg\nSpiersnelheid\n70.0%\nSpiermassa\n61.0kg\n" +
    "Skeletspier\n38.0%\nBotmassa\n3.2kg\nEiwit\n17.0%\nEiwitmassa\n14.0kg\nLichaamswater\n55.0%\nLichaamsvocht\n45.3kg\n" +
    "Onderhuids vet\n18.0%\nVisceraal vet\n11.0\nLichaamsleeftijd\n38\nBMR\n1850kcal\nVetvrij lichaams…\n64.7kg\nIdeaal lichaams…\n71.3kg\nHartslag\n70bpm\nCardiale index\n3.0L/min/m²";
  const r = parseBodyText(app);
  assert.deepEqual(r.values, {
    weightKg: 82.4, fatPct: 21.5, fatMassKg: 17.7, muscleMassKg: 61, skeletalMusclePct: 38, boneMassKg: 3.2, proteinPct: 17,
    proteinKg: 14, waterPct: 55, waterKg: 45.3, subcutaneousFatPct: 18, visceralFat: 11, metabolicAge: 38, bmrKcal: 1850,
    fatFreeMassKg: 64.7, heartRateBpm: 70, cardiacIndex: 3,
  });
  // A body analysis report: decimal commas, weight repeated in the header, kg vs % picks the field.
  const report = "Lengte 180 cm Leeftijd 36 Gewicht 82 kg Gewicht 82,0 kg 60,0 kg - 81,0 kg Lichaamsvet 21,0 % Lichaamsvet massa 17,2 kg " +
    "Vetvrije massa 64,8 kg Spiermassa 61,5 kg Visceraal vet 9 BMI 25,3 Skeletspiermassa 36,0 kg Metabolische leeftijd 35 ECW 18,0 kg ICW 27,0 kg ECW/TBW 40,0 %";
  const p = parseBodyText(report).values;
  assert.equal(p.weightKg, 82);
  assert.equal(p.fatPct, 21);
  assert.equal(p.fatMassKg, 17.2);
  assert.equal(p.skeletalMuscleKg, 36);
  assert.equal(p.ecwKg, 18);
  assert.equal(p.icwKg, 27);
  assert.equal(p.metabolicAge, 35);
  assert.equal(parseBodyText("niets bruikbaars").found, 0);
});

test("body API: summary per period and journal entries keep body values", async () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-body-"));
  const db = openDb(join(dir, "t.db"));
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: TZ, authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, llu: null, access: null, mcp: null,
  };
  const app = createApp(db, cfg);
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const write = (method: string, p: string, body: unknown) =>
    fetch(url(p), { method, headers: { "X-Glidepath-Action": "1", Origin: url(""), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal((await write("PUT", "/api/v1/settings", { profile })).status, 200);
    const made = await write("POST", "/api/v1/journal", { kind: "weight", date: "2026-12-10", time: "07:00", weightKg: 81, fatPct: 20, visceralFat: 9, device: "Weegschaal thuis" });
    assert.equal(made.status, 201);
    assert.equal((await write("POST", "/api/v1/journal", { kind: "blood_pressure", date: "2026-12-10", time: "07:05", systolic: 126, diastolic: 79 })).status, 201);
    const s = (await (await fetch(url("/api/v1/body?from=2026-12-01&to=2026-12-11"))).json()) as any;
    assert.equal(s.latest.values.bmi, 25);
    assert.equal(s.latest.device, "Weegschaal thuis");
    assert.equal(s.bloodPressure.readings[0].systolic, 126);
    assert.equal(s.profile.age, 36);
    assert.equal((await fetch(url("/api/v1/body?from=2026-12-11&to=2026-12-01"))).status, 400);
    assert.equal((await fetch(url("/js/views/body.js"))).status, 200);
    assert.equal((await fetch(url("/js/body-parse.js"))).status, 200);
  } finally {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
