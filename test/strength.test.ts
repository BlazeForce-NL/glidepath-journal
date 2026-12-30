/** Kracht: library, programme, sessions, Suunto link, suggestions, brakes and the coach's proposals. Synthetic data only. */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openDb, type Db } from "../src/db.ts";
import { seedReference } from "../src/reference.ts";
import { getSettings } from "../src/settings.ts";
import { createEntry, parseEntryBody } from "../src/journal.ts";
import { addDays, localStartUtc } from "../src/analytics/time.ts";
import { deleteRange, exportData } from "../src/privacy.ts";
import { changeStrength, manyMore, oneRep, sessions, proposeProgram, strengthBrakes, strengthOverview, strengthProgress, strengthRows, strengthSession, strengthToday, suggest, type SetRow } from "../src/strength.ts";
import { compare, game } from "../src/strength-game.ts";
import { byKey, EQUIPMENT, EXERCISES, SHORTS, TEMPLATES, type Item } from "../src/strength-catalogue.ts";
import { strengthTools } from "../src/mcp/strength-tools.ts";

const client = (file: string) => import("../public/js/" + file);
const { begin, defaultItem, endOf, entry, fromSession, jump, minutes, remaining, nextAt, payload, plates, ready, shorten, warmups } = await client("strength-session.js");
const { FIGURES } = await client("strength-figures.js");

const tz = "Europe/Amsterdam", today = "2026-12-08", now = localStartUtc(today, tz, 20 * 60), HOUR = 3_600_000;
const at = (date: string, hour: number) => localStartUtc(date, tz, hour * 60);

function setup(t: TestContext) {
  const db = openDb(":memory:");
  t.after(() => db.close());
  seedReference(db);
  const ctx = { db, tz, settings: getSettings(db) };
  let key = 0;
  const change = (b: Record<string, unknown>, when = now) => changeStrength(ctx, b, when) as { id: number; key: string };
  const program = (items: Record<string, unknown>[], when = at("2026-10-01", 9)) => change({ action: "program", name: "Test", days: [{ name: "A", weekday: 2, items }] }, when).id;
  const set = (exercise: string, kg: number | null, reps: number | null, o: Record<string, unknown> = {}) => ({ exercise, kg, reps, ...o });
  const log = (date: string, sets: Record<string, unknown>[], o: Record<string, unknown> = {}) =>
    change({ action: "session", key: "session-" + ++key, name: "A", start: at(date, 7), end: at(date, 8), sets, ...o }).id;
  return { db, ctx, change, program, set, log };
}
function workout(db: Db, start: number, minutes: number, o: { sport?: string; km?: number; pte?: number } = {}): number {
  db.prepare("INSERT OR IGNORE INTO import_job(id,source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES(1,'suunto_api','x','x','x','1',0,'ok')").run();
  const n = Number(db.prepare("SELECT COUNT(*) n FROM source_record").get()!.n);
  const source = db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES('suunto_api',?,1,'workout','{}')").run("w" + n).lastInsertRowid;
  return Number(db.prepare("INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,avg_hr,distance_m,pte) VALUES(?,?,?,'x',60,?,120,?,?)")
    .run(source, o.sport ?? "Crossfit", start, minutes * 60, o.km === undefined ? null : o.km * 1000, o.pte ?? null).lastInsertRowid);
}
const sets = (n: number, kg: number | null, reps: number, rir: number | null = null): SetRow[] => Array.from({ length: n }, () => ({ exercise: "x", warmup: false, kg, reps, seconds: null, rir, doneAt: null }));

test("every exercise has a drawing, known equipment, cues in two languages and a usable place in the starting programmes", () => {
  assert.equal(new Set(EXERCISES.map((e) => e.key)).size, EXERCISES.length);
  assert.deepEqual(EXERCISES.map((e) => e.key).filter((k) => !Object.hasOwn(FIGURES, k)), []);
  assert.deepEqual(Object.keys(FIGURES).filter((k) => !byKey.has(k)), []);
  for (const e of EXERCISES) {
    assert.ok(e.needs.every((k) => Object.hasOwn(EQUIPMENT, k)), e.key);
    assert.ok(e.cues.nl.length >= 3 && e.cues.nl.length === e.cues.en.length, e.key);
  }
  for (const k of Object.keys(EQUIPMENT)) assert.ok(EXERCISES.some((e) => e.needs.includes(k)), k + " has an exercise");
  assert.deepEqual(EXERCISES.filter((e) => !EXERCISES.some((x) => x !== e && x.pattern === e.pattern)).map((e) => e.key), [], "every movement has an alternative");
  for (const x of SHORTS) {
    if (!x.gear) assert.ok(x.days[0]!.slots.every(([k]) => byKey.get(k)!.needs.every((n) => n === "mat")), x.key + " needs at most a mat");
    const n = minutes(x.days[0]!.slots.map(([exercise, sets, min, max, rest]) => ({ exercise, sets, min, max, rest })), byKey);
    assert.ok(x.gear ? n >= 30 && n <= 50 : n >= 15 && n <= 20, `${x.key} ${n}`);
  }
  for (const x of TEMPLATES) for (const d of x.days) assert.ok(d.slots.every(([k]) => byKey.has(k)), x.key);
});

test("switched off equipment disappears from the library and the starting programmes, never replaced by a very different movement", (t) => {
  const { ctx, change } = setup(t);
  change({ action: "equipment", off: ["legpress", "chestpress", "backext"] });
  change({ action: "template", key: "full2" });
  const d = strengthOverview(ctx, now), keys = d.program!.days.flatMap((x) => x.items.map((i) => i.exercise));
  assert.ok(!keys.includes("leg_press") && !keys.includes("chest_press"));
  assert.ok(keys.every((k) => d.exercises.find((e) => e.key === k)!.available));
  assert.equal(d.exercises.find((e) => e.key === "leg_press")!.alternatives[0], "hack_squat", "the same kind of equipment first");
  assert.ok(!d.exercises.find((e) => e.key === "hip_abduction")!.alternatives.includes("hip_adduction"));
  change({ action: "template", key: "ppl" });
  assert.ok(!strengthOverview(ctx, now).program!.days[1]!.items.some((i) => i.exercise === "deadlift"), "back extensions do not become deadlifts");
  assert.throws(() => change({ action: "equipment", off: ["onbekend"] }), /apparaat/);
});

test("sending a session again changes nothing, and a late message never reopens a finished one", (t) => {
  const { db, change, set } = setup(t);
  const start = at(today, 7), base = { action: "session", key: "phone-key-1", name: "A", start };
  const id = change({ ...base, end: null, sets: [set("leg_press", 80, 10)] }).id;
  assert.equal(change({ ...base, end: start + HOUR, effort: 7, sets: [set("leg_press", 80, 10), set("leg_press", 80, 9)] }).id, id);
  assert.equal(change({ ...base, end: null, sets: [set("leg_press", 80, 10), set("leg_press", 80, 9)] }).id, id);
  const all = sessions(db);
  assert.equal(all.length, 1);
  assert.equal(all[0]!.end, start + HOUR);
  assert.equal(all[0]!.sets.length, 2);
  assert.throws(() => change({ ...base, key: "phone-key-2", end: start + HOUR, sets: [] }), /set/);
  assert.throws(() => change({ ...base, key: "phone-key-2", end: null, sets: [set("nope", 1, 1)] }), /oefening/);
});

test("a Suunto workout is linked by itself, also when it arrives later; a run is not, and a choice by hand wins", (t) => {
  const { db, ctx, change, log, set } = setup(t);
  const id = log(today, [set("leg_press", 80, 10)]), link = () => strengthSession(ctx, id).workout?.id ?? null;
  assert.equal(link(), null);
  const run = workout(db, at(today, 7), 55, { sport: "Running" }), gym = workout(db, at(today, 7) + 5 * 60_000, 60);
  assert.equal(link(), gym);
  change({ action: "link", id, activityId: run });
  assert.equal(link(), run);
  const other = log("2026-12-07", [set("leg_press", 80, 10)]);
  assert.throws(() => change({ action: "link", id: other, activityId: run }), /andere/);
  change({ action: "link", id, activityId: null });
  assert.equal(link(), null);
  const open = workout(db, at("2026-12-05", 9), 50);
  assert.deepEqual(strengthOverview(ctx, now).unlogged.map((w) => w.id), [gym, open], "unlinked and unlogged workouts are offered");
  const past = change({ action: "session", key: "past-session", name: "A", start: at("2026-12-05", 9), end: at("2026-12-05", 10), activityId: open, sets: [set("leg_press", 80, 10)] }).id;
  assert.equal(strengthSession(ctx, past).workout!.id, open);
});

test("suggested weight: more repetitions first, then a step; pain, illness and breaks come before progress", () => {
  const press = byKey.get("leg_press")!, item = { exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 };
  const o = { today, ill: false, recoveredAt: null, programSince: 0 }, on = (date: string, s: SetRow[], pain = false) => ({ at: at(date, 7), date, sets: s, pain });
  const ask = (history: ReturnType<typeof on>[], extra = {}, i: Item = item, e = press) => { const { kg, reps, seconds, why } = suggest(e, i, history, { ...o, ...extra }); return [kg, reps ?? seconds, why]; };
  assert.deepEqual(ask([]), [null, 8, "first"]);
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 10))]), [80, 11, "same"]);
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 12))]), [85, 8, "up"]);
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 9, 4))]), [85, 8, "easy"]);
  assert.deepEqual(ask([on("2026-12-01", [...sets(2, 60, 12), ...sets(1, 70, 5)])])[0], 60, "one heavy try does not set the weight");
  const missed = [80, 80].map((kg, i) => on(`2026-12-0${i + 1}`, [...sets(1, kg, 8), ...sets(2, kg, 5)]));
  assert.deepEqual(ask(missed), [75, 8, "down"]);
  assert.deepEqual(ask([on("2026-11-10", sets(3, 80, 12))]), [70, 8, "break"]);
  assert.deepEqual(ask([on("2026-08-10", sets(3, 80, 12))]), [55, 8, "break"]);
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 12))], { ill: true }), [80, 8, "ill"]);
  assert.deepEqual(ask([on("2026-08-10", sets(3, 80, 12))], { ill: true })[0], 55, "illness does not hide a long break");
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 12))], { recoveredAt: at("2026-12-06", 9) }), [70, 8, "recover"]);
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 12), true)]), [70, 8, "pain"]);
  const fixed = { ...item, kg: 100 }, newer = { programSince: at("2026-12-07", 9) };
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 12))], newer, fixed), [100, 8, "program"]);
  assert.deepEqual(ask([on("2026-12-01", sets(3, 80, 12))], { ...newer, ill: true }, fixed)[0], 80, "a fixed weight never overrules illness");
  assert.deepEqual(ask([on("2026-11-10", sets(3, 80, 12))], newer, { ...item, kg: 65 })[0], 65, "nor does the rule lighten it twice");
  // Less help is harder.
  const help = byKey.get("assisted_pull_up")!;
  assert.deepEqual(ask([on("2026-12-01", sets(3, 30, 12))], {}, { ...item, exercise: help.key }, help), [25, 8, "up"]);
  assert.deepEqual(ask([on("2026-11-10", sets(3, 30, 12))], {}, { ...item, exercise: help.key }, help), [35, 8, "break"]);
  // Bodyweight and time stop at the maximum, cardio follows the plan.
  const timed = (s: number) => [{ ...sets(1, null, 0)[0]!, reps: null, seconds: s }];
  assert.deepEqual(ask([on("2026-12-01", timed(60))], {}, { exercise: "plank", sets: 1, min: 30, max: 60, rest: 60 }, byKey.get("plank")!), [null, 60, "cap"]);
  assert.deepEqual(ask([on("2026-12-01", timed(300))], {}, { exercise: "bike", sets: 1, min: 300, max: 300, rest: 0 }, byKey.get("bike")!), [null, 300, "program"]);
  assert.equal(oneRep(100, 1), 100);
  assert.equal(oneRep(100, 13), null);
});

test("records start after the first time, and logged sets reach the coach analyses once", (t) => {
  const { ctx, db, log, set } = setup(t);
  log("2026-12-01", [set("leg_press", 80, 10), set("leg_press", 40, 8, { warmup: true })]);
  const second = log(today, [set("leg_press", 85, 10), set("leg_press", 85, 10), set("lateral_raise", 8, 12)]);
  assert.deepEqual(strengthSession(ctx, second).records, [{ exercise: "leg_press", kind: "kg", value: 85, before: 80 }]);
  const p = strengthProgress(ctx, 4, now);
  assert.equal(p.exercises.find((e) => e.key === "leg_press")!.points.length, 2);
  assert.deepEqual(p.weeks.at(-1)!.sets, { quads: 2, glutes: 1, shoulders: 1 });
  assert.equal(p.weeks.at(-1)!.volumeKg, 85 * 20 + 8 * 2 * 12);
  assert.deepEqual(strengthRows(db, tz, today, addDays(today, 1)).map((r) => [r.values.sets, r.values.reps, r.values.kg]), [[2, 10, 85], [1, 12, 16]]);
});

test("the owner's weight step and an own exercise are used in the suggestion", (t) => {
  const { ctx, change, program, log, set } = setup(t);
  change({ action: "exercise", key: "leg_press", note: "Zitting 4", video: null, step: 7 });
  const own = change({ action: "exercise", note: null, video: "https://example.com/v", custom: { name: "Sled push", muscle: "quads", load: "kg", needs: [], step: 10 } }).key;
  program([{ exercise: "leg_press", sets: 1, min: 8, max: 12, rest: 60 }, { exercise: own, sets: 1, min: 8, max: 12, rest: 60 }]);
  log("2026-12-01", [set("leg_press", 70, 12), set(own, 40, 12)]);
  assert.deepEqual(strengthOverview(ctx, now).program!.targets[0]!.map((s) => s.kg), [77, 50]);
  assert.throws(() => change({ action: "removeExercise", key: own }), /programma/);
  assert.throws(() => change({ action: "exercise", key: "leg_press", note: null, video: "javascript:alert(1)" }), /https/);
});

test("the coach can only propose; accepting makes a version that can be put back", (t) => {
  const { db, ctx, change, program } = setup(t);
  const items = [{ exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 }], id = program(items);
  const tool = strengthTools("glidepath.read", "glidepath.propose").find((x) => x.name === "propose_strength_program")!;
  const c = { db, cfg: { timeZone: tz, targetLow: 3.9, targetHigh: 10, mcp: null }, clientId: "test", now: () => now } as never;
  const days = (sets: number, extra: object[] = []) => [{ name: "A", weekday: 2, items: [{ ...items[0], sets }, ...extra] }];
  tool.run({ mode: "adjust", reason: "Je haalde alles ruim.", days: days(4) }, c);
  let d = strengthOverview(ctx, now);
  assert.equal(d.program!.version, 1, "nothing changes before the owner accepts");
  assert.deepEqual(d.proposal!.changes, [{ day: "A", kind: "changed", exercise: "leg_press", from: { sets: 3 }, to: { sets: 4 } }]);
  change({ action: "decide", id: d.proposal!.id, accept: true });
  d = strengthOverview(ctx, now);
  assert.deepEqual([d.program!.version, d.program!.author, d.program!.days[0]!.items[0]!.sets, d.proposal], [2, "coach", 4, null]);
  change({ action: "restore", id, version: 1 });
  assert.equal(strengthOverview(ctx, now).program!.days[0]!.items[0]!.sets, 3);
  assert.throws(() => change({ action: "program", id, version: 1, name: "x", days: days(3) }), /gewijzigd/);
  change({ action: "equipment", off: ["cablerow"] });
  assert.throws(() => tool.run({ mode: "adjust", reason: "Meer rug", days: days(3, [{ exercise: "cable_row", sets: 3, min: 8, max: 12 }]) }, c), /row_machine|alternatives/);
  assert.throws(() => tool.run({ mode: "adjust", reason: "Neem 2 eenheden insuline minder vooraf", days: days(5) }, c), /treatment/);
  assert.equal(strengthOverview(ctx, now).proposal, null);
});

test("brakes: silent without data, then pain, illness, hard days, a long run and many more sets", (t) => {
  const { db, ctx, change, log, set } = setup(t);
  const ids = () => strengthBrakes(ctx, now).map((b) => b.id);
  assert.deepEqual(ids(), []);
  log("2026-12-02", [set("leg_press", 80, 10)], { pain: ["leg_press"], effort: 9 });
  log("2026-12-06", [set("leg_press", 70, 10)], { pain: ["leg_press"], effort: 9 });
  assert.deepEqual(ids(), ["pain", "allOut"]);
  const [pain, out] = strengthBrakes(ctx, now);
  assert.throws(() => change({ action: "dismiss", key: pain!.key }), /blijft/);
  change({ action: "dismiss", key: out!.key });
  assert.deepEqual(ids(), ["pain"]);
  assert.equal(strengthBrakes(ctx, now, true)[1]!.dismissed, true, "the coach still sees what was dismissed");
  log("2026-12-07", [set("leg_press", 60, 10)], { effort: 5 });
  log(today, [set("leg_press", 60, 10)], { effort: 5 });
  assert.deepEqual(ids(), [], "two times without pain clear it");

  for (const [d, km] of [["2026-11-08", 5], ["2026-11-20", 6], ["2026-11-25", 5], ["2026-12-01", 6], ["2026-12-03", 6]] as const) workout(db, at(d, 18), 40, { sport: "Running", km });
  workout(db, at("2026-12-07", 18), 50, { sport: "Running", km: 7.5 });
  assert.deepEqual(strengthBrakes(ctx, now).map((b) => [b.id, b.from, b.to]), [["longRun", 6, 7.5]]);
  for (const d of ["2026-12-05", "2026-12-06", "2026-12-07"]) workout(db, at(d, 12), 40, { sport: "Cycling", pte: 4.2 });
  assert.deepEqual(ids(), ["hardDays", "longRun"]);
  createEntry(db, parseEntryBody({ kind: "symptom", date: today, text: "Griep", condition: "illness", allDay: true, ongoing: 1 }, tz, now), tz, now);
  assert.equal(ids()[0], "ill");
  assert.ok(strengthOverview(ctx, now).ill);
});

test("many more sets needs three weeks of training to compare with", (t) => {
  const { ctx, log, set } = setup(t);
  const many = (n: number) => Array.from({ length: n }, () => set("leg_extension", 40, 12));
  log(today, many(12));
  log("2026-12-01", many(6)); log("2026-11-24", many(6));
  assert.ok(!strengthBrakes(ctx, now).some((b) => b.id === "sets"));
  log("2026-11-17", many(5));
  assert.deepEqual(strengthBrakes(ctx, now).map((b) => [b.id, b.muscle, b.from, b.to]), [["sets", "quads", 6, 12]]);
  assert.ok(!manyMore(9, 6) && manyMore(10, 6) && !manyMore(24, 20));
});

test("first training after a long time: slow down, also when the watch knows better", (t) => {
  const { db, ctx, log, set } = setup(t);
  log("2026-11-10", [set("leg_press", 80, 10)]);
  assert.deepEqual(strengthBrakes(ctx, now).map((b) => b.id), ["return"]);
  workout(db, at("2026-12-01", 9), 50);
  assert.deepEqual(strengthBrakes(ctx, now), [], "an unlogged strength workout counts as training");
});

test("today shows the planned training until it is done", (t) => {
  const { ctx, program, log, set } = setup(t);
  program([{ exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 }]);
  assert.equal(strengthToday(ctx, now).planned!.name, "A");
  assert.equal(strengthToday(ctx, now + 24 * HOUR).planned, null);
  log(today, [set("leg_press", 80, 10)]);
  assert.equal(strengthToday(ctx, now).planned, null);
});

test("sessions are in the export and leave with a deleted period", (t) => {
  const { db, ctx, log, set } = setup(t);
  log("2026-12-01", [set("leg_press", 80, 10)]); log(today, [set("leg_press", 85, 10)]);
  assert.equal(exportData(db, tz, null).tables.strength_set!.length, 2);
  deleteRange(db, tz, "/tmp", { from: today, to: addDays(today, 1) }, now);
  assert.equal(sessions(db).length, 1);
  assert.equal(Number(db.prepare("SELECT COUNT(*) n FROM strength_set").get()!.n), 1);
  assert.equal(strengthOverview(ctx, now).sessions.length, 1);
});

test("the training on the phone: prefilled sets, next exercise, shorter version, plates and warm-up", (t) => {
  const { ctx, change, log, set, db } = setup(t);
  change({ action: "template", key: "full1" }, at("2026-10-01", 9));
  log("2026-12-01", [set("leg_press", 80, 12), set("leg_press", 80, 12), set("leg_press", 80, 12)]);
  const o = strengthOverview(ctx, now), d = begin({ key: "draft-key-1", now: now - HOUR, program: o.program, day: 0, name: "x", exercises: o.exercises, last: o.last });
  assert.equal(d.entries.length, o.program!.days[0]!.items.length);
  const legs = d.entries.find((e: { exercise: string }) => e.exercise === "leg_press");
  assert.equal(ready(legs).kg, 85);
  d.at = d.entries.indexOf(legs);
  legs.sets.push({ warmup: true, kg: 40, reps: 8, seconds: null, rir: null, doneAt: now }, { warmup: false, kg: 85, reps: 9, seconds: null, rir: 2, doneAt: now });
  assert.deepEqual(ready(legs), { kg: 85, reps: 9, seconds: 8 });
  shorten(d, (k: string) => byKey.get(k)!.muscle === "cardio");
  assert.equal(legs.item.sets, 2);
  assert.equal(d.entries.filter((e: { skipped: boolean }) => e.skipped).length, d.entries.length - 5, "warm-up and four exercises stay");
  assert.equal(nextAt(d), d.at + 1);
  assert.equal(endOf(d, now + 3 * HOUR), now + 60_000, "a forgotten finish ends after the last set");
  d.end = now;
  d.pain = ["leg_press", "gone"];
  const id = change(payload(d)).id, saved = sessions(db).find((s) => s.id === id)!;
  assert.deepEqual(saved.pain, ["leg_press"]);
  assert.equal(fromSession(strengthSession(ctx, id), o.exercises).entries.find((e: { exercise: string }) => e.exercise === "leg_press").sets.length, 2);
  assert.equal(entry(byKey.get("db_row"), defaultItem(byKey.get("db_row")), null, undefined).target.why, "first");

  assert.deepEqual(plates(77.5, 20), { side: [25, 2.5, 1.25], left: 0 });
  assert.deepEqual(plates(61, 20), { side: [20], left: 1 });
  assert.equal(plates(15, 20), null);
  const bench = { compound: true, load: "kg", step: 2.5 };
  assert.deepEqual(warmups(bench, 100, 20), [{ kg: 40, reps: 8 }, { kg: 60, reps: 5 }, { kg: 80, reps: 3 }]);
  assert.deepEqual(warmups(bench, 30, 20), [{ kg: 20, reps: 8 }, { kg: 22.5, reps: 4 }]);
  assert.deepEqual(warmups({ ...bench, compound: false }, 100), []);
  assert.ok(!jump(bench, 105, { kg: 100, easy: false }) && jump(bench, 115, { kg: 100, easy: false }) && !jump(bench, 115, { kg: 100, easy: true }) && !jump(bench, 200, null));
});

test("a short session stands next to the programme: no rotation, no gym training done, and no sign of being back", (t) => {
  const { ctx, change, program, log, set } = setup(t);
  const main = program([{ exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 }]), id = change({ action: "template", key: "core15" }).id;
  let d = strengthOverview(ctx, now);
  assert.deepEqual([d.program!.id, d.shorts.map((p) => p.id), d.programs.length], [main, [id], 1]);
  assert.equal(d.shorts[0]!.targets[0]!.length, 6);
  log("2026-11-10", [set("leg_press", 80, 10)], { programId: main, day: 0 });
  log(today, [set("crunch", null, 15)], { programId: id, day: 0 });
  assert.equal(strengthToday(ctx, now).planned!.name, "A", "the gym training is still to be done");
  assert.deepEqual(strengthBrakes(ctx, now).map((b) => b.id), ["return"]);
  assert.throws(() => change({ action: "activate", id }), /naast/);
  const items = d.shorts[0]!.days[0]!.items;
  assert.throws(() => change({ action: "program", kind: "short", name: "x", days: [{ name: "a", weekday: null, items }, { name: "b", weekday: null, items }] }), /één/);
  change({ action: "program", id, version: 1, name: "Buik", days: [{ name: "Buik", weekday: 3, items }] });
  assert.deepEqual(strengthToday(ctx, now + 24 * HOUR).planned, { name: "Buik", exercises: 6, short: true });
  change({ action: "removeProgram", id });
  d = strengthOverview(ctx, now);
  assert.deepEqual([d.shorts, d.program!.id, d.sessions.length], [[], main, 2]);
});

test("the coach proposes and changes a short session without touching the programme", (t) => {
  const { db, ctx, change, program } = setup(t);
  const main = program([{ exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 }]);
  const tool = strengthTools("glidepath.read", "glidepath.propose").find((x) => x.name === "propose_strength_program")!;
  const c = { db, cfg: { timeZone: tz, targetLow: 3.9, targetHigh: 10, mcp: null }, clientId: "test", now: () => now } as never;
  const day = (sets: number) => [{ name: "Buik", items: [{ exercise: "crunch", sets, min: 10, max: 20 }] }];
  tool.run({ mode: "short", name: "Buik", reason: "Voor thuis", days: day(2) }, c);
  change({ action: "decide", id: strengthOverview(ctx, now).shortProposal!.id, accept: true });
  let d = strengthOverview(ctx, now);
  assert.deepEqual([d.program!.id, d.shorts[0]!.author, d.shorts[0]!.version], [main, "coach", 1]);
  tool.run({ mode: "short", short_id: d.shorts[0]!.id, reason: "Gaat goed", days: day(3) }, c);
  d = strengthOverview(ctx, now);
  assert.deepEqual(d.shortProposal!.changes!.map((x) => [x.kind, x.to]), [["changed", { sets: 3 }]]);
  change({ action: "decide", id: d.shortProposal!.id, accept: true });
  d = strengthOverview(ctx, now);
  assert.deepEqual([d.program!.id, d.shorts.length, d.shorts[0]!.days[0]!.items[0]!.sets], [main, 1, 3]);
  assert.throws(() => tool.run({ mode: "short", short_id: main, reason: "x", days: day(2) }, c), /does not exist/);
  assert.throws(() => tool.run({ mode: "short", name: "x", reason: "x", days: [...day(2), ...day(2)] }, c), /one day/);
});

test("a home gym has its own equipment, sessions and swaps, apart from the gym", (t) => {
  const { db, ctx, change, program, log, set } = setup(t);
  const get = () => strengthOverview(ctx, now), of = (key: string) => get().exercises.find((e) => e.key === key)!;
  assert.deepEqual([get().homeGym, of("plank").home, of("goblet_squat").home, of("goblet_squat").available], [false, true, false, true]);
  change({ action: "equipment", home: ["mat", "dumbbell", "bench"] });
  change({ action: "equipment", off: ["dumbbell"] });
  assert.deepEqual([get().homeGym, of("goblet_squat").home, of("goblet_squat").available, of("leg_press").home], [true, true, false, false]);
  assert.ok(of("leg_press").homeAlternatives.includes("goblet_squat") && !of("leg_press").alternatives.includes("goblet_squat"));
  assert.throws(() => change({ action: "equipment", home: ["pool"] }), /Onbekend/);

  // Without a bench the press moves to the floor and the row is done standing.
  change({ action: "equipment", home: ["mat", "dumbbell"] });
  const id = change({ action: "template", key: "homegymA" }).id, day = get().shorts[0]!.days[0]!;
  assert.equal(day.place, "home");
  assert.ok(day.items.every((i) => of(i.exercise).home) && ["db_floor_press", "bent_db_row"].every((k) => day.items.some((i) => i.exercise === k)));
  assert.ok(!day.items.some((i) => i.exercise === "bike"));

  // A workout in the home gym is real training: back after a break. The programme keeps its own turn.
  const main = program([{ exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 }]);
  log("2026-11-10", [set("leg_press", 80, 10)], { programId: main, day: 0 });
  assert.deepEqual(strengthBrakes(ctx, now).map((b) => b.id), ["return"]);
  log(today, [set("goblet_squat", 20, 10), set("db_bench", 16, 10), set("db_row", 16, 10)], { programId: id, day: 0 });
  assert.deepEqual(strengthBrakes(ctx, now).map((b) => b.id), []);
  assert.equal(get().program!.next.day, 0);

  // The coach has to use what is there, and a day stays where it was when the place is left out.
  const items = [{ exercise: "goblet_squat", sets: 3, min: 8, max: 12 }];
  assert.throws(() => proposeProgram(db, { mode: "short", shortId: id as number, days: [{ name: "B", items: [{ ...items[0], exercise: "leg_press" }] }], reason: "x" }, "mcp:x", now), /not available at home/);
  assert.throws(() => proposeProgram(db, { mode: "new", name: "x", days: [{ name: "B", items }], reason: "x" }, "mcp:x", now), /not available in the gym/);
  proposeProgram(db, { mode: "short", shortId: id as number, days: [{ name: "B", items }], reason: "x" }, "mcp:x", now);
  assert.equal(get().shortProposal!.days[0]!.place, "home");
  change({ action: "program", id: main, version: 1, name: "Mijn programma", days: [{ name: "A", weekday: null, place: "home", items: [{ exercise: "plank", sets: 1, min: 30, max: 60, rest: 60 }] }] });
  assert.equal(get().program!.days[0]!.place, "home");
  assert.throws(() => change({ action: "program", name: "x", days: [{ name: "A", weekday: null, place: "beach", items: [] }] }), /thuis/);
});

test("a session on request fits the time, leaves the weekly proposal alone and can be done once", (t) => {
  const { db, ctx, change, program, log, set } = setup(t), get = () => strengthOverview(ctx, now);
  const main = program([{ exercise: "leg_press", sets: 3, min: 8, max: 12, rest: 90 }]);
  log("2026-12-01", [set("dead_bug", null, 9)]);
  const tool = strengthTools("glidepath.read", "glidepath.propose").find((x) => x.name === "propose_strength_program")!;
  const c = { db, cfg: { timeZone: tz, targetLow: 3.9, targetHigh: 10, mcp: null }, clientId: "test", now: () => now } as never;
  tool.run({ mode: "adjust", reason: "Meer sets", days: [{ name: "A", items: [{ exercise: "leg_press", sets: 4, min: 8, max: 12 }] }] }, c);
  const items = (sets: number) => [{ exercise: "dead_bug", sets, min: 8, max: 12, rest: 45 }, { exercise: "side_plank", sets, min: 20, max: 40, rest: 40 }];
  const ask = (sets: number, minutes: number) => tool.run({ mode: "short", name: "Buik nu", reason: "Kwartier", minutes, days: [{ name: "Buik nu", place: "home", items: items(sets) }] }, c) as unknown as { result: { estimatedMinutes: number[] } };
  assert.throws(() => ask(2, 30), /about 7 minutes and the user asked for 30/);
  assert.throws(() => ask(4, 500), /minutes/);
  assert.deepEqual(ask(4, 15).result.estimatedMinutes, [14]);
  const d = get(), p = d.shortProposal!;
  assert.equal(minutes(p.days[0]!.items, byKey), 15, "the app shows the same estimate, to five minutes");
  assert.deepEqual([d.proposal!.name, p.targets[0]!.map((x) => x.why)], ["Test", ["same", "first"]]);

  // Started at once: nothing is kept, and it is not the planned training.
  assert.throws(() => change({ action: "decide", id: d.proposal!.id, accept: true, once: true }), /losse/);
  change({ action: "decide", id: p.id, accept: true, once: true });
  assert.deepEqual([get().shortProposal, get().shorts, get().proposal!.id, get().program!.id], [null, [], d.proposal!.id, main]);
  log(today, [set("dead_bug", null, 10)], { programId: null, day: 0 });
  assert.equal(strengthToday(ctx, now).planned?.name, "A");
  const known = new Map(d.exercises.map((e) => [e.key, e])), draft = begin({ key: "k", now, program: { id: null, days: p.days, targets: p.targets }, day: 0, name: "", exercises: d.exercises });
  assert.deepEqual([draft.programId, draft.place, draft.entries.length, remaining(draft, known)], [null, "home", 2, 14]);
  draft.entries[0]!.skipped = true;
  assert.equal(remaining(draft, known), 8);
});

test("thumbs per exercise and for the whole training are kept, can be taken back and reach the coach", (t) => {
  const { db, ctx, change, log, set } = setup(t);
  const id = log(today, [set("goblet_squat", 16, 10), set("plank", null, null, { seconds: 40 })], { thumbs: { all: 1, by: { goblet_squat: -1 } } });
  assert.deepEqual(strengthSession(ctx, id).thumbs, { all: 1, by: { goblet_squat: -1 } });
  const of = (key: string) => strengthOverview(ctx, now).exercises.find((e) => e.key === key)!;
  assert.equal(of("goblet_squat").thumb, -1);
  assert.notEqual(of("back_squat").alternatives[0], "goblet_squat");
  change({ action: "rate", id, exercise: "plank", value: 1 });
  // An older screen that does not know thumbs leaves them alone.
  change({ action: "session", key: "session-1", name: "A", start: at(today, 7), end: at(today, 8), sets: [set("goblet_squat", 16, 10), set("plank", null, null, { seconds: 40 })] });
  const c = { db, cfg: { timeZone: tz, targetLow: 3.9, targetHigh: 10, mcp: null }, clientId: "test", now: () => now } as never;
  const tool = (name: string) => strengthTools("glidepath.read", "glidepath.propose").find((x) => x.name === name)!.run({}, c) as unknown as { result: { sessions: Record<string, unknown>[]; exercises: { key: string; userThumb?: string }[] } };
  const s = tool("get_strength_progress").result.sessions[0]!;
  assert.deepEqual([s.userThumb, s.exerciseThumbs], ["up", { goblet_squat: "down", plank: "up" }]);
  assert.equal(tool("get_strength_program").result.exercises.find((e) => e.key === "plank")!.userThumb, "up");
  change({ action: "rate", id, exercise: "goblet_squat", value: null });
  change({ action: "rate", id, exercise: null, value: null });
  assert.deepEqual(strengthSession(ctx, id).thumbs, { by: { plank: 1 } });
  assert.throws(() => change({ action: "rate", id, exercise: "leg_press", value: 1 }), /niet in deze/);
  assert.throws(() => change({ action: "rate", id, exercise: null, value: 5 }), /duim/);
});

test("lifted weight becomes something familiar, and never a poor match", () => {
  assert.deepEqual([compare(140), compare(1020), compare(10_200)], [{ key: "washer", count: 2 }, { key: "car", count: 1 }, { key: "elephant", count: 2 }]);
  assert.equal(compare(0), null);
  for (let kg = 12; kg < 600_000; kg = Math.ceil(kg * 1.07)) assert.ok(compare(kg), String(kg));
});

test("the week streak survives illness and a week off, and training every day earns nothing extra", () => {
  const row = (id: number, date: string, o = {}) => ({ id, date, kg: 1000, exercises: ["goblet_squat"], core: false, home: false, pullUp: false, ...o });
  const choices = { off: false, goals: [["2026-11-02", 2]] as [string, number][], pauses: ["2026-11-16"], challenges: { "2026-11": "days6" as const } };
  const dates = ["2026-11-02", "2026-11-04", "2026-11-09", "2026-11-11", /* off, ill */ "2026-11-30", "2026-12-02", "2026-12-08"];
  const g = game(dates.map((d, i) => row(i + 1, d)), choices, new Set(["2026-11-23"]), "2026-12-08");
  assert.deepEqual(g.weeks.map((w) => w.state), ["met", "met", "off", "off", "met", "open"]);
  assert.deepEqual([g.streak, g.best], [3, 3]);
  assert.deepEqual(g.badges.filter((b) => b.key === "rest").map((b) => b.session), [6]);
  // Without the week off the same log breaks the streak.
  assert.equal(game(dates.map((d, i) => row(i + 1, d)), { ...choices, pauses: [] }, new Set(), "2026-12-08").streak, 1);
  // Two trainings on one day are one training day.
  assert.equal(game([row(1, "2026-12-07"), row(2, "2026-12-07")], choices, new Set(), "2026-12-08").streak, 0);
});

test("badges, records and the challenge skip what hurt, follow the log and can be switched off", (t) => {
  const { db, ctx, change, log, set } = setup(t);
  change({ action: "game", goal: 1, challenge: "home4" });
  log("2026-12-01", [set("back_squat", 100, 10), set("pull_up", null, 1)], { place: "home" });
  const hurt = log("2026-12-03", [set("back_squat", 110, 10)], { place: "home", pain: ["back_squat"] });
  const read = () => strengthOverview(ctx, now).game!;
  assert.deepEqual(strengthSession(ctx, hurt).records, []);
  assert.deepEqual([read().totalKg, read().challenge], [1000, { key: "home4", done: 1, target: 4 }]);
  assert.deepEqual(read().badges.map((b) => b.key).sort(), ["pullup", "sessions"]);
  const last = log("2026-12-07", [set("back_squat", 105, 10)], { place: "gym" });
  assert.deepEqual(strengthSession(ctx, last).records.map((r) => [r.value, r.before]), [[105, 100]]);
  // The goal of one counts from this week; the week before still had the default of two.
  assert.equal(read().streak, 1);
  change({ action: "game", pause: { week: "2026-12-07", on: true } });
  assert.equal(read().paused, true);
  assert.throws(() => change({ action: "game", goal: 7 }), /tussen 1 en 5/);
  assert.throws(() => change({ action: "game", pause: { week: "2026-10-05", on: true } }), /week/);
  assert.throws(() => change({ action: "game", challenge: "every_day" }), /uitdaging/);
  change({ action: "game", off: true });
  assert.equal(strengthOverview(ctx, now).game, null);
  assert.ok(db.prepare("SELECT 1 FROM app_setting WHERE key='strength_game'").get());
});
