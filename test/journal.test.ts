import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, openDb, type Db } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import {
  createEntry, createProposal, decideProposal, entryHistory, listEntries, listJournal, parseEntryBody, removeEntry, restoreEntry,
  updateEntry, validateData, weightSummary, namedIntervals, allDayEntries,
} from "../src/journal.ts";
import { loadEvents } from "../src/analytics/events.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { exportData } from "../src/privacy.ts";
import { RefDataError } from "../src/reference.ts";

const TZ = "Europe/Amsterdam";
const NOW = Date.parse("2026-12-18T12:00:00Z");
const at = (date: string, hhmm: string) => localStartUtc(date, TZ, Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));

function tmpDb(): { db: Db; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-journal-"));
  return { db: openDb(join(dir, "t.db")), dir };
}

function done(db: Db, dir: string) {
  if (db.isOpen) db.close();
  rmSync(dir, { recursive: true, force: true });
}

test("journal: values are validated per kind, for the app and the assistant alike", () => {
  assert.deepEqual(validateData("weight", { weightKg: 82.44 }), { weightKg: 82.4 });
  assert.deepEqual(validateData("wellbeing", { score: 4, energy: 2 }), { score: 4, energy: 2 });
  assert.throws(() => validateData("weight", {}), /gewicht/i);
  assert.throws(() => validateData("weight", { weightKg: 900 }), RefDataError);
  assert.throws(() => validateData("weight", { weightKg: "82" }), RefDataError); // text is refused, never silently dropped
  assert.throws(() => validateData("wellbeing", { score: 3.5 }), /heel getal/);
  assert.throws(() => validateData("wellbeing", {}), /voelt/);
  assert.throws(() => validateData("note", { weightKg: 80 }), /hoort niet bij/);
  assert.throws(() => validateData("meal", { insulinUnits: 4 }), /hoort niet bij/);

  const e = parseEntryBody({ kind: "weight", date: "2026-12-18", time: "07:30", text: "", weightKg: 81 }, TZ, NOW);
  assert.equal(e.occurredUtc, at("2026-12-18", "07:30"));
  assert.throws(() => parseEntryBody({ kind: "symptom", date: "2026-12-18", time: "07:30", text: " ", severity: 2 }, TZ, NOW), /Schrijf/);
  assert.throws(() => parseEntryBody({ kind: "weight", date: "2026-12-25", time: "07:30", weightKg: 81 }, TZ, NOW), /toekomst/);
  assert.throws(() => parseEntryBody({ kind: "bogus", date: "2026-12-18", time: "07:30" }, TZ, NOW), RefDataError);
});

test("journal: corrections keep the previous version, delete hides and can be undone", () => {
  const { db, dir } = tmpDb();
  try {
    const id = createEntry(db, { kind: "symptom", occurredUtc: at("2026-12-17", "10:00"), text: "Hoofdpijn", data: { severity: 2 } }, TZ, NOW);
    assert.ok(updateEntry(db, id, { kind: "symptom", occurredUtc: at("2026-12-17", "09:30"), text: "Hoofdpijn na het hardlopen", data: { severity: 3 } }, NOW + 1));
    const hist = entryHistory(db, id);
    assert.equal(hist.length, 1);
    assert.equal(hist[0]!.action, "edit");
    assert.equal(hist[0]!.before.text, "Hoofdpijn");
    assert.deepEqual(hist[0]!.before.data, { severity: 2 });

    const range = [at("2026-12-17", "00:00"), at("2026-12-18", "00:00")] as const;
    assert.equal(listJournal(db, TZ, ...range)[0]!.text, "Hoofdpijn na het hardlopen");
    assert.equal(listJournal(db, TZ, ...range)[0]!.revisions, 1);

    assert.ok(removeEntry(db, id, NOW + 2));
    assert.equal(removeEntry(db, id, NOW + 3), false, "deleting twice is refused");
    assert.equal(updateEntry(db, id, { kind: "symptom", occurredUtc: range[0], text: "x", data: {} }), false, "a deleted entry cannot be edited");
    assert.equal(listJournal(db, TZ, ...range).length, 0);
    assert.equal(listEntries(db, ...range).length, 0, "the assistant does not see deleted entries");
    assert.equal(listJournal(db, TZ, ...range, { withDeleted: true }).length, 1);

    assert.ok(restoreEntry(db, id, NOW + 4));
    assert.equal(restoreEntry(db, id, NOW + 5), false);
    assert.deepEqual(entryHistory(db, id).map((r) => r.action), ["restore", "delete", "edit"]);
    assert.equal(listJournal(db, TZ, ...range).length, 1);
  } finally {
    done(db, dir);
  }
});

test("named intervals preserve exact repeated local times and only accept completed chart bounds", () => {
  const startUtc = Date.parse("2026-10-25T02:25:17.123+02:00");
  const endUtc = Date.parse("2026-10-25T02:25:17.123+01:00");
  const request = {kind:"note", startUtc, endUtc, text:"  Na  hardlopen  ", intervalNote:"  Eigen observatie  "};
  const parse = (patch:object) => parseEntryBody({...request,...patch},TZ,NOW);
  assert.deepEqual(parse({}), {kind:"note", occurredUtc:startUtc, text:"Na hardlopen",
    data:{intervalEndUtc:endUtc, intervalNote:"Eigen observatie"}});
  assert.equal(parse({endUtc:startUtc + 48*3600000}).data.intervalEndUtc,startUtc + 48*3600000);
  for (const patch of [{text:" "},{text:"x".repeat(81)},{intervalNote:"x".repeat(501)},{intervalNote:11},
      {startUtc:null},{endUtc:startUtc},{endUtc:startUtc-1},{startUtc:startUtc+0.25},{startUtc:String(startUtc)},
      {endUtc:startUtc+48*3600000+1},{startUtc:NOW-60000,endUtc:NOW+1},{endUtc:NaN},{kind:"insulin"},
      {time:"10:30"},{topic:"waking"},{insulinUnits:3},{carbsG:20}])
    assert.throws(()=>parse(patch),RefDataError);
  assert.throws(()=>validateData("note",{intervalEndUtc:endUtc}),RefDataError);
});

test("a named interval is one searchable note rather than exercise, even across a day and zoom boundary", () => {
  const db = openDb(":memory:");
  try {
    const startUtc = at("2026-12-15","23:55"), endUtc = at("2026-12-17","00:05");
    const input = parseEntryBody({kind:"note",startUtc,endUtc,text:"Douchen na hardlopen",intervalNote:"Test"},TZ,NOW);
    const id = createEntry(db,input,TZ,NOW);
    assert.equal(createEntry(db,input,TZ,NOW+1),id);
    const periods = () => namedIntervals(db,endUtc-60000,endUtc);
    assert.deepEqual(periods(),[{key:"journal:"+id,start:startUtc,end:endUtc,label:input.text,note:"Test",editable:{store:"journal",id,version:NOW}}]);
    assert.deepEqual(namedIntervals(db,startUtc-1,startUtc),[]);
    assert.deepEqual(namedIntervals(db,endUtc,endUtc+1),[]);
    const opts = {includeLibre:true,insulinUse:()=>null,lunchWalkMinutes:30};
    const events = loadEvents(db,TZ,startUtc,endUtc,opts);
    assert.deepEqual(events.map(e=>[e.kind,e.exerciseMin]),[["note",null]]);
    assert.equal(listJournal(db,TZ,startUtc,endUtc).length,1);
    assert.equal(updateEntry(db,id,{...input,text:"Douchen"},NOW+2),true);
    assert.equal(periods()[0]?.label,"Douchen");
    assert.equal(periods()[0]?.editable.version,NOW+2);
    assert.equal(entryHistory(db,id)[0]?.before.data.intervalEndUtc,endUtc);
    removeEntry(db,id,NOW+3);
    assert.deepEqual(periods(),[]);
    restoreEntry(db,id,NOW+4);
    assert.equal(periods()[0]?.note,"Test");
  } finally { db.close(); }
});

test("whole days follow local midnights across DST and do not create a glucose reaction or workout", () => {
  const db = openDb(":memory:");
  try {
    for (const [date,hours] of [["2026-03-29",23],["2026-10-25",25]] as const) {
      const input = parseEntryBody({kind:"symptom",condition:"illness",text:"Geen hardlopen",date,allDay:true},TZ,NOW);
      const id = createEntry(db,input,TZ,NOW);
      const start = at(date,"00:00"), end = start+hours*3600000;
      const [row] = allDayEntries(db,TZ,end-1000,end,NOW);
      assert.deepEqual([row?.start,row?.end,row?.editable.id,row?.date],[start,end,id,date]);
      assert.equal(listJournal(db,TZ,end-1000,end)[0]?.time,"");
      assert.deepEqual(allDayEntries(db,TZ,start-1000,start,NOW),[]);
      assert.deepEqual(allDayEntries(db,TZ,end,end+1000,NOW),[]);
      assert.deepEqual(loadEvents(db,TZ,start,end,{includeLibre:true,insulinUse:()=>null,lunchWalkMinutes:30}),[]);
    }
  } finally { db.close(); }
});

test("a day record stays one editable entry until its inclusive final day or through today", () => {
  const db=openDb(":memory:");
  const base={date:"2026-12-14",text:"Test",allDay:true};
  const first=at("2026-12-17","10:15"), tomorrow=at("2026-12-19","00:00");
  try {
    for(const kind of ["note","symptom","stress"]) {
      const input=parseEntryBody({...base,kind,ongoing:1},TZ,NOW);
      const id=createEntry(db,input,TZ,NOW);
      assert.equal(allDayEntries(db,TZ,first,tomorrow,NOW).length,1);
      assert.equal(allDayEntries(db,TZ,first,first+1,NOW)[0]?.end,tomorrow);
      assert.equal(allDayEntries(db,TZ,tomorrow,tomorrow+1,NOW).length,0);
      updateEntry(db,id,parseEntryBody({...base,kind,until:"2026-12-17"},TZ,NOW),NOW+1);
      assert.equal(listJournal(db,TZ,first,first+1).length,1);
      assert.equal(listJournal(db,TZ,NOW,tomorrow).length,0);
      assert.equal(listEntries(db,first,first+1,200,TZ,NOW)[0]?.id,id);
      removeEntry(db,id,NOW+2);
      assert.deepEqual(allDayEntries(db,TZ,first,first+1,NOW),[]);
      assert.equal(listJournal(db,TZ,first,first+1,{withDeleted:true}).some(r=>r.id===id),true);
    }
  } finally {db.close();}
});

test("whole day input is explicit and limited to personal context", () => {
  const base={kind:"symptom",text:"Test",date:"2026-12-17",allDay:true};
  for (const invalid of [{kind:"insulin"},{kind:"meal"},{kind:"weight"},{kind:"wellbeing"},
    {kind:"note",topic:"medication",state:"confirmed"},{time:"12:00"},{allDay:"true"},{date:"2026-12-19"},
    {until:"2026-12-16"},{until:"2026-12-19"},{until:"2026-12-17",ongoing:1}]) {
    assert.throws(()=>parseEntryBody({...base,...invalid},TZ,NOW),RefDataError);
  }
  assert.throws(()=>validateData("symptom",{allDay:1}),RefDataError);
  const timed = parseEntryBody({...base,condition:"illness",allDay:false,time:"00:00"},TZ,NOW);
  assert.equal(timed.data.allDay,undefined);
  assert.equal(timed.occurredUtc,at(base.date,"00:00"));
});

test("journal: weight and wellbeing are not moments; deleted entries leave the moments too", () => {
  const { db, dir } = tmpDb();
  try {
    createEntry(db, { kind: "weight", occurredUtc: at("2026-12-17", "07:00"), text: "", data: { weightKg: 80 } }, TZ, NOW);
    createEntry(db, { kind: "wellbeing", occurredUtc: at("2026-12-17", "08:00"), text: "", data: { score: 4 } }, TZ, NOW);
    const ins = createEntry(db, { kind: "insulin", occurredUtc: at("2026-12-17", "12:00"), text: "Bolus lunch", data: { insulinUnits: 4, insulinType: "rapid" } }, TZ, NOW);
    const opts = { includeLibre: true, insulinUse: () => "bolus" as const };
    const ev = () => loadEvents(db, TZ, at("2026-12-17", "00:00"), at("2026-12-18", "00:00"), opts).filter((e) => e.source === "journal");
    assert.deepEqual(ev().map((e) => e.kind), ["insulin"]);
    removeEntry(db, ins, NOW);
    assert.equal(ev().length, 0, "a deleted dose no longer counts for totals or the dose helper's recent insulin");
  } finally {
    done(db, dir);
  }
});

test("journal: weight summary uses the last weighing per day and honest changes", () => {
  const { db, dir } = tmpDb();
  try {
    const w = (date: string, hhmm: string, kg: number) =>
      createEntry(db, { kind: "weight", occurredUtc: at(date, hhmm), text: "", data: { weightKg: kg } }, TZ, NOW);
    w("2026-11-17", "07:00", 84);
    w("2026-12-10", "07:00", 82.5);
    w("2026-12-11", "07:00", 82.2);
    w("2026-12-18", "07:00", 81.4);
    w("2026-12-18", "20:00", 82.0); // same day, later: this one counts
    const s = weightSummary(db, TZ, at("2026-11-19", "00:00"), at("2026-12-19", "00:00"));
    assert.deepEqual(s.points.map((p) => p.date), ["2026-12-10", "2026-12-11", "2026-12-18"]);
    assert.deepEqual(s.last, { date: "2026-12-18", kg: 82 });
    assert.equal(s.change7, -0.2); // vs 11 Dec
    assert.equal(s.change30, -2); // vs 17 Nov, before the period but within reach
    const empty = weightSummary(db, TZ, at("2026-10-01", "00:00"), at("2026-10-08", "00:00"));
    assert.equal(empty.last, null);
    assert.equal(empty.change7, null);
  } finally {
    done(db, dir);
  }
});

test("journal: assistant may propose weight and wellbeing; confirmed entries are correctable and exported with history", () => {
  const { db, dir } = tmpDb();
  try {
    const pid = createProposal(db, { kind: "weight", occurredUtc: at("2026-12-18", "07:00"), timeZone: TZ, text: "Gewogen", data: { weightKg: 81.2 }, proposedBy: "mcp:x" }, NOW);
    assert.ok(decideProposal(db, pid, true, "app", NOW));
    const e = listJournal(db, TZ, at("2026-12-18", "00:00"), at("2026-12-19", "00:00"))[0]!;
    assert.equal(e.source, "mcp_proposal");
    assert.ok(updateEntry(db, e.id, { kind: "weight", occurredUtc: e.occurredUtc, text: "Gewogen", data: { weightKg: 81.7 } }, NOW));
    const proposal = db.prepare("SELECT data_json FROM journal_proposal WHERE id = ?").get(pid) as { data_json: string };
    assert.equal(proposal.data_json, '{"weightKg":81.2}', "the original proposal stays as it was");
    const ex = exportData(db, TZ, { from: "2026-12-18", to: "2026-12-19" });
    assert.equal(ex.tables.journal_revision!.length, 1);
  } finally {
    done(db, dir);
  }
});

test("journal: migration keeps existing proposals and entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-journal-mig-"));
  try {
    const path = join(dir, "t.db");
    // A database at the version before this migration, with a confirmed proposal.
    const old = new DatabaseSync(path);
    old.exec("PRAGMA foreign_keys = OFF");
    old.exec("CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
    MIGRATIONS.slice(0, -1).forEach((sql, i) => {
      old.exec(sql);
      old.prepare("INSERT INTO schema_migration VALUES (?, 1)").run(i + 1);
    });
    old.exec(`INSERT INTO journal_proposal (id, kind, occurred_utc, time_zone, text, data_json, proposed_by, proposed_at, status)
              VALUES (7, 'stress', 1, 'x', 'Drukke dag', '{"severity":3}', 'mcp:a', 1, 'accepted')`);
    old.exec(`INSERT INTO journal_entry (kind, occurred_utc, time_zone, text, data_json, source, proposal_id, created_at)
              VALUES ('stress', 1, 'x', 'Drukke dag', '{"severity":3}', 'mcp_proposal', 7, 1)`);
    old.close();

    const db = openDb(path);
    try {
      const e = db.prepare("SELECT proposal_id AS p, deleted_at AS d FROM journal_entry").get() as { p: number; d: number | null };
      assert.deepEqual({ ...e }, { p: 7, d: null });
      assert.equal((db.prepare("SELECT text FROM journal_proposal WHERE id = 7").get() as { text: string }).text, "Drukke dag");
      db.exec(`INSERT INTO journal_proposal (kind, occurred_utc, time_zone, text, proposed_by, proposed_at) VALUES ('wellbeing', 1, 'x', 'y', 'mcp:a', 1)`);
      assert.throws(() => db.exec(`INSERT INTO journal_proposal (kind, occurred_utc, time_zone, text, proposed_by, proposed_at) VALUES ('bogus', 1, 'x', 'y', 'mcp:a', 1)`));
      assert.throws(() => db.exec(`INSERT INTO journal_entry (kind, occurred_utc, time_zone, text, source, proposal_id, created_at) VALUES ('note', 1, 'x', 'y', 'app', 999, 1)`), /FOREIGN KEY/);
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("journal API: create, correct, delete, restore and history", async () => {
  const { db, dir } = tmpDb();
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: TZ, authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, llu: null, access: null, mcp: null,
  };
  const app = createApp(db, cfg);
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const write = (method: string, p: string, body?: unknown) =>
    fetch(url(p), {
      method,
      headers: { "X-Glidepath-Action": "1", Origin: url(""), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  try {
    const created = await write("POST", "/api/v1/journal", { kind: "weight", date: "2026-12-10", time: "07:00", text: "", weightKg: 80.5 });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: number };
    assert.equal((await write("POST", "/api/v1/journal", { kind: "weight", date: "2026-12-10", time: "07:00", weightKg: "80 kg" })).status, 400);

    assert.equal((await write("PUT", `/api/v1/journal/${id}`, { kind: "weight", date: "2026-12-10", time: "07:15", text: "nuchter", weightKg: 80.1 })).status, 200);
    const one = (await (await fetch(url(`/api/v1/journal/${id}`))).json()) as { entry: { text: string; data: { weightKg: number } }; history: unknown[] };
    assert.equal(one.entry.data.weightKg, 80.1);
    assert.equal(one.history.length, 1);

    const list = (await (await fetch(url("/api/v1/journal?from=2026-12-01&to=2026-12-11&kind=weight"))).json()) as { entries: unknown[]; weight: { last: { kg: number } } };
    assert.equal(list.entries.length, 1);
    assert.equal(list.weight.last.kg, 80.1);
    assert.equal((await fetch(url("/api/v1/journal?from=2026-12-01&to=2026-12-11&kind=bogus"))).status, 400);

    assert.equal((await write("DELETE", `/api/v1/journal/${id}`)).status, 200);
    assert.equal((await write("DELETE", `/api/v1/journal/${id}`)).status, 409);
    assert.equal((await write("PUT", `/api/v1/journal/${id}`, { kind: "weight", date: "2026-12-10", time: "07:15", weightKg: 79 })).status, 409);
    assert.equal((await write("DELETE", "/api/v1/journal/9999")).status, 404);
    const hidden = (await (await fetch(url("/api/v1/journal?from=2026-12-01&to=2026-12-11"))).json()) as { entries: unknown[] };
    assert.equal(hidden.entries.length, 0);
    assert.equal((await write("POST", `/api/v1/journal/${id}/restore`, {})).status, 200);
    assert.equal((await write("POST", `/api/v1/journal/${id}/restore`, {})).status, 409);
    assert.equal((await write("POST", `/api/v1/journal/${id}/other`, {})).status, 405);
    const note = {kind:"note",date:"2026-12-10",time:"10:33",text:"Test"};
    const saved = await (await write("POST","/api/v1/journal",note)).json() as {id:number;version:number};
    const path = "/api/v1/journal/" + saved.id;
    assert.equal((await write("PUT",path,{...note,version:saved.version-1})).status,409);
    assert.equal((await write("PUT",path,{...note,text:"Changed",version:saved.version})).status,200);
    const edited = (await (await fetch(url(path))).json() as {entry:{updatedAt:number;text:string}}).entry;
    assert.equal(edited.text,"Changed");
    assert.equal((await write("POST",path+"/remove",{version:edited.updatedAt-1})).status,409);
    const deleted = await write("POST",path+"/remove",{version:edited.updatedAt});
    assert.equal(deleted.status,200);
    const { undo } = await deleted.json() as {undo:number};
    assert.equal((await write("POST",path+"/restore",{undo:undo-1})).status,409);
    assert.equal((await write("POST",path+"/restore",{undo})).status,200);
    assert.equal((await fetch(url("/js/views/journal.js"))).status, 200);
    const startUtc = at("2026-12-10","23:58"), endUtc = at("2026-12-11","00:09");
    const span = {kind:"note", text:"Douchen", startUtc, endUtc, intervalNote:"Test"};
    const result = await write("POST","/api/v1/journal",span);
    assert.equal(result.status,201);
    const stored = await result.json() as {id:number;version:number};
    const edit = "/api/v1/journal/" + stored.id;
    const pattern = "/api/v1/glucose/interval-match";
    const selected = {start:startUtc,end:endUtc};
    for (const bad of [{...selected,label:"Injected"},{...selected,id:null},{recent:true,...selected},{start:1,end:0},
      {...selected,end:startUtc+49*3600000},{...selected,end:Date.now()+3600000}]) {
      assert.equal((await write("POST",pattern,bad)).status,400);
    }
    assert.equal((await write("POST",pattern,{...selected,id:stored.id+100})).status,404);
    assert.equal((await write("POST",pattern,{...selected,id:stored.id})).status,200);
    assert.equal((await fetch(url(pattern),{method:"POST",body:JSON.stringify(selected)})).status,403);
    const recent = await write("POST",pattern,{recent:true});
    assert.match(recent.headers.get("cache-control") ?? "",/no-store/);
    assert.deepEqual(await recent.json(),{suggestion:null});
    const intervals = async (p:string) => (await (await fetch(url(p))).json() as { intervals:unknown[] }).intervals;
    const today = await intervals("/api/v1/glucose/latest?range=1h&at=" + (endUtc+60000));
    const combined = await intervals("/api/v1/sport-glucose/timeline?mode=day&date=2026-12-11");
    assert.equal(today.length,1);
    assert.deepEqual(today,combined);
    assert.equal((await write("PUT",edit,{...note,version:stored.version})).status,409);
    assert.equal((await write("PUT",edit,{...span,text:"No version"})).status,409);
    assert.equal((await write("PUT",edit,{...span,text:"Stale",version:stored.version-1})).status,409);
    assert.equal((await write("PUT",edit,{...span,text:"Hernoemd",version:stored.version})).status,200);
    assert.equal((await write("POST","/api/v1/journal",{...span,endUtc:startUtc})).status,400);
    const day = {kind:"symptom",condition:"illness",text:"Test",date:"2026-12-09",until:"2026-12-11",allDay:true};
    const savedDay = await (await write("POST","/api/v1/journal",day)).json() as {id:number;version:number};
    const dayPath = "/api/v1/journal/" + savedDay.id;
    const listDays = async (p:string) => (await (await fetch(url(p))).json() as {dayEntries:{editable:{id:number}}[]}).dayEntries;
    const home = "/api/v1/glucose/latest?range=1h&at=" + at("2026-12-11","15:00");
    const days = await listDays(home);
    assert.equal(days[0]?.editable.id,savedDay.id);
    assert.deepEqual(days,await listDays("/api/v1/sport-glucose/timeline?mode=day&date=2026-12-11"));
    assert.deepEqual(await listDays("/api/v1/sport-glucose/timeline?mode=day&date=2026-12-12"),[]);
    assert.equal((await write("PUT",dayPath,{...note,version:savedDay.version})).status,409);
    assert.equal((await write("PUT",dayPath,{...note,allDay:false})).status,409);
    assert.equal((await write("PUT",dayPath,{...note,allDay:false,version:savedDay.version})).status,200);
    assert.deepEqual(await listDays(home),[]);
  } finally {
    server.close();
    done(db, dir);
  }
});
