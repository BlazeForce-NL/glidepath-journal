import type { Db } from "../db.ts";
import { SLOT_MS } from "../analytics/compute.ts";
import { loadResolvedReadings } from "../analytics/events.ts";
import { addDays, dateRange, localStartUtc, toLocal } from "../analytics/time.ts";
import { mgdlToMmol } from "../importers/libreview.ts";
import { localToUtc } from "../lib/time.ts";
import { deletedPeriods } from "../tombstone.ts";
import { workoutEndSql } from "../wellness.ts";
import { providerOfImport, watchTable, workoutRef, type Provider } from "../wearables/providers.ts";
import { mainWatch, watchChoices } from "../wearables/resolve.ts";

/**
 * Checks on Libre and watch data. They only read: a finding says what does not fit, never a corrected value.
 * Raise AUDIT_VERSION when a rule changes, so an older run can be recognised.
 */
export const AUDIT_VERSION = "glidepath.sources.2";
export type Severity = "info" | "warning" | "error";
export type Source = "libre" | Provider;
export type Detail = Record<string, string | number | boolean | null>;
export interface Found { rule: Rule; key: string; source: Source; severity: Severity; date: string | null; refs: string[]; detail: Detail }

/** Which stored analyses (src/research/runs.ts) use the data a rule is about. */
export const RULES = {
  glucose_absent: ["quality", "baseline", "morning", "sport", "patterns", "week", "validation"],
  glucose_gaps: ["quality", "baseline", "morning", "sport", "patterns", "week", "validation"],
  glucose_conflict: ["quality", "baseline", "morning", "sport", "patterns", "week", "validation"],
  glucose_duplicate: ["quality"],
  glucose_range: ["quality", "baseline", "sport", "week", "validation"],
  glucose_unit: ["quality", "baseline", "morning", "sport", "patterns", "week", "validation"],
  glucose_time: ["quality", "morning", "sport", "patterns"],
  workout_overlap: ["sport", "load", "patterns", "week"],
  workout_without_hr: ["sport", "load"],
  workout_hr_partial: ["sport", "load"],
  workout_hr_count: ["sport", "load"],
  workout_hr_mismatch: ["sport", "load"],
  workout_time: ["sport", "load", "week"],
  workout_distance: ["sport", "load"],
  sleep_missing: ["morning", "recovery", "baseline", "patterns"],
  sleep_overlap: ["morning", "recovery", "baseline", "patterns"],
  sleep_time: ["morning", "recovery", "baseline", "patterns"],
  import_problem: ["quality"],
  source_stale: ["quality"],
} as const satisfies Record<string, readonly string[]>;
export type Rule = keyof typeof RULES;

export interface Scope {
  db: Db; tz: string; now: number;
  /** Local days, end exclusive. Today is never judged: it is not finished. */
  from: string; to: string;
  /** Automatic sources that are switched on, so silence is a problem and not a choice. */
  live: { libre: boolean; suunto: boolean; garmin?: boolean };
}

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Without any reading for this long, no sensor data was received at all: not worn, not started or not imported. */
const ABSENT = 12 * HOUR;
/** What the Libre 2 can report: 40 to 500 mg/dL. */
const SENSOR = { low: 2.2, high: 27.8 };
const r1 = (x: number) => Math.round(x * 10) / 10;
const iso = (t: number) => new Date(t).toISOString();

export function runChecks(s: Scope): Found[] {
  return [...glucoseGaps(s), ...glucoseValues(s), ...workouts(s), ...sleep(s), ...imports(s), ...stale(s)];
}

function* months(from: string, to: string): Generator<[string, string]> {
  for (let a = from; a < to; ) {
    const b = addDays(a, 31);
    yield [a, b < to ? b : to];
    a = b;
  }
}

/** Quarter-hours without a reading, the same slots as every statistic in the app. */
function glucoseGaps({ db, tz, from, to }: Scope): Found[] {
  const first = db.prepare("SELECT MIN(measured_at_utc) t FROM glucose_reading WHERE series IN ('historic','llu')").get()!.t as number | null;
  if (first === null) return [];
  const out: Found[] = [], a = Math.max(localStartUtc(from, tz), first), b = localStartUtc(to, tz), gone = deletedPeriods(db);
  // Look a little past the end, so a gap that runs into today is not cut off at midnight.
  const slots: number[] = [], conflicts = new Map<string, number>();
  for (const [x, y] of months(from, to)) {
    const lo = localStartUtc(x, tz), hi = localStartUtc(y, tz);
    if (hi <= a) continue;
    const r = loadResolvedReadings(db, lo, hi);
    for (const p of r.readings) slots.push(Math.floor(p.t / SLOT_MS));
    for (const c of r.conflicts) { const d = toLocal(c.t, tz).date; conflicts.set(d, (conflicts.get(d) ?? 0) + 1); }
  }
  const short = new Map<string, { slots: number; gaps: number; longest: number }>();
  const end = Math.floor(b / SLOT_MS);
  let prev = Math.floor(a / SLOT_MS) - 1;
  // A gap that started before this window belongs to an earlier day; find its real start.
  const before = db.prepare("SELECT MAX(measured_at_utc) t FROM glucose_reading WHERE series IN ('historic','llu') AND measured_at_utc<?").get(a)!.t as number | null;
  if (before !== null) prev = Math.floor((loadResolvedReadings(db, before - HOUR, a).readings.at(-1)?.t ?? before) / SLOT_MS);
  const sorted = [...new Set(slots)].sort((x, y) => x - y);
  for (const slot of [...sorted, end]) {
    const missing = slot - prev - 1, start = (prev + 1) * SLOT_MS;
    prev = Math.max(prev, slot);
    if (missing <= 0) continue;
    if (missing * SLOT_MS >= ABSENT) {
      // What the owner erased on purpose is not missing.
      if (gone.has(start + SLOT_MS) || gone.has(start + (missing - 1) * SLOT_MS)) continue;
      out.push({ rule: "glucose_absent", key: "glucose_absent:" + start, source: "libre", severity: "info", date: toLocal(start, tz).date, refs: [],
        detail: { start: iso(start), end: iso(start + missing * SLOT_MS), hours: r1((missing * SLOT_MS) / HOUR), ongoing: slot === end } });
      continue;
    }
    const seen = new Set<string>();
    for (let i = 0; i < missing; i++) {
      const t = start + i * SLOT_MS;
      if (t < a || gone.has(t)) continue;
      const date = toLocal(t, tz).date, day = short.get(date) ?? { slots: 0, gaps: 0, longest: 0 };
      day.slots++;
      if (!seen.has(date)) { seen.add(date); day.gaps++; day.longest = Math.max(day.longest, missing * 15); }
      short.set(date, day);
    }
  }
  for (const [date, g] of short) {
    const elapsed = (localStartUtc(addDays(date, 1), tz) - localStartUtc(date, tz)) / SLOT_MS;
    // The same border as a usable day elsewhere in the app (sensorWindow).
    const usable = 1 - g.slots / elapsed >= 0.8 && g.longest <= 45;
    out.push({ rule: "glucose_gaps", key: "glucose_gaps:" + date, source: "libre", severity: usable ? "info" : "warning", date, refs: [],
      detail: { gaps: g.gaps, missing: g.slots, expected: elapsed, longestMin: g.longest } });
  }
  for (const [date, n] of conflicts)
    out.push({ rule: "glucose_conflict", key: "glucose_conflict:" + date, source: "libre", severity: "warning", date, refs: ["day:" + date], detail: { slots: n } });
  return out;
}

function glucoseValues({ db, tz, now, from, to }: Scope): Found[] {
  const a = localStartUtc(from, tz), b = localStartUtc(to, tz), out: Found[] = [];
  const per = new Map<string, { rule: Rule; severity: Severity; date: string; refs: string[]; n: number }>();
  const add = (rule: Rule, severity: Severity, id: number, t: number) => {
    const date = toLocal(t, tz).date, k = rule + ":" + date, e = per.get(k) ?? { rule, severity, date, refs: [], n: 0 };
    e.n++;
    if (e.refs.length < 5) e.refs.push("glucose:" + id);
    per.set(k, e);
  };
  // A clock that runs ahead puts readings after today, so the future is part of this check only.
  const rows = db.prepare(
    `SELECT id, series, measured_at_utc t, local_timestamp l, time_zone z, offset_source o, value_mmol_l v, source_value sv, source_unit su
       FROM glucose_reading WHERE (measured_at_utc>=? AND measured_at_utc<?) OR measured_at_utc>? ORDER BY measured_at_utc, id`,
  ).iterate(a, b, now + 10 * MIN) as Iterable<{ id: number; series: string; t: number; l: string; z: string; o: string; v: number; sv: string; su: string }>;
  let moment = NaN, seen = new Set<string>();
  for (const r of rows) {
    if (r.t > now + 10 * MIN) { add("glucose_time", "error", r.id, r.t); continue; }
    if (r.v < SENSOR.low || r.v > SENSOR.high) add("glucose_range", "warning", r.id, r.t);
    const printed = Number(r.sv.trim().replace(",", "."));
    const value = r.su === "mg/dL" ? mgdlToMmol(printed) : r.su === "mmol/L" ? printed : NaN;
    if (!(Math.abs(value - r.v) <= 0.06)) add("glucose_unit", "error", r.id, r.t);
    // LibreView gives local time without a zone. The stored moment must still be that clock time.
    if (r.o === "assumed" && !sameMoment(r.l, r.z, r.t)) add("glucose_time", "error", r.id, r.t);
    // The same series, moment and value twice. Two sources for one moment is expected and resolved.
    if (moment !== r.t) { moment = r.t; seen = new Set(); }
    const same = r.series + ":" + r.v;
    if (seen.has(same)) add("glucose_duplicate", "info", r.id, r.t);
    seen.add(same);
  }
  for (const [key, e] of per) out.push({ rule: e.rule, key, source: "libre", severity: e.severity, date: e.date, refs: e.refs, detail: { count: e.n } });
  return out;
}

function sameMoment(local: string, zone: string, t: number): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(local) ?? null;
  const d = m ? null : /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?/.exec(local);
  if (!m && !d) return true; // another notation is not proof of a mistake
  const [year, month, day] = m ? [m[1], m[2], m[3]] : [d![3], d![2], d![1]], x = (m ?? d)!;
  const utc = localToUtc({ year: Number(year), month: Number(month), day: Number(day), hour: Number(x[4]), minute: Number(x[5]), second: Number(x[6] ?? 0) }, zone).utcMs;
  return Math.abs(utc - t) < MIN;
}

function workouts({ db, tz, from, to }: Scope): Found[] {
  const a = localStartUtc(from, tz), b = localStartUtc(to, tz), out: Found[] = [];
  const rows = db.prepare(
    `SELECT a.id, a.provider, a.sport, a.start_utc start, ${workoutEndSql("a.")} "end", a.duration_s active, a.elapsed_s elapsed, a.hr_samples stated, a.hr_max_gap_s gap,
            a.avg_hr avgHr, a.distance_m distance,
            (SELECT COUNT(*) FROM hr_sample WHERE activity_id=a.id) n, (SELECT AVG(bpm) FROM hr_sample WHERE activity_id=a.id) mean,
            (SELECT MIN(t_utc) FROM hr_sample WHERE activity_id=a.id) hrFrom, (SELECT MAX(t_utc) FROM hr_sample WHERE activity_id=a.id) hrTo,
            (SELECT MAX(value) FROM activity_stream WHERE activity_id=a.id AND stream='distance') streamKm
       FROM activity a WHERE a.start_utc>=? AND a.start_utc<? ORDER BY a.start_utc, a.id`,
  ).all(a, b) as { id: number; provider: Provider; sport: string | null; start: number; end: number; active: number; elapsed: number | null; stated: number; gap: number | null; avgHr: number | null;
    distance: number | null; n: number; mean: number | null; hrFrom: number | null; hrTo: number | null; streamKm: number | null }[];
  const add = (rule: Rule, severity: Severity, w: (typeof rows)[number], detail: Detail, other?: (typeof rows)[number]) =>
    out.push({ rule, key: `${rule}:${w.id}${other ? ":" + other.id : ""}`, source: w.provider, severity, date: toLocal(w.start, tz).date,
      refs: [workoutRef(w.provider, w.id), ...(other ? [workoutRef(other.provider, other.id)] : [])], detail: { sport: w.sport, start: iso(w.start), ...detail } });
  rows.forEach((w, i) => {
    for (const next of rows.slice(i + 1)) {
      if (next.start >= w.end) break;
      const both = Math.min(w.end, next.end) - next.start, shortest = Math.min(w.end - w.start, next.end - next.start);
      // A dive of seconds within a snorkelling session is part of it, not a second copy.
      if (both >= 5 * MIN && both / shortest >= 0.5) add("workout_overlap", "warning", w, { otherSport: next.sport, overlapMin: Math.round(both / MIN) }, next);
    }
    const length = w.end - w.start;
    if (w.elapsed !== null && w.active > w.elapsed + 60) add("workout_time", "error", w, { activeMin: r1(w.active / 60), elapsedMin: r1(w.elapsed / 60) });
    else if (w.hrFrom !== null && (w.hrFrom < w.start - 2 * MIN || w.hrTo! > w.end + 2 * MIN))
      // Without a known end including pauses, samples after it are the pause and not a mistake.
      if (w.elapsed !== null || w.hrFrom < w.start - 2 * MIN) add("workout_time", "warning", w, { samplesFrom: iso(w.hrFrom), samplesTo: iso(w.hrTo!) });
    if (!w.n) { add("workout_without_hr", "warning", w, { minutes: Math.round(w.active / 60) }); return; }
    if (w.n !== w.stated) add("workout_hr_count", "error", w, { stated: w.stated, stored: w.n });
    const covered = length > 0 ? (Math.min(w.end, w.hrTo!) - Math.max(w.start, w.hrFrom!)) / length : 1;
    const partial = covered < 0.8 || (w.gap ?? 0) > 300;
    if (partial) add("workout_hr_partial", "info", w, { share: Math.round(Math.max(0, covered) * 100) / 100, longestGapMin: r1((w.gap ?? 0) / 60) });
    if (!partial && w.avgHr !== null && w.mean !== null && Math.abs(w.avgHr - w.mean) > 8) add("workout_hr_mismatch", "warning", w, { summary: Math.round(w.avgHr), samples: Math.round(w.mean) });
    if (w.distance && w.streamKm && Math.abs(w.streamKm * 1000 - w.distance) > Math.max(300, w.distance * 0.05))
      add("workout_distance", "warning", w, { summaryKm: Math.round(w.distance / 10) / 100, streamKm: Math.round(w.streamKm * 100) / 100 });
  });
  return out;
}

function sleep({ db, tz, from, to, now }: Scope): Found[] {
  const out: Found[] = [];
  const rows = db.prepare(
    `SELECT id, provider, start_utc start, end_utc "end", wake_date wake, duration_s duration, COALESCE(deep_s,0)+COALESCE(light_s,0)+COALESCE(rem_s,0) stages, is_nap nap
       FROM sleep_session WHERE wake_date>=? AND wake_date<? ORDER BY start_utc`,
  ).all(from, to) as { id: number; provider: Provider; start: number; end: number; wake: string; duration: number; stages: number; nap: number }[];
  const add = (rule: Rule, severity: Severity, key: string | number, date: string, refs: string[], detail: Detail, source: Provider) => out.push({ rule, key: rule + ":" + key, source, severity, date, refs, detail });
  rows.forEach((s, i) => {
    // Typed in by the owner and already cut to what the watch missed (src/manual-sleep.ts).
    if (s.id < 0) return;
    const span = (s.end - s.start) / 1000;
    if (span <= 0 || s.duration > span + 60 || s.stages > s.duration + 300)
      add("sleep_time", "warning", s.id, s.wake, ["sleep:" + s.id], { sleptMin: Math.round(s.duration / 60), inBedMin: Math.round(span / 60), stagesMin: Math.round(s.stages / 60) }, s.provider);
    else if (toLocal(s.end, tz).date !== s.wake) add("sleep_time", "warning", s.id, s.wake, ["sleep:" + s.id], { wakeDate: s.wake, endsOn: toLocal(s.end, tz).date }, s.provider);
    const next = rows[i + 1];
    if (next && next.start < s.end - MIN) add("sleep_overlap", "warning", s.id + ":" + next.id, next.wake, ["sleep:" + s.id, "sleep:" + next.id], { overlapMin: Math.round((Math.min(s.end, next.end) - next.start) / MIN) }, s.provider);
  });
  // Nights are only expected once the watch reported sleep, and the last one may still have to sync.
  const first = db.prepare("SELECT MIN(wake_date) d FROM sleep_session WHERE is_nap=0").get()!.d as string | null;
  if (first) {
    const have = new Set(rows.filter((s) => !s.nap).map((s) => s.wake)), last = toLocal(now - 36 * HOUR, tz).date, gone = deletedPeriods(db), choices = watchChoices(db);
    for (const date of dateRange(first > from ? first : from, to)) if (!have.has(date) && date <= last && !gone.hasDate(date)) add("sleep_missing", "info", date, date, [], {}, mainWatch(choices, date));
  }
  return out;
}

function imports({ db, tz, from, to }: Scope): Found[] {
  const rows = db.prepare(
    `SELECT id, source_type source, imported_at t, status, rows_rejected rejected FROM import_job
      WHERE imported_at>=? AND imported_at<? AND (status='failed' OR rows_rejected>0) ORDER BY id`,
  ).all(localStartUtc(from, tz), localStartUtc(to, tz)) as { id: number; source: string; t: number; status: string; rejected: number }[];
  const per = new Map<string, Found>();
  for (const r of rows) {
    const date = toLocal(r.t, tz).date, key = `import_problem:${r.source}:${date}`;
    const e = per.get(key) ?? { rule: "import_problem", key, source: providerOfImport(r.source) ?? "libre", severity: "info", date, refs: [], detail: { via: r.source, failed: 0, rejected: 0 } } satisfies Found;
    if (r.status === "failed") { e.detail.failed = Number(e.detail.failed) + 1; e.severity = "warning"; }
    e.detail.rejected = Number(e.detail.rejected) + r.rejected;
    per.set(key, e);
  }
  return [...per.values()];
}

/** Belongs to no day: the newest value is too old while the automatic connection is on. */
function stale({ db, now, live }: Scope): Found[] {
  const out: Found[] = [];
  const check = (on: boolean, source: Source, sql: string, limitH: number) => {
    const t = on ? (db.prepare(sql).get()!.t as number | null) : null;
    if (t !== null && now - t > limitH * HOUR) out.push({ rule: "source_stale", key: "source_stale:" + source, source, severity: "warning", date: null, refs: [], detail: { latest: iso(t), limitHours: limitH } });
  };
  check(live.libre, "libre", "SELECT MAX(measured_at_utc) t FROM glucose_reading WHERE series='llu'", 2);
  check(live.suunto, "suunto", `SELECT MAX(start_utc) t FROM ${watchTable("wellness_hour", "suunto")}`, 2 * (DAY / HOUR));
  check(!!live.garmin, "garmin", `SELECT MAX(start_utc) t FROM ${watchTable("wellness_hour", "garmin")}`, 2 * (DAY / HOUR));
  return out;
}
