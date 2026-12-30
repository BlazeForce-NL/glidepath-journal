import { test } from "node:test";
import assert from "node:assert/strict";

const path = "../public/js/log-timeline.js";
const { logTimeline, healthRange } = await import(path);
const date = "2026-10-25";
const note = { id:1, date, kind:"note", text:"note", occurredUtc:1200, createdAt:1, deletedAt:null };
const entry = { ...note, kind:"weight", id:2, occurredUtc:1000 };
const event = { source:"journal", localDate:date, t:1200, editable:{ store:"journal", id:1, version:1 }, start:5 };
const log = { source:"log", localDate:date, t:1200, editable:{ store:"logbook", id:1, version:1 } };

test("one timeline entry per journal id with its own reaction, no fabricated reactions for measurements", () => {
  const result = logTimeline([event, log], [note, entry]);
  assert.equal(result.length, 3);
  assert.equal(result[0].entry.kind, "weight");
  assert.equal(result[0].row, undefined);
  assert.equal(result[1].entry, note);
  assert.equal(result[1].row.start, 5);
  assert.equal(result[2].row, log);
  assert.equal(result[2].entry, undefined);
});

test("repeated local times follow UTC within each day, newest day first", () => {
  const other = { ...entry, date:"2026-10-24", occurredUtc:500, id:3 };
  const earlier = { ...note, id:5, occurredUtc:900 };
  const result = logTimeline([event], [note, other, entry, earlier]);
  assert.deepEqual(result.map((x: {at:number}) => x.at), [900,1000,1200,500]);
});

test("deleted or concurrently changed health entries never inherit obsolete reactions", () => {
  const deleted = { ...note, deletedAt:2 };
  assert.deepEqual(logTimeline([event],[deleted]), []);
  const [restorable] = logTimeline([event],[deleted],true);
  assert.equal(restorable.entry,deleted);
  assert.equal(restorable.row,null);
  assert.equal(logTimeline([event],[{...note,updatedAt:2}])[0].row,null);
  assert.equal(logTimeline([event],[{...note,occurredUtc:900}])[0].row,null);
  assert.equal(logTimeline([event],[])[0].row,event);
});

test("long health periods keep their own weight aggregate and include entries beyond the response cap", async () => {
  const values = Array.from({length:1100}, (_,i) => i);
  const read = async (from:number,to:number) => ({
    weight: to - from, entries: values.slice(from*550,to*550).reverse().slice(0,1000)
  });
  const inc = (date:number,days:number) => date + days;
  const result = await healthRange(read,0,2,inc);
  assert.equal(result.weight,2);
  assert.deepEqual(result.entries,[...values].reverse());
  assert.ok(!result.limited);
  const capped = await healthRange(() => read(0,2),0,1,inc);
  assert.equal(capped.limited,true);
});

test("overlapping day records are listed once when splitting a long journal request", async () => {
  const day = {id:1001,data:{allDay:1,ongoing:1}};
  const read = async (from:number,to:number) => ({
    entries:[day,...Array.from({length:500*(to-from)},(_,i)=>({id:from*500+i}))].slice(0,1000)
  });
  const list = await healthRange(read,0,2,(a:number,b:number)=>a+b);
  assert.equal(list.entries.length,1001);
  assert.equal(list.entries.filter((e:typeof day)=>e.id===day.id).length,1);
});
