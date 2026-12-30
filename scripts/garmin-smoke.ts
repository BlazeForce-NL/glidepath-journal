/**
 * Optional check against the real Garmin service, for the owner, on the owner's own computer or server.
 * Asks every kind of data once for one day and prints only counts. It stores nothing and never prints a value,
 * a name or the key.
 *
 *   read -rs GLIDEPATH_GARMIN_KEY && export GLIDEPATH_GARMIN_KEY
 *   GLIDEPATH_GARMIN_SMOKE=yes node scripts/garmin-smoke.ts 2026-12-25
 */
import { isDate } from "../src/analytics/time.ts";
import { cleanKey, createReader, exchangeKey, GarminError } from "../src/wearables/garmin/cloud.ts";
import { DATASETS } from "../src/wearables/garmin/datasets.ts";

const date = process.argv[2] ?? "";
if (process.env.GLIDEPATH_GARMIN_SMOKE !== "yes" || !isDate(date)) {
  console.error("Set GLIDEPATH_GARMIN_SMOKE=yes and GLIDEPATH_GARMIN_KEY, and give one date (YYYY-MM-DD). See docs/garmin.md.");
  process.exit(2);
}
const reason = (e: unknown) => (e instanceof GarminError ? e.message : "error"), signal = AbortSignal.timeout(5 * 60_000);
let failed = 0;
try {
  const key = cleanKey(process.env.GLIDEPATH_GARMIN_KEY);
  let token = await exchangeKey(fetch, key, signal, Date.now());
  console.log("key: ok");
  const reader = createReader({
    http: fetch, signal, now: Date.now, wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    token: async (renew) => { if (renew) token = await exchangeKey(fetch, key, signal, Date.now()); return token.value; },
  });
  for (const d of DATASETS) {
    try {
      const all = await d.fetch(reader, date, date), n = (k: "trainings" | "sleeps" | "days" | "weights" | "heart" | "metrics" | "samples" | "rejected") => all.reduce((a, b) => a + (typeof b[k] === "number" ? b[k] : b[k].length), 0);
      const found = (["trainings", "sleeps", "days", "weights", "heart", "metrics", "samples"] as const).flatMap((k) => (n(k) ? [`${k} ${n(k)}`] : []));
      console.log(`${d.name}: ${found.join(", ") || "empty"}${n("rejected") ? `, rejected ${n("rejected")}` : ""}`);
    } catch (e) { failed++; console.log(`${d.name}: ${reason(e)}`); if (reason(e) === "limited") break; }
  }
} catch (e) { failed++; console.log("key: " + reason(e)); }
process.exitCode = failed ? 1 : 0;
