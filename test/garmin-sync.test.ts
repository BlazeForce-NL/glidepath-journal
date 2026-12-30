import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { createApp } from "../src/server.ts";
import { deleteRange } from "../src/privacy.ts";
import { createGarminSync, ConnectError } from "../src/wearables/garmin/service.ts";
import { readWatchFile } from "../src/wearables/files.ts";
import { daily, fakeGarmin, fit, jwt, KEY, training, zip, type Fake } from "./garmin-fixtures.ts";

const NOW = Date.UTC(2026, 2, 3, 11), RUN = Date.UTC(2026, 2, 3, 8), HOUR = 3_600_000, URL_ = "https://glidepath.example";
const LIST = "/activitylist-service/", DAILY = "/usersummary-service/", FILE = "/download-service/", TOKEN = "/personalapitoken-service/";
const inRange = (rows: { calendarDate: string }[]) => (u: URL) => ({ data: rows.filter((r) => r.calendarDate >= u.searchParams.get("startDate")! && r.calendarDate <= u.searchParams.get("endDate")!) });
const activities = (rows: { startTimeLocal: string }[]) => (u: URL) => rows.filter((r) => r.startTimeLocal.slice(0, 10) >= u.searchParams.get("startDate")! && r.startTimeLocal.slice(0, 10) <= u.searchParams.get("endDate")!)
  .slice(Number(u.searchParams.get("start")), Number(u.searchParams.get("start")) + Number(u.searchParams.get("limit")));

function setup(t: TestContext, more: Partial<Config> = {}, answers: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gp-garmin-")), dataDir = join(dir, "data"), keys = join(dir, "keys");
  mkdirSync(join(dataDir, "raw"), { recursive: true }); mkdirSync(keys);
  const cfg: Config = { dataDir, rawDir: join(dataDir, "raw"), dbPath: join(dataDir, "test.db"), timeZone: "Europe/Amsterdam", host: "127.0.0.1", port: 0, authUser: null, authPassword: null,
    access: { teamDomain: "test.cloudflareaccess.com", audience: "test", allowedEmails: ["owner@example.org"] }, mcp: { publicUrl: URL_ }, llu: null, lluKeyDir: keys, garmin: { key: null, intervalMin: 60 }, targetLow: 3.9, targetHigh: 10, ...more };
  const db = openDb(cfg.dbPath);
  let at = NOW;
  const now = () => at, fake = fakeGarmin(now, { [DAILY]: inRange([daily("2026-03-02"), daily("2026-03-03")]), [LIST]: activities([training(501, RUN)]), [FILE]: zip("501_ACTIVITY.fit", fit(RUN)), ...answers });
  const services: ReturnType<typeof createGarminSync>[] = [];
  const service = (wait: (ms: number) => Promise<void> = async () => {}) => { const s = createGarminSync(db, cfg, fake.http, now, wait); services.push(s); return s; };
  t.after(() => { services.forEach((s) => s.stop()); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const n = (sql: string) => Number(Object.values(db.prepare(sql).get()!)[0]);
  return { cfg, db, dir, dataDir, keys, fake, service, now, n, later: (ms: number) => { at += ms; } };
}
type Service = ReturnType<typeof createGarminSync>;
async function idle(s: Service) { for (let i = 0; s.status().busy && i < 400; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(s.status().busy, false); }
const connect = async (s: Service, more: Record<string, unknown> = {}) => { await s.connect({ key: KEY, shareOk: true, historyFrom: "2026-03-01", ...more }); await idle(s); };
const set = (s: Service, name: string) => s.status().datasets.find((d) => d.name === name)!;
const refused = (reason: string) => (e: unknown) => e instanceof ConnectError && e.reason === reason;

test("off by default, and nothing is possible without the flag", async (t) => {
  const { service, cfg, fake } = setup(t, { garmin: null });
  const s = service();
  assert.equal(s.status().enabled, false);
  assert.equal(s.status().available, false);
  await assert.rejects(s.connect({ key: KEY, shareOk: true }), refused("busy"));
  s.start(); await s.tick(true);
  assert.equal(fake.calls.length, 0);
  assert.equal(existsSync(join(cfg.dataDir, "garmin.enc")), false);
});
test("the settings refuse a wrong flag or a too short interval", () => {
  const keep = { ...process.env };
  try {
    delete process.env.GLIDEPATH_GARMIN;
    assert.equal(loadConfig().garmin, null);
    process.env.GLIDEPATH_GARMIN = "yes";
    assert.throws(() => loadConfig());
    process.env.GLIDEPATH_GARMIN = "on"; process.env.GLIDEPATH_GARMIN_INTERVAL_MIN = "5";
    assert.throws(() => loadConfig());
    process.env.GLIDEPATH_GARMIN_INTERVAL_MIN = "45";
    assert.deepEqual(loadConfig().garmin, { key: null, intervalMin: 45 });
  } finally { process.env = keep; }
});
test("no connection when the key store is inside the data, or with more than one user", (t) => {
  const a = setup(t);
  mkdirSync(join(a.dataDir, "keys"));
  a.cfg.lluKeyDir = join(a.dataDir, "keys");
  assert.equal(a.service().status().available, false);
  a.cfg.lluKeyDir = a.keys; a.cfg.access!.allowedEmails = ["owner@example.org", "other@example.org"];
  assert.equal(a.service().status().available, false);
});

test("connect checks the key first, stores it encrypted and shows it nowhere", async (t) => {
  const { service, fake, dataDir, keys, db, n } = setup(t);
  const s = service();
  await assert.rejects(s.connect({ key: "short", shareOk: true }), refused("key"));
  await assert.rejects(s.connect({ key: KEY }), refused("input"), "the owner must agree first");
  await assert.rejects(s.connect({ key: KEY, shareOk: true, historyFrom: "2027-01-01" }), refused("input"));
  assert.equal(fake.calls.length, 0);
  fake.key = "another-key-that-is-valid";
  await assert.rejects(s.connect({ key: KEY, shareOk: true }), refused("key"));
  assert.equal(existsSync(join(dataDir, "garmin.enc")), false);
  assert.equal(s.status().connected, false);
  fake.key = KEY;
  const errors: unknown[] = [], log = console.error;
  console.error = (...a) => { errors.push(a); };
  try { await connect(s, { validDays: 90 }); } finally { console.error = log; }
  assert.equal(s.status().keyExpires, "2026-06-01");
  for(const path of [join(dataDir,"garmin.enc"),join(keys,"garmin.key")]){
    if(process.platform!=="win32"){
      assert.equal(statSync(path).mode & 0o777, 0o600);
    }else{
      const result=execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",`
        $ErrorActionPreference='Stop'
        $acl=[IO.File]::GetAccessControl($env:TEST_FILE)
        $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
        $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
        $acl.AreAccessRulesProtected -and $rules.Count -eq 1 -and $rules[0].IdentityReference -eq $sid -and $rules[0].AccessControlType -eq 'Allow'
      `],{env:{...process.env,TEST_FILE:path},windowsHide:true,encoding:"utf8"});
      assert.equal(result.trim(),"True");
    }
  }
  const token = jwt(NOW + 86_400_000).split(".")[1]!.slice(0, 20);
  const dump = JSON.stringify(s.status()) + JSON.stringify(errors) + readFileSync(join(dataDir, "garmin.enc"), "latin1") +
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((x) => JSON.stringify(db.prepare(`SELECT * FROM "${x.name}"`).all())).join();
  for (const secret of [KEY, token, "12.345678", "98.765432", "Verzonnen plaats", "Verzonnen Persoon", "1234567890", "987654321"]) assert.ok(!dump.includes(secret), secret);
  assert.equal(n("SELECT COUNT(*) FROM activity"), 1);
});

test("a first run stores a training with its measurements, days and history, and a second one changes nothing", async (t) => {
  const { service, db, n, fake, later } = setup(t);
  const s = service();
  await connect(s);
  const a = db.prepare("SELECT provider, sport, external_id, duration_s, distance_m, avg_hr, hr_samples, hr_source, start_local, title FROM activity").get()!;
  assert.deepEqual({ ...a }, { provider: "garmin", sport: "running", external_id: "501", duration_s: 2400, distance_m: 7000, avg_hr: 145, hr_samples: 241, hr_source: "garmin_fit", start_local: "2026-03-03T09:00:00", title: "Ochtendloop" });
  assert.equal(n("SELECT COUNT(*) FROM activity_stream WHERE stream='pace'"), 241);
  assert.equal(n("SELECT COUNT(*) FROM daily_wellness WHERE steps=9000"), 2);
  assert.equal(n("SELECT COUNT(*) FROM wearable_metric WHERE metric='hydration_ml'"), 0, "nothing logged is not zero");
  assert.equal(n("SELECT value FROM wearable_metric WHERE metric='stress_rest_s' LIMIT 1"), 25_000);
  assert.equal(n("SELECT COUNT(*) FROM daily_wellness WHERE balance_avg IS NOT NULL OR stress_active IS NOT NULL"), 0, "never Suunto's own columns");
  assert.deepEqual(db.prepare("SELECT state, file_name FROM activity_file").all().map((x) => ({ ...x })), [{ state: "read", file_name: null }]);
  assert.equal(set(s, "daily").progress, 1);
  assert.equal(set(s, "sleep").state, "empty");
  const jobs = n("SELECT COUNT(*) FROM import_job"), before = JSON.stringify(db.prepare("SELECT * FROM activity_all").all());
  later(2 * HOUR); fake.calls.length = 0;
  await s.tick();
  assert.ok(fake.calls.length > 5);
  assert.ok(!fake.calls.some((c) => c.startsWith(FILE)), "a file is read once");
  assert.equal(n("SELECT COUNT(*) FROM import_job"), jobs, "no change, no import");
  assert.equal(JSON.stringify(db.prepare("SELECT * FROM activity_all").all()), before);
});

test("history goes back in pieces, survives a restart and asks only worn days for daily series", async (t) => {
  const { service, fake, later, n } = setup(t, {}, { [DAILY]: inRange([daily("2025-06-10"), daily("2026-03-02"), daily("2026-03-03")]) });
  let s = service();
  await connect(s, { historyFrom: "2025-03-03" });
  const first = set(s, "daily").from!;
  assert.ok(fake.calls.length <= 130, String(fake.calls.length));
  assert.ok(first < "2026-02-25");
  assert.ok(s.status().next! - s.status().lastSuccess! <= 5 * 60_000 || set(s, "daily").progress === 1);
  s.stop(); s = service();
  for (let i = 0; i < 20 && s.status().datasets.some((d) => d.progress !== null && d.progress < 1); i++) { later(6 * 60_000); await s.tick(); }
  assert.ok(s.status().datasets.every((d) => d.progress === null || d.progress === 1), JSON.stringify(s.status().datasets.map((d) => [d.name, d.from])));
  assert.equal(n("SELECT COUNT(*) FROM daily_wellness WHERE date='2025-06-10'"), 1);
  const asked = fake.calls.filter((c) => c.startsWith("/wellness-service/wellness/dailyHeartRate")).map((c) => c.slice(-10)).filter((d) => d < "2026-02-20");
  assert.deepEqual([...new Set(asked)], ["2025-06-10"]);
  // Everything in: back to the normal pace.
  later(6 * 60_000); await s.tick();
  assert.equal(s.status().next! - s.status().lastSuccess!, HOUR);
});

test("a page that fails stores nothing of that piece and is asked again", async (t) => {
  const rows = Array.from({ length: 60 }, (_, i) => training(1000 + i, RUN - i * HOUR * 0.9, 20)).reverse();
  let broken = true;
  const { service, later, n } = setup(t, {}, { [FILE]: Buffer.alloc(0), [LIST]: (u: URL) => { if (broken && u.searchParams.get("start") === "50") return { surprise: true }; return activities(rows)(u); } });
  const s = service();
  await connect(s);
  assert.equal(set(s, "activities").state, "failed");
  assert.equal(set(s, "activities").error, "invalid");
  assert.equal(set(s, "activities").from, null);
  assert.equal(n("SELECT COUNT(*) FROM activity"), 0);
  assert.equal(s.status().error, null, "the other kinds go on");
  assert.ok(n("SELECT COUNT(*) FROM daily_wellness") > 0);
  broken = false; later(HOUR);
  await s.tick();
  assert.equal(n("SELECT COUNT(*) FROM activity"), 60);
  assert.equal(set(s, "activities").state, "ok");
});

test("a limit stops the whole run and waits as long as Garmin asks", async (t) => {
  const { service, fake, later } = setup(t);
  const s = service();
  fake.status["/sleep-service/"] = 429; fake.retryAfter = "7200";
  await connect(s);
  assert.equal(s.status().error, "limited");
  assert.ok(s.status().next! >= NOW + 2 * HOUR);
  const calls = fake.calls.length;
  await s.tick(true); later(HOUR); await s.tick(true);
  assert.equal(fake.calls.length, calls, "not by hand either");
  delete fake.status["/sleep-service/"]; later(2 * HOUR);
  await s.tick();
  assert.equal(s.status().error, null);
  assert.equal(s.status().failures, 0);
});
test("a refused or unknown kind of data does not hurt the others", async (t) => {
  const { service, fake, n } = setup(t);
  fake.status["/hrv-service/"] = 403; fake.status["/wellness-service/wellness/bodyBattery"] = 404; fake.status["/weight-service/"] = 500;
  const s = service();
  await connect(s);
  assert.equal(set(s, "hrv").state, "forbidden");
  assert.equal(set(s, "body_battery").state, "unsupported");
  assert.equal(set(s, "weight").state, "failed");
  assert.equal(fake.calls.filter((c) => c.startsWith("/weight-service/")).length, 3, "two repeats, then later");
  assert.ok(set(s, "weight").retryAt! > NOW);
  assert.equal(n("SELECT COUNT(*) FROM activity"), 1);
});
test("one new token after a refusal, and a pause when the key itself is gone", async (t) => {
  const { service, fake, later, n } = setup(t);
  const s = service();
  fake.status[LIST] = (k) => (k === 1 ? 401 : 200);
  await connect(s);
  assert.equal(fake.tokens, 2);
  assert.equal(s.status().error, null);
  fake.key = "deleted-at-garmin"; fake.status[LIST] = 200; later(25 * HOUR);
  await s.tick();
  assert.equal(s.status().error, "key");
  assert.equal(s.status().next, null);
  const calls = fake.calls.length;
  later(48 * HOUR); await s.tick(true);
  assert.equal(fake.calls.length, calls);
  assert.equal(n("SELECT COUNT(*) FROM activity"), 1, "what is in stays");
  fake.key = "a-brand-new-synthetic-key";
  await connect(s, { key: "a-brand-new-synthetic-key" });
  assert.equal(s.status().error, null);
  assert.equal(n("SELECT COUNT(*) FROM wearable_event WHERE action='new_key'"), 1);
});
test("another account needs an explicit yes", async (t) => {
  const { service, fake } = setup(t, {}, { "/userprofile-service/": { displayName: "account-one" } });
  const s = service();
  await connect(s);
  fake.answers["/userprofile-service/"] = { displayName: "account-two" };
  await assert.rejects(s.connect({ key: KEY, shareOk: true }), refused("account"));
  await connect(s, { otherAccount: true });
  assert.ok(!JSON.stringify(s.status()).includes("account-"));
});

test("two processes never fetch at the same time, and a lost one is taken over", async (t) => {
  const { service, fake, db, later } = setup(t);
  const a = service();
  await connect(a);
  later(2 * HOUR);
  let free = () => {};
  fake.hold = new Promise((r) => { free = r; });
  const b = service(), one = a.tick(), calls = () => fake.calls.length;
  await new Promise((r) => setTimeout(r, 5));
  const n = calls();
  await b.tick();
  assert.equal(calls(), n);
  free(); fake.hold = undefined; await one;
  db.prepare("INSERT INTO connector_state(name,state_json,updated_at) VALUES ('garmin_lease','{}',?)").run(NOW + 2 * HOUR);
  later(2 * HOUR);
  await b.tick();
  assert.ok(calls() > n);
});
test("disconnect stops a run, forgets the key and keeps the history", async (t) => {
  const { service, fake, dataDir, n, later } = setup(t);
  const s = service();
  await connect(s);
  later(2 * HOUR);
  let free = () => {};
  fake.hold = new Promise((r) => { free = r; });
  const run = s.tick();
  await new Promise((r) => setTimeout(r, 5));
  s.disconnect(); free(); await run;
  assert.equal(existsSync(join(dataDir, "garmin.enc")), false);
  assert.equal(s.status().connected, false);
  assert.equal(n("SELECT COUNT(*) FROM activity"), 1);
  const calls = fake.calls.length;
  later(5 * HOUR); await s.tick(true);
  assert.equal(fake.calls.length, calls);
});
test("a key of the deployment works, is never copied and can be switched off", async (t) => {
  const { service, dataDir, later, fake, n } = setup(t, { garmin: { key: KEY, intervalMin: 60 } });
  const s = service();
  await s.tick();
  assert.equal(n("SELECT COUNT(*) FROM activity"), 1);
  assert.equal(s.status().fromDeployment, true);
  assert.equal(existsSync(join(dataDir, "garmin.enc")), false);
  s.disconnect(); later(5 * HOUR);
  const calls = fake.calls.length;
  await s.tick(true);
  assert.equal(fake.calls.length, calls);
  assert.equal(s.status().connected, false);
});

test("original files are kept encrypted only when asked for, and go with their training", async (t) => {
  const { service, dataDir, cfg, keys, db, n } = setup(t);
  const s = service();
  await connect(s, { keepFiles: true });
  const name = String(db.prepare("SELECT file_name f FROM activity_file").get()!.f), dir = join(dataDir, "watch-files");
  assert.deepEqual(readdirSync(dir), [name]);
  assert.ok(!readFileSync(join(dir, name)).includes(".FIT"));
  assert.deepEqual(readWatchFile(cfg.rawDir, readFileSync(join(keys, "garmin.key")), name), fit(RUN));
  assert.deepEqual(readdirSync(cfg.rawDir), [], "not among the files of a backup");
  deleteRange(db, cfg.timeZone, cfg.rawDir, { from: "2026-03-03", to: "2026-03-04" });
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(n("SELECT COUNT(*) FROM activity_all"), 0);
});
test("a damaged, lying or missing file leaves the summary alone", async (t) => {
  for (const [body, state] of [[Buffer.from("not a zip"), "unreadable"], [zip("1.fit", fit(RUN), 12), "unreadable"], [zip("1.fit", fit(RUN).subarray(0, 900)), "unreadable"], [zip("readme.txt", Buffer.from("x")), "unreadable"], [Buffer.alloc(0), "none"]] as const) {
    const { service, db, fake } = setup(t, {}, { [FILE]: body });
    const s = service();
    const log = console.error; console.error = () => {};
    try { await connect(s); } finally { console.error = log; }
    assert.equal(db.prepare("SELECT state FROM activity_file").get()!.state, state);
    assert.equal(db.prepare("SELECT distance_m d FROM activity").get()!.d, 7000);
    assert.equal(fake.calls.filter((c) => c.startsWith(FILE)).length, 1);
  }
});
test("a deleted period stays away on the next run", async (t) => {
  const { service, cfg, db, n, later } = setup(t);
  const s = service();
  await connect(s);
  deleteRange(db, cfg.timeZone, cfg.rawDir, { from: "2026-03-03", to: "2026-03-04" });
  assert.equal(n("SELECT COUNT(*) FROM activity_all"), 0);
  assert.equal(n("SELECT COUNT(*) FROM wearable_metric WHERE date='2026-03-03'"), 0);
  assert.equal(n("SELECT COUNT(*) FROM source_record WHERE source_type='garmin_api'"), 0);
  later(2 * HOUR); await s.tick();
  assert.equal(n("SELECT COUNT(*) FROM activity_all"), 0);
  assert.equal(n("SELECT COUNT(*) FROM daily_wellness_all"), 1);
});
test("removing everything asks for the name and leaves nothing of Garmin", async (t) => {
  const { service, db, n, dataDir } = setup(t);
  const s = service();
  await connect(s, { keepFiles: true });
  assert.throws(() => s.purge("Garmin"), refused("busy"));
  s.disconnect();
  assert.throws(() => s.purge("yes"), refused("input"));
  const removed = s.purge("Garmin");
  assert.equal(removed.activity, 1);
  for (const x of ["activity_all", "daily_wellness_all", "hr_sample", "activity_stream", "wearable_metric", "wearable_dataset", "import_job", "source_record", "activity_file"]) assert.equal(n(`SELECT COUNT(*) FROM ${x}`), 0, x);
  assert.deepEqual(readdirSync(join(dataDir, "watch-files")), []);
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  assert.equal(s.status().hasData, false);
});
test("a broken key store pauses instead of trying for ever", async (t) => {
  const { service, keys, later, fake } = setup(t);
  await connect(service());
  writeFileSync(join(keys, "garmin.key"), Buffer.alloc(32));
  later(2 * HOUR);
  const s = service(), calls = fake.calls.length;
  await s.tick();
  assert.equal(s.status().error, "storage");
  assert.equal(fake.calls.length, calls);
});

test("web: only the owner's own app can change something, and answers hold no secret", async (t) => {
  const { service, db, cfg } = setup(t);
  const garmin = service(), app = createApp(db, cfg, async (token) => (token === "ok" ? { email: "owner@example.org", sub: "owner" } as never : null), undefined, undefined, undefined, garmin);
  const server = createServer((q, r) => { void app(q, r); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  cfg.mcp!.publicUrl = base;
  const good = { "Cf-Access-Jwt-Assertion": "ok", "X-Glidepath-Action": "1", Origin: base, "Content-Type": "application/json" };
  const call = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = good) => fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const input = { key: KEY, shareOk: true, historyFrom: "2026-03-01" };
  assert.equal((await call("/api/v1/garmin-sync", "GET", undefined, {})).status, 403);
  for (const drop of ["X-Glidepath-Action", "Origin"]) assert.equal((await call("/api/v1/garmin-sync/connect", "POST", input, Object.fromEntries(Object.entries(good).filter(([k]) => k !== drop)))).status, 403, drop);
  assert.equal((await call("/api/v1/garmin-sync/connect", "POST", input, { ...good, Origin: "https://evil.example" })).status, 403);
  assert.equal((await call("/api/v1/garmin-sync/connect", "POST", { ...input, key: "wrong-key-wrong-key" })).status, 422);
  const r = await call("/api/v1/garmin-sync/connect", "POST", input), text = await r.text();
  assert.equal(r.status, 200);
  assert.ok(!text.includes(KEY) && !text.includes("e30."));
  await idle(garmin);
  const w = await (await call("/api/v1/wearables")).json() as { used: string[]; choices: unknown[] };
  assert.deepEqual(w.used, ["garmin"]);
  assert.equal((await call("/api/v1/wearables/choices", "PUT", { choices: [{ from: "2026-03-01", provider: "polar" }] })).status, 400);
  assert.deepEqual(await (await call("/api/v1/wearables/choices", "PUT", { choices: [{ from: "2026-03-01", provider: "garmin" }] })).json(), { choices: [{ from: "2026-03-01", provider: "garmin" }] });
  const m = await (await call("/api/v1/wearables/metrics?start=2026-03-03&end=2026-03-04")).json() as { rows: { metric: string }[] };
  assert.ok(m.rows.some((x) => x.metric === "body_battery_max"));
  assert.equal((await call("/api/v1/wearables/training?id=999")).status, 404);
  assert.equal((await call("/api/v1/garmin-sync", "DELETE")).status, 200);
  assert.equal((await call("/api/v1/garmin-sync/purge", "POST", { confirm: "Garmin" })).status, 200);
});
