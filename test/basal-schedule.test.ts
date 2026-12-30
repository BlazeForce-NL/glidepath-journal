import { selectTypes } from "../src/insulin.ts";
/**
 * Fixed long-acting insulin schedule (docs/basal-schedule.md): logged automatically after the scheduled
 * time, visible as unconfirmed, one tap to confirm or skip, and never counted twice next to the Libre app.
 * Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb, type Db } from "../src/db.ts";
import { seedReference } from "../src/reference.ts";
import { getSettings, updateSettings, SettingsError } from "../src/settings.ts";
import { answerBasal, basalDays, markBasalDeleted, markBasalEdited, reconcileBasal } from "../src/basal-schedule.ts";
import { getEntry, deleteEntry, saveEntry } from "../src/logbook.ts";
import { loadEvents } from "../src/analytics/events.ts";
import { loadRange } from "../src/analytics/dashboard.ts";
import { eventTotals } from "../src/analytics/compute.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { importFile } from "../src/importers/index.ts";
import { deleteRange } from "../src/privacy.ts";
import { libreCsv } from "./helpers.ts";
import { createLogRemoval, logVersion } from "../src/moment-removal.ts";

const TZ = "Europe/Amsterdam";
const H = 3_600_000;
/** 2026-12-10 08:00 local: the moment the schedule is switched on. */
const ON = localStartUtc("2026-12-10", TZ, 8 * 60);
const at = (date: string, hhmm: string) => localStartUtc(date, TZ, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-basal-"));
  const db = openDb(join(dir, "t.db"));
  seedReference(db);
  const basal = (db.prepare("SELECT id FROM insulin_type WHERE use_kind = 'basal' ORDER BY id").get() as { id: number }).id;
  const bolus = (db.prepare("SELECT id FROM insulin_type WHERE use_kind = 'bolus' ORDER BY id").get() as { id: number }).id;
  selectTypes(db,{ids:[basal,bolus],revision:0});
  const done = () => { db.close(); rmSync(dir, { recursive: true, force: true }); };
  return { dir, db, basal, bolus, done };
}

function enable(db: Db, insulinTypeId: number, now = ON, extra: Record<string, unknown> = {}) {
  return updateSettings(db, { basalSchedule: { enabled: true, insulinTypeId, units: 12, time: "22:00", ...extra } }, {}, now);
}

const basalTotal = (db: Db, from: number, to: number, includeLibre = true) =>
  loadEvents(db, TZ, from, to, { includeLibre, insulinUse: () => null }).reduce((a, e) => a + (e.basal ?? 0), 0);

test("undo restores the previous schedule status without creating another entry", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db,basal);
    const now = at("2026-12-10","22:05");
    reconcileBasal(db,s,TZ,now);
    const id = basalDays(db,s,TZ,now)[0]!.entry!.id;
    const remove = createLogRemoval(db);
    const v = logVersion(db,id)!;
    assert.throws(() => remove.remove(id,{version:v.version},now+1), /moment_changed/);
    const {undo} = remove.remove(id,v,now+2);
    reconcileBasal(db,s,TZ,now+3);
    assert.equal(basalDays(db,s,TZ,now+3)[0]!.status,"skipped");
    remove.restore(id,undo,now+4);
    reconcileBasal(db,s,TZ,now+5);
    assert.equal(getEntry(db,id,TZ)?.basalStatus,"auto");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n,1);
  } finally { done(); }
});

function importLibre(dir: string, db: Db, rows: { ts: string; longActing: string }[]) {
  const p = join(dir, `libre-${Math.random()}.csv`);
  writeFileSync(p, libreCsv(rows.map((r) => ({ ts: r.ts, type: 4, longActing: r.longActing }))));
  importFile(db, p, { rawDir: join(dir, "raw"), timeZone: TZ });
}

test("settings: switched off by default, validated, and the start moment is kept while on", () => {
  const { db, basal, bolus, done } = setup();
  try {
    assert.equal(getSettings(db).basalSchedule.enabled, false);
    assert.throws(() => updateSettings(db, { basalSchedule: { enabled: true, insulinTypeId: basal, units: null, time: "22:00" } }), SettingsError);
    assert.throws(() => updateSettings(db, { basalSchedule: { enabled: true, insulinTypeId: bolus, units: 12, time: "22:00" } }), /long-acting/);
    assert.throws(() => updateSettings(db, { basalSchedule: { enabled: true, insulinTypeId: basal, units: 12, time: "25:00" } }), SettingsError);
    const s = enable(db, basal);
    assert.equal(s.basalSchedule.sinceUtc, ON);
    // Changing the dose later does not move the start, so history stays as it was.
    assert.equal(enable(db, basal, ON + 5 * 24 * H, { units: 14 }).basalSchedule.sinceUtc, ON);
    assert.equal(updateSettings(db, { basalSchedule: { enabled: false, insulinTypeId: basal, units: 14, time: "22:00" } }).basalSchedule.sinceUtc, null);
  } finally { done(); }
});

test("logs the set dose once after the scheduled time, marked automatic until confirmed", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    reconcileBasal(db, s, TZ, at("2026-12-10", "21:59"));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 0);
    assert.deepEqual(basalDays(db, s, TZ, at("2026-12-10", "21:59")).map((d) => d.status), ["planned"]);

    const later = at("2026-12-10", "22:05");
    reconcileBasal(db, s, TZ, later);
    reconcileBasal(db, s, TZ, later); // idempotent
    const days = basalDays(db, s, TZ, later);
    assert.equal(days.length, 1);
    assert.equal(days[0]!.status, "auto");
    const e = getEntry(db, days[0]!.entry!.id, TZ)!;
    assert.equal(e.time, "22:00");
    assert.equal(e.insulinUnits, 12);
    assert.equal(e.insulinUse, "basal");
    assert.equal(e.basalStatus, "auto");
    // It counts, but the description says it still needs a look.
    const ev = loadEvents(db, TZ, at("2026-12-10", "00:00"), at("2026-12-11", "00:00"), { includeLibre: true, insulinUse: () => null, lang: "nl" });
    assert.equal(ev[0]!.basal, 12);
    assert.match(ev[0]!.description, /automatisch, nog bevestigen/);

    answerBasal(db, s, TZ, "2026-12-10", { action: "confirm" }, later);
    assert.equal(getEntry(db, e.id, TZ)!.basalStatus, "confirmed");
    assert.throws(() => answerBasal(db, s, TZ, "2026-12-10", { action: "confirm" }, later), /nothing to confirm/);
  } finally { done(); }
});

test("never fills in days before the schedule was switched on, and only the last week", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal, at("2026-12-10", "23:00"));
    reconcileBasal(db, s, TZ, at("2026-12-10", "23:30"));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 0, "22:00 had already passed when it was switched on");
    reconcileBasal(db, s, TZ, at("2026-12-25", "22:30"));
    const dates = (db.prepare("SELECT date FROM basal_day ORDER BY date").all() as { date: string }[]).map((r) => r.date);
    assert.deepEqual(dates, ["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
  } finally { done(); }
});

test("skip removes the automatic dose for good; taken logs it at the given time", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const t = at("2026-12-10", "22:30");
    reconcileBasal(db, s, TZ, t);
    answerBasal(db, s, TZ, "2026-12-10", { action: "skip" }, t);
    reconcileBasal(db, s, TZ, t);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 0);
    assert.equal(basalDays(db, s, TZ, t)[0]!.status, "skipped");
    // Changed his mind: it was taken after all, at 22:20.
    answerBasal(db, s, TZ, "2026-12-10", { action: "taken", time: "22:20" }, t);
    const d = basalDays(db, s, TZ, t)[0]!;
    assert.equal(d.status, "confirmed");
    assert.equal(getEntry(db, d.entry!.id, TZ)!.time, "22:20");
    assert.throws(() => answerBasal(db, s, TZ, "2026-12-10", { action: "taken" }, t), /already has a dose/);
    assert.throws(() => answerBasal(db, s, TZ, "2026-12-11", { action: "taken" }, t), /outside the last week/);
  } finally { done(); }
});

test("taken before the scheduled time counts as tonight's dose; nothing extra is added at 22:00", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    answerBasal(db, s, TZ, "2026-12-10", { action: "taken" }, at("2026-12-10", "21:40"));
    reconcileBasal(db, s, TZ, at("2026-12-10", "22:30"));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 1);
    assert.equal(getEntry(db, basalDays(db, s, TZ, at("2026-12-10", "22:30"))[0]!.entry!.id, TZ)!.time, "21:40");
  } finally { done(); }
});

test("explicit confirmation in the editor counts and deleting a pending row prevents re-creation", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const t = at("2026-12-11", "22:30");
    reconcileBasal(db, s, TZ, t);
    const [d11, d10] = basalDays(db, s, TZ, t);
    markBasalEdited(db, d10!.entry!.id);
    assert.equal(getEntry(db, d10!.entry!.id, TZ)!.basalStatus, "confirmed");
    markBasalDeleted(db, d11!.entry!.id);
    deleteEntry(db, d11!.entry!.id);
    reconcileBasal(db, s, TZ, t);
    assert.equal(basalDays(db, s, TZ, t)[0]!.status, "skipped");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 1);
  } finally { done(); }
});

test("Libre can replace a pending placeholder, but a confirmed dose keeps its original instant for review", () => {
  const { dir, db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const day = (d: string) => [at(d, "00:00"), at(d, "00:00") + 24 * H] as const;
    // 10 Dec: Libre has it before Glidepath looks -> nothing added.
    importLibre(dir, db, [{ ts: "10-12-2026 21:53", longActing: "12,0" }]);
    reconcileBasal(db, s, TZ, at("2026-12-10", "22:30"));
    assert.equal(basalDays(db, s, TZ, at("2026-12-10", "22:30"))[0]!.status, "libre");
    assert.equal(basalTotal(db, ...day("2026-12-10")), 12);

    // 11 Dec: automatic first, Libre export later -> automatic one removed, counted once.
    reconcileBasal(db, s, TZ, at("2026-12-11", "22:30"));
    assert.equal(basalTotal(db, ...day("2026-12-11")), 12);
    importLibre(dir, db, [{ ts: "11-12-2026 22:26", longActing: "12,0" }]);
    assert.equal(basalTotal(db, ...day("2026-12-11")), 24, "double before reconciling");
    reconcileBasal(db, s, TZ, at("2026-12-11", "23:00"));
    assert.equal(basalTotal(db, ...day("2026-12-11")), 12);
    assert.equal(basalDays(db, s, TZ, at("2026-12-11", "23:00"))[0]!.status, "libre");

    // Both independent sources survive and neither contributes to a definitive total.
    reconcileBasal(db, s, TZ, at("2026-12-12", "22:30"));
    answerBasal(db, s, TZ, "2026-12-12", { action: "confirm" }, at("2026-12-12", "22:31"));
    importLibre(dir, db, [{ ts: "12-12-2026 22:21", longActing: "12,0" }]);
    reconcileBasal(db, s, TZ, at("2026-12-12", "23:00"));
    const records=loadRange({db,tz:TZ,settings:s},"2026-12-12","2026-12-13").events;
    assert.equal(records.length,2);
    assert.ok(records.every(e=>e.possibleDuplicateOf?.length===1));
    assert.equal(eventTotals(records).basal,0);
    assert.equal(eventTotals(records).insulinUncertain,true);
    const d = basalDays(db, s, TZ, at("2026-12-12", "23:00"))[0]!;
    assert.equal(d.status, "confirmed");
    const saved=getEntry(db, d.entry!.id, TZ)!;
    assert.equal(saved.time, "22:00");
    assert.equal(saved.libreRecordId,null);
    // An imported amount on the next local date is still within the review window.
    reconcileBasal(db,s,TZ,at("2026-12-13","22:01"));
    answerBasal(db,s,TZ,"2026-12-13",{action:"confirm"},at("2026-12-13","22:02"));
    importLibre(dir,db,[{ts:"14-12-2026 00:31",longActing:"11,0"}]);
    reconcileBasal(db,s,TZ,at("2026-12-14","01:00"));
    for (const day of ["2026-12-13","2026-12-14"]) {
      const range=loadRange({db,tz:TZ,settings:s},day,day.endsWith("13")?"2026-12-14":"2026-12-15");
      assert.equal(range.events.length,1);
      assert.equal(eventTotals(range.events).insulinUncertain,true);
    }
  } finally { done(); }
});

test("with Libre insulin not counted, the scheduled dose stays and counts once", () => {
  const { dir, db, basal, done } = setup();
  try {
    let s = enable(db, basal);
    s = updateSettings(db, { includeLibreCarbsInsulin: false }, {}, ON);
    importLibre(dir, db, [{ ts: "10-12-2026 21:53", longActing: "12,0" }]);
    reconcileBasal(db, s, TZ, at("2026-12-10", "22:30"));
    assert.equal(basalTotal(db, at("2026-12-10", "00:00"), at("2026-12-11", "00:00"), false), 12);
  } finally { done(); }
});

test("a period deleted for good is not filled in again", () => {
  const { dir, db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    reconcileBasal(db, s, TZ, at("2026-12-10", "22:30"));
    deleteRange(db, TZ, join(dir, "raw"), { from: "2026-12-10", to: "2026-12-11" });
    reconcileBasal(db, s, TZ, at("2026-12-10", "23:00"));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()!.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM basal_day").get()!.n, 0);
  } finally { done(); }
});

test("a stale skip cannot erase a dose confirmed in another tab", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const date = "2026-12-10", now = at(date, "22:01");
    reconcileBasal(db, s, TZ, now);
    answerBasal(db, s, TZ, date, { action: "confirm" }, now);
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "skip" }, now));
    assert.equal(basalDays(db, s, TZ, now)[0]?.status, "confirmed");
    assert.equal(db.prepare("SELECT count(*) AS n FROM log_entry").get()?.n, 1);
  } finally { done(); }
});

test("Libre before the scheduled hour replaces the planned action, even with a stale open tab", () => {
  const { db, basal, dir, done } = setup();
  try {
    const s = enable(db, basal);
    const date = "2026-12-10", now = at(date, "21:59");
    importLibre(dir, db, [{ ts: "10-12-2026 21:53", longActing: "12,0" }]);
    assert.equal(basalDays(db, s, TZ, now)[0]?.status, "libre");
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "taken" }, now));
    reconcileBasal(db, s, TZ, now + H);
    assert.equal(basalTotal(db, now - H, now + H), 12);
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "taken" }, now + H));
  } finally { done(); }
});

test("a manual basal log in the schedule window is never duplicated or erased", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const date = "2026-12-10", now = at(date, "21:59");
    const id = saveEntry(db, null, { date, time: "21:43", insulinTypeId: basal, insulinUnits: 11, note: "manual" }, TZ);
    assert.notEqual(basalDays(db, s, TZ, now)[0]?.status, "planned");
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "taken" }, now));
    reconcileBasal(db, s, TZ, now + H);
    assert.equal(basalTotal(db, now - H, now + H), 11);
    assert.equal(getEntry(db, id, TZ)?.note, "manual");
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "skip" }, now + H));
    assert.equal(getEntry(db, id, TZ)?.note, "manual");
  } finally { done(); }
});

test("no catch-up via an old card, deleted day or a planned time before opt-in", () => {
  const { db, basal, dir, done } = setup();
  try {
    const s = enable(db, basal);
    const date = "2026-12-10", now = at(date, "21:00");
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "taken" }, now + 4 * H));
    assert.throws(() => answerBasal(db, s, TZ, "2026-12-09", { action: "taken", time: "21:00" }, now));
    deleteRange(db, TZ, join(dir, "raw"), { from: date, to: "2026-12-11" });
    assert.equal(basalDays(db, s, TZ, now).length, 0);
    assert.throws(() => answerBasal(db, s, TZ, date, { action: "taken" }, now));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()?.n, 0);
  } finally { done(); }
});

test("editing a scheduled record cannot silently confirm a note or a different kind of insulin", () => {
  const { db, basal, bolus, done } = setup();
  try {
    const s = enable(db, basal);
    const date = "2026-12-10", now = at(date, "22:05");
    reconcileBasal(db, s, TZ, now);
    const id = basalDays(db, s, TZ, now)[0]!.entry!.id;
    const body = { date, time: "22:01", note: "edited" };
    assert.throws(() => saveEntry(db, id, body, TZ));
    assert.throws(() => saveEntry(db, id, { ...body, insulinTypeId: bolus, insulinUnits: 1 }, TZ));
    assert.equal(getEntry(db, id, TZ)?.insulinUse, "basal");
  } finally { done(); }
});

test("a later manual entry supersedes the automatic placeholder and survives repeated reconciliation", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const date = "2026-12-10", now = at(date, "22:15");
    reconcileBasal(db, s, TZ, now);
    const id = saveEntry(db, null, { date, time: "22:05", insulinTypeId: basal, insulinUnits: 11, note: "manual" }, TZ);
    for (let i=0; i<2; i++) reconcileBasal(db, s, TZ, now);
    assert.equal(basalDays(db, s, TZ, now)[0]?.status, "manual");
    assert.equal(basalTotal(db, now-H, now+H), 11);
    assert.equal(getEntry(db, id, TZ)?.note, "manual");
  } finally { done(); }
});

test("a change to the schedule blocks Taken now on a stale card", () => {
  const { db, basal, done } = setup();
  try {
    const s = enable(db, basal);
    const now = at("2026-12-10", "20:05");
    const changed = enable(db, basal, now, {units: 10});
    assert.throws(() => answerBasal(db, changed, TZ, "2026-12-10", {
      action: "taken", expectedType: basal, expectedTime: "22:00", expectedUnits: 12, expectedSince: s.basalSchedule.sinceUtc,
    }, now), /schedule or day changed/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM log_entry").get()?.n, 0);
  } finally { done(); }
});
