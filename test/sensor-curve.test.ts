import { test } from "node:test";
import assert from "node:assert/strict";

const client = (name: string) => import(`../public/js/${name}.js`);
const { sensorPath, splitNearReadings, displayCurve } = await client("sensor-curve");
const reading = (minute: number, v: number) => ({ t: minute * 60_000, v });
const path = (rows: {t: number; v: number}[]): string =>
  sensorPath(rows, (t: number) => t / 60_000, (v: number) => v);

test("irregular sensor intervals draw through real observations without extra peaks or dips", () => {
  const times = [0, 15, 16, 16.25, 30, 45, 46, 48, 49, 50, 51];
  const values = [5, 6, 8, 8.5, 8.6, 6, 6, 6.1, 5, 8, 4];
  const points = times.map((t, i) => reading(t, values[i]!));
  const parts = path(points).match(/[MC][^MC]+/g)!;
  assert.equal(parts[0], "M0,5");
  assert.equal(parts.length, points.length);
  for (let i = 1; i < parts.length; i++) {
    assert.equal(parts[i]![0], "C");
    const coords = parts[i]!.slice(1).split(/[ ,]/).map(Number);
    assert.deepEqual(coords.slice(4), [times[i], values[i]]);
    const a = values[i - 1]!, b = values[i]!;
    assert.ok(times[i - 1]! <= coords[0]! && coords[0]! <= coords[2]! && coords[2]! <= times[i]!);
    for (const v of [coords[1]!, coords[3]!]) assert.ok(Math.min(a, b) <= v && v <= Math.max(a, b));
    if (i > 1 && (a - values[i - 2]!) * (b - a) <= 0) assert.equal(coords[1], a);
    if (i + 1 < values.length && (b - a) * (values[i + 1]! - b) <= 0) assert.equal(coords[3], b);
  }
});

test("curves restart after more than twenty minutes and handle isolated or identical timestamps", () => {
  assert.equal(path([]), "");
  assert.equal(path([reading(1, 7)]), "M1,7");
  assert.equal(path([reading(1, 7), reading(1, 9)]), "M1,7M1,9");
  const d = path([0, 20, 41, 42, 63].map(t => reading(t, 6)));
  assert.equal(d.match(/[MC]/g)!.join(""), "MCMCM");
  assert.doesNotMatch(d, /NaN|Infinity/);
});

test("gap markers require an explicit local opt-in and moment layers are independent per chart", async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    for (const [mode, enabled] of [["empty", false], ["1", true], ["0", false], ["blocked", false]] as const) {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true, value: { getItem(key: string) {
          if (mode === "blocked") throw new Error("storage unavailable");
          return mode === "empty" || key !== "glidepath.showSignalGaps" ? null : mode;
        } },
      });
      const { showGaps, initialMomentLayers } = await import(`../public/js/views/chart-layers.js?case=${mode}`);
      assert.equal(showGaps, enabled);
      const layers = initialMomentLayers();
      layers.delete("sleep");
      assert.ok(initialMomentLayers().has("sleep"));
    }
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("the averaged heart rate line keeps its times, never crosses a gap and leaves the readings alone", async () => {
  const { rollingMean } = await client("sensor-curve");
  const watch = [0, 10, 20, 30, 50, 60].map((m, i) => reading(m, [60, 66, 54, 60, 100, 110][i]!));
  const copy = structuredClone(watch);
  const mean = rollingMean(watch, 11 * 60_000, 13 * 60_000);
  assert.deepEqual(mean.map((p: { t: number }) => p.t), watch.map(p => p.t));
  assert.deepEqual(mean.map((p: { v: number }) => p.v), [63, 60, 60, 57, 105, 105]);
  assert.deepEqual(watch, copy);
  const training = Array.from({ length: 9 }, (_, i) => reading(i, i === 4 ? 150 : 100));
  assert.deepEqual(rollingMean(training, 150_000, 100_000).map((p: { v: number }) => p.v), [100, 100, 110, 110, 110, 110, 110, 100, 100]);
  assert.deepEqual(rollingMean([reading(1, 70)], 1, 1), [reading(1, 70)]);
  assert.deepEqual(rollingMean([], 1, 1), []);
});

test("Today opens calm, ignores choices from before and remembers new ones", async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map([["glidepath.today.heart", "1"], ["glidepath.showFactors", "1"]]);
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v),
    } });
    const { todayLayers, saveTodayLayers } = await client("views/chart-layers");
    assert.deepEqual([...todayLayers()], ["meal", "insulin"]);
    saveTodayLayers(new Set(["heart", "peaks"]));
    assert.deepEqual([...todayLayers()], ["heart", "peaks"]);
    saveTodayLayers(new Set());
    assert.equal(todayLayers().size, 0);
    for (const broken of ["{", "null", '{"a":1}']) {
      store.set("glidepath.today.layers", broken);
      assert.deepEqual([...todayLayers()], ["meal", "insulin"]);
    }
    store.set("glidepath.today.layers", '["sleep","unknown"]');
    assert.deepEqual([...todayLayers()], ["sleep"]);
  } finally {
    if (saved) Object.defineProperty(globalThis, "localStorage", saved);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("a live interruption breaks both curves, keeps a late historical dot and does not snap across missing minutes", async () => {
  const { closestGlucose, timelineAt } = await client("suunto-cursor");
  const gaps = [{start:0,end:16*60000,status:"partial"}];
  const samples = [-1,0,9,16,17].map(t=>reading(t,7));
  const series = displayCurve(samples, [[0,7,6.8]], {low:3.9,high:10}, gaps);
  const plot = (rows:unknown[], gaps:unknown[]) =>
    sensorPath(rows,(t:number)=>t/60000,(v:number)=>v,undefined,gaps).match(/[MC]/g).join("");
  assert.equal(plot(series.line,series.interruptions),"MCMMC");
  assert.equal(plot(series.trend,series.interruptions),"MCMMC");
  assert.equal(plot(series.line,[]),"MCCCC");
  assert.equal(plot(Array.from({length:17},(_,i)=>reading(i,7)),gaps),"M"+"C".repeat(16));
  const d={watch:[],training:[],workouts:[],sleeps:[],hours:[],interruptions:gaps};
  assert.equal(timelineAt(d,series,4*60000).glucose,null);
  assert.equal(closestGlucose(samples,8*60000,gaps,600000),null);
  assert.equal(closestGlucose(samples,9*60000,gaps,600000),samples[2]);
  assert.equal(closestGlucose(samples,16*60000,gaps,600000),samples[3]);
});

test("on the quarter-hour line the cursor follows that line, while an extreme stays selectable", async () => {
  const { lineAt } = await client("suunto-cursor");
  const readings = Array.from({ length: 31 }, (_, i) => reading(i, i === 20 ? 3.1 : 6));
  const gaps = [{ start: 2 * 60_000, end: 14 * 60_000, status: "partial" }];
  const line = { low: 3.9, high: 10 };
  const quarters = [0, 15, 30].map(m => [m * 60_000, 7]);
  const series = displayCurve(readings, null, line, gaps, quarters);
  assert.deepEqual(lineAt(series, 21.2 * 60_000, 600_000), reading(15, 7));
  assert.deepEqual(lineAt(series, 12 * 60_000, 600_000), reading(15, 7));
  assert.deepEqual(lineAt(series, 20 * 60_000, 600_000), reading(20, 3.1));
  assert.equal(lineAt(series, 45 * 60_000, 600_000), null);
  assert.deepEqual(lineAt(displayCurve(readings, null, line, gaps), 21.2 * 60_000, 600_000), reading(21, 6));
});

test("a delayed history point one second before a live value stays visible without a vertical spike", () => {
  const points = [0, 59, 60, 120, 125, 130, 180].map((s, i) => ({ t: s * 1000, v: 5 + i }));
  const before = structuredClone(points);
  const { line, extra } = splitNearReadings(points);
  assert.deepEqual(line, [points[0], points[2], points[4], points[5], points[6]]);
  assert.deepEqual(extra, [points[1], points[3]]);
  assert.deepEqual(points, before);
});

const settings = { low: 3.9, high: 10 };
test("the display curve keeps real peaks, lows and the last raw value independent of the average", () => {
  const points = [6, 11, 12, 12, 9, 7, 3.6, 3.2, 5, 10.1, 7].map((v, i) => reading(i, v));
  const means = points.map(p => [p.t, p.v, 7.5]);
  const before = structuredClone(points);
  const { samples, trend, high, low, markers, averaged } = displayCurve(points, means, settings);
  assert.equal(averaged, true);
  assert.equal(high.t, 2 * 60_000);
  assert.equal(low.v, 3.2);
  assert.deepEqual([...markers].map((r: { v: number }) => r.v), [12, 3.2, 10.1]);
  assert.equal(samples.at(-1).v, 7);
  assert.equal(trend.at(-1).v, 7.5);
  assert.deepEqual(points, before);
});

test("a later history value cannot move the minute anchor, invent a missing slot or average sparse history", () => {
  const raw = [reading(1, 8), { t: 62_000, v: 4 }, reading(2, 9), reading(32, 7)];
  const result = displayCurve(raw, [[60_000, 8, 7], [120_000, 9, 8], [180_000, 11, 10]], settings);
  assert.deepEqual(result.samples.map((r: { v: number }) => r.v), [8, 9, 7]);
  assert.deepEqual(result.trend.map((r: { v: number }) => r.v), [7, 8, 7]);
  assert.equal(path(result.trend).match(/M/g)!.length, 2);
  const sparse = displayCurve([reading(1, 5), reading(16, 6)], [], settings);
  assert.equal(sparse.averaged, false);
  assert.deepEqual(sparse.line, sparse.trend);
  assert.equal(displayCurve([], undefined, settings).samples.length, 0);
});

test("the moving glucose label uses the raw sample and its time, and clears in a gap", async () => {
  const { nearest } = await client("suunto-cursor");
  const points = [reading(9, 6.9), reading(10, 7.3), reading(41, 5.2)];
  const { samples } = displayCurve(points, [[9 * 60000, 6.9, 7.5]], settings);
  const at = (min: number) => nearest(samples, min * 60000, 10 * 60000);
  assert.deepEqual(at(9.4), { t: 9 * 60000, v: 6.9, mean: 7.5 });
  assert.equal(at(9.5).v, 6.9);
  assert.equal(at(9.6).t, 10 * 60000);
  assert.equal(at(20).v, 7.3);
  assert.equal(at(21), null);
  assert.equal(at(41).v, 5.2);
  assert.equal(nearest([], 0, 0), null);
});

test("one cursor distinguishes watch time, minute means, hour blocks and missing or distant samples", async () => {
  const { timelineAt, heartAt } = await client("suunto-cursor");
  const m = 60_000;
  const d = {
    training: [{ id: 1, points: [reading(9.9, 110), reading(10.7, 136)] }],
    workouts: [{ start: 9 * m, end: 17 * m, label: "cycling" }],
    sleeps: [{ start: 60 * m, end: 80 * m }, { start: 85 * m, end: 100 * m }],
    hours: [{ start: 60 * m, end: 120 * m, v: 65 }],
    watch: [reading(20, 72)],
  };
  const series = displayCurve([reading(10, 5)], null, { low: 3.9, high: 10 });
  const at = (min: number) => timelineAt(d, series, min * m);
  assert.equal(at(10).hr.v, 136);
  assert.equal(at(10).workout.label, "cycling");
  assert.equal(at(16).source, "watch");
  assert.equal(at(16).hr.t, 20 * m);
  assert.equal(at(26).hr, null);
  assert.equal(at(26).glucose, null);
  assert.equal(at(70).source, "hour");
  assert.ok(at(70).sleep);
  assert.equal(at(82).sleep, undefined);
  assert.equal(at(120).hr, null);
  const heart = { watch: d.watch, hours: d.hours, training: d.training };
  assert.equal(heartAt(heart, 10 * m).source, "workout");
  assert.equal(heartAt(heart, 25 * m).hr.t, 20 * m);
  assert.deepEqual(heartAt(heart, 25 * m + 1), { hr: null, source: null });
  assert.equal(heartAt(heart, 60 * m).source, "hour");
  assert.equal(heartAt(heart, 120 * m).hr, null);
  const fine = {watch:[], hours:[], training:[{id:2, highResolution:true,
    points:[{t:0,v:100},{t:5000,v:108},{t:55000,v:135}]}]};
  assert.equal(heartAt(fine, 4100).hr.v,108);
  assert.equal(heartAt(fine, 4100).highResolution,true);
  assert.equal(heartAt(fine, 30000).hr,null);
  assert.equal(heartAt(fine, 54000).hr.v,135);
});
