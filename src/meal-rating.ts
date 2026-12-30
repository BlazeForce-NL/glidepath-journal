import type { Db } from "./db.ts";
import { listMeals, RefDataError, type Meal } from "./reference.ts";

/**
 * How a meal went down according to the owner, and which recipes count as the same meal in the ranking
 * (docs/food-mcp.md). A rating belongs to one logged meal. Recipes are only grouped by the owner: similarity
 * is a suggestion, because a wrong group would mix up glucose responses without anyone noticing.
 */

export const SCORES = ["good", "ok", "bad"] as const;
export type Score = (typeof SCORES)[number];
export const COMPLAINTS = ["full", "bloated", "heartburn", "nausea", "cramps", "diarrhea", "tired", "hungry"] as const;
export type Complaint = (typeof COMPLAINTS)[number];
export interface Rating { score: Score; complaints: Complaint[] }

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** The question comes when a meal has had time to settle, and not about yesterday's lunch. */
const ASK_AFTER = 1.5 * HOUR, ASK_UNTIL = 16 * HOUR;

export function parseRating(score: unknown, complaints: unknown = []): Rating {
  const s = SCORES.find((x) => x === score);
  if (!s) throw new RefDataError(`score must be one of ${SCORES.join(", ")}`);
  if (!Array.isArray(complaints) || complaints.some((c) => !COMPLAINTS.includes(c))) throw new RefDataError(`complaints must come from ${COMPLAINTS.join(", ")}`);
  return { score: s, complaints: COMPLAINTS.filter((c) => complaints.includes(c)) };
}

export function getRating(db: Db, entryId: number): Rating | null {
  const r = db.prepare("SELECT score, complaints_json AS c FROM meal_rating WHERE log_entry_id = ?").get(entryId) as { score: Score; c: string } | undefined;
  return r ? { score: r.score, complaints: JSON.parse(r.c) as Complaint[] } : null;
}

/** Stores or replaces the rating of a logged meal; null takes it back. */
export function setRating(db: Db, entryId: number, rating: Rating | null, now = Date.now()): void {
  if (!db.prepare("SELECT 1 FROM log_entry WHERE id = ? AND meal_name IS NOT NULL").get(entryId)) throw new RefDataError("meal not found", 404);
  if (!rating) { db.prepare("DELETE FROM meal_rating WHERE log_entry_id = ?").run(entryId); return; }
  db.prepare(`INSERT INTO meal_rating (log_entry_id, score, complaints_json, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(log_entry_id) DO UPDATE SET score = excluded.score, complaints_json = excluded.complaints_json, updated_at = excluded.updated_at`)
    .run(entryId, rating.score, JSON.stringify(rating.complaints), now);
}

/** Body of POST /api/v1/meal-ratings: { entryId, score, complaints } or { entryId, score: null }. */
export function changeRating(db: Db, b: Record<string, unknown>, now = Date.now()) {
  if (Object.keys(b).some((k) => !["entryId", "score", "complaints"].includes(k))) throw new RefDataError("unknown field");
  const entryId = positive(b.entryId);
  setRating(db, entryId, b.score === null ? null : parseRating(b.score, b.complaints), now);
  return { rating: getRating(db, entryId) };
}

/** The last meal, when it has had time to settle and has no rating yet. Only ever one question, and never about food for a low or during sport. */
export function ratingPrompt(db: Db, now = Date.now()) {
  const last = db.prepare(`SELECT l.id AS entryId, l.occurred_utc AS t, l.meal_name AS name, r.score FROM log_entry l LEFT JOIN meal_rating r ON r.log_entry_id = l.id
    WHERE l.meal_name IS NOT NULL AND l.occurred_utc BETWEEN ? AND ? AND l.sport_phase IS NOT 'during'
      AND COALESCE(l.nutrition_purpose, 'regular') NOT IN ('correction', 'prevention') ORDER BY l.occurred_utc DESC, l.id DESC LIMIT 1`)
    .get(now - ASK_UNTIL, now - ASK_AFTER) as { entryId: number; t: number; name: string; score: Score | null } | undefined;
  return last && !last.score ? { entryId: last.entryId, t: last.t, name: last.name } : null;
}

export interface Tolerance { rated: number; good: number; ok: number; bad: number; complaints: { key: Complaint; count: number }[]; score: number | null }

/** Counts of the ratings of these meals. `score` runs from -1 to 1 and moves towards 0 with few ratings, so one good time does not come first. */
export function tolerance(ratings: Rating[]): Tolerance {
  const n = (s: Score) => ratings.filter((r) => r.score === s).length;
  const good = n("good"), ok = n("ok"), bad = n("bad"), rated = ratings.length;
  const complaints = COMPLAINTS.map((key) => ({ key, count: ratings.filter((r) => r.complaints.includes(key)).length })).filter((c) => c.count);
  return { rated, good, ok, bad, complaints: complaints.sort((a, b) => b.count - a.count), score: rated ? Math.round(((good - bad) / (rated + 2)) * 100) / 100 : null };
}

export function allRatings(db: Db): Map<number, Rating> {
  const rows = db.prepare("SELECT log_entry_id AS id, score, complaints_json AS c FROM meal_rating").all() as { id: number; score: Score; c: string }[];
  return new Map(rows.map((r) => [r.id, { score: r.score, complaints: JSON.parse(r.c) as Complaint[] }]));
}

// ---------- recipes that count as one meal ----------

export interface MealGroup { id: number; name: string; members: { id: number; name: string }[] }

/** Groups with at least two recipes that still exist. */
export function mealGroups(db: Db): MealGroup[] {
  const rows = db.prepare(`SELECT g.id, g.name, m.id AS mealId, m.name AS meal FROM meal_group g JOIN meal_group_member x ON x.group_id = g.id
    JOIN meal m ON m.id = x.meal_id ORDER BY g.id, m.name`).all() as { id: number; name: string; mealId: number; meal: string }[];
  const out = new Map<number, MealGroup>();
  for (const r of rows) {
    if (!out.has(r.id)) out.set(r.id, { id: r.id, name: r.name, members: [] });
    out.get(r.id)!.members.push({ id: r.mealId, name: r.meal });
  }
  return [...out.values()].filter((g) => g.members.length > 1);
}

/** Overlap of two recipes from 0 to 1, by the share each product has in the weight. */
export function overlap(a: Meal, b: Meal): number {
  const shares = (m: Meal) => {
    const total = m.items.reduce((s, i) => s + i.grams, 0), out = new Map<string, number>();
    for (const i of m.items) {
      const key = i.nevo ? `nevo:${i.nevo.food.code}` : i.ingredient.trim().toLowerCase();
      out.set(key, (out.get(key) ?? 0) + i.grams / total);
    }
    return out;
  };
  const x = shares(a), y = shares(b);
  return [...x].reduce((s, [k, v]) => s + Math.min(v, y.get(k) ?? 0), 0);
}
const closeCarbs = (a: number, b: number) => Math.abs(a - b) <= Math.max(8, 0.25 * Math.max(a, b));
const pair = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);

/** Recipes eaten in the past 90 days, their groups, and pairs that look alike and were not turned down before. */
export function groupOverview(db: Db, now = Date.now()) {
  const eaten = new Set((db.prepare("SELECT DISTINCT meal_id AS id FROM log_entry WHERE meal_id IS NOT NULL AND occurred_utc >= ?").all(now - 90 * DAY) as { id: number }[]).map((r) => r.id));
  const groups = mealGroups(db), groupOf = new Map(groups.flatMap((g) => g.members.map((m) => [m.id, g.id] as const)));
  const skipped = new Set((db.prepare("SELECT meal_a AS a, meal_b AS b FROM meal_group_skip").all() as { a: number; b: number }[]).map((r) => `${r.a}-${r.b}`));
  const meals = listMeals(db).filter((m) => eaten.has(m.id));
  const found = meals.flatMap((a, i) => meals.slice(i + 1).flatMap((b) => {
    const [x, y] = pair(a.id, b.id), same = groupOf.has(a.id) && groupOf.get(a.id) === groupOf.get(b.id);
    if (same || skipped.has(`${x}-${y}`) || a.unknownItems || b.unknownItems || !a.items.length || !b.items.length || !closeCarbs(a.carbs, b.carbs)) return [];
    const score = overlap(a, b);
    return score >= 0.6 ? [{ score, meals: [a, b].map(({ id, name, carbs }) => ({ id, name, carbs })) }] : [];
  }));
  return {
    groups, suggestions: found.sort((a, b) => b.score - a.score).slice(0, 3).map((s) => ({ meals: s.meals })),
    meals: meals.map(({ id, name, carbs, unknownItems }) => ({ id, name, carbs, complete: !unknownItems, groupId: groupOf.get(id) ?? null })),
  };
}

export function skipPair(db: Db, a: number, b: number): void {
  db.prepare("INSERT OR IGNORE INTO meal_group_skip (meal_a, meal_b) VALUES (?, ?)").run(...pair(a, b));
}

/** Counts these recipes as one meal, together with what they were already grouped with. Runs inside the caller's transaction. */
export function groupMeals(db: Db, ids: number[], name: string | null, now = Date.now()): number {
  const groups = mealGroups(db).filter((g) => g.members.some((m) => ids.includes(m.id)));
  const all = [...new Set([...ids, ...groups.flatMap((g) => g.members.map((m) => m.id))])];
  if (all.length < 2) throw new RefDataError("choose at least two meals");
  const names = all.map((id) => (db.prepare("SELECT name FROM meal WHERE id = ?").get(id) as { name: string } | undefined)?.name);
  if (names.some((x) => x === undefined)) throw new RefDataError("a meal no longer exists", 409);
  const label = name ?? groups[0]?.name ?? names[0]!;
  for (const id of all) db.prepare("DELETE FROM meal_group_member WHERE meal_id = ?").run(id);
  db.exec("DELETE FROM meal_group WHERE id NOT IN (SELECT group_id FROM meal_group_member)");
  const groupId = Number(db.prepare("INSERT INTO meal_group (name, created_at) VALUES (?, ?)").run(label, now).lastInsertRowid);
  for (const id of all) db.prepare("INSERT INTO meal_group_member (meal_id, group_id) VALUES (?, ?)").run(id, groupId);
  return groupId;
}

const positive = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) throw new RefDataError("invalid number");
  return v;
};

/** Body of POST /api/v1/meal-groups. Runs inside the caller's transaction. */
export function changeGroup(db: Db, b: Record<string, unknown>, now = Date.now()) {
  const only = (...keys: string[]) => { if (Object.keys(b).some((k) => k !== "action" && !keys.includes(k))) throw new RefDataError("unknown field"); };
  if (b.action === "leave") {
    only("mealId");
    const mealId = positive(b.mealId), group = mealGroups(db).find((g) => g.members.some((m) => m.id === mealId));
    if (!group) throw new RefDataError("not in a group", 409);
    const rest = group.members.filter((m) => m.id !== mealId);
    // Taken out on purpose, so it is not suggested again.
    for (const m of rest) skipPair(db, mealId, m.id);
    db.prepare("DELETE FROM meal_group_member WHERE meal_id = ?").run(mealId);
    if (rest.length < 2) db.prepare("DELETE FROM meal_group WHERE id = ?").run(group.id);
    return { ok: true };
  }
  only("mealIds", "name");
  const ids = Array.isArray(b.mealIds) ? [...new Set(b.mealIds.map(positive))] : [];
  if (ids.length < 2 || ids.length > 20) throw new RefDataError("choose 2 to 20 meals");
  if (b.action === "skip") {
    if (ids.length !== 2 || ids.some((id) => !db.prepare("SELECT 1 FROM meal WHERE id = ?").get(id))) throw new RefDataError("a meal no longer exists", 409);
    skipPair(db, ids[0]!, ids[1]!);
    return { ok: true };
  }
  if (b.action !== "group") throw new RefDataError("unknown action");
  const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 120) : null;
  return { id: groupMeals(db, ids, name, now) };
}
