import { test } from "node:test";
import assert from "node:assert/strict";

const mod = "../public/js/chart-interval.js";
const { selectionStats, selectionWindow, chartMinute, clipPeriod, loggedInWindow } = await import(mod);
const notes = "../public/js/views/interval-note.js";
const { intervalCaption } = await import(notes);
const M = 60_000;

test("fit intervals with context without moving either endpoint, including at live and historical edges", () => {
  const data = {from:0,to:1440*M,now:600*M};
  const fit = (a:number,b:number) => selectionWindow(data,{active:true,start:a*M,end:b*M});
  assert.deepEqual(fit(40,50),{from:38*M,to:52*M,start:40*M,end:50*M});
  assert.deepEqual(fit(0,1),{from:0,to:10*M,start:0,end:M});
  assert.deepEqual(fit(595,600),{from:590*M,to:600*M,start:595*M,end:600*M});
  assert.deepEqual(fit(0,600),{from:0,to:600*M,start:0,end:600*M});
  const invalid: [number, number][] = [[-1,15],[0,601],[10,10],[45,20],[NaN,20]];
  for (const [a,b] of invalid) assert.equal(fit(a,b), null);
  assert.equal(selectionWindow(data,{active:true,start:1,end:null}),null);
  assert.equal(selectionWindow(data,{active:false,start:1,end:60}),null);
});

test("reopening uses authoritative journal endpoints across a clock change, never a removed record", () => {
  const start = Date.parse("2026-10-25T02:55:00+02:00");
  const end = Date.parse("2026-10-25T02:05:00+01:00");
  const selected = {active:true,start:1,end:2,namedKey:"journal:2"};
  const data = {from:start-30*M,to:end+30*M,intervals:[{key:"journal:2",start,end}]};
  assert.deepEqual(selectionWindow(data,selected), {from:start-2*M,to:end+2*M,start,end});
  assert.equal(selectionWindow({...data,intervals:[]}, selected),null);
  assert.equal(selected.start,1);
  const zone = "Europe/Amsterdam";
  assert.match(intervalCaption(start,end,zone), /02:55 GMT\+2 – 02:05 GMT\+1 · 10 min/);
  assert.doesNotMatch(intervalCaption(end,end+M,zone), /GMT/);
  const spring = Date.parse("2026-03-29T01:55:00+01:00");
  assert.match(intervalCaption(spring,spring+10*M,zone), /01:55 GMT\+1 – 03:05 GMT\+2 · 10 min/);
});

test("the selected log shows overlapping recorded workouts once, regardless of provider", () => {
  const first = {key:"watch:1",activityId:1,start:0,end:15*M,label:"Run"};
  const next = {key:"another-device:2",activityId:2,start:25*M,end:30*M,label:"Bike"};
  const data = {from:10*M,to:40*M,now:40*M,activities:[first,next],events:[
    {key:"note",t:20*M,kind:"note"},
    {key:next.key,t:next.start,activityId:2,kind:"exercise",description:"Bike",observed:{count:5}},
  ]};
  const all = loggedInWindow(data,null);
  assert.equal(all.length,3);
  assert.equal(all[0].observed.count,5);
  assert.equal(all[2].partial,5*M);
  assert.equal(all[2].t,0);
  assert.equal(all[2].activityId,1);
  const within = (a:number,b:number) => loggedInWindow(data,{active:true,start:a*M,end:b*M});
  assert.equal(within(12,14)[0].partial,2*M);
  assert.deepEqual(within(15,25),[data.events[0]]);
  assert.equal(within(26,28)[0].activityId,2);
  assert.equal(within(30,40).length,0);
  assert.equal(data.events.length,2);
});

test("day context belongs to any overlapping selection, never to the next day", () => {
  const data = {from:5*M,to:30*M,now:30*M,events:[{key:"lunch",t:12*M}],
    dayEntries:[{key:"day",start:0,end:20*M,kind:"symptom",description:"Test"}]};
  const [day,meal] = loggedInWindow(data,{active:true,start:10*M,end:13*M});
  assert.equal(day.allDay,true);
  assert.equal(day.dayKind,"symptom");
  assert.equal(meal.key,"lunch");
  assert.deepEqual(loggedInWindow(data,{active:true,start:20*M,end:23*M}),[]);
});

test("chart interval orders both drag directions and clips only the visible, elapsed part", () => {
  const expected = { start: 5 * M, end: 15 * M };
  assert.deepEqual(clipPeriod(15 * M, 5 * M, 0, 20 * M), expected);
  assert.deepEqual(clipPeriod(0, 20 * M, 5 * M, 15 * M), expected);
  assert.equal(clipPeriod(20 * M, 22 * M, 0, 20 * M), null);
  assert.equal(clipPeriod(0, M, M, 20 * M), null);
  assert.equal(clipPeriod(M, M, 0, 20 * M), null);
  assert.equal(chartMinute(2.6 * M, 0, 5 * M), 3 * M);
  assert.equal(chartMinute(0, 123, M), 123);
  assert.equal(chartMinute(10 * M, 0, 5 * M + 123), 5 * M + 123);
});

test("duration is real elapsed time across midnight and both changes of the clock", () => {
  for (const [a, b, minutes] of [
    ["2026-03-29T01:45:00+01:00", "2026-03-29T03:15:00+02:00", 30],
    ["2026-10-25T02:05:00+02:00", "2026-10-25T02:05:00+01:00", 60],
    ["2026-12-20T23:51:00+01:00", "2026-12-21T00:12:00+01:00", 21],
  ] as const) {
    assert.equal(selectionStats(Date.parse(a), Date.parse(b), []).duration, minutes * M);
  }
});

test("selected points include both bounds, ignore smoothing, and show only overlapping context", () => {
  const rows = [11, 6, 9.5, 5, 7, 4].map((v, i) => ({ t: i * M, v, mean: 7.8 }));
  const moments = [0, 1, 4, 5].map(i => ({ t: i * M }));
  const periods = [
    [0, 1],
    [0, 3],
    [3, 5],
    [4, 8],
  ].map(([a, b]) => ({ start: a! * M, end: b! * M }));
  const result = selectionStats(
    M,
    4 * M,
    rows,
    [
      { t: 0, v: 150 },
      { t: M, v: 70 },
      { t: 3 * M, v: 115 },
      { t: 4 * M, v: null },
    ],
    moments,
    periods,
  );
  assert.equal(result.first, rows[1]);
  assert.equal(result.last, rows[4]);
  assert.equal(result.count, 4);
  assert.equal(result.delta, 1);
  assert.equal(result.low, rows[3]);
  assert.equal(result.high, rows[2]);
  assert.deepEqual(result.heart, { low: 70, high: 115 });
  assert.deepEqual(result.moments, moments.slice(1, 3));
  assert.deepEqual(result.periods, periods.slice(1, 3));
});

test("time selection never fills a gap or reports a change with fewer than two observations", () => {
  const rows = [
    { t: M, v: 7 },
    { t: 40 * M, v: 6 },
  ];
  const range = selectionStats(0, 41 * M, rows);
  assert.equal(range.gap, 39 * M);
  assert.equal(range.delta, -1);
  assert.equal(range.count, 2);
  assert.equal(selectionStats(0, 21 * M, rows).gap, 0);
  assert.equal(selectionStats(0, 22 * M, rows).gap, 21 * M);
  assert.equal(selectionStats(0, 12 * M, rows).delta, null);
  const empty = selectionStats(2 * M, 39 * M, rows);
  assert.equal(empty.count, 0);
  assert.equal(empty.delta, null);
  assert.equal(empty.low, null);
  assert.equal(empty.high, null);
  assert.equal(empty.heart, null);
});
