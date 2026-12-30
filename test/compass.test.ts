/** Compass, care records and personal experiments. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { seedReference, saveMeal } from "../src/reference.ts";
import { getSettings } from "../src/settings.ts";
import { importFile } from "../src/importers/index.ts";
import { createEntry, parseEntryBody } from "../src/journal.ts";
import { MOMENTS, saveEntry } from "../src/logbook.ts";
import { createLogRemoval } from "../src/moment-removal.ts";
import { athleteChange } from "../src/athlete.ts";
import { changeCare, careOverview, labResults, recentMedication, recentStrength } from "../src/care.ts";
import { changeTrial, drawSequence, nextVariant, trialOverview } from "../src/trials.ts";
import { compass } from "../src/analytics/compass.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { libreCsv, type Row } from "./helpers.ts";

const tz = "Europe/Amsterdam", MIN = 60_000;
const first = "2026-11-02", today = "2026-12-07", now = localStartUtc(today, tz, 21 * 60);

/** Five weeks of quarter-hour glucose: flat 6.0 with a lunch bump of 4 (even days) or 1.5 mmol/L (odd days). */
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-compass-"));
  const db = openDb(join(dir, "t.db"));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  seedReference(db);
  const rows: Row[] = [];
  for (let i = 0; addDays(first, i) <= today; i++) {
    const [y, m, d] = addDays(first, i).split("-");
    for (let q = 0; q < 96; q++) {
      const minute = q * 15, since = minute - 12 * 60, bump = i % 2 ? 1.5 : 4;
      if (addDays(first, i) === today && minute >= 21 * 60) break;
      const v = 6 + (since > 0 && since < 180 ? bump * Math.sin((Math.PI * since) / 180) : 0);
      rows.push({ ts: `${d}-${m}-${y} ${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`, type: 0, historic: v.toFixed(1).replace(".", ",") });
    }
  }
  const file = join(dir, "libre.csv");
  writeFileSync(file, libreCsv(rows));
  importFile(db, file, { timeZone: tz, rawDir: join(dir, "raw") });
  const ctx = { db, tz, settings: getSettings(db) };
  const lunch = (date: string) => saveEntry(db, null, { date, time: "12:00", moment: MOMENTS[1], carbsExtra: 40, note: "Testlunch" }, tz, now);
  const journal = (b: Record<string, unknown>) => createEntry(db, parseEntryBody(b, tz, now), tz, now);
  return { db, dir, ctx, lunch, journal };
}

test("compass separates available dates, illness, poor coverage and open days", t=>{
  const {db,ctx,journal}=setup(t);
  const yesterday=addDays(today,-1), gap=addDays(today,-2);
  journal({kind:"symptom",condition:"illness",date:yesterday,allDay:true,text:"Test"});
  db.prepare("DELETE FROM glucose_reading WHERE measured_at_utc>=? AND measured_at_utc<?").run(localStartUtc(gap,tz),localStartUtc(gap,tz,120));
  const result=compass(ctx,now),d=result.domains.find(x=>x.key==="glucose")!;
  assert.equal(result.calculatedAt,new Date(now).toISOString());
  assert.equal(d.lastDate,addDays(today,-3));
  assert.deepEqual(d.freshness,{latestAvailable:today,includedThrough:d.lastDate,excluded:[
    {date:gap,reason:"coverage"},{date:yesterday,reason:"illness"},{date:today,reason:"open_day"}]});
  db.exec("DELETE FROM glucose_reading");
  assert.deepEqual(compass(ctx,now).domains[0]?.freshness,{latestAvailable:null,includedThrough:null,excluded:[]});
});

test("four days of illness explain why data through yesterday counts through an earlier day, in every domain", t=>{
  const {db,ctx,journal}=setup(t);
  const last=addDays(today,-5), sick=[-4,-3,-2,-1].map(k=>addDays(today,k));
  const ids=sick.map(date=>journal({kind:"symptom",condition:"illness",date,allDay:true,text:"Test"}));
  const workout=(date:string)=>{
    const src=db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')").run("w"+date).lastInsertRowid;
    db.prepare("INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s) VALUES (?,'running',?,'',60,1800)").run(src,localStartUtc(date,tz,600));
  };
  workout(addDays(today,-6)); workout(sick[2]!);
  journal({kind:"weight",date:addDays(today,-7),time:"08:00",weightKg:80});
  journal({kind:"weight",date:sick[1]!,time:"08:00",weightKg:80.5});
  const of=(key:string)=>compass(ctx,now).domains.find(x=>x.key===key)!;
  const g=of("glucose");
  assert.equal(g.lastDate,last);
  assert.equal(g.freshness!.latestAvailable,today);
  assert.deepEqual(g.freshness!.excluded,[...sick.map(date=>({date,reason:"illness"})),{date:today,reason:"open_day"}]);
  assert.deepEqual(of("fitness").freshness,{latestAvailable:sick[2],includedThrough:addDays(today,-6),excluded:[{date:sick[2],reason:"illness"}]});
  assert.deepEqual(of("body").freshness,{latestAvailable:sick[1],includedThrough:addDays(today,-7),excluded:[{date:sick[1],reason:"illness"}]});
  assert.deepEqual(of("strength").freshness,{latestAvailable:null,includedThrough:null,excluded:[]});
  // A corrected registration counts at the next question; nothing is kept from before.
  db.exec("UPDATE journal_entry SET deleted_at=1 WHERE kind='symptom'");
  assert.equal(ids.length,4);
  assert.equal(of("glucose").lastDate,addDays(today,-1));
  assert.deepEqual(of("fitness").freshness,{latestAvailable:sick[2],includedThrough:sick[2],excluded:[]});
});

test("the drawn order is balanced per block and a run that does not count is repeated", () => {
  const s = drawSequence(5);
  assert.equal(s.length, 10);
  assert.ok(s.match(/../g)!.every((x) => x === "ab" || x === "ba"));
  assert.equal(nextVariant("abba", { a: 0, b: 0 }), "a");
  assert.equal(nextVariant("abba", { a: 0, b: 1 }), "a");
  assert.equal(nextVariant("abba", { a: 1, b: 1 }), "b");
  assert.equal(nextVariant("abba", { a: 2, b: 2 }), null);
});

test("a trial gives no verdict before enough runs, leaves out disturbed runs and freezes the outcome", (t) => {
  const { db, ctx, lunch, journal } = setup(t);
  assert.throws(() => changeTrial(ctx, { action: "start", kind: "food", title: "Lunch", a: "Brood", b: "Meer insuline", perVariant: 5 }, now), /zorgteam/);
  const id = changeTrial(ctx, { action: "start", kind: "food", title: "Lunch", a: "Wit brood", b: "Volkoren", perVariant: 5 }, localStartUtc(first, tz)).id;
  assert.throws(() => changeTrial(ctx, { action: "start", kind: "walk", title: "Lopen", a: "Zitten", b: "Wandelen", perVariant: 5 }, now), /lopende proef/);
  const link = (i: number) => changeTrial(ctx, { action: "run", id, entryId: lunch(addDays(first, i)), variant: i % 2 ? "b" : "a" }, now).id;
  const get = () => trialOverview(ctx, now).trials.find((x) => x.id === id)!;
  for (let i = 20; i < 28; i++) link(i);
  assert.equal(get().verdict, "collecting");
  assert.equal(get().difference, null);
  assert.deepEqual([get().sides.a.n, get().sides.b.n], [4, 4]);

  journal({ kind: "insulin", date: addDays(first, 28), time: "12:05", text: "Test", insulinUnits: 2, insulinType: "rapid" });
  link(28);
  const disturbed = get().runs.find((r) => r.reasons.includes("rapid_insulin"))!;
  assert.equal(disturbed.counted, false);
  assert.equal(get().sides.a.n, 4);

  const undone = link(27 + 2), entry = db.prepare("SELECT l.id,l.updated_at version FROM log_entry l JOIN trial_run r ON r.log_entry_id=l.id WHERE r.id=?").get(undone) as { id: number; version: number };
  const removal = createLogRemoval(db), token = removal.remove(entry.id, { version: entry.version }, now).undo;
  assert.equal(get().sides.b.n, 4);
  removal.restore(entry.id, token, now);
  assert.equal(get().sides.b.n, 5);
  const extra = link(30);
  const done = get();
  assert.equal(done.verdict, "b_lower");
  assert.ok(Math.abs(done.difference!.value + 2.5) < 0.2);
  assert.ok(!JSON.stringify(done).includes("sequence"));

  changeTrial(ctx, { action: "exclude", runId: extra, reason: "other_portion" }, now);
  assert.equal(get().verdict, "collecting");
  changeTrial(ctx, { action: "exclude", runId: extra, reason: null }, now);
  changeTrial(ctx, { action: "close", id, decision: "b" }, now);
  db.exec("DELETE FROM glucose_reading");
  assert.equal(get().verdict, "b_lower");
  assert.equal(get().decision, "b");
  assert.throws(() => changeTrial(ctx, { action: "unlink", runId: extra }, now), /loopt niet meer/);
});

test("meals are ranked by their own response only from three comparable times", (t) => {
  const { db, ctx } = setup(t);
  const ingredientId = Number(db.prepare("SELECT id FROM ingredient LIMIT 1").get()!.id);
  const meal = (name: string) => saveMeal(db, null, { name, items: [{ ingredientId, grams: 100 }] });
  const [high, low, rare] = [meal("Hoog"), meal("Laag"), meal("Zelden")];
  const log = (i: number, mealId: number) => saveEntry(db, null, { date: addDays(first, i), time: "12:00", mealId, portion: 1 }, tz, now);
  for (const i of [20, 22, 24]) log(i, high);
  for (const i of [21, 23, 25]) log(i, low);
  log(26, rare);
  const cards = trialOverview(ctx, now).cards;
  assert.deepEqual(cards.map((c) => [c.name, c.n, c.certainty]), [["Laag", 3, "limited"], ["Hoog", 3, "limited"], ["Zelden", 1, "few"]]);
});

test("care records keep the original on correction and never invent a target or a date", (t) => {
  const { db, ctx } = setup(t);
  const save = (b: Record<string, unknown>) => changeCare(db, tz, { action: "save", ...b }, now).id;
  const lab = () => careOverview(db, tz, now).labs.find((l) => l.test === "ldl")!;
  const id = save({ kind: "lab", item: "ldl", date: "2026-11-10", value: 25 / 10 });
  assert.equal(lab().target, null);
  assert.equal(lab().withinTarget, null);
  save({ id, kind: "lab", item: "ldl", date: "2026-11-10", value: 2.2 });
  assert.equal(lab().results.length, 1);
  assert.equal(lab().last!.value, 2.2);
  assert.equal(db.prepare("SELECT value FROM care_record WHERE id=?").get(id)!.value, 2.5);
  assert.throws(() => save({ id, kind: "lab", item: "ldl", date: "2026-11-10", value: 2 }), /intussen gewijzigd/);
  save({ kind: "target", item: "ldl", date: "2026-11-10", value: 3 });
  save({ kind: "target", item: "ldl", date: "2026-11-20", value: 2 });
  assert.equal(lab().target!.value, 2);
  assert.equal(lab().withinTarget, false);
  assert.throws(() => save({ kind: "lab", item: "ldl", date: "2026-12-30", value: 2 }), /geldige datum/);
  assert.throws(() => save({ kind: "lab", item: "ldl", date: "2026-11-10", value: 99 }), /tussen/);

  const check = (item: string) => careOverview(db, tz, now).checks.find((c) => c.item === item)!;
  assert.equal(check("eyes").state, "unknown");
  save({ kind: "check", item: "eyes", date: "2025-11-01" });
  assert.equal(check("eyes").state, "ask");
  save({ kind: "check", item: "eyes", date: "2025-11-02", nextDate: "2026-11-02" });
  assert.equal(check("eyes").state, "overdue");
  assert.equal(compass(ctx, now).action!.key, "checkup");

  athleteChange(db, tz, { action: "record", kind: "body", date: "2026-10-01", values: { hba1cMmolMol: 48 } }, now);
  assert.equal(labResults(db)[0]!.test, "hba1c");
});

test("medication and strength shortcuts only repeat what was recorded, without insulin or stopped medicines", (t) => {
  const { db, journal } = setup(t);
  const note = (text: string, state: string, date = "2026-12-01") => journal({ kind: "note", topic: "medication", state, text, date, time: "08:00" });
  note("Tablet A", "confirmed");
  note("Tablet B", "confirmed");
  note("Tablet B", "stopped", "2026-12-02");
  note("Insuline avond", "confirmed");
  assert.deepEqual(recentMedication(db, tz, now).map((m) => [m.name, m.today]), [["Tablet A", null]]);
  note("Tablet A", "skipped", today);
  assert.equal(recentMedication(db, tz, now)[0]!.today, "skipped");
  const lift = (date: string, kg: number) => athleteChange(db, tz, { action: "record", kind: "strength", date, values: { exercise: "Squat", muscle: "Benen", sets: 3, reps: 8, kg } }, now);
  lift("2026-11-20", 40);
  lift("2026-12-03", 42.5);
  assert.deepEqual(recentStrength(db, tz, now).map((s) => [s.exercise, s.kg, s.today]), [["Squat", 42.5, false]]);
});

test("the compass leaves out illness, pauses its action and says what is missing", (t) => {
  const { ctx, journal } = setup(t);
  const start = compass(ctx, now);
  const glucose = start.domains.find((d) => d.key === "glucose")!;
  assert.equal(glucose.certainty, "good");
  assert.equal(glucose.metrics[0]!.value, 1);
  assert.equal(start.domains.find((d) => d.key === "heart")!.certainty, "none");
  assert.equal(start.action!.key, "bloodPressure");
  assert.ok(start.others.some((o) => o.key === "strength"));
  journal({ kind: "symptom", condition: "illness", date: today, allDay: true, text: "Test" });
  const paused = compass(ctx, now);
  assert.equal(paused.paused, true);
  assert.equal(paused.action, null);
  assert.equal(paused.illnessDays, 1);
});

test("new records are part of the export and of deleting a period", (t) => {
  const { db, dir, ctx, lunch } = setup(t);
  changeCare(db, tz, { action: "save", kind: "lab", item: "b12", date: "2026-11-25", value: 300 }, now);
  const id = changeTrial(ctx, { action: "start", kind: "order", title: "Volgorde", a: "Brood eerst", b: "Groente eerst", perVariant: 5 }, localStartUtc("2026-11-01", tz)).id;
  changeTrial(ctx, { action: "run", id, entryId: lunch("2026-11-25"), variant: "a" }, now);
  const range = { from: "2026-11-20", to: "2026-12-01" };
  const tables = exportData(db, tz, range, now).tables;
  assert.deepEqual([tables.care_record!.length, tables.trial_run!.length, tables.trial!.length], [1, 1, 0]);
  deleteRange(db, tz, join(dir, "raw"), range, now);
  assert.equal(db.prepare("SELECT count(*) n FROM care_record").get()!.n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM trial_run").get()!.n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM trial").get()!.n, 1);
});
