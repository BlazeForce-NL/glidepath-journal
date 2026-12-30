import { test } from "node:test";
import assert from "node:assert/strict";
import { currentTrend, recentChanges, trendForRate } from "../src/analytics/live-insights.ts";
import { getSettings, SettingsError, updateSettings, type Settings } from "../src/settings.ts";
import { openDb } from "../src/db.ts";

const client = "../public/js/change-context.js";
const { changeContext, neutralBand, guideLines } = await import(client);
const range = { low: 3.9, high: 10 };
const minute = 60_000;

function context(start: number, end: number, minutes = 5, limits: Partial<Settings> = range) {
  const delta = end - start;
  return changeContext(end, { delta, trend: trendForRate(delta / minutes) }, limits);
}

test("the same quick drop can head towards the range, stay midrange or reach its lower edge", () => {
  assert.deepEqual(context(11.7, 10.7), { start: 11.7, tone: "teal", reason: "toward" });
  assert.deepEqual(context(8, 7), { start: 8, tone: "neutral", reason: "inside" });
  assert.deepEqual(context(6, 5), { start: 6, tone: "red", reason: "nearLow" });
  assert.deepEqual(context(5, 4), { start: 5, tone: "red", reason: "nearLow" });
  assert.equal(context(5, 4, 30).tone, "amber");
  assert.equal(context(6.6, 6.6).tone, "neutral");
  assert.equal(context(6.6, 6.2).tone, "neutral");
});

test("outside, returning, boundary and overshoot cases keep the latest value in context", () => {
  assert.equal(context(3.2, 3.8).tone, "red");
  assert.equal(context(3.2, 3.8).reason, "below");
  assert.equal(context(3.6, 3.9).reason, "back");
  assert.equal(context(10.6, 10).reason, "back");
  assert.equal(context(10, 9.4).reason, "nearHigh");
  assert.equal(context(3.9, 4.2).reason, "nearLow");
  assert.equal(context(10.6, 10.6).tone, "amber");
  assert.equal(context(4.5, 3.9).tone, "red");
  assert.equal(context(9.4, 10).tone, "red");
  assert.equal(context(10, 10.9).tone, "red");
  assert.equal(context(9.1, 9.5).tone, "amber");
  assert.equal(context(10.3, 4.3, 30).reason, "nearLow");
  assert.equal(context(3.8, 9.8, 30).reason, "nearHigh");
});

test("the neutral zone includes both edges and applies regardless of speed, start or interval", () => {
  assert.deepEqual(neutralBand(range), { from: 5.4, to: 9 });
  for (const end of [5.4, 7.7, 9]) {
    for (const start of [3.8, 5, 7.2, 7.7, 8.2, 9, 12]) {
      for (const minutes of [5, 15, 30, 60]) assert.equal(context(start, end, minutes).tone, "neutral");
    }
  }
  assert.equal(context(6.3, 5.3).tone, "red");
  assert.equal(context(8.1, 9.1).tone, "red");
  assert.equal(context(10.2, 9).reason, "back");
  assert.deepEqual(neutralBand({ low: 4.1, high: 9.7, changeLowMargin: 1.3, changeHighMargin: 0.6 }), { from: 5.4, to: 9.1 });
});

test("the visual margins are configurable independently of the targets", () => {
  assert.equal(context(8.9, 8.3, 5, { low: 4, high: 8 }).reason, "toward");
  assert.equal(context(8.9, 8.3, 5, range).reason, "inside");
  assert.equal(context(5.8, 4.8, 5, { low: 4, high: 8 }).reason, "nearLow");
  const limits = { low: 4, high: 8, changeLowMargin: 0.9, changeHighMargin: 0 };
  assert.equal(context(5.9, 4.9, 5, limits).reason, "inside");
  assert.equal(context(7, 8, 5, limits).tone, "neutral");
  assert.equal(context(6.3, 5.3, 5, { low: 4, high: 14 }).reason, "nearLow");
  assert.equal(neutralBand({ ...limits, changeLowMargin: -1 }), null);
  assert.equal(neutralBand({ ...limits, changeHighMargin: 3.1 }), null);
});

test("settings persist display margins separately, support old ranges and reject overlap atomically", () => {
  const db = openDb(":memory:");
  try {
    const before = getSettings(db);
    assert.deepEqual(neutralBand(before), { from: 5.4, to: 9 });
    const narrow = getSettings(db, { low: 6, high: 8 });
    assert.deepEqual(neutralBand(narrow), { from: 6, to: 8 });
    updateSettings(db, { changeLowMargin: 0.7, changeHighMargin: 0 });
    const after = getSettings(db);
    assert.deepEqual(after, { ...before, changeLowMargin: 0.7, changeHighMargin: 0 });
    assert.deepEqual(neutralBand(after), { from: 4.6, to: 10 });
    for (const changeLowMargin of [-1, null, "1", NaN, 6.1, 6.2]) {
      assert.throws(() => updateSettings(db, { changeLowMargin }), SettingsError);
    }
    assert.throws(() => updateSettings(db, { low: 5, high: 8, changeHighMargin: 2.3 }), SettingsError);
    assert.deepEqual(getSettings(db), after);
    updateSettings(db, { low: 4, high: 9, changeLowMargin: 1, changeHighMargin: 1.25 });
    assert.deepEqual(neutralBand(getSettings(db)), { from: 5, to: 7.75 });
  } finally { db.close(); }
});

test("the dashed chart lines move without touching the target range and never hide a low", () => {
  const db = openDb(":memory:");
  try {
    const before = getSettings(db);
    assert.deepEqual(guideLines(before), { low: 3.9, high: 10 });
    updateSettings(db, { lineHigh: 15 });
    const after = getSettings(db);
    assert.deepEqual(after, { ...before, lineHigh: 15 });
    assert.deepEqual(guideLines(after), { low: 3.9, high: 15 });
    assert.deepEqual(neutralBand(after), neutralBand(before));
    for (const patch of [{ lineLow: 3.8 }, { lineLow: 15 }, { lineHigh: 3.9 }, { lineHigh: 26 }, { lineHigh: "15" }, { lineHigh: NaN }])
      assert.throws(() => updateSettings(db, patch), SettingsError);
    updateSettings(db, { lineLow: 4.5 });
    assert.throws(() => updateSettings(db, { low: 4.6 }), SettingsError);
    assert.deepEqual(guideLines(getSettings(db)), { low: 4.5, high: 15 });
    updateSettings(db, { lineLow: null, lineHigh: null });
    assert.deepEqual(getSettings(db), before);
    // Without its own value a line follows the limit.
    updateSettings(db, { high: 9 });
    assert.deepEqual(guideLines(getSettings(db)), { low: 3.9, high: 9 });
  } finally { db.close(); }
});

test("main arrow and all four comparisons use their own observed windows", () => {
  const values = [11, 12, 11.2, 11.5, 12.5, 14, 15];
  const end = 60 * minute;
  const rows = [0, 5, 10, 15, 30, 45, 60].map((m, i) => ({ t: end - m * minute, v: values[i]! })).reverse();
  const main = currentTrend(rows, end, 5 * minute);
  assert.equal(main.trend, "stable");
  assert.equal(main.trendMinutes, 10);
  const changes = recentChanges(rows, end, 5 * minute);
  assert.deepEqual(changes.map(c => c.trend), ["falling_fast", "stable", "stable", "falling"]);
  assert.deepEqual(changes.map(c => changeContext(11, c, range).start), [12, 11.5, 12.5, 15]);
  assert.ok(changes.every(c => changeContext(11, c, range).tone === "teal"));
  const sparse = rows.filter(r => r.t !== 55 * minute);
  assert.equal(changeContext(11, recentChanges(sparse, end, minute)[0], range), null);
  assert.equal(currentTrend(rows, end + 6 * minute, 5 * minute).trendMinutes, null);
  assert.ok(recentChanges(rows, end + 6 * minute, 5 * minute).every(c => !changeContext(11, c, range)));
  assert.equal(changeContext(NaN, changes[0], range), null);
  assert.equal(changeContext(11, changes[0], { low: 8, high: 8 }), null);
});
