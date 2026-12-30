import type { Db } from "../db.ts";
import { usedProviders, watchTable, type Provider } from "../wearables/providers.ts";
import { addDays, localStartUtc, toLocal } from "../analytics/time.ts";

/**
 * What each source holds, per local day and over its whole history. `everyMin` is the rhythm a source is
 * known to have; without one there is no denominator, so no share is given instead of a misleading one.
 */
const MIN = 60_000;
type Kind = "sensor" | "manual_scan" | "wearable" | "hourly_aggregate" | "self_report";
interface Def { source: string; table: string; time: string; where: string; kind: Kind; everyMin: number | null; note: string }
const watch = (p: Provider): Def[] => [
  { source: p + "_workout", table: watchTable("activity", p), time: "start_utc", where: "1", kind: "wearable", everyMin: null, note: "when_recorded" },
  { source: p + "_sleep", table: watchTable("sleep_session", p), time: "end_utc", where: "1", kind: "wearable", everyMin: null, note: "sleep_blocks" },
  // Garmin sends its heart rate at a pace that differs per watch, so no share is claimed for it.
  { source: p + "_heart_rate", table: watchTable("wellness_hr_sample", p), time: "start_utc", where: "1", kind: "wearable", everyMin: p === "suunto" ? 10 : null, note: "not_worn_unknown" },
  ...(p === "suunto" ? [
    { source: "suunto_movement", table: watchTable("watch_sample", p), time: "start_utc", where: "kind='movement'", kind: "wearable", everyMin: 10, note: "not_worn_unknown" },
    { source: "suunto_recovery", table: watchTable("watch_sample", p), time: "start_utc", where: "kind='recovery'", kind: "wearable", everyMin: 30, note: "not_worn_unknown" },
  ] satisfies Def[] : [
    { source: p + "_body_battery", table: "wearable_sample", time: "t_utc", where: `metric='body_battery' AND provider='${p}'`, kind: "wearable", everyMin: null, note: "not_worn_unknown" },
    { source: p + "_hrv", table: "wearable_sample", time: "t_utc", where: `metric='hrv' AND provider='${p}'`, kind: "wearable", everyMin: null, note: "not_worn_unknown" },
  ] satisfies Def[]),
  { source: p + "_hour", table: watchTable("wellness_hour", p), time: "start_utc", where: "1", kind: "hourly_aggregate", everyMin: 60, note: "not_worn_unknown" },
];
/** Suunto is always listed; another brand once it delivered something. */
const defs = (db: Db, liveMin?: number): Def[] => [
  { source: "libreview", table: "glucose_reading", time: "measured_at_utc", where: "series='historic'", kind: "sensor", everyMin: 15, note: "history_import" },
  { source: "librelinkup", table: "glucose_reading", time: "measured_at_utc", where: "series='llu'", kind: "sensor", everyMin: liveMin ?? null, note: "live_only" },
  { source: "libre_scan", table: "glucose_reading", time: "measured_at_utc", where: "series='scan'", kind: "manual_scan", everyMin: null, note: "when_scanned" },
  ...[...new Set<Provider>(["suunto", ...usedProviders(db)])].flatMap(watch),
  { source: "logbook", table: "log_entry", time: "occurred_utc", where: "1", kind: "self_report", everyMin: null, note: "missing_is_unknown" },
  { source: "journal", table: "journal_entry", time: "occurred_utc", where: "deleted_at IS NULL", kind: "self_report", everyMin: null, note: "missing_is_unknown" },
];
const iso = (t: number) => new Date(t).toISOString();

export interface InventoryArgs { db: Db; tz: string; now: number; liveMin?: number }

/** Distinct moments on the rhythm of the source, so extra samples in one slot cannot push a day over 100%. */
function perDay({ db, tz, now }: InventoryArgs, d: Def, from: string, to: string) {
  const out = new Map<string, { records: number; slots: Set<number>; first: number; last: number }>();
  const rows = db.prepare(`SELECT ${d.time} t FROM ${d.table} WHERE ${d.where} AND ${d.time}>=? AND ${d.time}<? ORDER BY ${d.time}`)
    .iterate(localStartUtc(from, tz), Math.min(localStartUtc(to, tz), now + 1)) as Iterable<{ t: number }>;
  for (const { t } of rows) {
    const date = toLocal(t, tz).date, e = out.get(date) ?? { records: 0, slots: new Set<number>(), first: t, last: t };
    e.records++; e.last = t;
    if (d.everyMin) e.slots.add(Math.floor(t / (d.everyMin * MIN)));
    out.set(date, e);
  }
  return out;
}

/** One row per source and local day. Days without a row in the period are listed with zero records. */
export function sourceDays(a: InventoryArgs, from: string, to: string) {
  const today = toLocal(a.now, a.tz).date, all = defs(a.db, a.liveMin);
  const start = new Map(all.map((d) => [d.source, a.db.prepare(`SELECT MIN(${d.time}) t FROM ${d.table} WHERE ${d.where}`).get()!.t as number | null]));
  const found = all.map((d) => ({ d, days: perDay(a, d, from, to) })), out = [];
  for (let date = from; date < to; date = addDays(date, 1)) {
    const lo = localStartUtc(date, a.tz), hi = localStartUtc(addDays(date, 1), a.tz);
    for (const { d, days } of found) {
      const first = start.get(d.source) ?? null, r = days.get(date);
      // Before the first record a source did not exist yet: that is not a gap.
      const state = lo > a.now ? "future" : first === null || hi <= first ? "not_started" : date === today ? "open_day" : r ? "recorded" : "nothing_received";
      const expected = d.everyMin && state !== "future" && state !== "not_started" ? Math.ceil((Math.min(hi, a.now) - lo) / (d.everyMin * MIN)) : null;
      out.push({ date, source: d.source, kind: String(d.kind), state, records: r?.records ?? 0, slots: d.everyMin ? (r?.slots.size ?? 0) : null, expectedSlots: expected,
        share: expected ? Math.min(1, (r?.slots.size ?? 0) / expected) : null, first: r ? iso(r.first) : null, last: r ? iso(r.last) : null });
    }
  }
  return out;
}

/** One row per source over everything that is stored. */
export function sourceSummary(a: InventoryArgs) {
  return defs(a.db, a.liveMin).map((d) => {
    const r = a.db.prepare(`SELECT MIN(${d.time}) first, MAX(${d.time}) last, COUNT(*) n FROM ${d.table} WHERE ${d.where}`).get() as { first: number | null; last: number | null; n: number };
    const span = r.first === null ? null : { from: toLocal(r.first, a.tz).date, to: addDays(toLocal(Math.min(r.last!, a.now), a.tz).date, 1) };
    const days = span ? perDay(a, d, span.from, span.to) : new Map();
    const calendar = span ? Math.round((Date.parse(span.to) - Date.parse(span.from)) / 86_400_000) : 0;
    let longest = 0, gap = 0;
    if (span) for (let date = span.from; date < span.to; date = addDays(date, 1)) { gap = days.has(date) ? 0 : gap + 1; longest = Math.max(longest, gap); }
    return { source: d.source, kind: String(d.kind), records: r.n, first: r.first === null ? null : iso(r.first), last: r.last === null ? null : iso(r.last),
      expectedEveryMin: d.everyMin, daysWithRecords: days.size, calendarDays: calendar, longestSilenceDays: longest, limitation: d.note };
  });
}
