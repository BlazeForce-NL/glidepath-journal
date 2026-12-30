import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Use the browser's real catalogues, unit conversion and number formatters.
const client = (name: string) => import(`../public/js/${name}.js`);
const { initI18n } = await client("i18n");
const { nextDaySummary, phaseFood, bolusText } = await client("workout-labels");

async function setLanguage(language: string, glucoseUnit: string) {
  const saved = new Map(["fetch", "localStorage", "document"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const fetch = async (path: string) => ({
    ok: true, json: () => JSON.parse(readFileSync(new URL("../public" + path, import.meta.url), "utf8")),
  });
  try {
    Object.defineProperties(globalThis, {
      fetch: { configurable: true, value: fetch },
      document: { configurable: true, value: { documentElement: {} } },
      localStorage: { configurable: true, value: { setItem() {} } },
    });
    await initI18n({ language, glucoseUnit });
  } finally {
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else Reflect.deleteProperty(globalThis, k);
    }
  }
}

test("workout summary shows the supplied calendar day, personal range and missing data independently", async () => {
  await setLanguage("nl", "mmol");
  const day = { date: "2026-03-29", inRange: 0.86, training: false };
  const limits = { low: 4.2, high: 9.5 };
  const summary = nextDaySummary(day, limits);
  assert.equal(summary.value, "86%");
  assert.match(summary.date, /29 mrt/);
  assert.equal(summary.range, "4,2–9,5 mmol/L");
  assert.equal(summary.note, "");
  const empty = nextDaySummary({ ...day, inRange: null, training: true }, limits);
  assert.equal(empty.value, "–");
  assert.match(empty.note, /Onvoldoende meetgegevens.*getraind/);
  assert.equal(nextDaySummary({ ...day, inRange: 0 }, limits).value, "0%");
  await setLanguage("en", "mgdl");
  const english = nextDaySummary(day, { low: 3.9, high: 10 });
  assert.equal(english.range, "70–180 mg/dL");
  assert.match(english.date, /Next day.*29 Mar/);
});

test("workout intake distinguishes absent, incomplete, explicitly zero and estimated entries", async () => {
  await setLanguage("nl", "mmol");
  assert.equal(phaseFood({ grams: null, missing: 0 }), "Geen registratie");
  assert.equal(phaseFood({ grams: null, missing: 1 }), "1 registratie zonder hoeveelheid");
  assert.equal(phaseFood({ grams: null, missing: 2 }), "2 registraties zonder hoeveelheid");
  assert.equal(phaseFood({ grams: 0 }), "0 g");
  assert.equal(phaseFood({ grams: 22.5, estimated: 1 }), "22,5 g (geschat)");
  assert.equal(phaseFood({ grams: 19, missing: 1 }), "Minstens 19 g · 1 onvolledige registratie");
  assert.equal(bolusText(null), "Onbekend");
  assert.equal(bolusText(0), "0,0 EH");
  await setLanguage("en", "mgdl");
  assert.match(phaseFood({ grams: 7, estimated: 1, missing: 2 }), /At least 7 g \(estimated\).*2 incomplete entries/);
  assert.equal(bolusText(null), "Unknown");
});
