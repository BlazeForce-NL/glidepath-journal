import type { Db } from "./db.ts";

/**
 * Periods that the user deleted for good (US-003, review GP-031). Importers consult these so a later import of
 * the same export, a LibreLinkUp poll or a Suunto sync does not bring the data back. A period stores only
 * its dates and when it was deleted, never values.
 */
export interface DeletedPeriods {
  /** True when the UTC instant lies in a deleted period. */
  has(t: number): boolean;
  /** True when the local date lies in a deleted period (for per-day values such as Suunto day totals). */
  hasDate(date: string): boolean;
  readonly count: number;
}

export function deletedPeriods(db: Db): DeletedPeriods {
  const rows = db.prepare("SELECT from_utc AS a, to_utc AS b, from_date AS fa, to_date AS fb FROM deleted_period").all() as {
    a: number; b: number; fa: string; fb: string;
  }[];
  return {
    has: (t) => rows.some((r) => t >= r.a && t < r.b),
    hasDate: (d) => rows.some((r) => d >= r.fa && d < r.fb),
    count: rows.length,
  };
}
