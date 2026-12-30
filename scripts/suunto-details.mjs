// Explicit operator action. No public API or MCP write capability.
import { loadConfig } from "../dist/config.js";
import { openDb } from "../dist/db.js";
import { createSuuntoSync } from "../dist/suunto-service.js";
import { addDays, isDate, toLocal, daysBetween } from "../dist/analytics/time.js";
import { watchCoverage } from "../dist/analytics/health/coaching.js";

const cfg = loadConfig();
const today = toLocal(Date.now(), cfg.timeZone).date;
const [flag, end] = process.argv.slice(2);
if (
  flag !== "--through" ||
  !end ||
  !isDate(end) ||
  daysBetween(end, today) < 1 ||
  daysBetween(end, today) > 7 ||
  process.argv.length !== 4
) {
  console.error("Expected --through YYYY-MM-DD for a completed local day in the past seven days.");
  process.exit(2);
}
const db = openDb(cfg.dbPath);
const sync = createSuuntoSync(db, cfg);
const stats = () => watchCoverage(db, cfg.timeZone, addDays(end, -27), addDays(end, 1));
try {
  const before = stats();
  const result = await sync.tick(true, end);
  if (!result) throw new Error("sync unavailable");
  const after = stats();
  const safe = (summary) => ({
    workouts: summary.workouts,
    sleepBlocks: summary.sleepBlocksByWakeDate,
    movement: summary.movement,
    recovery: summary.recovery,
    watchHr: summary.watchHr,
    streams: Object.fromEntries(summary.streams.map((s) => [s.metric, s.workouts])),
  });
  console.log(JSON.stringify({ ok: true, before: safe(before), after: safe(after) }));
} catch {
  console.error("Suunto detail refresh incomplete. Inspect connection status before retrying.");
  process.exitCode = 1;
} finally {
  sync.stop();
  db.close();
}
