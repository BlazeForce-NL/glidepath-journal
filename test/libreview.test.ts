import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLibreView, LibreViewFormatError, parseDecimal } from "../src/importers/libreview.ts";
import { libreCsv, NL_HEADER } from "./helpers.ts";

const TZ = "Europe/Amsterdam";

test("parses historic and scan readings as separate series with decimal comma", () => {
  const p = parseLibreView(
    libreCsv([
      { ts: "11-12-2026 18:00", type: 0, historic: "7,4" },
      { ts: "11-12-2026 18:00", type: 1, scan: "7,6" },
      { ts: "11-12-2026 18:15", type: 0, historic: "8,1" },
    ]),
    TZ,
  );
  assert.equal(p.locale, "nl");
  assert.deepEqual(p.units, { historic: "mmol/L", scan: "mmol/L" });
  assert.equal(p.readings.length, 3);
  const [h1, s1] = p.readings;
  assert.equal(h1?.series, "historic");
  assert.equal(h1?.valueMmolL, 7.4);
  assert.equal(s1?.series, "scan");
  assert.equal(s1?.valueMmolL, 7.6);
  // Same minute, different series: two records, not duplicates.
  assert.notEqual(h1?.sourceKey, s1?.sourceKey);
  assert.equal(new Date(h1!.measuredAtUtc).toISOString(), "2026-12-11T17:00:00.000Z");
  assert.equal(h1?.localTimestamp, "11-12-2026 18:00");
  assert.equal(h1?.timeZone, TZ);
});

test("metadata line 1 (with account holder name) is never part of a record", () => {
  const p = parseLibreView(libreCsv([{ ts: "11-12-2026 18:00", type: 0, historic: "7,4" }]), TZ);
  const all = JSON.stringify(p);
  assert.ok(!all.includes("Test Persoon"));
});

test("non-glucose record types are kept as raw records only", () => {
  const p = parseLibreView(
    libreCsv([
      { ts: "11-12-2026 08:00", type: 4, longActing: "10", note: "x" },
      { ts: "11-12-2026 09:00", type: 6, note: "Training" },
      { ts: "11-12-2026 09:00", type: 5 },
    ]),
    TZ,
  );
  assert.equal(p.records.length, 3);
  assert.equal(p.readings.length, 0);
  assert.deepEqual(p.records.map((r) => r.recordKind), ["long_acting_insulin", "note", "food"]);
});

test("exact duplicate rows share a key; same minute with different content does not", () => {
  const p = parseLibreView(
    libreCsv([
      { ts: "11-12-2026 18:01", type: 1, scan: "7,0" },
      { ts: "11-12-2026 18:01", type: 1, scan: "7,0" },
      { ts: "11-12-2026 18:01", type: 1, scan: "7,1" },
    ]),
    TZ,
  );
  const keys = p.records.map((r) => r.sourceKey);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
});

test("DST edge cases are converted and flagged", () => {
  const p = parseLibreView(
    libreCsv([
      { ts: "29-03-2026 02:30", type: 0, historic: "6,0" },
      { ts: "25-10-2026 02:30", type: 0, historic: "6,0" },
      { ts: "25-10-2026 03:30", type: 0, historic: "6,0" },
    ]),
    TZ,
  );
  assert.deepEqual(p.readings.map((r) => r.tzResolution), ["nonexistent", "ambiguous", "exact"]);
});

test("bad rows are reported with line numbers and skipped", () => {
  const p = parseLibreView(
    libreCsv([
      { ts: "2026-12-11 18:00", type: 0, historic: "7,4" },
      { ts: "31-02-2026 18:00", type: 0, historic: "7,4" },
      { ts: "11-12-2026 18:00", type: 0, historic: "7,4" },
    ]),
    TZ,
  );
  assert.equal(p.rejected.length, 2);
  assert.equal(p.rejected[0]?.line, 3);
  assert.equal(p.readings.length, 1);
});

test("non-numeric and implausible glucose values are kept raw but produce no reading", () => {
  const p = parseLibreView(
    libreCsv([
      { ts: "11-12-2026 18:00", type: 1, scan: "LO" },
      { ts: "11-12-2026 18:01", type: 1, scan: "99,0" },
    ]),
    TZ,
  );
  assert.equal(p.records.length, 2);
  assert.equal(p.readings.length, 0);
  assert.equal(p.warnings.length, 2);
});

test("mg/dL is converted explicitly and the source unit kept", () => {
  const header = NL_HEADER.map((h) => h.replace("glucose mmol/l", "glucose mg/dl").replace("Glucose mmol/l", "Glucose mg/dl"));
  const p = parseLibreView(libreCsv([{ ts: "11-12-2026 18:00", type: 0, historic: "126" }], header), TZ);
  assert.equal(p.readings[0]?.sourceUnit, "mg/dL");
  assert.equal(p.readings[0]?.valueMmolL, 7); // one decimal, same rule as LibreLinkUp (review GP-008)
});

test("unknown unit is refused", () => {
  const header = NL_HEADER.map((h) => h.replace("glucose mmol/l", "glucose"));
  assert.throws(() => parseLibreView(libreCsv([], header), TZ), LibreViewFormatError);
});

test("English export is refused until its date order is verified", () => {
  const header = [...NL_HEADER];
  header[2] = "Device Timestamp";
  assert.throws(() => parseLibreView(libreCsv([], header), TZ), /English LibreView export/);
});

test("parseDecimal", () => {
  assert.equal(parseDecimal("7,4"), 7.4);
  assert.equal(parseDecimal("7.4"), 7.4);
  assert.equal(parseDecimal("12"), 12);
  assert.equal(parseDecimal("1.234,5"), null);
  assert.equal(parseDecimal(""), null);
});
