import type { Db } from "../db.ts";
import { MANUAL } from "../manual-sleep.ts";

/**
 * The watch brands GlidePath can read. A new brand needs an entry here, a line in the import_job check and an
 * importer that writes to the base tables; the choice per day, the analyses and MCP follow by themselves.
 */
export const PROVIDERS = {
  suunto: { label: "Suunto", imports: ["suunto_api", "suunto_json"] },
  garmin: { label: "Garmin", imports: ["garmin_api"] },
} as const;
export type Provider = keyof typeof PROVIDERS;
export const DEFAULT_PROVIDER: Provider = "suunto";

export const isProvider = (x: unknown): x is Provider => typeof x === "string" && Object.hasOwn(PROVIDERS, x);
export const providerLabel = (x: string): string => (isProvider(x) ? PROVIDERS[x].label : x === MANUAL ? "Manual entry" : x);
export const providerOfImport = (sourceType: string): Provider | null =>
  (Object.keys(PROVIDERS) as Provider[]).find((p) => (PROVIDERS[p].imports as readonly string[]).includes(sourceType)) ?? null;

/** Brands that ever delivered something. */
export function usedProviders(db: Db): Provider[] {
  const types = (db.prepare("SELECT DISTINCT source_type t FROM import_job").all() as { t: string }[]).map((r) => r.t);
  return (Object.keys(PROVIDERS) as Provider[]).filter((p) => types.some((t) => (PROVIDERS[p].imports as readonly string[]).includes(t)));
}

/**
 * A training is named after the watch that recorded it: `suunto:12` or `garmin:34`. The number is the GlidePath id,
 * unique over all brands, so a reference stays valid when the brand in front of it is the wrong one.
 */
export const workoutRef = (provider: string, id: number): string => `${provider}:${id}`;
export const WORKOUT_REF = `^(?:${Object.keys(PROVIDERS).join("|")}):[1-9][0-9]{0,14}$`;
const workoutPattern = new RegExp(WORKOUT_REF);
export const workoutId = (ref: unknown): number | null => (typeof ref === "string" && workoutPattern.test(ref) ? Number(ref.slice(ref.indexOf(":") + 1)) : null);
/** For places that only know the number. */
export const workoutRefById = (db: Db, id: number): string =>
  workoutRef((db.prepare("SELECT provider FROM activity_all WHERE id=?").get(id)?.provider as string | undefined) ?? DEFAULT_PROVIDER, id);
/** An event or training that came from a watch, not from Libre, the logbook or the journal. */
export const isWatch = isProvider;

type WatchTable = "activity" | "daily_wellness" | "wellness_hour" | "wellness_hr_sample" | "watch_sample" | "sleep_session";
/** The chosen watch per day, or everything of one brand when that is asked for. Only known brands reach the SQL. */
export const watchTable = (table: WatchTable, provider?: Provider | null): string =>
  provider && isProvider(provider) ? `(SELECT * FROM ${table}_all WHERE provider='${provider}')` : table;

/**
 * Night heart rate, HRV, sleep scores and fitness estimates are measured in another way by every brand. An average or a
 * change across two brands would show the switch of watch and not the body. Rows stay in place, oldest first, but these
 * values are emptied for every brand other than that of the newest row. `left` counts the rows that lost something.
 */
export function oneBrand<T extends object, K extends keyof T>(rows: readonly T[], provider: (row: T) => string | null | undefined, keys: readonly K[]): { rows: T[]; provider: string | null; left: number } {
  const measured = (r: T) => provider(r) != null && keys.some((k) => r[k] != null);
  const last = rows.findLast(measured), newest = last ? provider(last)! : null;
  let left = 0;
  const out = rows.map((r) => {
    if (!measured(r) || provider(r) === newest) return r;
    left++;
    return { ...r, ...Object.fromEntries(keys.map((k) => [k, null])) };
  });
  return { rows: out, provider: newest, left };
}
