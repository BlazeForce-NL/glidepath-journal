/** Leven: plans, supplies, the emergency card, highlights and calendar files. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { seedReference } from "../src/reference.ts";
import { getSettings } from "../src/settings.ts";
import { importFile } from "../src/importers/index.ts";
import { createEntry, parseEntryBody } from "../src/journal.ts";
import { changeLife, highlights, lifeCalendar, lifeOverview, lifeToday } from "../src/life.ts";
import { changeCare } from "../src/care.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const tz = "Europe/Amsterdam", first = "2026-11-02", today = "2026-12-07", now = localStartUtc(today, tz, 21 * 60);
const at = (date: string, hour: number) => localStartUtc(date, tz, hour * 60);

/** Flat 6.0; evenings (18-22 h) at 8.0; the evening of 5 December reaches 12 and the night after it 3.5. */
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-life-")), db = openDb(join(dir, "t.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  seedReference(db);
  const rows: Row[] = [];
  for (let date = first; date <= today; date = addDays(date, 1)) {
    const [y, m, d] = date.split("-");
    for (let q = 0; q < 96 && !(date === today && q >= 84); q++) {
      const hour = q / 4, evening = hour >= 18 && hour < 22;
      const v = date === "2026-12-05" && evening ? 12 : date === "2026-12-06" && hour >= 2 && hour < 3 ? 3.5 : evening ? 8 : 6;
      rows.push({ ts: `${d}-${m}-${y} ${String(Math.floor(hour)).padStart(2, "0")}:${String((q % 4) * 15).padStart(2, "0")}`, type: 0, historic: v.toFixed(1).replace(".", ",") });
    }
  }
  const file = join(dir, "libre.csv");
  writeFileSync(file, libreCsv(rows));
  importFile(db, file, { timeZone: tz, rawDir: join(dir, "raw") });
  const ctx = { db, tz, settings: getSettings(db) };
  const change = (b: Record<string, unknown>, when = now) => changeLife(ctx, b, when).id!;
  const plan = (b: Record<string, unknown>) => change({ action: "plan", kind: "dinner", title: "Etentje", date: "2026-12-05", until: "2026-12-05", time: "18:00", untilTime: "22:00", items: [], ...b });
  return { db, dir, ctx, change, plan };
}

test("a plan is compared with usual evenings, and its lesson returns with the next one of that kind", (t) => {
  const { db, ctx, change, plan } = setup(t);
  const dinner = plan({ items: [{ text: "Druivensuiker", done: true }] });
  assert.equal(lifeToday(ctx, now).review!.id, dinner);
  change({ action: "review", id: dinner, joy: 5, worked: "Gewandeld", nextTime: "Eerder eten" });
  assert.equal(lifeToday(ctx, now).review, null);
  // One tap saves without notes; skipping only closes the question.
  const skipped = plan({ kind: "busy", title: "Beurs", date: "2026-12-06", until: "2026-12-06" });
  change({ action: "review", id: skipped, joy: null });
  assert.equal(lifeToday(ctx, now).review, null);
  assert.equal(lifeOverview(ctx, now).past.find((p) => p.id === skipped)!.joy, null);
  change({ action: "removePlan", id: skipped });
  const next = plan({ title: "Kerstdiner", date: "2026-12-12", until: "2026-12-12" });
  plan({ kind: "party", title: "Borrel", date: "2026-12-13", until: "2026-12-14", untilTime: "01:00" });
  const d = lifeOverview(ctx, now), past = d.past[0]!;
  assert.deepEqual([past.during!.min, past.during!.max, past.during!.tir], [12, 12, 0]);
  assert.deepEqual([past.after!.min, past.after!.belowLow], [3.5, true]);
  assert.deepEqual([past.usual!.n, past.usual!.max, past.usual!.tir, past.usual!.lows], [28, 8, 1, 0]);
  const [coming, party] = d.upcoming;
  assert.equal(coming!.id, next);
  assert.equal(coming!.before[0]!.nextTime, "Eerder eten");
  // The evening of the plan itself is not a usual evening.
  assert.equal(coming!.usual!.n, 27);
  assert.deepEqual(party!.before, []);
  assert.deepEqual(d.lists.dinner, ["Druivensuiker"]);
  const flu = { kind: "symptom", date: "2026-11-20", text: "Griep", condition: "illness", allDay: true, until: "2026-11-22" };
  createEntry(db, parseEntryBody(flu, tz, now), tz, now);
  assert.equal(lifeOverview(ctx, now).upcoming[0]!.usual!.n, 24);
});

test("nothing is claimed about a plan without enough readings or before it is over", (t) => {
  const { ctx, change, plan } = setup(t);
  plan({ date: "2026-10-20", until: "2026-10-20" });
  const old = lifeOverview(ctx, now).past[0]!;
  assert.deepEqual([old.during, old.after, old.usual!.tir], [null, null, null]);
  const running = plan({ date: today, until: today, time: "20:00", untilTime: "23:00" });
  assert.equal(lifeToday(ctx, now).next!.id, running);
  assert.throws(() => change({ action: "review", id: running, joy: 5 }), /voorbij/);
  const later = lifeOverview(ctx, at(today, 23) + 1).past.find((p) => p.id === running)!;
  assert.equal(later.after, null);
});

test("supplies count down from the last count, add deliveries and are set against a trip", (t) => {
  const { ctx, change, plan } = setup(t);
  const sensor = change({ action: "supply", name: "Sensoren", count: 2, lastsDays: 14, orderDays: 14 }, at("2026-11-28", 12));
  const get = (when = now) => lifeOverview(ctx, when).supplies[0]!;
  assert.deepEqual([get().daysLeft, get().runsOut, get().orderBy, get().state], [19, "2026-12-26", "2026-12-12", "ok"]);
  assert.equal(get(at("2026-12-12", 9)).state, "order");
  assert.equal(get(at("2026-12-26", 9)).state, "empty");
  assert.deepEqual(lifeToday(ctx, now).supplies, []);
  assert.equal(lifeToday(ctx, at("2026-12-13", 9)).supplies[0]!.daysLeft, 13);
  const trip = plan({ kind: "trip", title: "Reis", date: "2026-12-10", until: "2026-12-24", time: null, untilTime: null });
  const needs = () => lifeOverview(ctx, now).upcoming.find((p) => p.id === trip)!.supplies[0]!;
  assert.deepEqual([needs().need, needs().double, needs().state], [2, 4, "short"]);
  change({ action: "received", id: sensor, count: 1 });
  assert.deepEqual([get().daysLeft, needs().state], [33, "tight"]);
  change({ action: "received", id: sensor, count: 2 });
  assert.equal(needs().state, "enough");
  assert.throws(() => change({ action: "supply", name: "X", count: 1, lastsDays: 0, orderDays: 14 }), /tussen/);
});

test("the sick day agreement shows up on Today only while illness is logged, exactly as written", (t) => {
  const { db, ctx, change } = setup(t);
  change({ action: "card", fields: { contactName: "Sam", contactPhone: "+31 6 12345678" }, insulin: true, agreements: { sick: "Bel de praktijk" } });
  assert.equal(lifeToday(ctx, now).sick, null);
  createEntry(db, parseEntryBody({ kind: "symptom", date: "2026-12-06", text: "Griep", condition: "illness", allDay: true, ongoing: 1 }, tz, now), tz, now);
  assert.deepEqual([lifeToday(ctx, now).ill, lifeToday(ctx, now).sick], [true, "Bel de praktijk"]);
  assert.throws(() => change({ action: "card", fields: { contactPhone: "bel mama" }, insulin: true, agreements: {} }), /telefoonnummer/);
  assert.throws(() => change({ action: "card", fields: { other: "x" }, insulin: true, agreements: {} }), /Onbekend/);
});

test("highlights count only measured days and never call a day with a low a good day", (t) => {
  const { ctx, change, plan } = setup(t);
  change({ action: "review", id: plan({}), joy: 4 });
  const w = highlights(ctx, "week", now);
  // 1-6 December are finished; 5 December has 16 of 96 readings high, 6 December has a low.
  assert.deepEqual([w.measuredDays, w.goalDays, w.noLowDays, w.nights, w.calmNights], [6, 5, 5, 7, 6]);
  assert.equal(w.moments[0]!.title, "Etentje");
  assert.equal(w.best!.tir, 1);
  // Ends when the evening of 5 December leaves the range.
  assert.equal(highlights(ctx, "month", now).longest!.to, at("2026-12-05", 17.75));
  assert.equal(lifeToday(ctx, now).spark!.key, "night");
  assert.equal(lifeToday(ctx, at("2026-12-06", 12)).spark, null);
});

test("calendar files hold the title and time only, escaped and folded", (t) => {
  const { ctx, change, plan } = setup(t);
  const id = String(plan({ title: "Diner; met, vrienden é" + "x".repeat(56), date: "2026-12-12", until: "2026-12-12", items: [{ text: "Insuline", done: false }] }));
  const ics = lifeCalendar(ctx, "plan", id, now)!;
  assert.match(ics, /DTSTART:20261212T170000Z\r\nDTEND:20261212T210000Z\r\n/);
  assert.ok(ics.includes("Diner\\; met\\, vrienden é"));
  assert.ok(!ics.includes("Insuline"));
  assert.ok(ics.split("\r\n").every((line) => Buffer.byteLength(line) <= 75));
  const trip = String(plan({ kind: "trip", title: "Reis", date: "2026-12-10", until: "2026-12-12", time: null, untilTime: null }));
  assert.match(lifeCalendar(ctx, "plan", trip, now)!, /DTSTART;VALUE=DATE:20261210\r\nDTEND;VALUE=DATE:20261213/);
  const s = String(change({ action: "supply", name: "Naalden", count: 1, lastsDays: 5, orderDays: 14 }));
  assert.match(lifeCalendar(ctx, "supply", s, now)!, /DTSTART;VALUE=DATE:20261207/);
  assert.equal(lifeCalendar(ctx, "check", "eyes", now), null);
  changeCare(ctx.db, tz, { action: "save", kind: "check", item: "eyes", date: "2026-01-10", nextDate: "2027-01-10" }, now);
  assert.match(lifeCalendar(ctx, "check", "eyes", now)!, /SUMMARY:Oogcontrole/);
  for (const [kind, x] of [["plan", "999"], ["plan", null], ["check", "constructor"], [null, null]] as const) assert.equal(lifeCalendar(ctx, kind, x, now), null);
});

test("plans are part of the export and disappear with a deleted period", (t) => {
  const { db, dir, ctx, change, plan } = setup(t);
  plan({});
  const keep = plan({ date: "2026-12-12", until: "2026-12-12" });
  change({ action: "supply", name: "Naalden", count: 1, lastsDays: 5, orderDays: 14 });
  assert.deepEqual([exportData(db, tz, null).tables.life_plan!.length, exportData(db, tz, null).tables.supply!.length], [2, 1]);
  const range = { from: "2026-12-05", to: "2026-12-06" };
  assert.equal(exportData(db, tz, range).tables.life_plan!.length, 1);
  deleteRange(db, tz, join(dir, "raw"), range, now);
  assert.deepEqual(lifeOverview(ctx, now).upcoming.map((p) => p.id), [keep]);
  assert.equal(lifeOverview(ctx, now).past.length, 0);
});

test("plan input is checked", (t) => {
  const { change, plan } = setup(t);
  assert.throws(() => plan({ until: "2026-12-04" }), /einde/);
  assert.throws(() => plan({ untilTime: "17:00" }), /einde/);
  assert.throws(() => plan({ untilTime: null }), /begin- en eindtijd/);
  assert.throws(() => plan({ kind: "x" }), /soort/);
  assert.throws(() => plan({ items: [{ text: "" }] }), /Lijst/);
  assert.throws(() => plan({ extra: 1 }), /Onbekend/);
  assert.throws(() => change({ action: "removePlan", id: 99 }), /Niet gevonden/);
  assert.throws(() => change({ action: "constructor" }), /Ongeldige/);
});

test("every text key the Leven screens use exists, and the card has the same lines in every language", async () => {
  const read = (f: string) => readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
  const nl = JSON.parse(read("i18n/nl/life.json")) as Record<string, unknown>;
  const find = (path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], nl);
  const prefixes = { L: "", S: "supply.", H: "best.", C: "card." } as Record<string, string>;
  for (const f of ["life", "life-more", "life-card"]) for (const m of read(`js/views/${f}.js`).matchAll(/\b([LSHC])\("([\w.]+)"[,)]/g)) assert.notEqual(find(prefixes[m[1]!]! + m[2]!), undefined, m[2]);
  const block = /const CARD = \{([\s\S]*?)\n\};/.exec(read("js/views/life-card.js"))![1]!;
  for (const key of ["title", "insulin", "why", "awake", "call", "never", "contact", "treatment", "allergies"]) assert.equal([...block.matchAll(new RegExp(`\\b${key}: "`, "g"))].length, 6, key);
});

test("the light theme's teal text is readable on every pale background it is used on", () => {
  const css = readFileSync(new URL("../public/style.css", import.meta.url), "utf8");
  const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((a, x, i) => a + x * [0.2126, 0.7152, 0.0722][i]!, 0);
  for (const name of ["teal-dark", "r-in"]) {
    const ink = new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(css)![1]!;
    // Card, page, notice and the tinted pills.
    for (const paper of ["#ffffff", "#f3f6f7", "#f3ecdd", "#dfefed", "#daedeb"]) assert.ok((light(paper) + 0.05) / (light(ink) + 0.05) >= 4.5, `${name} on ${paper}`);
  }
});
