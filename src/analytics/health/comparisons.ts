import { goodEnough, mealLevels, mealLinks } from "./records.ts";
import { personalInsights } from "../personal.ts";
import { describeConfidence, buildSportGlucose } from "../sport-glucose.ts";
import { addDays, daysBetween } from "../time.ts";
import { group, iso, numbers, sub, type Query } from "./model.ts";
import { median } from "../reactions.ts";
import { namedIntervals } from "../../journal.ts";
import { intervalMatch } from "../interval-patterns.ts";
import { occurrences } from "./context.ts";
import { compareFood, compareSports, mealGroups } from "./responses.ts";
import { workoutRefById } from "../../wearables/providers.ts";

export function personal(q: Query) {
  return personalInsights(q, addDays(q.to, -1), daysBetween(q.from, q.to) - 1, q.now, "app");
}
const refs = (q: Query) => (id: number) => workoutRefById(q.db, id);

// Use the actual Sport & glucose cohort, including its independent-day rule.
// Keep per-record rates available as a separate outcome with a different denominator.
export function dashboardSport(q: Query) {
  const workoutRef = refs(q);
  const sg = buildSportGlucose(q, q.from, q.to);
  return group(sg.sessions, (s) => s.sportKey).map(([key, rows]) => {
    const usable = rows.filter((s) => s.inComparison);
    const n = usable.length;
    return {
      mode: "dashboard",
      group: key,
      registered: rows.length,
      sourceWorkouts: rows.reduce((n, r) => n + r.workoutIds.length, 0),
      n,
      excluded: rows.length - n,
      confidence: describeConfidence(n),
      metric: "lowest_through_4h_minus_start_mmol_l",
      medianDrop: n >= 2 ? median(numbers(usable.map((s) => s.glucose.drop))) : null,
      medianChange:
        n >= 2
          ? median(
              numbers(
                usable.map((s) =>
                  s.glucose.start != null && s.glucose.end != null ? s.glucose.end - s.glucose.start : null,
                ),
              ),
            )
          : null,
      refs: usable.map((s) => workoutRef(s.id)),
      sessions: rows.map((s) => ({
        ref: workoutRef(s.id),
        parts: s.workoutIds.map(workoutRef),
        at: iso(s.startUtc),
        end: iso(s.endUtc),
        included: s.inComparison,
        quality: s.glucose.quality,
        duringQuality:s.glucose.duringQuality, duringN:s.glucose.duringN,duringCoverage:s.glucose.duringCoverage,classificationReview:s.classificationReview,
        coverage: s.glucose.coverage,
        exclusion: s.inComparison
          ? null
          : s.classificationReview?"classification_review":s.glucose.duringQuality!=="sufficient"?"incomplete_during"
          : s.glucose.quality !== "complete"
            ? "incomplete_glucose"
            : s.glucose.drop == null
              ? "missing_drop"
              : "earlier_eligible_session_same_day",
      })),
    };
  });
}
export const sportsComparison = (q: Query) => (q.mode === "exact" ? compareSports(q) : dashboardSport(q));

type Meal = ReturnType<typeof personal>["meals"][number];
function mealRow(m: Meal, index: Map<string, Meal>) {
  const references = m.matched.map((key) => index.get(key)!).filter(Boolean);
  const values = numbers(references.map((x) => x.rise));
  const n = values.length;
  return {
    mode: "dashboard",
    kind: "meal",
    at: iso(m.t),
    ref: m.key,
    recipe: m.recipe,
    portion: m.portion,
    dayPart: m.part,
    windowHours: 2,
    baseline: m.baseline,
    rise: m.rise,
    eligible: !!m.recipe && !!m.portion && m.usable,
    coverage: m.coverage,
    comparisonExclusions: m.exclusions,
    excluded: Object.values(m.exclusions).reduce((a, b) => a + b, 0),
    context: { workplace: m.place, exerciseRecorded: m.exercise.length > 0, overlap: m.overlap },
    exclusion: !m.recipe
      ? "unlinked_recipe"
      : m.baseline == null
        ? "missing_baseline"
        : !m.portion
          ? "unknown_portion"
          : !m.usable
            ? m.overlap
              ? "overlap"
              : "incomplete_or_unverified"
            : null,
    metric: "two_hour_rise_mmol_l",
    n,
    confidence: describeConfidence(n),
    medianRise: n >= 2 ? median(values) : null,
    refs: m.matched,
    criteria:
      "Earlier eligible day, same recipe snapshot, extras and day part, portion 80–125%, start within 2 mmol/L and 180 min. One per day.",
  };
}
export function mealsComparison(q: Query) {
  if (q.mode === "context") return mealGroups(q);
  if (q.mode === "exact") return compareFood(q);
  const a = personal(q);
  const index = new Map(a.meals.map((m) => [m.key, m]));
  const links=mealLinks(q);
  // Matches can lie before the period, so the levels cover every meal the comparison can use.
  const from=Math.min(q.a,...a.meals.flatMap(m=>m.matched.map(k=>index.get(k)?.t??q.a))), levels=mealLevels(sub(q,from,q.b));
  const keep=(key:string)=>goodEnough(q,levels.get(key));
  return a.meals.filter(m=>keep(m.key)).map(m=>({...mealRow({...m,matched:m.matched.filter(keep)},index),dataQuality:levels.get(m.key)??null,linkedInsulin:links(m.log)}));
}
export function similar(q: Query) {
  const a = personal(q);
  const index = new Map(a.meals.map((m) => [m.key, m]));
  const workoutRef = refs(q);
  const wanted = (ref: string) => !q.id || q.id === ref;
  const intervals = namedIntervals(q.db, q.a, q.b).filter((i) => wanted(i.key));
  const factors = occurrences(q);
  const target = factors.find((f) => f.key === q.id && f.source !== "interval");
  const earlier = target ? factors.filter((f) => f.code === target.code && (f.end ?? f.start) < target.start) : [];
  return [
    ...(target && !index.has(target.key)
      ? [
          {
            kind: "factor",
            ref: target.key,
            at: iso(target.start),
            end: target.ongoing ? null : iso(target.end),
            code: target.code,
            label: target.label || null,
            n: earlier.length,
            refs: earlier.slice(-60).map((f) => f.key),
            referencesTruncated: earlier.length > 60,
            criteria:
              "Earlier nonoverlapping registrations with the same structured code. See get_factor_analysis for independent days.",
          },
        ]
      : []),
    ...a.meals.filter((m) => wanted(m.key)).map((m) => mealRow(m, index)),
    ...a.sports
      .filter((s) => !q.id || s.workoutIds.some((id) => wanted(workoutRef(id))))
      .map((s) => ({
        kind: "workout",
        ref: workoutRef(s.id),
        parts: s.workoutIds.map(workoutRef),
        at: iso(s.startUtc),
        end: iso(s.endUtc),
        sport: s.sportKey,
        durationMin: s.duration,
        intensity: s.intensity,
        eligible: s.inComparison,
        metric: "lowest_through_4h_minus_start_mmol_l",
        drop: s.glucose.drop,
        n: s.previousIds.length,
        refs: s.previousIds.map(workoutRef),
        confidence: describeConfidence(s.previousIds.length),
        criteria:
          "Earlier comparable days, same sport, similar duration, intensity when known, starting glucose within 2 mmol/L.",
      })),
    ...intervals.map((i) => {
      // Named comparisons must retain opposite changes. Never identify an
      // activity from the glucose curve or expose labels without notes consent.
      const m = intervalMatch(q, i, i.editable.id, q.a);
      const c = m && "comparison" in m ? m.comparison : undefined;
      return {
        kind: "interval",
        at: iso(i.start),
        end: iso(i.end),
        label: i.label,
        ref: i.key,
        n: c?.count ?? 0,
        days: c?.days ?? 0,
        change: c?.change ?? null,
        medianChange: c && c.days >= 2 ? c.delta : null,
        excluded: c?.excluded ?? null,
        confidence: describeConfidence(c?.days ?? 0),
        refs: c?.examples.map((r) => "journal:" + r.id) ?? [],
        criteria:
          "Earlier named intervals within selection, including opposite changes. Up to 60 candidates in 90 days. Up to three reference examples.",
      };
    }),
  ].sort((a, b) => a.at!.localeCompare(b.at!) || a.ref.localeCompare(b.ref));
}
