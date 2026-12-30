import { localToUtc, zoneOffsetMinutes } from "../lib/time.ts";

/**
 * Local calendar helpers. Days, half-hour blocks and parts of day are in the
 * configured time zone (the Libre app shows local time), while all stored
 * instants are UTC. Dates are "YYYY-MM-DD" strings.
 */

const HOUR = 3_600_000;
const offsetCache = new Map<string, number>();

function offsetAt(t: number, tz: string): number {
  // The offset only changes on the hour in real zones; cache per UTC hour.
  const key = `${tz}|${Math.floor(t / HOUR)}`;
  let o = offsetCache.get(key);
  if (o === undefined) {
    o = zoneOffsetMinutes(t, tz);
    if (offsetCache.size > 50_000) offsetCache.clear();
    offsetCache.set(key, o);
  }
  return o;
}

export interface Local {
  date: string;
  /** Minutes since local midnight, 0-1439. */
  minute: number;
}

export function toLocal(t: number, tz: string): Local {
  const shifted = new Date(t + offsetAt(t, tz) * 60_000);
  return {
    date: shifted.toISOString().slice(0, 10),
    minute: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDate(s: string): boolean {
  const m = DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addMonths(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** ISO weekday, Monday = 1. */
export function weekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** UTC instant of local midnight at the start of `date` (plus optional minutes). */
export function localStartUtc(date: string, tz: string, minutes = 0): number {
  const m = DATE.exec(date)!;
  return localToUtc(
    { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]), hour: Math.floor(minutes / 60), minute: minutes % 60 },
    tz,
  ).utcMs;
}

export function dateRange(start: string, endExclusive: string): string[] {
  const out: string[] = [];
  for (let d = start; d < endExclusive; d = addDays(d, 1)) out.push(d);
  return out;
}
