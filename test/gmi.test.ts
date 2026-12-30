/** The GMI headline: when it may be good news, its course and the agreed target. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { changeCare } from "../src/care.ts";
import { seedReference } from "../src/reference.ts";
import { getSettings, updateSettings } from "../src/settings.ts";
import { importFile } from "../src/importers/index.ts";
import { gmiStory } from "../src/analytics/gmi.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const tz = "Europe/Amsterdam", today = "2026-12-23", now = localStartUtc(today, tz, 12 * 60);

/** `days` days up to today at noon; `value` gives the reading, null leaves a gap. */
function setup(t: TestContext, days: number, value: (daysAgo: number, minute: number) => number | null) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-gmi-")), db = openDb(join(dir, "t.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  seedReference(db);
  const rows: Row[] = [];
  for (let ago = days - 1; ago >= 0; ago--) {
    const [y, m, d] = addDays(today, -ago).split("-");
    for (let minute = 0; minute < (ago ? 1440 : 720); minute += 15) {
      const v = value(ago, minute);
      if (v !== null) rows.push({ ts: `${d}-${m}-${y} ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, type: 0, historic: v.toFixed(1).replace(".", ",") });
    }
  }
  const file = join(dir, "libre.csv");
  writeFileSync(file, libreCsv(rows));
  importFile(db, file, { timeZone: tz, rawDir: join(dir, "raw") });
  const story = () => gmiStory({ db, tz, settings: getSettings(db) }, addDays(today, -14), today, now);
  return { db, story };
}

test("good news needs all three: GMI, time in range and few lows", (t) => {
  const good = setup(t, 20, () => 7).story();
  assert.equal(good.state, "all");
  assert.deepEqual([good.current!.from, good.current!.to, good.current!.days], ["2026-12-09", "2026-12-22", 14]);
  assert.equal(good.streak, good.trend.length);
});

test("a low GMI that comes with lows is never a success", (t) => {
  const { story, db } = setup(t, 20, (_, m) => (m < 90 ? 3.5 : 7)); // 6.25% below 3.9
  const s = story();
  assert.ok(s.current!.gmiOk && s.current!.tirOk);
  assert.equal(s.state, "lows");
  assert.equal(s.streak, 0);
  updateSettings(db, { low: 3.2 });
  assert.equal(story().state, "lows", "a personal limit does not switch the check off");
  // 2% below 3.9 is within the limit, but all of it is below 3.0.
  assert.equal(setup(t, 20, (_, m) => (m < 30 ? 2.8 : 7)).story().state, "lows");
});

test("swings and a GMI above the limit get their own message", (t) => {
  assert.equal(setup(t, 20, (_, m) => (m < 480 ? 11 : 6)).story().state, "swings");
  const high = setup(t, 20, () => 9.5).story();
  assert.equal(high.state, "above");
  assert.deepEqual(high.target, { value: 53, own: false });
});

test("the agreed HbA1c target replaces the general limit", (t) => {
  const { db, story } = setup(t, 20, () => 8); // GMI 50.4
  assert.equal(story().state, "all");
  changeCare(db, tz, { action: "save", kind: "target", item: "hba1c", value: 48, date: today }, now);
  assert.deepEqual(story().target, { value: 48, own: true });
  assert.equal(story().state, "above");
  changeCare(db, tz, { action: "save", kind: "lab", item: "hba1c", value: 55, date: "2026-11-03" }, now);
  assert.deepEqual(story().lab, { date: "2026-11-03", value: 55 });
});

test("the course holds only well-measured windows, and the change compares windows at least a week apart", (t) => {
  const s = setup(t, 45, (ago) => (ago > 22 ? 9 : 7)).story();
  assert.equal(s.trend.at(-1)!.date, "2026-12-22");
  assert.equal(s.change!.since, "2026-11-24");
  assert.ok(Math.abs(s.change!.mmolMol + 2 * 4.70587) < 0.5);
  const short = setup(t, 7, () => 7).story();
  assert.deepEqual([short.state, short.current, short.trend.length, short.change, short.measured.days], ["wait", null, 0, null, 6]);
});
