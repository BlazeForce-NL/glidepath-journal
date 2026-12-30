import { readRows } from "../../athlete.ts";
import { bodySummary } from "../../body.ts";
import { addDays, toLocal } from "../time.ts";
import type { Query } from "./model.ts";

// A read-through projection. Do not copy journal entries into coach_record:
// editing or deleting a weighing must update all views at once.
export function coachBody(q: Query) {
  const permitted =
    q.catalog.athleteEnabled &&
    q.allow.includes("athlete:read") &&
    q.allow.includes("coaching:read") &&
    q.allow.includes("weight:read") &&
    q.allow.includes("notes:read");
  const until = Math.min(q.b, q.now + 1);
  const endDate = toLocal(until - 1, q.tz).date;
  const { heightCm, targetWeightKg } = q.settings.profile;
  const weights = permitted
    ? bodySummary(q.db, q.tz, 0, until, q.settings.profile, endDate).measurements.map((m) => ({
        ref: "journal:" + m.id,
        source: "journal" as const,
        date: m.date,
        at: new Date(m.occurredUtc).toISOString(),
        time: m.time,
        origin: m.device,
        weightKg: m.values.weightKg ?? null,
        fatPct: m.values.fatPct ?? null,
        fatMassKg: m.values.fatMassKg ?? null,
        muscleKg: m.values.muscleMassKg ?? null,
        derived: m.derived.filter((k) => k === "fatMassKg" || k === "fatPct"),
      }))
    : [];
  const manual = permitted
    ? readRows(q.db, "body", undefined, addDays(endDate, 1)).map((r) => ({
        ...r.values,
        date: r.date,
        ref: "coach:" + r.id,
        source: "coach" as const,
        at: null,
        time: null,
        fatMassKg: null,
        derived: [] as string[],
      }))
    : [];
  // Manual entries are date-only. Prefer timed weighings on the same day.
  const rows = [...manual, ...weights.reverse()].sort((a, b) => a.date.localeCompare(b.date));
  const lastRef = (key: "weightKg" | "fatPct" | "fatMassKg" | "muscleKg") =>
    rows.findLast((r) => r[key] != null)?.ref ?? null;
  const latestRefs = {
    weightKg: lastRef("weightKg"),
    fatPct: lastRef("fatPct"),
    fatMassKg: lastRef("fatMassKg"),
    muscleKg: lastRef("muscleKg"),
  };
  const bodyProfile = permitted
    ? {
        heightCm,
        targetWeightKg,
        settingsSource: "current_settings",
        latestRefs,
        comparison: "Compare body composition only on the same known device. Missing fields are unknown.",
      }
    : null;
  // Retain recent lab entries independently of how often the user weighs.
  const latest = new Set(Object.values(latestRefs));
  const selected = new Set([...manual.slice(-3), ...weights.slice(-3)]);
  const recent = rows.filter((r) => latest.has(r.ref) || selected.has(r));
  const priorMeasurements = rows.filter((r) => latest.has(r.ref) && r.date < q.from);
  return { bodyProfile, rows, recent, priorMeasurements };
}
