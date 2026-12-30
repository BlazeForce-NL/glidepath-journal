import type { RawEvent } from "./events.ts";
import { dayPart, MIN } from "./compute.ts";
import { toLocal } from "./time.ts";
import { sportHint } from "./workout-match.ts";

// Match the recorded activity, never translated labels or the word "lunch" alone.
const walk = /\b(?:wandel(?:en|ing(?:etje)?)?|gewandeld|lunch(?:wandeling(?:etje)?|rondje|walk)|rondje\s+(?:lopen|gewandeld)|ommetje|walk(?:ed|ing)?)\b/i;
const skip = /\b(?:geen|niet|morgen|gepland|straks|van plan|afgezegd|geannuleerd|no|not|tomorrow|planned|cancelled|canceled|hardlopen|hardgelopen|running)\b/i;
const duration = /\b(?:\d+\s*(?:min(?:uut|uten|utes?|s)?|uur|u|h|hours?)|kwartier|halfuur|half uur|half an hour)\b/i;

export function isWalkNote(note: string, exerciseType?: string | null, supplement?: string | null) {
  const text = [note, exerciseType, supplement].filter(Boolean).join(" ");
  return walk.test(exerciseType || note) && !skip.test(text) && !duration.test(text);
}

function coversWalk(walk: RawEvent, other: RawEvent) {
  const gap = Math.abs(other.t - walk.t) / MIN;
  if (other.workoutStats && other.t <= walk.t && walk.t < other.workoutStats.endUtc) return true;
  const family = other.sportHint?.family ?? sportHint(other.description, null).family;
  // Same proximity limits as workout matching for known walks and unlabelled exercise.
  return family === "walk" ? gap <= 60 : !family && gap <= 15;
}

/** Run after explicit links and real durations are resolved. An import or correction
 * replaces the estimate on the next read, without writes to any source record. */
export function applyLunchWalks(walks: RawEvent[], events: RawEvent[], tz: string, minutes: number) {
  const recorded = events.filter((e) => e.exerciseMin !== null || e.workoutStats || e.sportHint?.minutes != null);
  let lastWalk = -Infinity;
  for (const e of walks.sort((a, b) => a.t - b.t)) {
    if (e.exerciseMin !== null || e.sameAs || dayPart(toLocal(e.t, tz).minute) !== "lunch") continue;
    if (e.t - lastWalk <= 30 * MIN || recorded.some((other) => coversWalk(e, other))) continue;
    e.exerciseMin = minutes;
    e.exerciseEstimated = true;
    lastWalk = e.t;
  }
}
