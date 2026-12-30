import type { Db } from "../../db.ts";
import { coachWeek, coachGoals, coachNotes } from "../../coaching.ts";
import { localStartUtc, addDays } from "../time.ts";
import { iso, type Query } from "./model.ts";
import { providerLabel, watchTable, workoutId, workoutRef, workoutRefById, type Provider } from "../../wearables/providers.ts";

function watchPoints(q: Query, kind: "movement" | "recovery") {
  const points = q.db
    .prepare(
      `SELECT provider,start_utc t,steps,kcal,balance,state_code code FROM ${watchTable("watch_sample", q.provider)}
    WHERE kind=? AND start_utc>=? AND start_utc<? ORDER BY start_utc`,
    )
    .all(kind, q.a, q.b) as {
    provider: string;
    t: number;
    steps: number | null;
    kcal: number | null;
    balance: number | null;
    code: number | null;
  }[];
  return points.map((p) => ({
    ref: "watch-" + kind + ":" + p.t,
    at: iso(p.t)!,
    source: providerLabel(p.provider),
    estimated: true,
    method: "watch_sample" as const,
    point: p,
  }));
}
export const movementPoints = (q: Query) =>
  watchPoints(q, "movement").map(({ point, ...p }) => ({
    ...p,
    kind: "movement_sample" as const,
    steps: point.steps,
    kcal: point.kcal,
  }));
export const recoveryPoints = (q: Query) =>
  watchPoints(q, "recovery").map(({ point, ...p }) => ({
    ...p,
    kind: "recovery_sample" as const,
    balancePct: point.balance,
    stateCode: point.code,
  }));

const streamUnits = {
  speed: "km/h",
  pace: "min/km",
  distance: "km",
  power: "W",
  cadence: "rpm",
  temperature: "°C",
  altitude: "m",
};
type Stream = keyof typeof streamUnits;
export function streams(q: Query) {
  const id = workoutId(q.id);
  if (!id) return [];
  const data = q.db
    .prepare(
      `SELECT a.id id,a.provider,a.start_utc+round(s.t_offset_s*1000) t,s.stream metric,s.value value,s.seq seq
    FROM activity_all a JOIN activity_stream s ON s.activity_id=a.id WHERE a.id=? AND
    a.start_utc+round(s.t_offset_s*1000)>=? AND a.start_utc+round(s.t_offset_s*1000)<? ORDER BY t,s.stream,s.seq`,
    )
    .all(id, q.a, q.b) as unknown as { id: number; provider: string; t: number; metric: Stream; value: number; seq: number }[];
  return data.map((r) => ({
    ref: workoutRef(r.provider, r.id),
    at: iso(r.t)!,
    sequence: r.seq,
    metric: r.metric,
    value: r.value,
    unit: streamUnits[r.metric],
    source: providerLabel(r.provider),
    method: "sampled_stream",
  }));
}
/** What one brand delivered, also on days another watch was chosen. */
export function watchCoverage(db: Db, tz: string, from: string, to: string, provider: Provider = "suunto") {
  const of = (table: Parameters<typeof watchTable>[0]) => watchTable(table, provider);
  const a = localStartUtc(from, tz),
    b = localStartUtc(to, tz);
  function n(sql: string, ...args: (string | number)[]) {
    return Number(db.prepare(sql).get(...args)?.n ?? 0);
  }
  const byStream = db
    .prepare(
      `SELECT stream,count(distinct activity_id) workouts,count(*) points FROM activity_stream WHERE activity_id IN
      (SELECT id FROM ${of("activity")} WHERE start_utc>=? AND start_utc<?) GROUP BY stream ORDER BY stream`,
    )
    .all(a, b) as unknown as { stream: Stream; workouts: number; points: number }[];
  const byKind = (kind: string) =>
    n(`SELECT count(*) n FROM ${of("watch_sample")} WHERE start_utc>=? AND start_utc<? AND kind=?`, a, b, kind);
  return {
    start: from,
    end: to,
    source: providerLabel(provider),
    estimated: true,
    workouts: n(`SELECT count(*) n FROM ${of("activity")} WHERE start_utc>=? AND start_utc<?`, a, b),
    workoutsWithHr: n(`SELECT count(*) n FROM ${of("activity")} WHERE start_utc>=? AND start_utc<? AND hr_samples>0`, a, b),
    streams: (Object.keys(streamUnits) as Stream[]).map((metric) => {
      const s = byStream.find((x) => x.stream === metric);
      return { metric, unit: streamUnits[metric], workouts: s?.workouts ?? 0, points: s?.points ?? 0 };
    }),
    sleepBlocksByWakeDate: n(`SELECT count(*) n FROM ${of("sleep_session")} WHERE wake_date>=? AND wake_date<?`, from, to),
    nights: n(
      `SELECT count(distinct wake_date) n FROM ${of("sleep_session")} WHERE wake_date>=? AND wake_date<? AND is_nap=0`,
      from,
      to,
    ),
    stepDays: n(`SELECT count(*) n FROM ${of("daily_wellness")} WHERE date>=? AND date<? AND steps IS NOT NULL`, from, to),
    watchHr: n(`SELECT count(*) n FROM ${of("wellness_hr_sample")} WHERE start_utc>=? AND start_utc<?`, a, b),
    movement: byKind("movement"),
    recovery: byKind("recovery"),
    measurementPolicy:
      "Local records, no remote fetch. Missing streams do not prove inactivity. Do not sum watch points and daily totals.",
  };
}
export function coverage(q: Query) {
  return [watchCoverage(q.db, q.tz, q.from, q.to, q.provider ?? "suunto")];
}
// Category clients must receive a new, explicit coaching grant. For an existing
// full ChatGPT connection also honour the owner's independent switch on every call.
export function coachEnabled(q: Query) {
  return q.catalog.coachingEnabled === true;
}
export function goals(q: Query) {
  return coachEnabled(q)
    ? coachGoals(q.db, q.from, q.to).map(({ revision, ...g }) => ({
        ...g,
        archived: !!g.archived,
        ref: "goal:" + g.id,
        untilInclusive: true,
        source: "self_report",
      }))
    : [];
}
export function notes(q: Query) {
  return coachEnabled(q)
    ? coachNotes(q.db, q.from, q.to).map(({ activityId, revision, ...e }) => ({
        ...e,
        ref: "coach:" + e.id,
        workoutRef: activityId ? workoutRefById(q.db, activityId) : null,
        source: "self_report",
      }))
    : [];
}
export function review(q: Query) {
  if (!coachEnabled(q)) return [];
  const week = coachWeek(q.db, q.tz, q.from, q.now);
  const scope = {
    monday: week.monday,
    endExclusive: week.next,
    previousMonday: addDays(week.monday, -7),
    basis:
      "Local weeks. Training starts, sessions grouped within 30 min. Steps per tracked day, sleep hours per observed wake date. Unregistered days remain unknown.",
    current: week.current,
    previous: week.previous,
    checkInsVia: "get_coaching_checkins",
    causalityEstablished: false,
  };
  const rows = week.goals.map(({ goal, current, previous, due, prompt }) => ({
    goalRef: "goal:" + goal.id,
    title: goal.title,
    metric: goal.metric,
    target: goal.target,
    agreement: goal.agreement,
    sport: goal.sport,
    priority: goal.priority,
    review: goal.review,
    due,
    discussionPrompt: prompt,
    archived: !!goal.archived,
    current,
    previous,
  }));
  return [{ ...scope, goal: null }, ...rows.map((goal) => ({ ...scope, goal }))];
}
