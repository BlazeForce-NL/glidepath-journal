import type { Db } from "../db.ts";
import type { RawEvent } from "./events.ts";
import { toLocal } from "./time.ts";
import { isWatch, workoutRefById } from "../wearables/providers.ts";

export interface SportHint {
  family: string | null;
  minutes: number | null;
  revision?: number;
}

// Compare the original NL/EN activity names, independent of the display language.
const sports: [string, RegExp][] = [
  ["crossfit", /cross[ -]?fit|wod\b/],
  ["cycle", /fiets|wielren|mtb|cycl|bik|gravel|spinning/],
  ["walk", /wandel|walk|hiking|hike\b/],
  ["run", /hardlop|hardgelop|jogg|loopband|baanlop|trailrun|run(?:ning)?\b/],
  ["swim", /zwem|swim/],
  ["strength", /kracht|strength|weight training|gym\b|fitness/],
  ["row", /roei|rowing/], ["yoga", /yoga/], ["tennis", /tennis/],
  ["ski", /ski(?:ën|ing)?\b|langlauf/], ["climb", /klimm|climbing/],
  ["padel", /padel/], ["football", /voetbal|soccer|football/],
];

export function sportHint(name: string, minutes: number | null, revision?: number): SportHint {
  const lower = name.toLowerCase();
  const family = sports.find(([, pattern]) => pattern.test(lower))?.[0] ?? null;
  const stated = lower.match(/\b(\d{1,3})\s*min(?:uut|uten|utes?)?\b/);
  return { family, minutes: minutes || (stated ? Number(stated[1]) : null), revision };
}

/** Rank compatible sources. A Libre note without duration can still match a timed workout. */
export function workoutScore(a: RawEvent, b: RawEvent, manualChoice = false): number | null {
  const x = a.sportHint, y = b.sportHint;
  const gap = Math.abs(b.t - a.t) / 60_000;
  if (!x || !y) return null;
  if (gap > 60) {
    // A watch event has a measured end. Compare an untimed note to the whole
    // session, keeping after-the-fact notes out of regular suggestions.
    const end = a.workoutStats?.endUtc;
    if (end == null || b.source !== "libre" || b.logEntryId || !x.family || x.family !== y.family ||
        b.t < a.t || b.t > end + (manualChoice ? 180 : 0) * 60_000) return null;
  }
  if (x.family && y.family && x.family !== y.family) {
    // Libre has fewer sport labels. Never infer a match across different sports.
    // Allow a deliberate choice for a nearby sport note, including strength vs CrossFit.
    const related = x.family === "crossfit" && y.family === "strength";
    if (!manualChoice || b.source !== "libre" || b.logEntryId || (!related && gap > 10)) return null;
  }
  const knownSport = x.family && y.family;
  if (!knownSport && (!x.minutes || !y.minutes) && gap > 15) return null;
  const delta = x.minutes && y.minutes ? Math.abs(x.minutes - y.minutes) : 0;
  if (delta > Math.max(15, 0.35 * Math.max(x.minutes ?? 0, y.minutes ?? 0))) return null;
  return gap + delta / 2 + (knownSport ? 0 : 10);
}

interface Link { id: number; activity: number | null; manual: number | null; libre: number | null }

/** Retain event timestamps and nutrition/insulin for all computations. Only the leading
 * source (the watch, otherwise logbook) supplies exercise minutes and the exercise reaction. */
export function matchWorkouts(db: Db, events: RawEvent[], tz: string) {
  const links = db.prepare(`SELECT id, activity_id AS activity, log_entry_id AS manual,
    libre_record_id AS libre FROM workout_link
    UNION ALL
    SELECT w.id, w.activity_id, w.log_entry_id, n.libre_record_id
      FROM workout_link_note n JOIN workout_link w ON w.id = n.link_id`).all() as unknown as Link[];
  const watchKey = (id: number) => events.find((e) => e.activityId === id)?.key ?? workoutRefById(db, id);
  const byKey = new Map<string, Link>();
  for (const link of links) {
    if (link.activity) byKey.set(watchKey(link.activity), link);
    if (link.manual) byKey.set("log:" + link.manual, link);
    if (link.libre) byKey.set("libre:" + link.libre, link);
  }
  for (const e of events) {
    const link = byKey.get(e.key);
    if (!link) continue;
    e.workoutLink = link.id;
    const lead = link.activity ? watchKey(link.activity) : "log:" + link.manual;
    if (e.key !== lead) {
      e.sameAs = lead;
      e.exerciseMin = null;
    }
  }

  // Existing one-to-one protection for manual minutes before the user groups the rows.
  // Never claim an already linked source, or infer a link from an untimed note alone.
  const available = events.filter((e) => !e.workoutLink && (e.sportHint || e.exerciseMin));
  const watches = available.filter((e) => isWatch(e.source));
  const pairs: { e: RawEvent; w: RawEvent; score: number }[] = [];
  for (const e of available) {
    if (isWatch(e.source) || !e.exerciseMin) continue;
    for (const w of watches) {
      const score = workoutScore(e.sportHint ? e : { ...e, sportHint: sportHint("", e.exerciseMin) }, w);
      if (score !== null && toLocal(e.t, tz).date === toLocal(w.t, tz).date) pairs.push({ e, w, score });
    }
  }
  const used = new Set<string>();
  for (const { e, w } of pairs.sort((a, b) => a.score - b.score)) {
    if (e.sameAs || used.has(w.key)) continue;
    used.add(w.key);
    e.sameAs = w.key;
    e.exerciseMin = null;
  }
  return used;
}
