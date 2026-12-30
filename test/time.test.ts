import { test } from "node:test";
import assert from "node:assert/strict";
import { localToUtc, parseOffsetMinutes } from "../src/lib/time.ts";

const TZ = "Europe/Amsterdam";

test("winter time is UTC+1", () => {
  const r = localToUtc({ year: 2026, month: 12, day: 11, hour: 19, minute: 30 }, TZ);
  assert.equal(new Date(r.utcMs).toISOString(), "2026-12-11T18:30:00.000Z");
  assert.equal(r.offsetMinutes, 60);
  assert.equal(r.resolution, "exact");
});

test("summer time is UTC+2", () => {
  const r = localToUtc({ year: 2026, month: 7, day: 1, hour: 12, minute: 0 }, TZ);
  assert.equal(new Date(r.utcMs).toISOString(), "2026-07-01T10:00:00.000Z");
  assert.equal(r.resolution, "exact");
});

test("spring forward: 02:30 does not exist on 29 March 2026", () => {
  const r = localToUtc({ year: 2026, month: 3, day: 29, hour: 2, minute: 30 }, TZ);
  assert.equal(r.resolution, "nonexistent");
  // Interpreted with the pre-transition offset (+1): 01:30 UTC, which is 03:30 local summer time.
  assert.equal(new Date(r.utcMs).toISOString(), "2026-03-29T01:30:00.000Z");
});

test("fall back: 02:30 occurs twice on 25 October 2026, earlier instant chosen", () => {
  const r = localToUtc({ year: 2026, month: 10, day: 25, hour: 2, minute: 30 }, TZ);
  assert.equal(r.resolution, "ambiguous");
  assert.equal(new Date(r.utcMs).toISOString(), "2026-10-25T00:30:00.000Z");
  assert.equal(r.offsetMinutes, 120);
});

test("times either side of a transition are exact", () => {
  assert.equal(localToUtc({ year: 2026, month: 3, day: 29, hour: 1, minute: 59 }, TZ).resolution, "exact");
  assert.equal(localToUtc({ year: 2026, month: 3, day: 29, hour: 3, minute: 0 }, TZ).resolution, "exact");
  assert.equal(localToUtc({ year: 2026, month: 10, day: 25, hour: 3, minute: 0 }, TZ).resolution, "exact");
});

test("parseOffsetMinutes", () => {
  assert.equal(parseOffsetMinutes("2026-12-11T19:00:00.000+01:00"), 60);
  assert.equal(parseOffsetMinutes("2026-12-11T19:00:00-0530"), -330);
  assert.equal(parseOffsetMinutes("2026-12-11T19:00:00Z"), 0);
  assert.equal(parseOffsetMinutes("2026-12-11T19:00:00"), null);
});
