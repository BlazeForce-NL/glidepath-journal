import { profileProgress, readRows, type Row } from "./athlete.ts";
import { CoachingError, coachGoals } from "./coaching.ts";
import { addDays, addMonths, toLocal } from "./analytics/time.ts";
import type { Db } from "./db.ts";

// Keep the local day of the month when possible, including over DST and New Year.
// JS month arithmetic on Jan 31 would otherwise roll into March.
function nextMonth(date: string) {
  const first = date.slice(0, 8) + "01";
  const candidate = addMonths(first, 1).slice(0, 8) + date.slice(8);
  const last = addDays(addMonths(first, 2), -1);
  return candidate > last ? last : candidate;
}

/** One projection for the app, the assistant and the reminder. No answer text. */
export function profileReview(db: Db, profile: Row<"profile"> | undefined, day: string, today: string) {
  const asOf = day < today ? day : today;
  const start = profile && profile.date <= asOf && profileProgress(profile).completed ? profile.date : null;
  const history = start && profile ? db.prepare(`
    SELECT MAX(CASE WHEN decision='confirm' THEN date END) confirmed,
           MAX(CASE WHEN decision='later' THEN date END) deferred
    FROM coach_profile_review WHERE profile_id=? AND date BETWEEN ? AND ?
  `).get(profile.id, start, asOf) as { confirmed: string | null; deferred: string | null } : null;
  const lastConfirmedOn = history?.confirmed ?? null;
  const dueOn = start ? nextMonth(lastConfirmedOn ?? start) : null;
  const until = history?.deferred && (!lastConfirmedOn || history.deferred > lastConfirmedOn)
    ? addDays(history.deferred, 7) : null;
  const snoozedUntil = until && until > asOf ? until : null;
  const status = !dueOn ? "no_profile" : dueOn > asOf ? "scheduled" : snoozedUntil ? "snoozed" : "due";
  return {
    asOf, status, lastConfirmedOn, dueOn, snoozedUntil,
    prompt: day === today && status === "due",
    reviewPath: "/#/coach?review=1",
  };
}

export function profileReviewDue(db: Db, today: string) {
  const profile = readRows(db, "profile", undefined, addDays(today, 1)).at(-1);
  return profileReview(db, profile, today, today).prompt;
}

// Only the app and internal preview receive this concurrency check. Cover every goal
// shown, including edits from another device or an approved chat proposal.
export function reviewVersion(db: Db, profile: Row<"profile">, today: string) {
  const last = db.prepare("SELECT updated_at FROM coach_profile_review WHERE profile_id=? AND date<=? ORDER BY date DESC LIMIT 1")
    .get(profile.id, today);
  const goals = coachGoals(db, today, addDays(today, 1)).filter((g) => !g.archived);
  return JSON.stringify([today, profile.id, profile.revision, last?.updated_at, goals.map((g) => [g.id, g.revision])]);
}

/** Owner action or explicitly approved coach change. Dates come from the server. */
export function recordProfileReview(db: Db, tz: string, input: Record<string, unknown>, now = Date.now(), mode: "save" | "validate" = "save") {
  const { action, decision, version, ...other } = input;
  if (action !== "profileReview" || (decision !== "confirm" && decision !== "later") ||
      typeof version !== "string" || Object.keys(other).length) throw new CoachingError("invalid");
  const today = toLocal(now, tz).date;
  const profile = readRows(db, "profile", undefined, addDays(today, 1)).at(-1);
  if (!profile || version !== reviewVersion(db, profile, today)) throw new CoachingError("changed");
  const current = profileReview(db, profile, today, today);
  if (!current.dueOn || current.lastConfirmedOn === today || (decision === "later" && !current.prompt))
    throw new CoachingError("invalid");
  if (mode === "validate") return current;
  db.prepare(`INSERT INTO coach_profile_review(profile_id,date,decision,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(profile_id,date) DO UPDATE SET decision=excluded.decision,
      updated_at=MAX(coach_profile_review.updated_at+1,excluded.updated_at)`).run(profile.id, today, decision, now);
  return profileReview(db, profile, today, today);
}
