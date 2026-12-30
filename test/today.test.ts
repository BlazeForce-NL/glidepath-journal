import { selectTypes } from "../src/insulin.ts";
/**
 * Today screen (plan 2026-12-18, S1): latest sensor value with a descriptive trend, and the old
 * standalone training address now serving the app. Synthetic data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { importFile } from "../src/importers/index.ts";
import { libreCsv } from "./helpers.ts";
import { saveEntry } from "../src/logbook.ts";
import { seedReference } from "../src/reference.ts";
import { updateSettings } from "../src/settings.ts";
import { localStartUtc } from "../src/analytics/time.ts";
import { rangeStreak } from "../src/analytics/live-insights.ts";

const TZ = "Europe/Amsterdam";

/** Local Amsterdam time as the LibreView export writes it: DD-MM-YYYY HH:MM. */
function libreTs(ms: number): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}`;
}

async function withServer(values: [number, string][], fn: (url: (p: string) => string) => Promise<void>, setup?: (db: ReturnType<typeof openDb>) => void) {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-today-"));
  const db = openDb(join(dir, "t.db"));
  if (values.length) {
    const p = join(dir, "libre.csv");
    writeFileSync(p, libreCsv(values.map(([ms, v]) => ({ ts: libreTs(ms), type: 0, historic: v }))));
    importFile(db, p, { rawDir: join(dir, "raw"), timeZone: TZ });
  }
  setup?.(db);
  const cfg: Config = {
    dataDir: dir, dbPath: join(dir, "t.db"), rawDir: join(dir, "raw"), host: "127.0.0.1", port: 0,
    timeZone: TZ, authUser: null, authPassword: null, targetLow: 3.9, targetHigh: 10, llu: null, access: null, mcp: null,
  };
  const app = createApp(db, cfg);
  const server: Server = createServer((req, res) => void app(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  try {
    await fn((p) => `http://127.0.0.1:${port}${p}`);
  } finally {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("latest glucose: fresh value with a rising trend", async () => {
  const now = Date.now();
  await withServer([[now - 20 * 60_000, "6,0"], [now - 5 * 60_000, "7,5"]], async (url) => {
    const r = await (await fetch(url("/api/v1/glucose/latest"))).json() as { latest: { v: number }; trend: string; trendMinutes: number; pendingProposals: number };
    assert.equal(r.latest.v, 7.5);
    assert.equal(r.trend, "rising");
    assert.equal(r.trendMinutes, 15);
    assert.equal(r.pendingProposals, 0);
  });
});

test("time in or out of range starts at an observed change; a gap or the first reading makes it a minimum", () => {
  const now = 1_800_000_000_000, m = 60_000;
  const rows = (...points: [minutesAgo: number, v: number][]) => points.map(([ago, v]) => ({ t: now - ago * m, v })) as Parameters<typeof rangeStreak>[0];
  const streak = (r: ReturnType<typeof rows>) => rangeStreak(r, 3.9, 10, now, 15 * m);
  assert.deepEqual(streak(rows([40, 10.4], [30, 10], [15, 8], [1, 7])), { state: "within", since: now - 30 * m, minutes: 29, atLeast: false });
  assert.deepEqual(streak(rows([60, 11], [30, 8], [15, 8], [1, 7])), { state: "within", since: now - 30 * m, minutes: 29, atLeast: true });
  assert.deepEqual(streak(rows([15, 3.8], [1, 3.5])), { state: "lo", since: now - 15 * m, minutes: 14, atLeast: true });
  assert.equal(streak(rows([30, 7], [16, 7])), null, "stale");
  assert.equal(streak([]), null);
});

test("the last logged insulin is the newest dose, never long-acting insulin and never zero when nothing was logged", async () => {
  const now = Date.now();
  const read = async (setup?: (db: ReturnType<typeof openDb>) => void) => {
    let result: unknown;
    await withServer([], async url => {
      result = (await (await fetch(url("/api/v1/glucose/latest?range=1h"))).json() as { lastBolus: unknown }).lastBolus;
    }, setup);
    return result;
  };
  assert.equal(await read(), null);
  const dose = (use: string) => (db: ReturnType<typeof openDb>) => {
    seedReference(db);
    const id = Number(db.prepare("SELECT id FROM insulin_type WHERE use_kind=? LIMIT 1").get(use)!.id);
    selectTypes(db, { ids: [id], revision: 0 });
    for (const [ago, units] of [[180, 4], [90, 2]] as const) {
      const [d, time] = libreTs(now - ago * 60_000).split(" ");
      saveEntry(db, null, { date: d!.split("-").reverse().join("-"), time, insulinTypeId: id, insulinUnits: units }, TZ);
    }
  };
  assert.deepEqual(await read(dose("bolus")), { at: Math.floor((now - 90 * 60_000) / 60_000) * 60_000, units: 2 });
  assert.equal(await read(dose("basal")), null);
});

test("the limits card updates the live display separately from the basal schedule and journal", async () => {
  let database: ReturnType<typeof openDb>;
  await withServer([], async url => {
    const path = url("/api/v1/settings");
    const change = (patch: Record<string, number>) => fetch(path, {
      method: "PUT", headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: new URL(path).origin },
      body: JSON.stringify(patch),
    });
    const original = await (await fetch(path)).json() as Record<string, unknown>;
    const patch = { changeLowMargin: 1.1, changeHighMargin: 0.6 };
    assert.equal((await change(patch)).status, 200);
    assert.equal((await change({ changeHighMargin: 5 })).status, 400);
    const live = await (await fetch(url("/api/v1/glucose/latest"))).json() as { settings: Record<string, unknown> };
    assert.deepEqual(live.settings, { ...original, ...patch });
    assert.equal((await change({ low: 4.1, high: 9.3 })).status, 200);
    assert.equal(database.prepare("SELECT count(*) n FROM basal_day").get()!.n, 0);
    assert.equal(database.prepare("SELECT count(*) n FROM log_entry").get()!.n, 0);
  }, db => {
    database = db;
    seedReference(db);
    const id = db.prepare("SELECT id FROM insulin_type WHERE use_kind='basal' LIMIT 1").get()!.id;
    selectTypes(db,{ids:[Number(id)],revision:0});
    updateSettings(db, { basalSchedule: { enabled: true, insulinTypeId: id, units: 12, time: "22:00" } }, {}, Date.now() - 48 * 3600000);
  });
});

test("Today opts into Suunto heart rate independently of glucose and keeps the header current while browsing", async () => {
  const now = Date.now(), hour = 3600000, latest = now - 15 * 60000, prior = now - 4 * hour;
  await withServer([], async url => {
    const path = url("/api/v1/glucose/latest?range=1h");
    const plain = await (await fetch(path)).json() as { heart?: unknown };
    assert.ok(!("heart" in plain));
    const view = async (tail = "") => await (await fetch(path + "&heart=1" + tail)).json() as {
      heart: { latest: { t: number; v: number; source: string }; watch: { t: number }[] }; readings: unknown[];
    };
    const live = await view();
    assert.equal(live.readings.length, 0);
    assert.deepEqual(live.heart.watch.map(p => p.t), [latest]);
    assert.deepEqual(live.heart.latest, { t: latest, v: 73, source: "watch", provider: "suunto" });
    const pinned = await view("&at=" + (prior + hour / 2));
    assert.deepEqual(pinned.heart.watch.map(p => p.t), [prior]);
    assert.deepEqual(pinned.heart.latest, live.heart.latest);
    assert.deepEqual((await view("&at=" + (prior - hour))).heart.watch, []);
  }, db => {
    const job = db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status)
      VALUES ('suunto_api','synthetic','test','test','test',?,'ok')`).run(now).lastInsertRowid;
    const sample = db.prepare("INSERT INTO wellness_hr_sample_all(start_utc,hr_avg,import_job_id,updated_at) VALUES (?,?,?,?)");
    sample.run(prior, 61, job, now);
    sample.run(latest, 73, job, now);
    sample.run(now + hour, 85, job, now);
  });
});

test("the five-minute line never replaces the latest value, actual readings or measured changes", async () => {
  const end = Math.floor(Date.now() / 60_000) * 60_000 - 10_000;
  const values = [5, 6, 6, 7, 7, 9];
  await withServer([], async url => {
    const res = await fetch(url("/api/v1/glucose/latest?range=3h"));
    assert.equal(res.status, 200);
    const data = await res.json() as {
      latest: { t: number; v: number }; changes: { minutes: number; delta: number }[];
      readings: { v: number }[]; curveMinutes: [number, number, number | null][];
    };
    assert.deepEqual(data.curveMinutes.at(-1), [end, 9, 7]);
    const date = libreTs(end).split(" ")[0]!.split("-").reverse().join("-");
    const sport = await (await fetch(url("/api/v1/sport-glucose/timeline?mode=day&date=" + date))).json() as {
      curveMinutes: [number, number, number | null][];
    };
    assert.deepEqual(sport.curveMinutes.at(-1), data.curveMinutes.at(-1));
    assert.deepEqual(data.readings.map(r => r.v), values);
    assert.equal(data.latest.v, 9);
    assert.equal(data.latest.t, end);
    assert.equal(data.changes.find(c => c.minutes === 5)?.delta, 4);
  }, db => {
    const job = db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status)
      VALUES ('librelinkup','synthetic','test','test','test',?,'ok')`).run(end).lastInsertRowid;
    const source = db.prepare(`INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json)
      VALUES ('librelinkup',?,?,'glucose','{"type":1}')`);
    const reading = db.prepare(`INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,
      local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app)
      VALUES (?,'llu',?,'',?,'explicit','exact',?,?,'mg/dL','synthetic')`);
    values.forEach((v, i) => reading.run(source.run(String(i), job).lastInsertRowid,
      end - (values.length - 1 - i) * 60_000, TZ, v, String(18 * v)));
  });
});

test("Today and Insights share activity periods, including carry-in without heart rate or extra log rows", async () => {
  const date = "2024-06-03", midnight = localStartUtc(date, TZ);
  const at = midnight + 3600000;
  const periods = [{ start: midnight - 600000, end: midnight + 1200000, label: "Fietsen", estimated: false }];
  await withServer([], async url => {
    for (const path of ["/api/v1/glucose/latest?range=1h&at=" + at,
      "/api/v1/glucose/latest?range=1h&heart=1&at=" + at,
      "/api/v1/sport-glucose/timeline?mode=day&date=" + date]) {
      const response = await fetch(url(path));
      assert.equal(response.status, 200);
      const d = await response.json() as { activities: { key: string }[]; events?: unknown[]; moments?: unknown[] };
      assert.deepEqual(d.activities.map(({ key, ...period }) => period), periods);
      assert.deepEqual(d.events ?? d.moments, []);
    }
  }, db => {
    seedReference(db);
    saveEntry(db, null, { date: "2024-06-02", time: "23:50", exerciseType: "Fietsen", exerciseMin: 30 }, TZ);
  });
});

test("Sport & glucose timeline validates bounds and does not cache health data", async () => {
  const last = Math.floor(Date.now() / 60_000) * 60_000 - 2 * 60_000;
  const local = libreTs(last).split(" ")[0]!.split("-").reverse().join("-");
  await withServer([[last, "6,8"]], async url => {
    const route = "/api/v1/sport-glucose/timeline";
    const res = await fetch(url(route + "?mode=day&date=" + local));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    const d = await res.json() as { from: number; to: number; readings: { t: number; v: number }[]; watch: unknown[] };
    assert.deepEqual(d.readings, [{ t: last, v: 6.8 }]);
    assert.deepEqual(d.watch, []);
    assert.equal(d.from, localStartUtc(local, TZ));
    for (const [q, status] of [
      ["?mode=night&date=2026-02-29", 400], ["?mode=year&date=2026-01-01", 400],
      ["?mode=training&id=0", 400], ["?mode=training&id=1", 404], ["/extra?mode=day&date=" + local, 404],
    ] as const) assert.equal((await fetch(url(route + q))).status, status);
  });
});

test("latest glucose: no trend when the newest value is older than 30 minutes", async () => {
  const now = Date.now();
  await withServer([[now - 70 * 60_000, "6,0"], [now - 55 * 60_000, "9,0"]], async (url) => {
    const r = await (await fetch(url("/api/v1/glucose/latest"))).json() as { latest: { v: number }; trend: string | null; trendMinutes: number | null };
    assert.equal(r.latest.v, 9);
    assert.equal(r.trend, null);
    assert.equal(r.trendMinutes, null);
  });
});

test("latest glucose: empty database gives null, unknown sub path 404", async () => {
  await withServer([], async (url) => {
    const r = await (await fetch(url("/api/v1/glucose/latest"))).json() as { latest: unknown; trend: unknown };
    assert.equal(r.latest, null);
    assert.equal(r.trend, null);
    assert.equal((await fetch(url("/api/v1/glucose/other"))).status, 404);
  });
});

test("latest glucose: 24 hours of readings and the logged moments of that window", async () => {
  const now = Date.now();
  const at = (ms: number) => { const [d, tm] = libreTs(ms).split(" "); const [dd, mm, yy] = d!.split("-"); return { date: `${yy}-${mm}-${dd}`, time: tm }; };
  await withServer([[now - 23 * 3_600_000, "5,0"], [now - 10 * 3_600_000, "8,0"], [now - 30 * 3_600_000, "6,0"]], async (url) => {
    const r = await (await fetch(url("/api/v1/glucose/latest"))).json() as {
      readings: { v: number }[]; events: { kind: string; description: string; carbs: number | null; t: number }[]; from: number; to: number;
    };
    assert.deepEqual(r.readings.map((x) => x.v), [5, 8]);
    assert.ok(r.to - r.from === 24 * 3_600_000);
    assert.equal(r.events.length, 1);
    assert.equal(r.events[0]!.kind, "meal");
    assert.equal(r.events[0]!.carbs, 40);
    assert.ok(r.events.every((e) => e.t >= r.from && e.t <= r.to + 60_000));
    // Tiles follow the same window: only the lunch in the last 24 hours counts.
    const w = r as unknown as { totals: { carbs: number }; stats: { n: number }; source: string };
    assert.equal(w.totals.carbs, 40);
    assert.equal(w.source, "sensor");
    assert.equal(w.stats.n, 2);
  }, (db) => {
    saveEntry(db, null, { ...at(now - 2 * 3_600_000), carbsExtra: 40, note: "lunch" }, TZ);
    saveEntry(db, null, { ...at(now - 30 * 3_600_000), carbsExtra: 20, note: "te oud" }, TZ);
  });
});

test("latest glucose: range=today covers local 00:00-24:00, latest stays independent; bad range 400", async () => {
  const now = Date.now();
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const sinceMidnight = (Number(p.hour) * 60 + Number(p.minute)) * 60_000;
  await withServer([[now - sinceMidnight - 60 * 60_000, "5,0"], [now - 5 * 60_000, "7,0"]], async (url) => {
    const r = await (await fetch(url("/api/v1/glucose/latest?range=today"))).json() as {
      range: string; from: number; to: number; readings: { t: number; v: number }[]; latest: { v: number };
    };
    assert.equal(r.range, "today");
    assert.ok(r.to - r.from >= 23 * 3_600_000 && r.to - r.from <= 25 * 3_600_000);
    assert.ok(r.from <= now && r.to > now);
    assert.ok(r.readings.every((x) => x.t >= r.from));
    assert.equal(r.latest.v, 7);
    assert.equal((await fetch(url("/api/v1/glucose/latest?range=week"))).status, 400);
  });
});

test("the old training address serves the app", async () => {
  await withServer([], async (url) => {
    const res = await fetch(url("/trainingen?id=3"));
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<script type="module" src="\/js\/main.js">/);
    assert.equal((await fetch(url("/app.js"))).status, 404);
  });
});

test("24h and today separate pending records from confirmed totals and reject stale skip", async (t) => {
  const today = "2026-12-11";
  let basalId=0;
  const midnight = localStartUtc(today, TZ);
  t.mock.method(Date, "now", () => midnight + 60_000);
  await withServer([], async (url) => {
    const path = url("/api/v1/basal");
    const result = await (await fetch(path)).json() as { days: { date: string; status: string; entry: {id:number} | null }[] };
    const pending = result.days.find(d => d.status === "auto")!;
    assert.equal(pending.date, "2026-12-10");
    const window = async (range: string) => await (await fetch(url("/api/v1/glucose/latest?range=" + range))).json() as {
      events: {basalPending:boolean}[]; totals: {basal:number}
    };
    assert.equal((await window("today")).totals.basal, 0);
    const before = await window("24h");
    assert.equal(before.events[0]?.basalPending, true);
    assert.equal(before.totals.basal, 0);
    const noteEdit = await fetch(url("/api/v1/logbook/"+pending.entry!.id), {method:"PUT",
      headers: { "Content-Type":"application/json","X-Glidepath-Action":"1",Origin:new URL(path).origin },
      body:JSON.stringify({date:pending.date,time:"22:00",insulinTypeId:basalId,insulinUnits:12,note:"Synthetic note only"})});
    assert.equal(noteEdit.status,200);
    const edited=await window("24h");
    assert.equal(edited.events[0]?.basalPending,true);
    assert.equal(edited.totals.basal,0);
    const post = (action: string) => fetch(path + "/" + pending.date, { method: "POST",
      headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1", Origin: new URL(path).origin },
      body: JSON.stringify({ action, entryId: pending.entry!.id }) });
    assert.equal((await post("confirm")).status, 200);
    assert.equal((await post("skip")).status, 409);
    const after = await window("24h");
    assert.equal(after.events[0]?.basalPending, false);
    assert.equal(after.totals.basal, 12);
  }, db => {
    seedReference(db);
    const id = db.prepare("SELECT id FROM insulin_type WHERE use_kind='basal' LIMIT 1").get()!.id;
    basalId=Number(id);
    selectTypes(db,{ids:[Number(id)],revision:0});
    updateSettings(db, { basalSchedule: { enabled: true, insulinTypeId: id, units: 12, time: "22:00" } }, {}, midnight - 6 * 3600_000);
  });
});

test("training chart includes elapsed time across midnight, while comparison uses the first two hours",async t=>{
  const at = localStartUtc("2026-10-10",TZ,23*60+50), now = at + 4*3600000;
  t.mock.method(Date,"now",()=>now);
  let key = "";
  await withServer([[at,"6,0"],[at+15*60000,"8,0"],[at+120*60000,"7,2"]], async url=>{
    const path = url("/api/v1/glucose/moment-chart");
    const call = async (workout:boolean) => {
      const r = await fetch(path,{method:"POST",
        headers:{Origin:new URL(path).origin,"Content-Type":"application/json","X-Glidepath-Action":"1"},
        body:JSON.stringify({key, at, before:60, after:120, workout})});
      assert.equal(r.status,200);
      return await r.json() as {to:number; focusAt:number; activities:{key:string;end:number}[]; readings:{v:number}[]};
    };
    const detail = await call(true), comparison = await call(false);
    assert.equal(detail.focusAt,at);
    assert.equal(detail.to-comparison.to,30*60000);
    assert.equal(detail.activities[0]?.key,key);
    assert.equal(detail.activities[0]?.end,at+30*60000);
    assert.deepEqual(comparison.readings.map(r=>r.v),[6,8,7.2]);
    const list = url("/api/v1/comparison-moments?from=2026-10-10&to=2026-10-11");
    const res = await (await fetch(list)).json() as {events:{key:string}[]};
    assert.deepEqual(res.events.map(e=>e.key),[key]);
  }, db=>{
    const row = db.prepare("INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,elapsed_s) VALUES ((SELECT id FROM source_record LIMIT 1),'running',?,'',120,1200,1800)").run(at);
    key = "suunto:"+row.lastInsertRowid;
  });
});

test("glucose windows use a live header and compare only authenticated, matching moments",async t=>{
  const date="2026-10-10";
  const meal=localStartUtc(date,TZ)+12*3600000;
  const now=meal+26*3600000;
  t.mock.method(Date,"now",()=>now);
  let key="";
  await withServer([[meal,"6,0"],[meal+15*60000,"8,0"],[now-60000,"7,2"]],async url=>{
    const route=url("/api/v1/glucose/");
    const view=await (await fetch(route+"latest?range=3h&at="+(meal+2*3600000)+"&recap=1")).json() as {
      pinned:boolean; latest:{v:number}; readings:{v:number}[]; recap:{date:string}; lastFood:unknown;
      events:{key:string;peak:number}[]; changes:unknown[];
    };
    assert.equal(view.pinned,true);
    assert.equal(view.latest.v,7.2);
    assert.equal(view.recap.date,"2026-10-11");
    assert.equal(view.lastFood,null);
    assert.deepEqual(view.readings.map(r=>r.v),[6,8]);
    assert.equal(view.events[0]?.key,key);
    assert.equal(view.events[0]?.peak,8);
    assert.equal(view.changes.length,4);
    assert.equal((await fetch(route+"latest?range=1h&at="+(now+1))).status,400);
    const compare=(id:string,at:number,header=true)=>fetch(route+"compare",{method:"POST",
      headers:{Origin:new URL(route).origin,"Content-Type":"application/json",...(header?{"X-Glidepath-Action":"1"}:{})},
      body:JSON.stringify({key:id,at})});
    assert.equal((await compare(key,meal,false)).status,403);
    assert.equal((await compare(key,now+1)).status,400);
    assert.equal((await compare("fake",meal)).status,400);
    assert.equal((await compare(key,meal+1)).status,404);
    const r=await compare(key,meal);
    assert.equal(r.status,200);
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal(((await r.json()) as {reason:string}).reason,"recipe");
    const list = url("/api/v1/comparison-moments");
    assert.equal((await fetch(list+"?from=2026-01-01&to=2026-06-01")).status,400);
    assert.equal((await fetch(list+"?at="+(now+1))).status,400);
    const available = await (await fetch(list+"?at="+meal)).json() as {events:{key:string;t:number}[]};
    assert.deepEqual(available.events.map(e=>[e.key,e.t]), [[key,meal]]);
    const chart = (props:Record<string,unknown>, header=true)=>fetch(route+"moment-chart",{method:"POST",
      headers:{Origin:new URL(route).origin,"Content-Type":"application/json",...(header?{"X-Glidepath-Action":"1"}:{})},
      body:JSON.stringify({key, at:meal, before:30, after:120, workout:false, ...props})});
    assert.equal((await chart({},false)).status,403);
    for (const props of [{before:-1},{after:720},{workout:"true"},{at:now+1},{other:true}])
      assert.equal((await chart(props)).status,400);
    assert.equal((await chart({workout:true})).status,404);
    assert.equal((await chart({at:meal+1})).status,404);
    const response = await chart({});
    assert.equal(response.status,200);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const data = await response.json() as {focusKey:string;from:number;readings:unknown[];heart:{latest:unknown}};
    assert.equal(data.focusKey,key);
    assert.equal(data.from,meal-30*60000);
    assert.deepEqual(data.readings,view.readings);
    assert.equal(data.heart.latest,null);
  }, db=>{
    seedReference(db);
    key="log:"+saveEntry(db,null,{date,time:"12:00",carbsExtra:23},TZ);
  });
});

test("a 48-hour history cannot turn yesterday's stale value into the current reading",async t=>{
  const now=Date.parse("2026-11-02T03:00:00Z");
  t.mock.method(Date,"now",()=>now);
  await withServer([[now-36*3600000,"7,2"]],async url=>{
    const result=await (await fetch(url("/api/v1/glucose/latest?range=48h"))).json() as {
      readings:unknown[]; latest:unknown; trend:unknown; changes:{delta:unknown}[];
    };
    assert.equal(result.latest,null);
    assert.equal(result.trend,null);
    assert.equal(result.readings.length,1);
    assert.ok(result.changes.every(r=>r.delta===null));
  });
});

test("forecast lab is off by default, no-store, opt-in and CSRF guarded",async ()=>{
  await withServer([],async url=>{
    const route=url("/api/v1/forecast");
    const initial=await fetch(route);
    assert.match(initial.headers.get("cache-control")??"",/no-store/);
    assert.equal((await initial.json() as {state:string}).state,"paused");
    const change=(body:unknown,guard=true)=>fetch(route,{method:"POST",
      headers:{Origin:new URL(route).origin,"Content-Type":"application/json",...(guard?{"X-Glidepath-Action":"1"}:{})},
      body:JSON.stringify(body)});
    assert.equal((await change({enabled:true},false)).status,403);
    assert.equal((await change({enabled:"yes"})).status,400);
    assert.equal((await change({enabled:true,estimate:7})).status,400);
    assert.equal((await change({enabled:true})).status,200);
    const r=await (await fetch(route)).json() as {enabled:boolean;state:string;chart:unknown};
    assert.equal(r.enabled,true);
    assert.equal(r.state,"offline");
    assert.equal(r.chart,null);
    assert.equal((await change({enabled:false})).status,200);
  });
});
test("personal insights is a bounded read-only view, private even on an empty account", async () => {
  await withServer([],async url=>{
    for (const days of [7,28,90]) {
      const res=await fetch(url("/api/v1/insights?days="+days+"&date=2026-03-04"));
      assert.equal(res.status,200);
      assert.match(res.headers.get("cache-control")??"",/no-store/);
      const report=await res.json() as {daysData:unknown[];today:{mean:number|null};meals:unknown[]};
      assert.equal(report.daysData.length,days);
      assert.equal(report.today.mean,null);
      assert.deepEqual(report.meals,[]);
    }
    for(const q of ["days=365","date=2025-02-29","date=2099-12-01","date=invalid"])
      assert.equal((await fetch(url("/api/v1/insights?"+q))).status,400);
  });
});

test("the quarter-hour line follows the sensor history and falls back to live readings", async () => {
  const end = Math.floor(Date.now() / 60_000) * 60_000 - 30_000, start = end - 150 * 60_000;
  await withServer([], async url => {
    const d = await (await fetch(url("/api/v1/glucose/latest?range=3h"))).json() as { curveQuarters: [number, number][]; readings: unknown[]; latest: { v: number } };
    const at = (min: number) => start + min * 60_000;
    // History (5) every 15 minutes up to 90; the slot at 45 is missing, so the live reading of that minute stands in.
    assert.deepEqual(d.curveQuarters, [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150].map(m => [at(m), m === 45 || m > 90 ? 9 : 5]));
    assert.equal(d.latest.v, 9);
  }, db => {
    const job = db.prepare(`INSERT INTO import_job(source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status)
      VALUES ('librelinkup','synthetic','test','test','test',?,'ok')`).run(end).lastInsertRowid;
    const source = db.prepare(`INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json)
      VALUES ('librelinkup',?,?,'glucose',?)`);
    const reading = db.prepare(`INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,
      local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app)
      VALUES (?,'llu',?,'',?,'explicit','exact',?,'x','mg/dL','synthetic')`);
    for (let m = 0; m <= 150; m++) {
      const history = m % 15 === 0 && m <= 90 && m !== 45;
      reading.run(source.run(String(m), job, history ? '{"type":0}' : '{"type":1}').lastInsertRowid, start + m * 60_000, TZ, history ? 5 : 9);
    }
  });
});
