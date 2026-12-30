import type { Db } from "./db.ts";
import { isDate, localStartUtc, addDays, daysBetween, weekday, toLocal } from "./analytics/time.ts";
import { listWorkouts, sleepNights, wellnessDays } from "./wellness.ts";
import { groupSessions } from "./analytics/sport-glucose.ts";
import { workoutRef } from "./wearables/providers.ts";

export class CoachingError extends Error {}
type Input = Record<string, unknown>;
export const metrics = ["habit", "sessions", "minutes", "distance", "steps", "sleep"] as const;
type Metric = (typeof metrics)[number];
interface Goal {
  id: number;
  title: string;
  metric: Metric;
  target: number;
  sport: string | null;
  priority: number;
  start: string;
  until: string;
  review: string;
  why: string | null;
  agreement: string;
  fallback: string | null;
  constraints: string | null;
  archived: number;
  revision: number;
}
interface Entry {
  id: number;
  date: string;
  kind: "day" | "agreement" | "workout" | "review";
  goalId: number | null;
  activityId: number | null;
  status: string | null;
  energy: number | null;
  motivation: number | null;
  fatigue: number | null;
  stress: number | null;
  soreness: number | null;
  rpe: number | null;
  intention: string | null;
  reflection: string | null;
  question: string | null;
  nextStep: string | null;
  revision: number;
}
const goalsSql = `SELECT id,title,metric,target,sport,priority,start,until,review,why,agreement,fallback,
  constraints_text AS constraints,archived,updated_at revision FROM coach_goal`;
const notesSql = `SELECT id,date,kind,goal_id goalId,activity_id activityId,status,energy,motivation,fatigue,stress,soreness,
  rpe,intention,reflection,question,next_step nextStep,updated_at revision FROM coach_note`;
const fail = (key = "invalid"): never => {
  throw new CoachingError(key);
};
function checkKeys(body: Input, keys: string[]) {
  if (Object.keys(body).some((k) => !keys.includes(k))) fail();
}
function text(value: unknown, max: number, must = false) {
  if (value == null && !must) return null;
  if (typeof value !== "string" || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
    return fail();
  return value.trim() || (must ? fail() : null);
}
function choice<T extends string>(input: unknown, list: readonly T[]): T {
  if (!list.includes(input as T)) return fail();
  return input as T;
}
function integer(v: unknown, hi = Number.MAX_SAFE_INTEGER) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v > hi) return fail();
  return v;
}
export function validDay(v: unknown) {
  if (typeof v !== "string" || !isDate(v) || v < "1900-01-01" || v > "2199-12-31") return fail("date");
  return v;
}
export function sharedWithChatGPT(db: Db) {
  return db.prepare("SELECT value_json FROM app_setting WHERE key='coach_chatgpt'").get()?.value_json === "true";
}
export function shareCoach(db: Db, enabled: boolean, now = Date.now()) {
  db.prepare(
    "INSERT INTO app_setting(key,value_json,updated_at) VALUES('coach_chatgpt',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at",
  ).run(JSON.stringify(enabled), now);
  if (!enabled) {
    db.prepare("DELETE FROM app_setting WHERE key='athlete_chatgpt'").run();
    clearChatCoaching(db);
  }
}
export function clearChatCoaching(db: Db) {
  db.prepare("UPDATE oauth_token SET coach_access=NULL WHERE coach_access IS NOT NULL").run();
}
// The chat adapter may only submit validated goal commands after a confirmed preview.
export function changeCoach(db: Db, tz: string, body: Input, now = Date.now(), mode: "save" | "validate" = "save") {
  if (mode === "validate" && body.action !== "goal" && body.action !== "note") return fail();
  const action = choice(body.action, ["share", "goal", "note", "removeGoal", "removeNote"] as const);
  if (action === "share") {
    checkKeys(body, ["action", "enabled"]);
    if (typeof body.enabled !== "boolean") return fail();
    shareCoach(db, body.enabled, now);
    return { shared: sharedWithChatGPT(db) };
  }
  const today = toLocal(now, tz).date;
  const goal = action === "goal" || action === "removeGoal";
  const table = goal ? "coach_goal" : "coach_note";
  const id = body.id == null ? null : integer(body.id);
  const old = id ? db.prepare("SELECT updated_at FROM " + table + " WHERE id=?").get(id) : null;
  if ((id && (!old || old.updated_at !== body.revision)) || (!id && body.revision != null)) return fail("changed");
  const stamp = Math.max(now, Number(old?.updated_at ?? 0) + 1);
  const common = ["action", "id", "revision"];
  if (action === "removeGoal" || action === "removeNote") {
    checkKeys(body, common);
    if (!id) return fail();
    if (goal) db.prepare("DELETE FROM coach_note WHERE goal_id=?").run(id);
    db.prepare("DELETE FROM " + table + " WHERE id=?").run(id);
    return { removed: true };
  }
  let values: Record<string, string | number | null>;
  if (action === "goal") {
    checkKeys(body, [
      ...common,
      "title",
      "start",
      "until",
      "review",
      "metric",
      "target",
      "priority",
      "sport",
      "why",
      "agreement",
      "fallback",
      "constraints",
      "archived",
    ]);
    const start = validDay(body.start),
      until = validDay(body.until),
      review = validDay(body.review);
    if (start > review || review > until || daysBetween(start, until) > 1826) return fail("date");
    const metric = choice(body.metric, metrics),
      target = body.target;
    const max = { habit: 7, sessions: 50, minutes: 10080, distance: 5000, steps: 200000, sleep: 24 }[metric];
    if (
      typeof target !== "number" ||
      target <= 0 ||
      target > max ||
      !Number.isFinite(target) ||
      (metric === "distance" || metric === "sleep"
        ? Math.round(target * 10) / 10 !== target
        : !Number.isInteger(target))
    )
      return fail("target");
    const sport = text(body.sport, 60);
    if (sport && !["sessions", "minutes", "distance"].includes(metric)) return fail();
    if (body.archived != null && typeof body.archived !== "boolean") return fail();
    if (id && db.prepare("SELECT 1 FROM coach_note WHERE goal_id=? AND (date<? OR date>?)").get(id, start, until))
      return fail("datesUsed");
    values = {
      title: text(body.title, 90, true),
      start,
      until,
      review,
      priority: integer(body.priority ?? 2, 3),
      metric,
      target,
      sport,
      why: text(body.why, 360),
      agreement: text(body.agreement, 360, true),
      constraints_text: text(body.constraints, 360),
      fallback: text(body.fallback, 360),
      archived: body.archived ? 1 : 0,
    };
  } else {
    const kind = choice(body.kind, ["day", "agreement", "workout", "review"] as const);
    const allowed = {
      day: ["energy", "motivation", "fatigue", "stress", "soreness"],
      workout: ["activityId", "rpe", "intention"],
      agreement: ["goalId", "status"],
      review: ["question", "nextStep"],
    };
    checkKeys(body, [...common, "kind", "date", "reflection", ...allowed[kind]]);
    const date = validDay(body.date);
    if (date > today) return fail("date");
    const goalId = kind === "agreement" ? integer(body.goalId) : null;
    const activityId = kind === "workout" ? integer(body.activityId) : null;
    if (goalId && !db.prepare("SELECT 1 FROM coach_goal WHERE id=? AND start<=? AND until>=?").get(goalId, date, date))
      return fail("date");
    if (activityId) {
      const workout = db.prepare("SELECT start_utc FROM activity WHERE id=?").get(activityId);
      if (!workout || toLocal(Number(workout.start_utc), tz).date !== date) return fail("date");
    }
    const match = db
      .prepare(
        "SELECT id FROM coach_note WHERE kind=? AND (date=? OR activity_id=?) AND goal_id IS ? AND activity_id IS ?",
      )
      .get(kind, date, activityId, goalId, activityId);
    if ((match?.id ?? null) !== id) return fail("changed");
    const score = (n: unknown, max = 5) => (n == null ? null : integer(n, max));
    const data = {
      status: kind === "agreement" ? choice(body.status, ["done", "partial", "skipped"] as const) : null,
      energy: score(body.energy),
      motivation: score(body.motivation),
      fatigue: score(body.fatigue),
      stress: score(body.stress),
      soreness: score(body.soreness),
      rpe: score(body.rpe, 10),
      intention: text(body.intention, 200),
      reflection: text(body.reflection, 600),
      question: text(body.question, 360),
      next_step: text(body.nextStep, 360),
    };
    if (Object.values(data).every((v) => v == null)) return fail("empty");
    values = { kind, date, goal_id: goalId, activity_id: activityId, ...data };
  }
  if (mode === "validate") return { valid: true };
  values.updated_at = stamp;
  // Only fixed column names and tables from the two validated branches above.
  const keys = Object.keys(values);
  if (id)
    db.prepare("UPDATE " + table + " SET " + keys.map((k) => k + "=?").join(",") + " WHERE id=?").run(
      ...Object.values(values),
      id,
    );
  else
    return {
      id: Number(
        db
          .prepare("INSERT INTO " + table + "(" + keys.join(",") + ") VALUES(" + keys.map(() => "?").join(",") + ")")
          .run(...Object.values(values)).lastInsertRowid,
      ),
    };
  return { id };
}
export function coachGoals(db: Db, from: string, to: string) {
  return db
    .prepare(goalsSql + " WHERE start<? AND until>=? ORDER BY archived,priority,review,id")
    .all(to, from) as unknown as Goal[];
}
export function coachNotes(db: Db, from: string, to: string) {
  return db.prepare(notesSql + " WHERE date>=? AND date<? ORDER BY date DESC,id").all(from, to) as unknown as Entry[];
}
const rounded = (x: number) => Math.round(x * 100) / 100;
function average(values: number[]) {
  return values.length ? rounded(values.reduce((a, b) => a + b, 0) / values.length) : null;
}
export function coachWeek(db: Db, tz: string, date: string, now = Date.now()) {
  const anchor = validDay(date),
    today = toLocal(now, tz).date;
  const monday = addDays(anchor, 1 - weekday(anchor)),
    next = addDays(monday, 7),
    prev = addDays(monday, -7);
  const tomorrow = addDays(today, 1),
    until = tomorrow < next ? tomorrow : next;
  const from = localStartUtc(prev, tz),
    to = Math.min(now + 1, localStartUtc(next, tz));
  const workouts = listWorkouts(db, from, to, "en").reverse();
  const notes = coachNotes(db, prev, next);
  const daily = [...wellnessDays(db, prev, next).values()];
  const nights = [...sleepNights(db, prev, next).values()].filter((n) => n.periods > 0);
  const dateOf = (ts: number) => toLocal(ts, tz).date;
  function period(start: string, goal?: Goal) {
    const lower = goal && goal.start > start ? goal.start : start,
      end = addDays(start, 7);
    const upper = goal && goal.until < end ? addDays(goal.until, 1) : end;
    const stop = until < upper ? until : upper;
    const inPeriod = (d: string) => d >= lower && d < stop;
    const rows = workouts.filter((w) => inPeriod(dateOf(w.startUtc)) && (!goal?.sport || w.sport === goal.sport));
    const sessions = groupSessions(rows);
    const tracked = daily.filter((d) => inPeriod(d.date) && d.steps != null);
    const sleep = nights.filter((n) => inPeriod(n.wakeDate));
    const feedback = notes.filter((n) => inPeriod(n.date));
    const agreements = feedback.filter((n) => n.goalId === goal?.id);
    const done = agreements.filter((n) => n.status === "done").length;
    const metricsForWeek = {
      habit: agreements.length ? done : null,
      sessions: rows.length ? sessions.length : null,
      minutes: rows.length ? rounded(rows.reduce((total, w) => total + w.durationMin, 0)) : null,
      distance: rows.some((w) => w.distanceKm !== null)
        ? rounded(rows.reduce((total, w) => total + (w.distanceKm ?? 0), 0))
        : null,
      steps: average(tracked.map((d) => d.steps!)),
      sleep: average(sleep.map((n) => n.durationS / 3600)),
    };
    const observedDays = Math.max(0, daysBetween(lower, stop)),
      metric = goal?.metric ?? null;
    const observed = metric ? metricsForWeek[metric] : null;
    const partial = lower !== start || upper !== end || today < end;
    const rated = feedback.filter((n) => n.rpe != null && rows.some((w) => w.id === n.activityId));
    const subjective = (k: "energy" | "soreness" | "motivation" | "stress" | "fatigue") => {
      const values = feedback.flatMap((n) => (n[k] === null ? [] : [n[k]]));
      return { mean: average(values), reports: values.length };
    };
    const coverage =
      metric === "steps"
        ? tracked.length
        : metric === "sleep"
          ? sleep.length
          : metric === "habit"
            ? agreements.length
            : new Set(rows.map((w) => dateOf(w.startUtc))).size;
    const missingDistance = rows.filter((w) => w.distanceKm == null).length;
    const insufficient =
      ((metric === "steps" || metric === "sleep") && coverage < observedDays) ||
      (metric === "distance" && missingDistance > 0);
    const reached = observed != null && goal != null && observed >= goal.target;
    return {
      weekStart: start,
      weekEnd: addDays(end, -1),
      observedDays,
      partial,
      observed,
      daysWithRecords: coverage,
      status:
        observed === null
          ? "unknown"
          : reached && metric !== "sleep" && metric !== "steps"
            ? "reached"
            : partial
              ? "in_progress"
              : insufficient
                ? "incomplete"
                : reached
                  ? "reached"
                  : "below_recorded",
      agreement: {
        reported: agreements.length,
        done,
        partial: agreements.filter((n) => n.status === "partial").length,
        skipped: agreements.filter((n) => n.status === "skipped").length,
      },
      ...metricsForWeek,
      missingDistance,
      stepDays: tracked.length,
      sleepNights: sleep.length,
      trainingRecords: rows.length,
      effortReports: rated.length,
      effortMean: average(rated.map((n) => n.rpe!)),
      reportedEffortMinutes: rated.length
        ? rounded(rated.reduce((s, n) => s + n.rpe! * rows.find((w) => w.id === n.activityId)!.durationMin, 0))
        : null,
      selfReports: {
        energy: subjective("energy"),
        motivation: subjective("motivation"),
        fatigue: subjective("fatigue"),
        stress: subjective("stress"),
        soreness: subjective("soreness"),
      },
      energy: average(feedback.flatMap((n) => (n.energy == null ? [] : [n.energy]))),
      dailyReports: feedback.filter((n) => n.kind === "day").length,
      workoutRefs: rows.map((w) => workoutRef(w.provider, w.id)),
    };
  }
  const goals = coachGoals(db, monday, next);
  return {
    date: anchor,
    today,
    monday,
    next,
    current: period(monday),
    previous: period(prev),
    goals: goals.map((goal) => {
      const current = period(monday, goal),
        previous = period(prev, goal);
      const due = !goal.archived && goal.review <= today;
      // A prompt for a discussion, never an inferred cause or a changed target.
      const prompt = goal.archived
        ? "archived"
        : goal.start > today
          ? "upcoming"
          : current.agreement.partial + current.agreement.skipped > 0
            ? "obstacle"
            : current.status === "unknown" || current.status === "incomplete"
              ? "coverage"
              : current.status === "reached"
                ? "sustainable"
                : "support";
      return { goal, due, current, previous, prompt };
    }),
    entries: notes.filter((n) => n.date >= monday),
    workouts: workouts
      .filter((w) => dateOf(w.startUtc) >= monday)
      .map((w) => ({
        id: w.id,
        date: dateOf(w.startUtc),
        at: new Date(w.startUtc).toISOString(),
        sport: w.sport,
        durationMin: w.durationMin,
        feeling: w.feeling,
      })),
  };
}
