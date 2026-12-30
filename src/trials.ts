import { randomInt } from "node:crypto";
import type { Db } from "./db.ts";
import type { Ctx } from "./analytics/dashboard.ts";
import { allRatings, mealGroups, tolerance, type MealGroup, type Rating } from "./meal-rating.ts";
import { RefDataError } from "./reference.ts";
import { cleanText } from "./journal.ts";
import { addDays, toLocal } from "./analytics/time.ts";
import { HOUR, median } from "./analytics/reactions.ts";
import { bootstrapDiff } from "./analytics/sport-glucose.ts";
import { localQuery } from "./analytics/health/athlete.ts";
import { mealReactions } from "./analytics/health/responses.ts";
import { moments } from "./analytics/health/records.ts";
import { occurrences } from "./analytics/health/context.ts";

/**
 * Personal experiments: the same meal in two ways, compared over four hours. Only food, eating order and
 * walking can be varied. Insulin and medication are never a variant; a run with rapid-acting insulin or
 * another circumstance that changes glucose by itself is left out with the reason shown.
 */
export const TRIAL_KINDS = ["food", "order", "walk"] as const;
type Variant = "a" | "b";
interface Trial {
  id: number; kind: (typeof TRIAL_KINDS)[number]; title: string; a: string; b: string; perVariant: number; sequence: string;
  start: string; createdAt: number; closedAt: number | null; decision: "a" | "b" | "none" | null; decisionNote: string | null;
  /** The outcome as it was when the trial was closed. */
  result: string | null;
}
interface Run { id: number; trialId: number; entryId: number; planned: Variant; variant: Variant; excluded: string | null }
const HISTORY_DAYS = 90, WINDOW = 4 * HOUR;
/** Smaller differences than this are within what a sensor and an ordinary day already vary. */
export const MIN_DIFFERENCE = 0.5;
export const MANUAL_REASONS = ["other_portion", "extra_food", "ill", "stress", "sensor", "other"] as const;

const fail = (message: string): never => { throw new RefDataError(message); };
const MEDICAL = /insulin|novorapid|fiasp|humalog|lispro|aspart|lantus|abasaglar|toujeo|tresiba|glargine|degludec|metformin|ozempic|semaglutide|medicatie|medicijn|medication|medicine|bolus|basaal|\bbasal\b|correctiedosis|\bdos(is|e|es|ering)\b/i;

const trials = (db: Db) =>
  db.prepare(`SELECT id,kind,title,a,b,per_variant perVariant,sequence,start,created_at createdAt,closed_at closedAt,decision,decision_note decisionNote,result_json result
                FROM trial ORDER BY closed_at IS NOT NULL,id DESC`).all() as unknown as Trial[];
const allRuns = (db: Db) =>
  db.prepare("SELECT id,trial_id trialId,log_entry_id entryId,planned,variant,excluded FROM trial_run ORDER BY id").all() as unknown as Run[];

/** Random order in blocks of two, so both variants stay spread over the weeks. */
export function drawSequence(perVariant: number, flip = () => randomInt(2) === 1): string {
  return Array.from({ length: perVariant }, () => (flip() ? "ba" : "ab")).join("");
}
/** First planned position that the counted runs have not filled. A run left out is therefore repeated. */
export function nextVariant(sequence: string, counted: Record<Variant, number>): Variant | null {
  const left = { ...counted };
  for (const v of sequence as unknown as Iterable<Variant>) if (left[v] > 0) left[v]--; else return v;
  return null;
}

/** Four-hour response of every logged meal in the past 90 days, with the reasons it cannot be compared. */
function responses(ctx: Ctx, now: number) {
  const today = toLocal(now, ctx.tz).date;
  const q = { ...localQuery(ctx, addDays(today, -HISTORY_DAYS), addDays(today, 1), now), hours: 4 };
  const around = { ...q, a: q.a - 36 * HOUR };
  const events = moments(around).sort((x, y) => x.t - y.t);
  const byKey = new Map(events.map((e) => [e.key, e]));
  const illness = occurrences(q).filter((f) => f.code === "illness");
  const rapid = events.filter((e) => e.bolus != null || e.otherInsulin != null);
  const basal = events.filter((e) => e.basal != null && !e.basalPending);
  const meals = events.filter((e) => e.kind === "meal");
  return mealReactions(q).map((r) => {
    const e = byKey.get(r.ref)!, end = e.t + WINDOW, reasons: string[] = [];
    if (end > now) reasons.push("pending");
    else if (r.laterFood) reasons.push("later_food");
    else if (!r.fourHourComplete || !r.baseline || r.rise == null) reasons.push("missing_glucose");
    if (meals.some((m) => m.key !== e.key && m.t <= e.t && e.t - m.t <= ctx.settings.overlapHours * HOUR)) reasons.push("prior_meal");
    if (rapid.some((x) => x.t >= e.t - 3 * HOUR && x.t < end)) reasons.push("rapid_insulin");
    if (illness.some((f) => f.start < end && (f.end ?? f.start + 1) > e.t - 12 * HOUR)) reasons.push("illness");
    const dose = basal.findLast((x) => x.t <= e.t && x.t > e.t - 36 * HOUR);
    return {
      ref: r.ref, entryId: e.logEntryId, t: e.t, date: e.localDate, name: r.name ?? e.description, recipe: r.recipe, part: e.dayPart, carbs: r.carbs,
      start: r.baseline?.mmolL ?? null, rise: r.rise, peakMin: r.peakMin, aboveMin: r.aboveMin, active: r.activity4h, basal: dose?.basal ?? null,
      low: !!r.lowEpisodes, reasons,
    };
  });
}
type Response = ReturnType<typeof responses>[number];

const mid = (rows: (number | null)[]) => median(rows.filter((x): x is number => x != null));
const sideOf = (rows: Response[]) => ({
  n: rows.length, rise: mid(rows.map((r) => r.rise)), min: rows.length ? Math.min(...rows.map((r) => r.rise!)) : null,
  max: rows.length ? Math.max(...rows.map((r) => r.rise!)) : null, start: mid(rows.map((r) => r.start)),
  aboveMin: mid(rows.map((r) => r.aboveMin)), peakMin: mid(rows.map((r) => r.peakMin)),
});

interface Outcome {
  sides: Record<Variant, ReturnType<typeof sideOf>>;
  ready: boolean;
  difference: ReturnType<typeof bootstrapDiff> | null;
  verdict: "collecting" | "unclear" | "a_lower" | "b_lower";
}

export function trialOverview(ctx: Ctx, now = Date.now()) {
  const found = responses(ctx, now), byEntry = new Map(found.filter((r) => r.entryId != null).map((r) => [r.entryId!, r]));
  const runs = allRuns(ctx.db), linked = new Set(runs.map((r) => r.entryId));
  const list = trials(ctx.db).map((t) => {
    const rows = runs.filter((r) => r.trialId === t.id).map((run) => ({ run, r: byEntry.get(run.entryId) ?? null }));
    // Runs on another long-acting dose than most of the trial are not comparable with the rest.
    const doses = new Map<number, number>();
    for (const { r } of rows) if (r?.basal != null) doses.set(r.basal, (doses.get(r.basal) ?? 0) + 1);
    const usual = [...doses].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null;
    const judged = rows.map(({ run, r }) => {
      const reasons = r ? [...r.reasons] : ["unavailable"];
      if (run.excluded) reasons.unshift("manual:" + run.excluded);
      if (r?.basal != null && usual != null && r.basal !== usual) reasons.push("basal_change");
      if (r?.active && !(t.kind === "walk" && run.variant === "b")) reasons.push("activity");
      return { ...run, response: r, reasons, counted: !reasons.length, pending: reasons.length === 1 && reasons[0] === "pending",
        noWalk: t.kind === "walk" && run.variant === "b" && !!r && !r.active };
    });
    const counted = (v: Variant) => judged.filter((j) => j.counted && j.variant === v).map((j) => j.response!);
    const a = counted("a"), b = counted("b");
    const waiting = (v: Variant) => judged.filter((j) => j.pending && j.variant === v).length;
    const ready = a.length >= t.perVariant && b.length >= t.perVariant;
    // No verdict before the agreed number of runs: looking early makes chance look like an effect.
    const difference = ready ? bootstrapDiff(a.map((r) => r.rise!), b.map((r) => r.rise!)) : null;
    const clear = !!difference && (difference.low > 0 || difference.high < 0) && Math.abs(difference.value) >= MIN_DIFFERENCE;
    const outcome: Outcome = {
      sides: { a: sideOf(a), b: sideOf(b) }, ready, difference,
      verdict: !ready ? "collecting" : !clear ? "unclear" : difference!.value < 0 ? "b_lower" : "a_lower",
    };
    const { sequence: _hidden, result, ...rest } = t;
    return {
      ...rest, runs: judged.reverse(), ...(result ? (JSON.parse(result) as Outcome) : outcome),
      next: t.closedAt ? null : nextVariant(t.sequence, { a: a.length + waiting("a"), b: b.length + waiting("b") }),
      lows: judged.filter((j) => j.response?.low).length,
    };
  });
  return {
    trials: list, minDifference: MIN_DIFFERENCE,
    meals: found.filter((r) => r.entryId != null && !linked.has(r.entryId) && r.t >= now - 21 * 24 * HOUR).reverse().slice(0, 40)
      .map(({ entryId, t, name, date }) => ({ entryId, t, name, date })),
    cards: mealCards(found, mealGroups(ctx.db), allRatings(ctx.db)),
  };
}

/**
 * Own meals by median rise over four hours, with how they went down. Recipes the owner counts as one meal share a card.
 * Fewer than three comparable times gives no position; ratings count for every logged time, also one without usable glucose.
 */
export function mealCards(found: Response[], mealGroups: MealGroup[] = [], ratings = new Map<number, Rating>()) {
  const groupOf = new Map(mealGroups.flatMap((g) => g.members.map((m) => [m.id, g] as const)));
  const groups = new Map<string, Response[]>();
  for (const r of found) if (r.recipe != null) {
    const g = groupOf.get(r.recipe), key = g ? "g" + g.id : "m" + r.recipe;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].map((rows) => {
    const usable = rows.filter((r) => !r.reasons.length && !r.active), last = rows.at(-1)!, group = groupOf.get(last.recipe!);
    const carbs = rows.flatMap((r) => (r.carbs == null ? [] : [r.carbs]));
    return {
      recipe: last.recipe!, name: group?.name ?? last.name, members: group?.members ?? [], times: rows.length, ...sideOf(usable), carbs: mid(usable.map((r) => r.carbs)),
      carbsMin: carbs.length ? Math.min(...carbs) : null, carbsMax: carbs.length ? Math.max(...carbs) : null,
      certainty: usable.length < 3 ? "few" : usable.length < 6 ? "limited" : "good",
      tolerance: tolerance(rows.flatMap((r) => ratings.get(r.entryId ?? -1) ?? [])),
    };
  }).sort((x, y) => Number(x.n < 3) - Number(y.n < 3) || (x.n < 3 ? y.times - x.times : x.rise! - y.rise!));
}

export function changeTrial(ctx: Ctx, b: Record<string, unknown>, now = Date.now()): { id: number } {
  const { db, tz } = ctx;
  const only = (...keys: string[]) => { if (Object.keys(b).some((k) => k !== "action" && !keys.includes(k))) fail("Onbekend veld"); };
  const text = (v: unknown, max: number) => {
    const s = cleanText(v);
    return !s || s.length > max ? fail(`Vul een tekst van maximaal ${max} tekens in`) : s;
  };
  const number = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : fail("Ongeldig nummer"));
  const variant = (v: unknown): Variant => (v === "a" || v === "b" ? v : fail("Kies A of B"));
  const open = (id: number) => trials(db).find((t) => t.id === id && !t.closedAt) ?? fail("Deze proef loopt niet meer");
  switch (b.action) {
    case "start": {
      only("kind", "title", "a", "b", "perVariant");
      if (!TRIAL_KINDS.includes(b.kind as Trial["kind"])) return fail("Kies een soort proef");
      const title = text(b.title, 80), a = text(b.a, 120), other = text(b.b, 120), per = number(b.perVariant);
      if (per < 5 || per > 10) return fail("Kies 5 tot 10 keer per variant");
      if ([title, a, other].some((s) => MEDICAL.test(s))) return fail("Een proef gaat over eten of wandelen. Bespreek insuline en medicatie met je zorgteam.");
      if (a.toLowerCase() === other.toLowerCase()) return fail("De twee varianten zijn gelijk");
      if (trials(db).some((t) => !t.closedAt)) return fail("Rond eerst je lopende proef af");
      return { id: Number(db.prepare("INSERT INTO trial(kind,title,a,b,per_variant,sequence,start,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(b.kind as string, title, a, other, per, drawSequence(per), toLocal(now, tz).date, now).lastInsertRowid) };
    }
    case "run": {
      only("id", "entryId", "variant");
      const trial = open(number(b.id)), entry = number(b.entryId), done = variant(b.variant);
      const view = trialOverview(ctx, now), meal = view.meals.find((m) => m.entryId === entry);
      if (!meal) return fail("Deze maaltijd is niet beschikbaar of al gekoppeld");
      if (meal.date < trial.start) return fail("Deze maaltijd was vóór de start van je proef");
      const planned = view.trials.find((t) => t.id === trial.id)!.next ?? done;
      return { id: Number(db.prepare("INSERT INTO trial_run(trial_id,log_entry_id,planned,variant,created_at) VALUES(?,?,?,?,?)")
        .run(trial.id, entry, planned, done, now).lastInsertRowid) };
    }
    case "exclude": {
      only("runId", "reason");
      if (b.reason !== null && !MANUAL_REASONS.includes(b.reason as (typeof MANUAL_REASONS)[number])) return fail("Kies een reden");
      const id = number(b.runId), run = allRuns(db).find((r) => r.id === id);
      if (!run) return fail("Niet gevonden");
      open(run.trialId);
      db.prepare("UPDATE trial_run SET excluded=? WHERE id=?").run(b.reason as string | null, id);
      return { id };
    }
    case "unlink": {
      only("runId");
      const id = number(b.runId), run = allRuns(db).find((r) => r.id === id);
      if (!run) return fail("Niet gevonden");
      open(run.trialId);
      db.prepare("DELETE FROM trial_run WHERE id=?").run(id);
      return { id };
    }
    case "close": {
      only("id", "decision", "note");
      const trial = open(number(b.id));
      if (!["a", "b", "none"].includes(b.decision as string)) return fail("Kies wat je gaat doen");
      const note = b.note ? text(b.note, 300) : null;
      const { sides, ready, difference, verdict } = trialOverview(ctx, now).trials.find((t) => t.id === trial.id)!;
      db.prepare("UPDATE trial SET closed_at=?,decision=?,decision_note=?,result_json=? WHERE id=?")
        .run(now, b.decision as string, note, JSON.stringify({ sides, ready, difference, verdict } satisfies Outcome), trial.id);
      return { id: trial.id };
    }
    default:
      return fail("Ongeldige keuze");
  }
}
