import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { MIGRATIONS, openDb, type Db } from "../src/db.ts";
import { library, selectTypes, saveAgreement, agreements } from "../src/insulin.ts";
import { linkIndex, linkChoices, pendingMealLinks, saveMealInsulin } from "../src/meal-insulin.ts";
import { getEntry, saveEntry, deleteEntry } from "../src/logbook.ts";
import { createLogRemoval, logVersion } from "../src/moment-removal.ts";
import { getSettings, updateSettings } from "../src/settings.ts";
import { saveInsulinType } from "../src/reference.ts";
import { briefing, localQuery } from "../src/analytics/health/athlete.ts";
import { insulin, insulinTotals, meals, adherence, recentInjections } from "../src/analytics/health/records.ts";
import { mealGroups, mealReactions } from "../src/analytics/health/responses.ts";
import { importFile } from "../src/importers/index.ts";
import { libreCsv, type Row } from "./helpers.ts";

const tz = "Europe/Amsterdam",
  date = "2025-01-05",
  now = Date.parse("2026-01-01T10:00Z");
function fixture() {
  const db = openDb(":memory:");
  const basal = saveInsulinType(db, null, { name: "Test Product R", useKind: "basal" });
  const bolus = saveInsulinType(db, null, { name: "Test Product Q", useKind: "bolus" });
  const choose = (...ids: number[]) => selectTypes(db, { ids, revision: library(db).insulinList.revision });
  const save = (data: Record<string, unknown>) => saveMealInsulin(db, { key: randomUUID(), ...data }, tz, now);
  const query = (from = date, to = "2025-01-06") => localQuery({ db, tz, settings: getSettings(db) }, from, to, now);
  const shot = (time = "11:45", d = date) => ({
    date: d,
    time,
    insulinTypeId: bolus,
    insulinUnits: 1.75,
    confirmed: true,
  });
  const agreement = {
    label: "Synthetic A",
    context: "Group X",
    typeId: bolus,
    minimum: 1.25,
    maximum: 3,
    anchor: "main",
    minutesBefore: null,
    effectiveFrom: "2025-01-01",
    source: "fixture",
  };
  return { db, choose, basal, bolus, save, query, shot, agreement };
}

test("Today offers only unlinked NovoRapid entries, including standalone logs and link-later", () => {
  const { db, choose, basal, bolus, save, shot } = fixture();
  const rapid = saveInsulinType(db, null, { name: "NovoRapid", useKind: "bolus" });
  choose(rapid, basal, bolus);
  const entry = (time:string) => ({...shot(time), insulinTypeId:rapid});
  const first = saveEntry(db, null, {...entry("11:00"), note:"private"}, tz, now);
  const later = save({injection:entry("11:30")});
  save({injection:shot("11:31")});
  saveEntry(db, null, {...entry("11:32"), insulinTypeId:basal}, tz, now);
  saveEntry(db, null, {...entry("11:33"), carbsExtra:12}, tz, now);
  save({injection:entry("11:34"),meal:{date,time:"11:40",label:"Already linked"}});
  save({injection:entry("15:00")});
  const pending = () => pendingMealLinks(db, tz, Date.parse(date+"T11:00:00Z"));
  assert.deepEqual(pending().map(r=>r.ref),[later.injectionRef,"log:"+first]);
  assert.equal(JSON.stringify(pending()).includes("private"),false);
  const mealId = saveEntry(db,null,{date,time:"11:50",carbsExtra:23},tz,now);
  const link = {injectionRef:later.injectionRef,injectionUpdatedAt:pending()[0]!.updatedAt,mealRef:"log:"+mealId};
  save(link);
  assert.deepEqual(pending().map(r=>r.ref),["log:"+first]);
  save({action:"unlink",mealRef:link.mealRef,injectionRef:link.injectionRef});
  assert.equal(pending().length,2);
  deleteEntry(db,first);
  assert.equal(pending().length,1);
  db.close();
});

test("A late injection remains available across local midnight and a stale link cannot create a meal", () => {
  const {db,choose,shot,save}=fixture();
  const rapid=saveInsulinType(db,null,{ name:"NovoRapid", useKind:"bolus" });
  choose(rapid);
  const injection={...shot("23:55"), insulinTypeId:rapid};
  const id=saveEntry(db,null,injection,tz,now);
  const pending=(utc:string)=>pendingMealLinks(db,tz,Date.parse(utc));
  assert.equal(pending("2025-01-05T22:54:59Z").length,0);
  const row=pending("2025-01-05T23:15:00Z")[0]!;
  assert.equal(row.time,"23:55");
  assert.equal(row.date,date);
  assert.equal(pending("2025-01-06T00:55:01Z").length,0);
  saveEntry(db,id,{...injection,insulinUnits:2},tz,now+1);
  const body={injectionRef:row.ref, injectionUpdatedAt:row.updatedAt, meal:{date:"2025-01-06",time:"00:05",label:"Test"}};
  assert.throws(()=>save(body),/linked_conflict/);
  assert.equal(db.prepare("SELECT count(*) n FROM log_entry").get()!.n,1);
  assert.ok(save({...body,injectionUpdatedAt:now+1}).linked);
  assert.throws(()=>save({...body,injectionUpdatedAt:now+1}),/linked_conflict/);
  assert.equal(db.prepare("SELECT count(*) n FROM log_entry").get()!.n,2);
  assert.equal(pending("2025-01-05T23:15:00Z").length,0);
  db.close();
});
const meal = { date, time: "12:00", label: "Test meal", carbsExtra: 23 };
function ingest(db: Db, rows: Row[]) {
  const dir = mkdtempSync(join(tmpdir(), "gp-meal-import-"));
  try {
    const path = join(dir, "test.csv");
    writeFileSync(path, libreCsv(rows));
    importFile(db, path, { rawDir: join(dir, "raw"), timeZone: tz });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("single-owner stores, stale clients, all off, classification snapshots and explicit schedule pause", () => {
  const { db, choose, basal, bolus, query, shot } = fixture(),
    other = fixture();
  try {
    assert.equal(library(db).insulinList.configured, false);
    assert.throws(() => saveEntry(db, null, shot(), tz), /insulin_unavailable/);
    const selected = choose(basal, bolus);
    assert.equal(selected.insulinList.enabled, 2);
    assert.equal(library(other.db).insulinList.enabled, 0);
    assert.throws(() => selectTypes(db, { ids: [basal], revision: 0 }), /insulin_changed/);
    assert.throws(() => selectTypes(db, { ids: [bolus, bolus], revision: 1 }));
    const added = saveInsulinType(db, null, { name: "Test Product S", useKind: "other" });
    assert.equal(library(db).insulins.find((i) => i.id === added)?.enabledForEntry, false);
    const id = saveEntry(db, null, shot(), tz);
    const original = getEntry(db, id, tz)!;
    const schedule = { enabled: true, insulinTypeId: basal, units: 8, time: "20:21" };
    updateSettings(db, { basalSchedule: schedule });
    assert.throws(() => choose(bolus), /active_basal_type/);
    assert.equal(getSettings(db).basalSchedule.enabled, true);
    updateSettings(db, { basalSchedule: { ...schedule, enabled: false } });
    choose();
    assert.ok(library(db).insulinList.configured);
    assert.equal(
      library(db).insulins.some((i) => i.proposed),
      false,
    );
    assert.throws(() => updateSettings(db, { basalSchedule: schedule }), /insulin_unavailable/);
    assert.throws(() => saveEntry(db, null, { ...original }, tz), /insulin_unavailable/);
    assert.throws(() => saveEntry(db, id, { ...original, insulinUnits: 8 }, tz), /insulin_unavailable/);
    saveInsulinType(db, bolus, { name: "Renamed", useKind: "other" });
    saveEntry(db, id, { ...original, refreshSnapshot: true, note: "Synthetic edit" }, tz);
    const updated = getEntry(db, id, tz)!;
    for (const k of ["occurredUtc", "insulinName", "insulinUse", "insulinUnits"] as const)
      assert.equal(updated[k], original[k]);
    assert.equal(insulinTotals(query()).bolus, 1.75);
    assert.equal(choose(bolus).insulinList.enabled, 1);
    assert.throws(() => other.save({ meal, injectionRef: "log:" + id }), /linked_conflict/);
    assert.equal(meals(other.query()).length, 0);
  } finally {
    db.close();
    other.db.close();
  }
});

test("idempotent injection first, later link, unlink, change instant, multiple doses and reversible deletion", () => {
  const { db, bolus, choose, save, shot, query } = fixture();
  try {
    choose(bolus);
    const req = { key: randomUUID(), injection: shot() };
    const { injectionRef } = save(req);
    assert.ok(injectionRef);
    assert.equal(save(req).injectionRef, injectionRef);
    const retry = Object.fromEntries(Object.entries(req.injection).reverse());
    assert.equal(save({ injection: retry, key: req.key }).injectionRef, injectionRef);
    assert.throws(() => save({ ...req, context: "Other" }), /linked_conflict/);
    assert.throws(() => save({ meal, injection: shot() }), /duplicate_injection/);
    assert.equal(meals(query()).length, 0);
    assert.equal(insulin(query())[0]?.timing?.leadMinutes, null);
    const join = { key: randomUUID(), meal, injectionRef };
    const { mealRef } = save(join);
    assert.equal(save(join).mealRef, mealRef);
    assert.equal(insulin(query())[0]?.timing?.leadMinutes, 15);
    assert.equal(insulin(query()).length, 1);
    assert.throws(() => save({ meal, injectionRef }), /linked_conflict/);
    save({ action: "unlink", mealRef, injectionRef });
    assert.equal(meals(query())[0]?.linkedInsulin?.bolusStatus, "unknown");
    save({ mealRef, injectionRef });
    const id = Number(injectionRef.split(":")[1]),
      food = Number(String(mealRef).split(":")[1]);
    saveEntry(db, id, shot("12:03"), tz);
    assert.equal(insulin(query())[0]?.timing?.leadMinutes, -3);
    const next = save({ mealRef, injection: shot("12:10") });
    assert.equal(meals(query())[0]?.linkedInsulin?.injections.length, 2);
    assert.equal(insulinTotals(query()).linkedMealBolus, 3.5);
    assert.throws(() => save({ mealRef, noBolus: true }), /linked_conflict/);
    const undo = createLogRemoval(db);
    const a = undo.remove(food, logVersion(db, food)!);
    assert.equal(insulin(query()).length, 2);
    assert.equal(insulin(query())[0]?.timing?.mealRef, null);
    undo.restore(food, a.undo);
    const b = undo.remove(id, logVersion(db, id)!);
    assert.equal(meals(query())[0]?.linkedInsulin?.injections.length, 1);
    undo.restore(id, b.undo);
    assert.equal(meals(query())[0]?.linkedInsulin?.injections.length, 2);
    deleteEntry(db, Number(String(next.injectionRef).split(":")[1]));
    assert.equal(meals(query()).length, 1);
    assert.notEqual(save({ injection: shot("12:11") }).injectionRef, next.injectionRef);
    assert.equal(linkChoices(db, tz, date, now).length, 3);
  } finally {
    db.close();
  }
});

test("agreement versions never create obligations or select doses. First food and main course are independent", () => {
  const { db, bolus, basal, choose, save, shot, query, agreement } = fixture();
  try {
    choose(basal, bolus);
    for (const change of [
      { typeId: basal },
      { minimum: 0 },
      { maximum: 1 },
      { maximum: 1.234 },
      { effectiveFrom: "2025-02-29" },
      { effectiveUntil: "2024-12-10" },
      { minutesBefore: -1 },
      { minutesBefore: 1.5 },
      { ownerId: 1 },
    ])
      assert.throws(() => saveAgreement(db, { ...agreement, ...change }));
    const a = saveAgreement(db, agreement),
      version = { id: a.id, version: a.version };
    assert.equal(a.prescriptionVerified, false);
    assert.equal(a.minutesBefore, null);
    assert.throws(() => choose(basal), /active_meal_agreement/);
    assert.deepEqual(adherence(query()), []);
    assert.equal(insulin(query()).length, 0);
    const dinner = { ...meal, time: "18:30" },
      data = { meal: dinner, agreement: version };
    assert.throws(() => save({ ...data, injection: { ...shot(), confirmed: false } }), /confirm_injection/);
    assert.throws(() => save({ ...data, injection: { ...shot(), insulinUnits: null } }), /insulin_units/);
    assert.throws(() => save({ ...data, injection: shot(), main: { date, time: "17:30" } }), /main_before_food/);
    assert.equal(insulin(query()).length, 0);
    const linked = save({ ...data, injection: { ...shot("18:50"), insulinUnits: 3.25 } });
    assert.equal(insulin(query())[0]?.timing?.leadMinutes, null);
    save({ mealRef: linked.mealRef, main: { date, time: "19:00" } });
    const row = insulin(query())[0]!;
    assert.equal(row.timing?.leadMinutes, 10);
    assert.equal(row.bolus, 3.25);
    assert.equal(row.timing?.foodAt, "2025-01-05T17:30:00.000Z");
    assert.equal(insulinTotals(query()).optionalUses, 1);
    const updated = saveAgreement(db, {
      ...agreement,
      ...version,
      minimum: 1,
      maximum: 1,
      minutesBefore: 17,
      anchor: "food",
    });
    assert.equal(updated.version, 2);
    assert.throws(() => save({ ...data, injection: shot("18:55") }), /agreement_changed/);
    const paused = saveAgreement(db, { id: a.id, version: 2, status: "paused" });
    assert.equal(paused.version, 3);
    choose();
    saveAgreement(db, { id: a.id, version: 3, status: "archived" });
    assert.equal(agreements(db, true).length, 4);
    assert.equal(insulin(query())[0]?.timing?.agreementVersion, 1);
    assert.equal(meals(query())[0]?.linkedInsulin?.injections[0]?.leadMinutes, 10);
    assert.deepEqual(adherence(query("2025-01-06", "2025-01-07")), []);
  } finally {
    db.close();
  }
});

test("cross-day references stay out of other periods, DST gaps and repeated clock times fail closed", () => {
  const { db, bolus, choose, save, shot, query } = fixture();
  try {
    choose(bolus);
    const { mealRef } = save({ meal: { ...meal, time: "00:06" } });
    save({ mealRef, injection: shot("23:51", "2025-01-04") });
    const previous = query("2025-01-04", date);
    assert.equal(insulin(previous)[0]?.timing?.mealRef, mealRef);
    assert.equal(briefing(previous)[0]?.insulin[0]?.timing, null);
    assert.equal(meals(previous).length, 0);
    assert.equal(meals(query())[0]?.linkedInsulin?.injections[0]?.leadMinutes, 15);
    assert.equal(insulinTotals(query()).confirmedCount, 0);
    assert.equal(insulinTotals(previous).confirmedCount, 1);
    assert.equal(meals({ ...query(), allow: ["nutrition:read"] })[0]?.linkedInsulin, null);
    assert.equal(insulin({ ...previous, allow: ["insulin:read"] })[0]?.timing, null);
    for (const d of ["2025-03-30", "2025-10-26", "2027-01-05"])
      assert.throws(() => save({ injection: shot("02:30", d) }), /actual_time/);
    const d = "2025-03-30";
    save({ meal: { ...meal, date: d, time: "03:10" }, injection: shot("01:55", d) });
    assert.equal(insulin(query(d, "2025-03-31"))[0]?.timing?.leadMinutes, 15);
    assert.equal(recentInjections(query(), Date.parse("2025-01-04T22:50Z"))?.injections.length, 0);
  } finally {
    db.close();
  }
});

test("real importer deduplication, ambiguous source overlap and missing windows", () => {
  const { db, bolus, choose, save, shot, query } = fixture();
  try {
    choose(bolus);
    save({ meal, injection: shot() });
    const row = { ts: "05-01-2025 11:47", type: 3, rapid: "1,75" };
    ingest(db, [row]);
    ingest(db, [row]);
    const v = insulinTotals(query());
    assert.equal(insulin(query()).length, 2);
    assert.equal(v.reviewCount, 2);
    assert.equal(v.bolus, null);
    assert.ok(v.uncertain);
    assert.equal(mealGroups(query())[0]?.review, 1);
    assert.equal(mealGroups(query())[0]?.n, 0);
    assert.equal(mealReactions(query())[0]?.lowEpisodes, null);
    assert.ok(mealReactions(query())[0]?.hourly.every((x) => x.reading === null));
  } finally {
    db.close();
  }
});

test("context groups separate explicit none from unknown, glucose windows use food and stop at later food", () => {
  const { db, choose, bolus, save, shot, query } = fixture();
  try {
    choose(bolus);
    save({ meal, injection: shot(), context: "Synthetic" });
    save({ meal: { ...meal, time: "16:30" }, noBolus: true, context: "Synthetic" });
    save({ meal: { ...meal, time: "20:00" }, context: "Synthetic" });
    const readings = Array.from({ length: 18 }, (_, i) => {
      const min = 705 + i * 15;
      return {
        ts: "05-01-2025 " + Math.floor(min / 60) + ":" + String(min % 60).padStart(2, "0"),
        type: 0,
        historic: String(i === 6 ? 8 : i === 14 ? 3.2 : 6),
      };
    });
    ingest(db, readings);
    const groups = mealGroups(query());
    assert.deepEqual(
      groups.map((g) => g.bolusStatus),
      ["linked", "none", "unknown"],
    );
    const first = groups[0]!;
    assert.equal(first.n, 1);
    assert.equal(first.medianRise, 2);
    assert.equal(first.medianPeakMin, 75);
    assert.equal(first.observedLowEpisodes, 1);
    assert.equal(first.carbRecords, 1);
    assert.deepEqual(
      first.hourly.map((h) => h.median),
      [6, 6, 6, 6],
    );
    save({ meal: { ...meal, time: "13:30", label: "Second meal" } });
    assert.ok(mealReactions(query())[0]?.laterFood);
    assert.equal(mealReactions(query())[0]?.hourly[1]?.reading, null);
    assert.equal(mealGroups(query())[0]?.n, 0);
    assert.equal(linkIndex(db, 0, now).dose(2)?.leadMinutes, 15);
  } finally {
    db.close();
  }
});

test("preference migration twice, unchanged confirmed and imported history, disposable backup rollback", () => {
  const dir = mkdtempSync(join(tmpdir(), "gp-meal-migration-"));
  const file = join(dir, "test.db"),
    backup = join(dir, "prior.db");
  const version = MIGRATIONS.findIndex((sql) => sql.includes("CREATE TABLE insulin_preferences"));
  assert.ok(version > 0);
  let db = new DatabaseSync(file);
  const snapshot = () =>
    ["basal_day", "log_entry", "app_setting", "insulin_type", "source_record"].map((t) =>
      db.prepare("SELECT * FROM " + t).all(),
    );
  try {
    db.exec("CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
    MIGRATIONS.slice(0, version).forEach((sql, i) => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migration VALUES(?,1)").run(i + 1);
    });
    const basal = saveInsulinType(db, null, { name: "Test Product R", useKind: "basal" });
    const bolus = saveInsulinType(db, null, { name: "Test Product Q", useKind: "bolus" });
    saveInsulinType(db, null, { name: "Test Product S", useKind: "mix" });
    db.prepare("INSERT INTO app_setting VALUES('settings',?,1)").run(
      JSON.stringify({
        basalSchedule: { enabled: true, insulinTypeId: basal, units: 8, time: "20:21", sinceUtc: 1 },
      }),
    );
    const insert = db.prepare(
      "INSERT INTO log_entry(occurred_utc,time_zone,insulin_type_id,insulin_name,insulin_use,insulin_units,created_at,updated_at) VALUES(?,?,?,?,?,?,1,1)",
    );
    insert.run(now - 86400000, tz, basal, "Test Product R", "basal", 8);
    insert.run(now - 90000000, tz, bolus, "Test Product Q", "bolus", 1.25);
    db.prepare("INSERT INTO basal_day(date,log_entry_id,status,updated_at) VALUES(?,1,'confirmed',1)").run(
      "2025-12-31",
    );
    ingest(db, [{ ts: "05-01-2025 11:47", type: 3, rapid: "1,75" }]);
    const before = snapshot();
    db.close();
    copyFileSync(file, backup);
    db = openDb(file);
    assert.deepEqual(snapshot(), before);
    const list = library(db);
    assert.equal(list.insulinList.configured, false);
    assert.deepEqual(
      list.insulins
        .filter((i) => i.proposed)
        .map((i) => i.id)
        .sort(),
      [basal, bolus],
    );
    assert.throws(() => selectTypes(db, { ids: [], revision: 0 }), /active_basal_type/);
    selectTypes(db, { ids: [basal, bolus], revision: 0 });
    db.close();
    db = openDb(file);
    assert.deepEqual(snapshot(), before);
    assert.equal(library(db).insulinList.enabled, 2);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
    const rollback = join(dir, "rollback.db");
    copyFileSync(backup, rollback);
    db = new DatabaseSync(rollback);
    assert.deepEqual(snapshot(), before);
    assert.equal(db.prepare("SELECT max(version) v FROM schema_migration").get()?.v, version);
    assert.throws(() => db.prepare("SELECT * FROM meal_injection"), /no such table/);
  } finally {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { saveHistory, periods, covers, draft } from "../src/insulin-history.ts";
import { historyPreview, mealHistory, productComparison, productObservations } from "../src/analytics/health/baseline.ts";
import { exposureIndex, historyRows } from "../src/analytics/health/exposure.ts";
import { listMeals, seedReference } from "../src/reference.ts";

const owner="synthetic@example.test";
const request=(productId:number,options:Record<string,unknown>={})=>({
  productId,timeZone:tz,revision:0,key:randomUUID(),action:"confirm",confirmed:true,end:"2025-01-06",...options,
});
function productFixture(){
  const f=fixture(),{db,bolus,basal}=f;
  const other=saveInsulinType(db,null,{name:"Test Product Y",useKind:"bolus"});
  f.choose(bolus,basal,other);
  const declare=(opts:Record<string,unknown>={})=>saveHistory(db,owner,tz,request(bolus,opts),now);
  const q=(from=date,to="2025-01-06")=>({...f.query(from,to),historyOwner:owner,productId:bolus});
  return {...f,other,declare,q};
}

test("product history is opt-in and versioned, possession and disabled products never imply non-use",()=>{
  const {db,save,bolus,other,choose,declare,q}=productFixture();
  try{
    save({meal});
    const original=meals(q());
    const read=()=>mealHistory(q())[0]!;
    const old=db.prepare("SELECT * FROM log_entry").all();
    assert.equal(read().productExposure?.status,"unknown");
    const id=declare({action:"possession",confirmed:false,end:null,possessionDate:"2025-01-06"}).id;
    assert.equal(read().productExposure?.status,"unknown");
    choose(other);
    const intent=request(bolus,{id,revision:1,privateNote:"private history",possessionDate:"2025-01-06"});
    const p=draft(db,owner,tz,now,{...intent,action:"preview"});
    assert.equal(historyPreview(q(),p).registered,1);
    assert.equal(read().productExposure?.status,"unknown");
    assert.throws(()=>saveHistory(db,owner,tz,{...intent,confirmed:false},now),/history_confirm/);
    const result=saveHistory(db,owner,tz,intent,now);
    assert.deepEqual(saveHistory(db,owner,tz,intent,now+1),result);
    assert.equal(periods(db,owner,bolus).length,1);
    assert.equal(read().linkedInsulin?.bolusStatus,"unknown");
    assert.equal(read().productExposure?.status,"confirmed_not_used");
    assert.equal(read().productExposure?.revision,2);
    assert.equal(read().productExposure?.cohort,"historical_baseline");
    assert.equal(productObservations(q())[0]?.eligible,false);
    assert.equal(mealHistory({...q(),productId:other})[0]?.productExposure?.status,"unknown");
    assert.equal(mealHistory({...q(),historyOwner:"other"})[0]?.productExposure?.status,"unknown");
    assert.deepEqual(mealHistory({...q(),productId:undefined}),original);
    assert.doesNotMatch(JSON.stringify(historyRows(q())),/private history/);
    assert.throws(()=>declare(),/history_overlap/);
    assert.throws(()=>declare({id,revision:1}),/history_stale/);
    assert.throws(()=>declare({id,revision:2,key:intent.key}),/history_stale/);
    assert.throws(()=>declare({id,revision:2,timeZone:"UTC"}),/history_zone/);
    assert.throws(()=>declare({id,revision:2,end:"2026-01-02"}),/history_future/);
    assert.throws(()=>declare({id,revision:2,start:"2025-01-06"}),/history_date/);
    assert.throws(()=>declare({id,revision:2,start:"2025-02-29"}),/history_date/);
    declare({id,revision:2,end:date});
    assert.equal(read().productExposure?.cohort,"unknown");
    declare({id,revision:3});
    assert.equal(read().productExposure?.cohort,"historical_baseline");
    saveHistory(db,owner,tz,{action:"revoke",productId:bolus,key:randomUUID(),id,revision:4},now);
    assert.equal(read().productExposure?.cohort,"unknown");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM insulin_use_history").get()?.n,5);
    assert.equal(periods(db,owner,bolus)[0]?.state,"revoked");
    assert.deepEqual(db.prepare("SELECT * FROM log_entry").all(),old);
  }finally{db.close();}
});

test("calendar boundaries resolve at confirmation, preserve 23/25 hour days and exclude crossing windows",()=>{
  const {db,declare,bolus,save,q,shot}=productFixture();
  try{
    declare({start:"2025-03-30",end:"2025-03-31"});
    declare({start:"2025-10-26",end:"2025-10-27"});
    const cutoff=Date.parse("2025-03-30T22:00Z");
    const [spring,autumn]=periods(db,owner,bolus);
    assert.equal(spring!.b!-spring!.a!,23*3600000);
    assert.equal(autumn!.b!-autumn!.a!,25*3600000);
    assert.ok(covers(spring!,cutoff-1) && !covers(spring!,cutoff) && !covers(spring!,cutoff+1));
    save({meal:{...meal,date:"2025-03-30",time:"23:50"}});
    save({meal:{...meal,date:"2025-03-31",time:"00:00"}});
    const span=q("2025-03-30","2025-04-01");
    for(const zone of [tz,"UTC","America/New_York"]){
      const idx=exposureIndex({...span,tz:zone});
      assert.equal(idx.reviewed[0]?.p.b,cutoff);
      const r=idx.assessment("test",cutoff-1,null,2);
      assert.equal(r.status,"confirmed_not_used");
      assert.ok(r.exclusionReasons.includes("crosses_cutoff"));
      assert.equal(idx.assessment("test",cutoff,null,2).status,"unknown");
    }
    const before=mealHistory(span);
    assert.equal(before[0]?.productExposure?.cohort,"historical_baseline");
    assert.equal(before[1]?.productExposure?.cohort,"unknown");
    save({mealRef:before[0]?.ref,injection:shot("00:05","2025-03-31")});
    const idx=exposureIndex(span);
    assert.equal(idx.reviewed[0]?.suspended,false);
    assert.equal(idx.reviewed[0]?.conflicts[0]?.reason,"linked_outside");
    const past=mealHistory(q("2025-03-30","2025-03-31"))[0]!;
    assert.equal(past.productExposure?.status,"confirmed_used");
    assert.ok(past.productExposure?.exclusionReasons.includes("contradiction"));
    assert.equal(past.linkedInsulin?.injections.length,1);
    assert.equal(exposureIndex(q("2025-03-30","2025-03-31")).firstInWindow,null);
    assert.ok(exposureIndex(q("2025-03-30","2025-03-31")).firstRecorded);
  }finally{db.close();}
});

test("another bolus, basal context, explicit none, late food and unresolved product imports stay distinct",()=>{
  const {db,other,basal,save,declare,q,shot}=productFixture();
  try{
    declare();
    saveEntry(db,null,{...shot("08:00"),insulinTypeId:basal},tz);
    save({meal:{...meal,time:"08:15"},noBolus:true});
    save({meal,injection:{...shot(),insulinTypeId:other}});
    save({meal:{...meal,date:"2025-01-06"},noBolus:true});
    const read=()=>productObservations(q(date,"2025-01-07"));
    const [a,b,c]=read();
    assert.ok(a?.basalRef);
    assert.equal(a?.productExposure.cohort,"historical_baseline");
    assert.ok(!a?.exclusionReasons.includes("other_bolus"));
    assert.equal(b?.productExposure.status,"confirmed_not_used");
    assert.ok(b?.exclusionReasons.includes("other_bolus"));
    assert.equal(c?.productExposure.cohort,"explicit_none");
    ingest(db,[{ts:"05-01-2025 18:16",type:5,carbs:"20"},{ts:"05-01-2025 18:00",type:3,rapid:"1,25"}]);
    const added=read().find(r=>r.ref.startsWith("libre:"));
    assert.ok(added);
    assert.equal(added.productExposure.cohort,"historical_baseline");
    assert.ok(added.exclusionReasons.includes("unknown_product") && !added.eligible);
    assert.equal(exposureIndex(q()).reviewed[0]?.suspended,false);
  }finally{db.close();}
});

test("a backdated unlinked confirmed injection disputes the entire declaration and unresolved duplicates stay out",()=>{
  const {db,declare,save,shot,q}=productFixture();
  try{
    const {id}=declare();
    const {mealRef}=save({meal});
    assert.equal(mealHistory(q())[0]?.productExposure?.needsReview,false);
    const {injectionRef}=save({injection:shot("11:45","2025-01-01")});
    const idx=exposureIndex(q());
    assert.equal(idx.reviewed[0]?.suspended,true);
    assert.equal(idx.reviewed[0]?.conflicts[0]?.mealRef,null);
    assert.equal(idx.firstRecorded?.ref,injectionRef);
    assert.equal(idx.firstInWindow,null);
    const disputed=mealHistory(q())[0]!;
    assert.equal(disputed.productExposure?.status,"unknown");
    assert.equal(disputed.linkedInsulin?.injections.length,0);
    assert.ok(disputed.productExposure?.exclusionReasons.includes("disputed_period"));
    declare({id,revision:1,start:"2025-01-02"});
    assert.equal(exposureIndex(q()).reviewed[0]?.suspended,false);
    save({mealRef,injection:shot()});
    const linked=mealHistory(q())[0]!;
    assert.equal(linked.productExposure?.status,"confirmed_used");
    assert.ok(linked.productExposure?.needsReview);
    assert.equal(exposureIndex(q()).reviewed[0]?.suspended,true);
    ingest(db,[{ts:"05-01-2025 11:47",type:3,rapid:"1,75"}]);
    assert.ok(productObservations(q())[0]?.exclusionReasons.includes("duplicate"));
    assert.equal(mealHistory(q())[0]?.linkedInsulin?.uncertain,true);
    assert.equal(mealHistory(q())[0]?.productExposure?.status,"unknown");
  }finally{db.close();}
});

test("independent periods, complete observations, missing context, matching and multiple linked doses",()=>{
  const {db,save,shot,q,declare}=productFixture();
  try{
    seedReference(db);
    const mealId=listMeals(db)[0]!.id;
    const later="2025-02-05";
    const refs=[date,later].map(d=>"log:"+saveEntry(db,null,{date:d,time:"12:00",mealId,portion:1},tz));
    save({mealRef:refs[0],context:"Home"});
    ingest(db,["05-01-2025","05-02-2025"].flatMap(d=>Array.from({length:18},(_,i)=>{
      const min=705+i*15;
      return {ts:d+" "+Math.floor(min/60)+":"+String(min%60).padStart(2,"0"),type:0,historic:i===4?"8,5":"6,0"};
    })));
    const prior=q(),current=q(later,"2025-02-06");
    const compare=(hours=2)=>productComparison({...current,hours,baseline:{a:prior.a,b:prior.b}}) as any[];
    assert.equal(compare()[0].state,"no_baseline");
    declare();
    const [s,g]=compare();
    assert.equal(s.state,"no_exposed");
    assert.equal(s.eligibleBaseline,1);
    assert.equal(g.pairedRiseDifference,null);
    assert.equal(g.baseline.hourly.length,2);
    assert.equal(g.baseline.coverage.n,1);
    assert.deepEqual(g.baseline.riseMmolL,{n:1,median:2.5});
    assert.equal(compare(4)[1].baseline.hourly.length,4);
    assert.equal(compare(1)[1].baseline.hourly.length,1);
    save({mealRef:refs[1],injection:shot("11:45",later)});
    assert.equal(compare()[0].state,"no_match");
    save({mealRef:refs[1],context:"Elsewhere"});
    assert.equal(compare()[0].pairs,0);
    save({mealRef:refs[1],context:"Home"});
    save({mealRef:refs[1],injection:shot("12:09",later),context:"Home"});
    const [summary,group]=compare();
    assert.equal(summary.registered,2);
    assert.equal(summary.eligibleExposed,1);
    assert.equal(summary.pairs,1);
    assert.equal(group.exposed.n,1);
    assert.equal(group.pairedRiseDifference.median,0);
    assert.equal(insulinTotals(current).linkedMealBolus,3.5);
    assert.equal(insulinTotals(prior).linkedMealBolus,null);
    assert.equal(productComparison({...current,baseline:{a:prior.a,b:current.b}}).filter(x=>x.kind==="meal").length,2);
  }finally{db.close();}
});

test("migration adds an empty history once, preserves earlier entries, and can be rolled back on a disposable snapshot",()=>{
  const dir=mkdtempSync(join(tmpdir(),"gp-history-test-")),file=join(dir,"test.db"),backup=join(dir,"snapshot.db");
  let db=new DatabaseSync(file);
  try{
    const index=MIGRATIONS.findIndex(sql=>sql.includes("CREATE TABLE insulin_use_history"));
    assert.ok(index>0);
    db.exec("CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
    MIGRATIONS.slice(0,index).forEach((sql,i)=>{
      db.exec(sql);
      db.prepare("INSERT INTO schema_migration VALUES(?,1)").run(i+1);
    });
    const id=saveInsulinType(db,null,{name:"Test Product F",useKind:"bolus"});
    saveEntry(db,null,meal,tz);
    const logs=()=>db.prepare("SELECT * FROM log_entry").all(),before=logs();
    db.close();copyFileSync(file,backup);
    db=openDb(file);
    assert.equal(periods(db,owner,id).length,0);
    saveHistory(db,owner,tz,request(id),now);
    db.close();db=openDb(file);
    assert.equal(periods(db,owner,id).length,1);
    assert.deepEqual(logs(),before);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
    db.close();db=new DatabaseSync(backup);
    assert.equal(db.prepare("SELECT max(version) v FROM schema_migration").get()?.v,index);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='insulin_use_history'").get(),undefined);
    assert.deepEqual(logs(),before);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test("ambiguous meal dates, simultaneous meals, late glucose and reported illness context block false comparisons",()=>{
  const {db,q,save,declare,shot}=productFixture();
  try{
    declare({end:"2025-11-01"});
    ingest(db,[{ts:"26-10-2025 02:15",type:5,carbs:"35"}]);
    const ambiguous=mealHistory(q("2025-10-26","2025-10-27"))[0]!;
    assert.equal(ambiguous.productExposure?.status,"confirmed_not_used");
    assert.ok(ambiguous.productExposure?.exclusionReasons.includes("ambiguous_time"));
    save({meal});
    assert.ok(productObservations(q())[0]?.exclusionReasons.includes("missing_glucose"));
    ingest(db,Array.from({length:12},(_,i)=>{
      const min=705+i*15;
      return {ts:"05-01-2025 "+Math.floor(min/60)+":"+String(min%60).padStart(2,"0"),type:0,historic:"6,0"};
    }));
    assert.equal(productObservations(q())[0]?.eligible,true);
    db.prepare(`INSERT INTO journal_entry(kind,occurred_utc,time_zone,text,data_json,source,created_at)
      VALUES ('symptom',?,'Europe/Amsterdam','fixture','{"condition":"illness","allDay":1}','manual',?)`)
      .run(Date.parse("2025-01-05T00:00+01:00"),now);
    assert.ok(productObservations(q())[0]?.flags.includes("illness"));
    assert.ok(!productObservations({...q(),allow:q().allow.filter(p=>p!=="symptoms:read")})[0]?.flags.includes("illness"));
    saveEntry(db,null,meal,tz);
    const simultaneous=productObservations(q());
    assert.equal(simultaneous.length,2);
    assert.ok(simultaneous.every(row=>!row.eligible && row.exclusionReasons.includes("simultaneous")));
    const loose=saveEntry(db,null,shot("09:00","2025-02-01"),tz);
    const dispute=exposureIndex(q()).reviewed[0]!;
    assert.equal(dispute.suspended,true);
    assert.equal(dispute.conflicts[0]?.ref,"log:"+loose);
    assert.equal(dispute.conflicts[0]?.mealRef,null);
  }finally{db.close();}
});

test("an identified Libre administration suspends prior evidence even without any meal link",()=>{
  const {db,q,save,declare,shot,other}=productFixture();
  try{
    save({meal});
    declare();
    ingest(db,[{ts:"03-01-2025 11:45",type:4,rapid:"1,75"}]);
    const src=db.prepare("SELECT id FROM source_record WHERE source_type='libreview_csv'").get()!;
    const original=db.prepare("SELECT * FROM source_record").all();
    assert.equal(exposureIndex(q()).firstRecorded,null);
    assert.equal(exposureIndex(q()).reviewed[0]?.suspended,false);
    saveEntry(db,null,{...shot(),libreRecordId:Number(src.id)},tz);
    const idx=exposureIndex(q());
    assert.equal(idx.firstRecorded?.ref,"libre:"+src.id);
    assert.equal(idx.firstRecorded?.at,"2025-01-03T10:45:00.000Z");
    assert.equal(idx.firstInWindow,null);
    assert.equal(idx.reviewed[0]?.suspended,true);
    assert.equal(idx.reviewed[0]?.conflicts[0]?.mealRef,null);
    assert.equal(mealHistory(q())[0]?.linkedInsulin?.injections.length,0);
    assert.equal(mealHistory(q())[0]?.productExposure?.needsReview,true);
    assert.equal(exposureIndex({...q(),productId:other}).firstRecorded,null);
    assert.deepEqual(db.prepare("SELECT * FROM source_record").all(),original);
  }finally{db.close();}
});
