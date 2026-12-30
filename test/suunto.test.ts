import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSuunto, SuuntoFormatError } from "../src/importers/suunto.ts";
import { suuntoJson } from "./helpers.ts";

test("converts HR from Hz to bpm and keeps the source value", () => {
  const a = parseSuunto(suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 60, hrHz: () => 2.5 }));
  assert.equal(a.hr.length, 61);
  assert.equal(a.hr[0]?.bpm, 150);
  assert.equal(a.hr[0]?.sourceValue, 2.5);
  assert.equal(a.utcOffsetMinutes, 60);
  assert.equal(new Date(a.startUtc).toISOString(), "2026-12-11T18:00:00.000Z");
  assert.equal(a.durationS, 60);
  assert.equal(a.hrMaxGapS, 1);
});

test("supports nested suunto/sml samples", () => {
  const a = parseSuunto(suuntoJson({ start: "2026-12-06T09:00:00.000+01:00", durationS: 10, hrHz: () => 2, nested: true }));
  assert.equal(a.hr.length, 11);
  assert.equal(a.hr[0]?.bpm, 120);
});

test("keeps samples with duplicate timestamps and counts them", () => {
  const a = parseSuunto(
    suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 20, hrHz: () => 2, duplicateEvery: 5 }),
  );
  assert.equal(a.hrDuplicateTimes, 5);
  assert.equal(a.hr.length, 26);
});

test("no GPS coordinates or serial numbers in the normalized output", () => {
  const a = parseSuunto(suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 30, hrHz: () => 2 }));
  const out = JSON.stringify({ ...a, hr: [] });
  assert.ok(!/Latitude|Longitude|012345678901|XX123|SerialNumber/.test(out), out);
  assert.equal(a.deviceModel, "Suunto Vertical");
});

test("activity identity is stable for the same workout", () => {
  const json = suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 30, hrHz: () => 2 });
  assert.equal(parseSuunto(json).sourceKey, parseSuunto(json).sourceKey);
});

test("implausible HR is dropped and counted", () => {
  const a = parseSuunto(
    suuntoJson({ start: "2026-12-11T19:00:00.000+01:00", durationS: 4, hrHz: (i) => (i === 2 ? 9.9 : 2) }),
  );
  assert.equal(a.hrRejected, 1);
  assert.equal(a.hr.length, 4);
});

test("rejects files that are not a DeviceLog", () => {
  assert.throws(() => parseSuunto("{}"), SuuntoFormatError);
  assert.throws(() => parseSuunto("not json"), SuuntoFormatError);
});
