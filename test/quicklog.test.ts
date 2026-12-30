/**
 * Quick log and Factoren (2026-12-18): factors carry how often and when they were last logged, a
 * factor alone is a valid logbook moment, the client helpers search and order factors, and the day
 * part follows the same boundaries as the server.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db.ts";
import { seedReference, listFactors } from "../src/reference.ts";
import { saveEntry } from "../src/logbook.ts";
import { dayPart } from "../src/analytics/compute.ts";
// Plain browser module without types: loaded by a variable path, as in food-model.test.ts.
const client = "../public/js/factors.js";
const { effectKind, factorMatches, byUse } = await import(client);

const TZ = "Europe/Amsterdam";

test("factors: times logged and last logged moment", () => {
  const dir = mkdtempSync(join(tmpdir(), "glidepath-quick-"));
  const db = openDb(join(dir, "t.db"));
  try {
    seedReference(db);
    const stress = listFactors(db).find((f) => f.name.startsWith("Stress"))!;
    assert.equal(stress.timesLogged, 0);
    assert.equal(stress.lastLoggedUtc, null);
    saveEntry(db, null, { date: "2026-12-17", time: "09:00", factorId: stress.id }, TZ);
    saveEntry(db, null, { date: "2026-12-18", time: "21:00", factorId: stress.id, note: "drukke dag" }, TZ);
    const after = listFactors(db).find((f) => f.id === stress.id)!;
    assert.equal(after.timesLogged, 2);
    assert.equal(after.lastLoggedUtc, Date.UTC(2026, 11, 18, 20, 0));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("factors: effect direction, search over all texts, most recent first", () => {
  assert.equal(effectKind("Stijgt (vertraagd)"), "up");
  assert.equal(effectKind("Daalt (risico)"), "down");
  assert.equal(effectKind("Wisselend"), "other");
  assert.equal(effectKind(null), "other");
  const f = { id: 1, name: "Slaaptekort / slechte nacht", category: "Slaap", effect: "Stijgt", explanation: "Minder gevoelig voor insuline", experience: "na nachtdienst" };
  assert.ok(factorMatches(f, "slaap"));
  assert.ok(factorMatches(f, "NACHTDIENST"));
  assert.ok(factorMatches(f, "slechte insuline"));
  assert.ok(!factorMatches(f, "alcohol"));
  const list = [
    { id: 1, timesLogged: 0, lastLoggedUtc: null },
    { id: 2, timesLogged: 5, lastLoggedUtc: 100 },
    { id: 3, timesLogged: 1, lastLoggedUtc: 200 },
  ];
  assert.deepEqual(byUse(list).map((x: { id: number }) => x.id), [3, 2, 1]);
});

test("quick log: day part boundaries match the server, exercise is left out", () => {
  // quicklog.js imports browser modules, so check its day part table against the server by text.
  const src = readFileSync(new URL("../public/js/views/quicklog.js", import.meta.url), "utf8");
  assert.match(src, /export const QUICK_TYPES = \["meal", "insulin", "factor", "feeling", "weight", "note", "dextrose"\]/);
  const body = src.slice(src.indexOf("export function dayPartAt"), src.indexOf("let open = null"));
  const dayPartAt = new Function(`${body.replace("export ", "")}; return dayPartAt;`)() as (s: string) => string;
  for (let m = 0; m < 1440; m += 5) {
    const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    assert.equal(dayPartAt(hhmm), dayPart(m), hhmm);
  }
});
