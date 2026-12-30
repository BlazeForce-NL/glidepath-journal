import { addDays, isDate, localStartUtc, toLocal } from "../analytics/time.ts";
import type { Db } from "../db.ts";
import { workoutEndSql } from "../wellness.ts";
import { DEFAULT_PROVIDER, isProvider, usedProviders, type Provider } from "./providers.ts";

/**
 * One watch per local day, one per night and one row per training (docs/wearables.md).
 *
 * Values of two brands are never mixed within a day: each brand measures in its own way, and half a day of
 * steps from both would count some steps twice. Nothing is removed. The choice is worked out again after
 * every import and every change of the main watch, so it can always be turned back.
 */
const DAY = 86_400_000;
/** The main watch keeps the day unless it saw less than this share of what the other watch saw. */
export const MIN_SHARE = 0.5;
/** Two trainings of different brands are one when they share at least this part of the shorter one. */
export const MIN_OVERLAP = 0.5;

const TIMED = ["wellness_hour_all", "wellness_hr_sample_all", "watch_sample_all"] as const;

export interface WatchChoice { from: string; provider: Provider }
export const watchChoices = (db: Db): WatchChoice[] =>
  (db.prepare(`SELECT from_date "from", provider FROM watch_choice ORDER BY from_date`).all() as { from: string; provider: string }[])
    .flatMap((r) => (isProvider(r.provider) ? [{ from: r.from, provider: r.provider }] : []));
/** The owner's main watch on a local day. */
export const mainWatch = (choices: WatchChoice[], date: string): Provider => choices.findLast((c) => c.from <= date)?.provider ?? DEFAULT_PROVIDER;

/** `seen` holds how much each watch saw: hours with heart rate, or seconds of sleep. */
export function chooseWatch(seen: Map<Provider, number>, main: Provider): { provider: Provider; reason: "main" | "coverage" } {
  const most = [...seen].sort((a, b) => b[1] - a[1] || (a[0] === main ? -1 : b[0] === main ? 1 : a[0].localeCompare(b[0])))[0]!;
  const own = seen.get(main);
  return own !== undefined && own >= most[1] * MIN_SHARE ? { provider: main, reason: "main" } : { provider: most[0], reason: "coverage" };
}

/** Runs inside the transaction of the caller. Without a window everything is worked out again. */
export function resolveWatches(db: Db, tz: string, window?: { fromUtc: number; toUtc: number }): void {
  if (usedProviders(db).length < 2) return;
  if (window && !(window.fromUtc < window.toUtc)) return;
  const choices = watchChoices(db);
  const from = window ? toLocal(window.fromUtc, tz).date : "0000-01-01", to = window ? addDays(toLocal(window.toUtc - 1, tz).date, 1) : "9999-12-31";
  resolveDays(db, tz, choices, from, to);
  resolveNights(db, choices, from, to);
  resolveTrainings(db, tz, choices, window);
}

const remember = (db: Db, domain: "day" | "sleep", from: string, to: string) => {
  db.prepare("DELETE FROM watch_day WHERE domain=? AND date>=? AND date<?").run(domain, from, to);
  const add = db.prepare("INSERT INTO watch_day(date,domain,provider,reason) VALUES (?,?,?,?)");
  return (date: string, c: ReturnType<typeof chooseWatch>) => add.run(date, domain, c.provider, c.reason);
};

function resolveDays(db: Db, tz: string, choices: WatchChoice[], from: string, to: string): void {
  const days = new Map<string, Map<Provider, number>>();
  const see = (date: string, provider: string, n: number) => {
    if (!isProvider(provider)) return;
    const d = days.get(date) ?? new Map<Provider, number>();
    d.set(provider, Math.max(d.get(provider) ?? 0, n));
    days.set(date, d);
  };
  for (const r of db.prepare("SELECT date, provider FROM daily_wellness_all WHERE date>=? AND date<?").all(from, to) as { date: string; provider: string }[]) see(r.date, r.provider, 0);
  for (const r of db.prepare(`SELECT local_date date, provider, COUNT(hr_avg) n FROM wellness_hour_all WHERE local_date>=? AND local_date<? GROUP BY local_date, provider`)
    .all(from, to) as { date: string; provider: string; n: number }[]) see(r.date, r.provider, r.n);
  const note = remember(db, "day", from, to);
  const daily = db.prepare("UPDATE daily_wellness_all SET active=(provider=?) WHERE date=? AND active<>(provider=?)");
  const timed = TIMED.map((t) => db.prepare(`UPDATE ${t} SET active=(provider=?) WHERE start_utc>=? AND start_utc<? AND active<>(provider=?)`));
  const single = [db.prepare("UPDATE daily_wellness_all SET active=1 WHERE date=? AND active=0"),
    ...TIMED.map((t) => db.prepare(`UPDATE ${t} SET active=1 WHERE start_utc>=? AND start_utc<? AND active=0`))];
  for (const [date, seen] of days) {
    const a = localStartUtc(date, tz), b = localStartUtc(addDays(date, 1), tz);
    if (seen.size === 1) {
      single[0]!.run(date);
      for (const s of single.slice(1)) s.run(a, b);
      continue;
    }
    const c = chooseWatch(seen, mainWatch(choices, date));
    note(date, c);
    daily.run(c.provider, date, c.provider);
    for (const s of timed) s.run(c.provider, a, b, c.provider);
  }
}

function resolveNights(db: Db, choices: WatchChoice[], from: string, to: string): void {
  const nights = new Map<string, Map<Provider, number>>();
  for (const r of db.prepare(`SELECT wake_date date, provider, SUM(CASE WHEN is_nap=0 THEN duration_s ELSE 0 END) n FROM sleep_session_all
      WHERE wake_date>=? AND wake_date<? GROUP BY wake_date, provider`).all(from, to) as { date: string; provider: string; n: number }[])
    if (isProvider(r.provider)) nights.set(r.date, (nights.get(r.date) ?? new Map<Provider, number>()).set(r.provider, r.n));
  const note = remember(db, "sleep", from, to);
  const one = db.prepare("UPDATE sleep_session_all SET active=(provider=?) WHERE wake_date=? AND active<>(provider=?)");
  for (const [date, seen] of nights) {
    const c = chooseWatch(seen, mainWatch(choices, date));
    if (seen.size > 1) note(date, c);
    one.run(c.provider, date, c.provider);
  }
}

interface Training { id: number; provider: string; start: number; end: number; hr: number; tied: number; dup: number | null }

function resolveTrainings(db: Db, tz: string, choices: WatchChoice[], window?: { fromUtc: number; toUtc: number }): void {
  const rows = db.prepare(`SELECT id, provider, start_utc start, ${workoutEndSql()} "end", hr_samples>0 hr, duplicate_of dup,
      (EXISTS(SELECT 1 FROM workout_link WHERE activity_id=a.id) OR EXISTS(SELECT 1 FROM strength_session WHERE activity_id=a.id)
        OR EXISTS(SELECT 1 FROM coach_note WHERE activity_id=a.id) OR EXISTS(SELECT 1 FROM coach_record WHERE activity_id=a.id)) tied
    FROM activity_all a WHERE start_utc>=? AND start_utc<? ORDER BY start_utc, id`)
    .all(window ? window.fromUtc - 2 * DAY : -8.64e15, window ? window.toUtc + 2 * DAY : 8.64e15) as unknown as Training[];
  const lead = pairTrainings(rows, (t) => mainWatch(choices, toLocal(t, tz).date), verdicts(db));
  // Point at a training that stands on its own first, then release or set the others.
  const set = db.prepare("UPDATE activity_all SET duplicate_of=? WHERE id=?");
  for (const r of rows) if ((lead.get(r.id) ?? null) !== r.dup) set.run(lead.get(r.id) ?? null, r.id);
}

/** Days and nights for which two watches had something, and which one counts. */
export const resolutionOf = (db: Db, from: string, to: string) =>
  db.prepare("SELECT date, domain, provider, reason FROM watch_day WHERE date>=? AND date<? ORDER BY date, domain").all(from, to) as { date: string; domain: "day" | "sleep"; provider: string; reason: "main" | "coverage" }[];

export type Verdict = "same" | "separate";
const pairKey = (a: number, b: number) => Math.min(a, b) + "/" + Math.max(a, b);
const verdicts = (db: Db) => new Map((db.prepare("SELECT a, b, verdict FROM activity_pair").all() as { a: number; b: number; verdict: Verdict }[]).map((r) => [pairKey(r.a, r.b), r.verdict]));
type Span = Pick<Training, "provider" | "start" | "end">;
/** Shared time as part of the shorter training. Two trainings of one brand are never compared: the watch keeps them apart. */
export function shared(a: Span, b: Span): number {
  if (a.provider === b.provider) return 0;
  const shortest = Math.min(a.end - a.start, b.end - b.start);
  return shortest > 0 ? Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) / shortest : 0;
}

/** Which trainings are the same as another one: copy id → id of the one that counts. */
export function pairTrainings(rows: Training[], main: (startUtc: number) => string, decided: ReadonlyMap<string, Verdict> = new Map()): Map<number, number> {
  const same = (a: Training, b: Training) => {
    if (a.provider === b.provider) return false;
    const verdict = decided.get(pairKey(a.id, b.id));
    return verdict ? verdict === "same" : shared(a, b) >= MIN_OVERLAP;
  };
  const long = (r: Training) => r.end - r.start;
  const byStart = [...rows].sort((a, b) => a.start - b.start);
  const near = new Map(rows.map((r) => [r.id, [] as Training[]]));
  byStart.forEach((a, i) => {
    for (let j = i + 1; j < byStart.length && byStart[j]!.start < a.end; j++) if (same(a, byStart[j]!)) {
      near.get(a.id)!.push(byStart[j]!);
      near.get(byStart[j]!.id)!.push(a);
    }
  });
  // A short piece must not stand in for a training more than twice as long.
  const piece = (r: Training) => !r.tied && near.get(r.id)!.some((o) => long(o) > 2 * long(r));
  // What the owner attached something to stays visible, then heart rate, then the main watch.
  const rank = (r: Training) => [r.tied ? 0 : 1, piece(r) ? 1 : 0, r.hr ? 0 : 1, r.provider === main(r.start) ? 0 : 1, r.id];
  const order = rows.filter((r) => near.get(r.id)!.length).map((r) => ({ r, k: rank(r) }))
    .sort((a, b) => { const i = a.k.findIndex((v, n) => v !== b.k[n]); return i < 0 ? 0 : a.k[i]! - b.k[i]!; }).map((x) => x.r);
  const lead = new Map<number, number>(), counts = new Set<number>();
  for (const r of order) {
    const over = near.get(r.id)!.find((o) => counts.has(o.id) && (long(r) <= 2 * long(o) || decided.get(pairKey(r.id, o.id)) === "same"));
    if (over) lead.set(r.id, over.id);
    else counts.add(r.id);
  }
  return lead;
}

/** The other brand's trainings that touch this one, with what was decided: for the training screen and the assistant. */
export function trainingSources(db: Db, id: number) {
  const span = `SELECT id, provider, external_id externalId, start_utc start, ${workoutEndSql()} "end", sport, duration_s durationS, distance_m distanceM,
    avg_hr avgHr, hr_samples hrSamples, duplicate_of duplicateOf FROM activity_all`;
  type Row = Span & { id: number; externalId: string | null; sport: string | null; durationS: number; distanceM: number | null; avgHr: number | null; hrSamples: number; duplicateOf: number | null };
  const own = db.prepare(span + " WHERE id=?").get(id) as Row | undefined;
  if (!own) return null;
  const others = (db.prepare(span + " WHERE provider<>? AND start_utc<? AND start_utc>? ORDER BY start_utc, id").all(own.provider, own.end, own.start - 2 * DAY) as unknown as Row[])
    .filter((o) => shared(own, o) > 0);
  const decided = verdicts(db);
  return {
    ...own,
    others: others.map((o) => ({
      ...o, sharedPart: Math.round(shared(own, o) * 100) / 100, verdict: decided.get(pairKey(own.id, o.id)) ?? null,
      // Counts as one: directly, or because both are copies of the same training.
      sameTraining: own.duplicateOf === o.id || o.duplicateOf === own.id || (own.duplicateOf !== null && own.duplicateOf === o.duplicateOf),
    })),
  };
}

/** The owner's answer to "is this the same training?". Null goes back to the automatic choice. */
export function decidePair(db: Db, tz: string, one: number, other: number, verdict: Verdict | null, now = Date.now()): boolean {
  const pair = [one, other].map((id) => db.prepare(`SELECT provider, start_utc start, ${workoutEndSql()} "end" FROM activity_all WHERE id=?`).get(id) as unknown as Span | undefined);
  if (!pair[0] || !pair[1] || shared(pair[0], pair[1]) <= 0) return false;
  const [a, b] = [Math.min(one, other), Math.max(one, other)];
  if (verdict) db.prepare("INSERT INTO activity_pair(a,b,verdict,decided_at) VALUES (?,?,?,?) ON CONFLICT(a,b) DO UPDATE SET verdict=excluded.verdict, decided_at=excluded.decided_at").run(a, b, verdict, now);
  else db.prepare("DELETE FROM activity_pair WHERE a=? AND b=?").run(a, b);
  resolveWatches(db, tz, { fromUtc: Math.min(pair[0].start, pair[1].start), toUtc: Math.max(pair[0].start, pair[1].start) + 1 });
  return true;
}

export class WatchChoiceError extends Error {}
/** Replaces the list of main watches. An empty list means Suunto all along, as before. */
export function saveWatchChoices(db: Db, tz: string, input: unknown, today: string, now = Date.now()): WatchChoice[] {
  if (!Array.isArray(input) || input.length > 20) throw new WatchChoiceError("choices");
  const seen = new Set<string>();
  const list = input.map((c: { from?: unknown; provider?: unknown } | null) => {
    if (!c || typeof c.from !== "string" || !isDate(c.from) || c.from > addDays(today, 1) ||
      !isProvider(c.provider) || seen.has(c.from)) throw new WatchChoiceError("choice");
    seen.add(c.from);
    return { from: c.from, provider: c.provider };
  });
  db.exec("DELETE FROM watch_choice");
  const add = db.prepare("INSERT INTO watch_choice(from_date,provider,updated_at) VALUES (?,?,?)");
  for (const c of list) add.run(c.from, c.provider, now);
  resolveWatches(db, tz);
  return watchChoices(db);
}
