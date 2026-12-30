import { workoutEndSql } from "../wellness.ts";
import { getEntry, type LogEntry, type SportPhase } from "../logbook.ts";
import type { MealItemSnapshot } from "../reference.ts";
import { insulinUseLookup, type Ctx } from "./dashboard.ts";
import { loadEvents } from "./events.ts";
import { MIN, percentile } from "./compute.ts";
import type { SportWorkout } from "./sport.ts";
import { toLocal } from "./time.ts";
import { isWatch } from "../wearables/providers.ts";

const WINDOW = 120 * MIN;
const round = (n: number) => Math.round(n * 10) / 10;
type Interval = { id: number; startUtc: number; endUtc: number };
type Macro = "protein" | "kcal" | "fat" | "fibre";
type Known = Macro | "sugars" | "saturatedFat" | "salt";
type Value = { value: number | null; partial: boolean };
const unknown = (): Value => ({ value: null, partial: true });
const total = (values: Value[]): Value => {
  const known = values.flatMap((v) => v.value == null ? [] : [v.value]);
  return { value: known.length ? known.reduce((a, b) => a + b, 0) : null,
    partial: values.some((v) => v.partial || v.value == null) };
};
const display = (v: Value): Value => ({ ...v, value: v.value == null ? null : round(v.value) });

/** A single assignment, even across a midnight or a reporting boundary.
 * Manual phases narrow eligible windows. Otherwise prefer a session in progress,
 * then the nearest edge, breaking ties by start and id. */
export function matchIntake(workouts: Interval[], at: number, marked: SportPhase | null) {
  const hits: { w: Interval; phase: SportPhase; distance: number }[] = [];
  for (const w of workouts) {
    if (w.endUtc <= w.startUtc || at < w.startUtc - WINDOW || at >= w.endUtc + WINDOW) continue;
    const phase = at < w.startUtc ? "before" : at < w.endUtc ? "during" : "after";
    if (marked && phase !== marked) continue;
    const distance = phase === "during" ? -1 : Math.max(w.startUtc - at, at - w.endUtc);
    hits.push({ w, phase, distance });
  }
  hits.sort((a, b) => a.distance - b.distance || a.w.startUtc - b.w.startUtc || a.w.id - b.w.id);
  return hits[0];
}

/** Calculate from the frozen recipe only. Extra carbs give no known protein, fat, energy or fibre. */
export function nutrient(entry: LogEntry | null, key: Known): Value {
  if (!entry?.mealItems?.length) return unknown();
  return total([itemNutrient(entry.mealItems, key, entry.portion ?? 1), ...(entry.carbsExtra ? [unknown()] : [])]);
}

/** From the label or NEVO copy in the meal itself. A composition with products without these values gives a partial sum. */
export function itemNutrient(items: MealItemSnapshot[], key: Known, portion = 1): Value {
  return total(items.map((item) => {
    const own = item.label?.[key];
    if (own && item.unit === "g") return { value: own.value * item.amount * portion / 100, partial: false };
    const source = item.nevo;
    const amount = source?.food.per100[key];
    if (!source || source.carbsEdited || item.unit !== "g" || source.food.unit !== "g" || amount == null) return unknown();
    return { value: amount * item.amount * portion / 100, partial: false };
  }));
}

type Intake = {
  phase: SportPhase; marked: boolean; date: string; minute: number; name: string;
  carbs: Value; protein: Value; kcal: Value; fat: Value; fibre: Value;
};

function summarize(rows: Intake[]) {
  const sum = (key: Macro | "carbs") => display(total(rows.map((r) => r[key])));
  return {
    count: rows.length, carbs: sum("carbs"), protein: sum("protein"), fat: sum("fat"), fibre: sum("fibre"), kcal: sum("kcal"),
  };
}

export function sportNutrition(ctx: Ctx, workouts: SportWorkout[]) {
  const sessions = new Map<number, Intake[]>(workouts.map((w) => [w.id, []]));
  let conflicts = 0;
  let unverified = 0;
  if (workouts.length) {
    const from = Math.min(...workouts.map((w) => w.startUtc)) - WINDOW;
    const to = Math.max(...workouts.map((w) => w.endUtc)) + WINDOW;
    // Include neighbouring workouts outside the selected period for stable attribution.
    const all = ctx.db.prepare(`SELECT id, start_utc AS startUtc,
      ${workoutEndSql()} AS endUtc FROM activity
      WHERE start_utc < ? AND ${workoutEndSql()} > ?`)
      .all(to + WINDOW, from - WINDOW) as unknown as Interval[];
    // Reuse linked Libre/logbook deduplication and settings. Do not use dashboard meal suggestions.
    const events = loadEvents(ctx.db, ctx.tz, from, to, {
      includeLibre: ctx.settings.includeLibreCarbsInsulin, insulinUse: insulinUseLookup(ctx.db),
    });
    for (const event of events) {
      if (event.carbsQuality === "suggested" || isWatch(event.source)) continue;
      if (!ctx.settings.includeLibreCarbsInsulin && event.source === "libre" && event.carbs == null && !event.logEntryId) continue;
      // Skip unrelated events before reading the potentially large meal snapshot.
      if (!workouts.some((w) => event.t >= w.startUtc - WINDOW && event.t < w.endUtc + WINDOW)) continue;
      const entry = event.logEntryId == null ? null : getEntry(ctx.db, event.logEntryId, ctx.tz);
      if (event.carbs == null && !entry?.mealName && event.kind !== "meal") continue;
      const marked = entry?.sportPhase ?? null;
      const hit = matchIntake(all, event.t, marked);
      if (!hit) {
        if (marked && matchIntake(workouts, event.t, null)) conflicts++;
        continue;
      }
      const bucket = sessions.get(hit.w.id);
      if (!bucket) continue;
      if (event.unverified && entry?.carbsTotal == null) { unverified++; continue; }
      const local = toLocal(event.t, ctx.tz);
      const partial = event.carbs == null || event.carbsQuality === "estimated" || event.carbsQuality === "lower_bound" || (!!entry?.mealName && entry.carbsComplete !== true);
      // An entirely unknown recipe also has a numerical subtotal of zero.
      // Keep that distinct from an explicitly recorded zero-carb food.
      const missing = partial && entry?.carbsExtra == null && event.carbs === 0 &&
        !entry?.mealItems?.some((item) => item.carbs != null);
      bucket.push({
        phase: hit.phase, marked: !!marked, date: local.date, minute: local.minute,
        name: entry?.mealName && entry.mealItems?.some(i=>i.estimated) ?
          entry.mealName + (ctx.settings.language === "nl" ? " (schatting)" : " (estimate)") :
          entry?.mealName ?? (entry?.carbsExtra != null ? "Extra KH" : event.source === "journal" ? "Dagboek" : "Libre"),
        carbs: missing ? unknown() : { value: event.carbs, partial }, protein: nutrient(entry, "protein"), kcal: nutrient(entry, "kcal"),
        fat: nutrient(entry, "fat"), fibre: nutrient(entry, "fibre"),
      });
    }
  }
  const training = workouts.map((w) => {
    const rows = sessions.get(w.id)!;
    const phaseTotal = (phase: SportPhase) => summarize(rows.filter((r) => r.phase === phase));
    const during = phaseTotal("during");
    const duration = w.endUtc - w.startUtc;
    const rate = during.carbs;
    return {
      id: w.id, before: phaseTotal("before"), during, after: phaseTotal("after"), total: summarize(rows),
      carbsPerHour: !rate.partial && rate.value != null && duration > 0 ? round(rate.value * 60 * MIN / duration) : null,
      entries: rows.map(({ date, minute, name, marked, phase, carbs }) => ({ date, minute, name, marked, phase, carbs })),
    };
  });
  const grouped = new Map<string, number[]>();
  workouts.forEach((w, index) => {
    const indices = grouped.get(w.label) ?? [];
    indices.push(index);
    grouped.set(w.label, indices);
  });
  const bySport = [...grouped].map(([label, indices]) => {
    const rates = indices.flatMap((i) => training[i]!.carbsPerHour ?? []).sort((a, b) => a - b);
    const median = percentile(rates, 0.5);
    return { label, count: indices.length, logged: indices.filter((i) => training[i]!.total.count > 0).length,
      withRate: rates.length, medianRate: median == null ? null : round(median) };
  });
  return { windowMinutes: WINDOW / MIN, training, bySport, conflicts, unverified };
}
