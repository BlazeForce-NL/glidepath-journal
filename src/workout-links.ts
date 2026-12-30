import { createHash } from "node:crypto";
import { inTransaction } from "./db.ts";
import { saveEntry } from "./logbook.ts";
import { RefDataError } from "./reference.ts";
import { loadRange, type Ctx } from "./analytics/dashboard.ts";
import { addDays, isDate } from "./analytics/time.ts";
import type { EventView } from "./analytics/compute.ts";
import { workoutScore } from "./analytics/workout-match.ts";
import { isWatch, workoutRefById } from "./wearables/providers.ts";

type Group = { lead: EventView; parts: EventView[] };
type Option = { token: string; add: EventView[] };
type Plan = Group & { options: Option[]; alternatives: Option[]; undo: string | null };

const priority = (e: EventView) => isWatch(e.source) ? 0 : e.source === "log" ? 1 : 2;
const records = (g: Group) => [g.lead, ...g.parts];

// A suggestion has no stored state. Recreate it before writing so stale tabs, reimports,
// edited entries or competing links cannot silently change what the user confirmed.
function token(action: "merge" | "unlink", rows: EventView[]) {
  const snapshot = rows.map((r) => [r.key, r.t, r.logEntryId, r.sportHint, r.workoutLink]).sort();
  return createHash("sha256").update(JSON.stringify([action, snapshot])).digest("hex");
}

function score(a: Group, b: Group, manualChoice = false): number | null {
  let total = 0;
  for (const x of records(a)) for (const y of records(b)) {
    if ((x.logEntryId && y.logEntryId) || x.localDate !== y.localDate) return null;
    if (x.source === y.source) {
      // Only a watch workout can collect multiple individual Libre sport notes.
      // Compare each note to the watch interval, not to the start/finish of another note.
      const watch = a.lead;
      if (x.source !== "libre" || !watch.workoutStats || y.logEntryId || manualChoice ||
          y.t < watch.t - 10 * 60_000 || y.t > watch.workoutStats.endUtc + 10 * 60_000) return null;
      continue;
    }
    const distance = workoutScore(x, y, manualChoice);
    if (distance === null) return null;
    total += distance;
  }
  return total;
}

export function workoutPlans(events: EventView[]) {
  const plans = new Map<string, Plan>();
  for (const e of events) {
    if (!e.sportHint && !e.workoutLink) continue;
    if (e.workoutLink && e.sameAs) continue;
    const parts = e.workoutLink ? events.filter((part) => part.workoutLink === e.workoutLink && part.sameAs === e.key) : [];
    plans.set(e.key, { lead: e, parts, options: [], alternatives: [], undo: e.workoutLink ? token("unlink", [e, ...parts]) : null });
  }
  for (const plan of plans.values()) {
    if (priority(plan.lead) === 2) continue;
    const candidates = [...plans.values()].filter((other) => priority(other.lead) > priority(plan.lead))
      .map((other) => ({ other, rank: score(plan, other) }))
      .filter((pair) => pair.rank !== null).sort((a, b) => a.rank! - b.rank!).map((pair) => pair.other);
    const offer = (add: EventView[]) => ({ add, token: token("merge", [...records(plan), ...add]) });
    // With exactly one compatible pair of extra sources offer all three in one click.
    // Individual choices stay available if two sessions were close together.
    if (candidates.length === 2 && score(candidates[0]!, candidates[1]!) !== null) {
      plan.options.push(offer(candidates.flatMap(records)));
    }
    for (const candidate of candidates) plan.options.push(offer(records(candidate)));
    if (isWatch(plan.lead.source)) for (const other of plans.values()) {
      if (other.lead.source === "libre" && !candidates.includes(other) && score(plan, other, true) !== null) {
        plan.alternatives.push(offer(records(other)));
      }
    }
  }
  // Don't repeat the same Libre suggestion under the manual row of a three-way offer.
  for (const plan of plans.values()) {
    const triple = plan.options.find((o) => o.add.length === 2);
    if (!triple || !isWatch(plan.lead.source)) continue;
    const manual = triple.add.find((e) => e.source === "log");
    const log = manual && plans.get(manual.key);
    if (log) log.options = log.options.filter((o) => !o.add.some((e) => triple.add.includes(e)));
  }
  return plans;
}

/** Presentation only. Other calculations always use the source's original food/insulin time. */
export function workoutReport(events: EventView[]) {
  const visible = new Set(events.map((e) => e.key));
  return events.filter((e) => !(e.workoutLink && e.sameAs && visible.has(e.sameAs) && e.kind === "exercise"));
}

/** Adding a note from a watch row should not create a second training. Pull the
 * time, duration and type from the watch and save both the entry and link atomically. */
export function addWorkoutEntry(ctx: Ctx, body: Record<string, unknown>) {
  const { activityId, date, workoutStart } = body;
  if (!Number.isSafeInteger(activityId) || typeof date !== "string" || !isDate(date) || !Number.isSafeInteger(workoutStart)) {
    throw new RefDataError("invalid workout");
  }
  return inTransaction(ctx.db, () => {
    const plan = workoutPlans(loadRange(ctx, date, addDays(date, 1)).events).get(workoutRefById(ctx.db, Number(activityId)));
    if (!plan || plan.lead.t !== workoutStart || !plan.lead.exerciseMin || plan.lead.workoutLink !== (body.workoutLink ?? undefined) ||
        plan.parts.some((p) => p.logEntryId)) throw new RefDataError("workout changed", 409);
    const w = plan.lead;
    const time = [Math.floor(w.localMinute / 60), w.localMinute % 60].map((n) => String(n).padStart(2, "0")).join(":");
    const id = saveEntry(ctx.db, null, { ...body, date, time, exerciseMin: w.exerciseMin,
      exerciseType: w.workoutStats!.label.slice(0, 60), libreRecordId: null }, ctx.tz);
    if (w.workoutLink) ctx.db.prepare("UPDATE workout_link SET log_entry_id = ? WHERE id = ?").run(id, w.workoutLink);
    else ctx.db.prepare("INSERT INTO workout_link (activity_id, log_entry_id, start_utc) VALUES (?, ?, ?)").run(w.activityId!, id, w.t);
    return { id };
  });
}

export function changeWorkoutLink(ctx: Ctx, body: Record<string, unknown>) {
  const { date, action, token: requested } = body;
  if (typeof date !== "string" || !isDate(date) || typeof requested !== "string" || !/^[0-9a-f]{64}$/.test(requested) ||
    (action !== "merge" && action !== "unlink")) throw new RefDataError("invalid workout link");

  return inTransaction(ctx.db, () => {
    const plans = workoutPlans(loadRange(ctx, date, addDays(date, 1)).events);
    const remove = ctx.db.prepare("DELETE FROM workout_link WHERE id = ?");
    for (const plan of plans.values()) {
      if (action === "unlink" && plan.undo === requested) {
        remove.run(plan.lead.workoutLink!);
        return { key: plan.lead.key };
      }
      if (action !== "merge") continue;
      const option = [...plan.options, ...plan.alternatives].find((item) => item.token === requested);
      if (!option) continue;
      const rows = [...records(plan), ...option.add];
      for (const old of new Set(rows.map((r) => r.workoutLink))) if (old) remove.run(old);
      const [primary, ...extra] = rows.flatMap((e) => e.libreRecordId === null ? [] : [e.libreRecordId]);
      const link = ctx.db.prepare(`INSERT INTO workout_link (activity_id, log_entry_id, libre_record_id, start_utc)
        VALUES (?, ?, ?, ?)`).run(rows.find((e) => e.activityId)?.activityId ?? null,
          rows.find((e) => e.logEntryId)?.logEntryId ?? null, primary ?? null, plan.lead.t);
      for (const note of extra) {
        ctx.db.prepare("INSERT INTO workout_link_note (link_id, libre_record_id) VALUES (?, ?)").run(link.lastInsertRowid, note);
      }
      return { key: plan.lead.key };
    }
    throw new RefDataError("workout link changed", 409);
  });
}
