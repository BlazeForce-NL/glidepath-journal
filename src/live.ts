import type { ServerResponse } from "node:http";
import type { Db } from "./db.ts";

// The authenticated stream carries invalidations only. Values are fetched through
// the regular protected endpoints. One cheap local check serves all open screens.
export function liveFeed(db: Db, shutdown?: AbortSignal) {
  const clients = new Set<ServerResponse>();
  const revision = db.prepare(`SELECT
    (SELECT updated_at FROM connector_state WHERE name='librelinkup') AS poll,
    (SELECT updated_at FROM connector_state WHERE name='sensor_review') AS review,
    (SELECT MAX(origin) FROM glucose_forecast) AS prediction,
    (SELECT MAX(scored) FROM glucose_forecast) AS score,
    (SELECT updated_at FROM app_setting WHERE key='forecast') AS experiment,
    (SELECT MAX(updated_at) FROM coach_profile_review) AS profileReview,
    (SELECT revision FROM insulin_preferences WHERE singleton=1) AS insulinList,
    (SELECT MAX(updated_at) FROM meal_agreement) AS agreements,
    (SELECT MAX(created_at) FROM meal_request) AS mealLink,
    (SELECT MAX(event_id) FROM insulin_use_history) AS insulinHistory,
    (SELECT MAX(updated_at) FROM log_entry) AS logEdit,
    (SELECT COUNT(*) FROM log_entry) AS logCount,
    (SELECT MAX(COALESCE(deleted_at,updated_at,created_at)) FROM journal_entry) AS journalEdit,
    (SELECT COUNT(*) FROM journal_entry) AS journalCount,
    (SELECT COUNT(*)||':'||COUNT(decided_at)||':'||COUNT(undone_at) FROM food_proposal) AS foodProposals,
    (SELECT COUNT(*)||':'||COUNT(decided_at) FROM journal_proposal) AS journalProposals,
    (SELECT MAX(id) FROM nutrition_audit) AS nutritionAudit,
    (SELECT COUNT(*)||':'||COALESCE(MAX(updated_at),0) FROM meal_rating) AS ratings,
    (SELECT MAX(id) FROM import_job) AS job,
    (SELECT MAX(id) FROM deleted_period) AS deleted`);
  let stamp = "";
  let timer: NodeJS.Timeout | undefined;
  let heartbeat = 0;
  function broadcast(message: string) {
    for (const client of clients) {
      if (!client.write(`data: ${message}\n\n`)) client.end();
    }
  }
  function tick() {
    try {
      const current = JSON.stringify(revision.get());
      if (current !== stamp) {
        stamp = current;
        broadcast("update");
      } else if (Date.now() - heartbeat >= 20_000) {
        heartbeat = Date.now();
        broadcast("ping");
      }
    } catch { for (const client of clients) client.end(); }
  }
  function close() {
    clearInterval(timer);
    timer = undefined;
    for (const client of clients) client.end();
    clients.clear();
  }
  shutdown?.addEventListener("abort", close, { once: true });
  return function subscribe(res: ServerResponse, headers: Record<string, string>) {
    if (shutdown?.aborted || clients.size >= 24) {
      res.writeHead(503, headers);
      res.end();
      return;
    }
    if (!timer) {
      stamp = JSON.stringify(revision.get());
      heartbeat = Date.now();
      timer = setInterval(tick, 1000);
      timer.unref();
    }
    res.writeHead(200, { ...headers, "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" });
    clients.add(res);
    // Bound the lifetime of an authenticated request, including a forgotten tab.
    const expiry = setTimeout(() => res.end(), 10 * 60_000);
    expiry.unref();
    res.once("close", () => {
      clearTimeout(expiry);
      clients.delete(res);
      if (!clients.size) close();
    });
    res.write("retry: 3000\ndata: ready\n\n");
  };
}
