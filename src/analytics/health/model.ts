import type { Ctx } from "../dashboard.ts";
import { addDays, toLocal, localStartUtc, dateRange } from "../time.ts";
import { MIN } from "../compute.ts";
import type { Permission } from "./access.ts";
import type { Level } from "../../nutrition-quality.ts";
import type { Provider } from "../../wearables/providers.ts";

export const layers = {
  glucose: "glucose:read",
  heart_rate: "heart_rate:read",
  sleep: "sleep:read",
  meals: "nutrition:read",
  medication: "medication:read",
  insulin: "insulin:read",
  activity: "workouts:read",
  symptoms: "symptoms:read",
  notes: "logbook:read",
  weight: "weight:read",
  recovery: "recovery:read",
  signal_gaps: "quality:read",
} as const satisfies Record<string, Permission>;
export type Layer = keyof typeof layers;
export interface Query extends Ctx {
  a: number;
  b: number;
  now: number;
  from: string;
  to: string;
  resolution: "raw" | "5m" | "15m" | "1h";
  include: Layer[];
  hours: number;
  mode: "dashboard" | "exact" | "context" | "product";
  /** Leave out meals whose nutritional data is less reliable than this. */
  minQuality?: Level;
  productId?: number;
  historyOwner?: string;
  baseline?: { a: number; b: number };
  enabledOnly?:boolean;
  chartBounds: boolean;
  maxDays: number;
  catalog: { version: string; tools: string[]; layers: string[]; coachingEnabled?: boolean; athleteEnabled?:boolean; profileWriteEnabled?:boolean };
  match?:{sport?:string;durationMin?:number;intensity?:string;startGlucose?:number;trend?:string;part?:string;mealAgoMin?:number;snack?:string;sleepMin?:number;stress?:number;insulinAgoMin?:number;priorSessions?:number;illness?:string;carbsBeforeG?:number;carbsDuringG?:number;balance?:number};
  id?: string;
  second?: { a: number; b: number };
  allow: Permission[];
  staleMin: number;
  /** Only the data of this watch brand, instead of the one chosen watch per day. */
  provider?: Provider | null;
  metrics?: string[];
  metric?: string;
  /** Also list the recordings of the same training by another watch. */
  includeSources?: boolean;
  live: boolean;
  sync: { lastSuccessAt: number | null; failed: boolean | null };
}
export function range(tz: string, a: number, b: number) {
  return { a, b, from: toLocal(a, tz).date, to: addDays(toLocal(b - 1, tz).date, 1) };
}
export const sub = (q: Query, a: number, b: number): Query => ({ ...q, ...range(q.tz, a, b) });
export const days = (q: Query) =>
  dateRange(q.from, q.to).map((date) => ({
    date,
    a: Math.max(q.a, localStartUtc(date, q.tz)),
    b: Math.min(q.b, localStartUtc(addDays(date, 1), q.tz)),
  }));
export const iso = (t: number | null | undefined) => (t == null ? null : new Date(t).toISOString());
export const interval = (q: Query) => ({ start: iso(q.a)!, end: iso(q.b)! });
export const text = (q: Query, s?: string | null) => (q.allow.includes("notes:read") && s ? s.slice(0, 800) : null);
export const delta = (x: number | null, y: number | null) => (x == null || y == null ? null : y - x);
export const numbers = (a: (number | null | undefined)[]) =>
  a.filter((x): x is number => x != null && Number.isFinite(x));
export function group<T>(rows: T[], key: (r: T) => string) {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  return [...groups];
}
export const bucket = (q: Query) => ({ raw: 0, "5m": 5 * MIN, "15m": 15 * MIN, "1h": 60 * MIN })[q.resolution];
