import { permissions } from "../analytics/health/access.ts";
import { addDays, isDate, toLocal } from "../analytics/time.ts";
import type { Config } from "../config.ts";
import { inTransaction, type Db } from "../db.ts";
import { ConnectError, type GarminSync } from "./garmin/service.ts";
import { DAY_METRICS, SAMPLE_METRICS } from "./metrics.ts";
import { PROVIDERS, usedProviders } from "./providers.ts";
import { capabilities, dayMetrics, metricSamples, sampleMetric, sourceStatus } from "./read.ts";
import { decidePair, resolutionOf, saveWatchChoices, trainingSources, watchChoices, WatchChoiceError } from "./resolve.ts";

interface Reply { status: number; body: unknown }
const ok = (body: unknown, status = 200): Reply => ({ status, body }), no = (status: number, error: string): Reply => ({ status, body: { error } });
const DAY = 86_400_000;

/**
 * The owner's screens for watches (docs/wearables.md). The caller has checked who asks and, for a change, that it
 * came from the app itself. No answer contains a key, a token or a place.
 */
export function createWearableRoutes(db: Db, cfg: Config, garmin: GarminSync, now: () => number = Date.now) {
  const tz = cfg.timeZone, today = () => toLocal(now(), tz).date;
  async function garminRoute(method: string, path: string, input: () => Promise<Record<string, unknown>>): Promise<Reply | null> {
    if (method === "GET" && path === "") return ok(garmin.status());
    if (!garmin.status().available) return no(403, "off");
    try {
      if (method === "POST" && path === "/connect") { await garmin.connect(await input() as { key: unknown }); return ok(garmin.status()); }
      if (method === "POST" && path === "/settings") { garmin.settings(await input()); return ok(garmin.status()); }
      if (method === "POST" && path === "/run") { void garmin.tick(true).catch(() => console.error("Garmin sync unavailable")); return ok(garmin.status(), 202); }
      if (method === "POST" && path === "/purge") return ok({ removed: garmin.purge((await input()).confirm), ...garmin.status() });
      if (method === "DELETE" && path === "") { garmin.disconnect(); return ok(garmin.status()); }
    } catch (e) {
      if (e instanceof ConnectError) return no(e.reason === "busy" ? 409 : e.reason === "input" ? 400 : 422, e.reason);
      throw e;
    }
    return null;
  }

  function range(p: URLSearchParams, max: number): { from: string; to: string } | null {
    const from = p.get("start") ?? "", to = p.get("end") ?? "";
    return isDate(from) && isDate(to) && from < to && Date.parse(to) - Date.parse(from) <= max * DAY ? { from, to } : null;
  }
  async function watchRoute(method: string, path: string, p: URLSearchParams, input: () => Promise<Record<string, unknown>>): Promise<Reply | null> {
    if (method === "GET" && path === "") {
      const end = today();
      return ok({ used: usedProviders(db), labels: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, v.label])), choices: watchChoices(db), sources: sourceStatus(db),
        recent: resolutionOf(db, addDays(end, -13), addDays(end, 1)), capabilities: capabilities(db),
        events: db.prepare("SELECT at, provider, action FROM wearable_event ORDER BY id DESC LIMIT 20").all() });
    }
    if (method === "PUT" && path === "/choices") {
      try {
        const list = (await input()).choices;
        return ok({ choices: inTransaction(db, () => saveWatchChoices(db, tz, list, today(), now())) });
      } catch (e) { if (e instanceof WatchChoiceError) return no(400, "input"); throw e; }
    }
    if (method === "GET" && path === "/training") {
      const r = trainingSources(db, Number(p.get("id")));
      return r ? ok(r) : no(404, "not found");
    }
    if (method === "POST" && path === "/pair") {
      const b = await input(), ids = [b.one, b.other];
      if (!ids.every((x) => Number.isSafeInteger(x)) || !(b.verdict === null || b.verdict === "same" || b.verdict === "separate")) return no(400, "input");
      const verdict = b.verdict;
      return inTransaction(db, () => decidePair(db, tz, Number(b.one), Number(b.other), verdict, now())) ? ok(trainingSources(db, Number(b.one))) : no(409, "no overlap");
    }
    if (method === "GET" && path === "/metrics") {
      const r = range(p, 366);
      return r ? ok({ rows: dayMetrics(db, r.from, r.to, permissions), info: DAY_METRICS, choices: resolutionOf(db, r.from, r.to) }) : no(400, "input");
    }
    if (method === "GET" && path === "/samples") {
      const a = Number(p.get("from")), b = Number(p.get("to")), m = p.get("metric");
      if (!sampleMetric(m) || !Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b <= a || b - a > 3 * DAY) return no(400, "input");
      return ok({ rows: metricSamples(db, m, a, b, 0), info: SAMPLE_METRICS[m] });
    }
    return null;
  }

  return (method: string, url: URL, body: () => Promise<string>): Promise<Reply | null> => {
    const input = async () => {
      const v = JSON.parse(await body()) as unknown;
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new SyntaxError("body");
      return v as Record<string, unknown>;
    };
    const rest = (base: string) => url.pathname === base || url.pathname.startsWith(base + "/") ? url.pathname.slice(base.length) : null;
    const g = rest("/api/v1/garmin-sync");
    if (g !== null) return garminRoute(method, g, input);
    const w = rest("/api/v1/wearables");
    return w === null ? Promise.resolve(null) : watchRoute(method, w, url.searchParams, input);
  };
}
