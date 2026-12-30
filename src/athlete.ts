import type { Db } from "./db.ts";
import { CoachingError, validDay, sharedWithChatGPT, clearChatCoaching } from "./coaching.ts";
import { toLocal, addDays } from "./analytics/time.ts";

// Chat coaching may submit plans and, with separate consent, profile edits.
// Keep the original workout and historical scores untouched.
const score = [1, 10, 1] as const,
  pain = [0, 10, 1] as const,
  minutes = [0, 1440, 1] as const,
  bpm = [20, 260, 1] as const;
const sport = ["running", "walking", "cycling", "mtb", "swimming", "strength", "crossfit", "other"] as const;
const intensity = ["easy", "moderate", "hard"] as const;
type Rule = "text" | "date" | "time" | readonly string[] | readonly [number, number, number];
export const forms = {
  readiness: {
    energy: score,
    rested: score,
    stress: score,
    motivation: score,
    availableMin: minutes,
    muscle: "text",
    musclePain: pain,
    joint: "text",
    jointPain: pain,
    symptoms: "text",
    dayType: ["rest", "training", "open"],
  },
  injury: {
    location: "text",
    pain,
    trigger: "text",
    restriction: "text",
    physio: "text",
    painFreeSince: "date",
    resolved: "date",
  },
  profile: {
    sports: "text",
    equipment: "text",
    availableDays: "text",
    limitations: "text",
    aerobicGoal: "text",
    muscleGoal: "text",
    recoveryGoal: "text",
    agreedGlucoseGoal: "text",
    otherGoal: "text",
    maxHr: bpm,
    thresholdHr: bpm,
    zone1: bpm,
    zone2: bpm,
    zone3: bpm,
    zone4: bpm,
    zone5: bpm,
  },
  plan: {
    time: "time",
    sport,
    intensity,
    minutes: [1, 1440, 1],
    goal: "text",
    proposal: "text",
    expectedReaction: "text",
    plannedFood: "text",
    study: ["yes", "no"],
    expectedDelta: [-30, 30, 0.1],
  },
  feedback: {
    status: ["done", "changed", "skipped", "independent"],
    reason: "text",
    classification: [...sport, "exclude"],
    snack: ["yes", "no"],
    rpe: score,
    location: "text",
    painDuring: pain,
    painAfter: pain,
    feeling: "text",
    reaction: ["as_expected", "lower", "higher", "unclear"],
    nextPain: pain,
    nextRecovery: score,
    afterthought: "text",
  },
  strength: { exercise: "text", muscle: "text", sets: [1, 100, 1], reps: [1, 1000, 1], kg: [0, 1500, 0.1], rpe: score },
  body: {
    weightKg: [1, 500, 0.1],
    waistCm: [10, 350, 0.1],
    fatPct: [0, 100, 0.1],
    muscleKg: [0, 300, 0.1],
    systolic: [20, 350, 1],
    diastolic: [10, 240, 1],
    hba1cMmolMol: [1, 300, 0.1],
    waterMl: [1, 25000, 1],
    origin: "text",
  },
} as const satisfies Record<string, Record<string, Rule>>;
export type Kind = keyof typeof forms;
type Value<T> = T extends readonly [number, number, number] ? number : T extends readonly string[] ? T[number] : string;
type Fields<K extends Kind> = { [P in keyof (typeof forms)[K]]?: Value<(typeof forms)[K][P]> };
export type Row<K extends Kind = Kind> = {
  id: number;
  kind: K;
  date: string;
  activityId: number | null;
  planId: number | null;
  values: Fields<K>;
  revision: number;
};

// One vote per durable planning question. A check-in, measurements, care
// goals and the presence/absence of a weekly plan never change this score.
const profileTopics = {
  sports: ["sports"],
  availableDays: ["availableDays"],
  equipment: ["equipment"],
  limitations: ["limitations"],
  focus: ["aerobicGoal", "muscleGoal", "recoveryGoal", "otherGoal"],
} as const satisfies Record<string, readonly (keyof Fields<"profile">)[]>;

export function profileProgress(profile?: Row<"profile">) {
  const topics = Object.entries(profileTopics).map(([key, fields]) => ({
    key,
    fields: [...fields],
    answered: fields.some((field) => !!profile?.values[field]?.trim()),
  }));
  const missing = topics.filter((t) => !t.answered).map((t) => t.key);
  const total = topics.length, completed = total - missing.length;
  return {
    profileDate: profile?.date ?? null,
    completed,
    total,
    percent: Math.round(100 * completed / total),
    topics,
    missing,
    next: missing[0] ?? null,
  };
}

const fail = (key = "invalid"): never => {
  throw new CoachingError(key);
};
export const sharedAthlete = (db: Db) =>
  sharedWithChatGPT(db) &&
  db.prepare("SELECT value_json FROM app_setting WHERE key='athlete_chatgpt'").get()?.value_json === "true";
export function shareAthlete(db: Db, on: boolean, now = Date.now()) {
  if (on && !sharedWithChatGPT(db)) return fail();
  if (!on) clearChatCoaching(db);
  db.prepare(
    "INSERT INTO app_setting(key,value_json,updated_at) VALUES('athlete_chatgpt',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at",
  ).run(JSON.stringify(on), now);
}
export function readRows<K extends Kind>(db: Db, kind: K, from = "1900-01-01", to = "2200-01-01") {
  const rows = db
    .prepare(
      "SELECT id,kind,date,activity_id activityId,plan_id planId,updated_at revision,data_json payload FROM coach_record WHERE kind=? AND date>=? AND date<? ORDER BY date,id",
    )
    .all(kind, from, to) as (Omit<Row<K>, "values"> & { payload: string })[];
  return rows.map(({payload,...r}):Row<K>=>{
    const values=JSON.parse(payload);
    // The internal meal reference belongs to the nutrition projection only.
    if(kind==="feedback") delete values._snackRef;
    return {...r,values};
  });
}
export function athleteChange(
  db: Db,
  tz: string,
  b: Record<string, unknown>,
  now = Date.now(),
  mode: "save" | "validate" = "save",
  snackLink?: string | null,
) {
  if (mode === "validate" && b.action !== "record") return fail();
  if (b.action === "shareAthlete") {
    if (typeof b.enabled !== "boolean") return fail();
    shareAthlete(db, b.enabled, now);
    return { enabled: sharedAthlete(db) };
  }
  const idOf = (v: unknown) =>
    v == null ? null : typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : fail();
  const id = idOf(b.id),
    old = id ? db.prepare("SELECT kind,updated_at FROM coach_record WHERE id=?").get(id) : null;
  if (id && (!old || old.updated_at !== b.revision)) return fail("changed");
  if (b.action === "removeRecord" && id) {
    db.prepare("DELETE FROM coach_record WHERE id=?").run(id);
    return { removed: true };
  }
  if (
    b.action !== "record" ||
    typeof b.kind !== "string" ||
    !Object.hasOwn(forms, b.kind) ||
    (old && old.kind !== b.kind) ||
    !b.values ||
    typeof b.values !== "object" ||
    Array.isArray(b.values)
  )
    return fail();
  const kind = b.kind as Kind,
    date = validDay(b.date),
    today = toLocal(now, tz).date;
  if (date > today && kind !== "plan") return fail("date");
  const fields: Record<string, Rule> = forms[kind],
    data: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(b.values)) {
    if (!Object.hasOwn(fields, key)) return fail();
    if (value == null || value === "") continue;
    const rule = fields[key]!;
    if (typeof rule === "string") {
      if (typeof value !== "string" || value.length > 300 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
        return fail();
      if (rule === "date" && (validDay(value) < date || value > today)) return fail("date");
      if (rule === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return fail();
      if (value.trim()) data[key] = value.trim();
    } else if (typeof rule[0] === "number") {
      const [min, max, step] = rule as readonly number[];
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < min! ||
        value > max! ||
        Math.abs(value / step! - Math.round(value / step!)) > 0.00001
      )
        return fail();
      data[key] = value;
    } else if (typeof value === "string" && (rule as readonly string[]).includes(value)) data[key] = value;
    else return fail();
  }
  if (!Object.keys(data).length) return fail("empty");
  if (kind === "plan" && data.study === "yes" && !data.time) return fail("date");
  const required: Partial<Record<Kind, string[]>> = {
    plan: ["sport", "minutes"],
    injury: ["location"],
    strength: ["exercise", "muscle", "sets", "reps", "kg"],
  };
  if (required[kind]?.some((k) => data[k] == null)) return fail("empty");
  const activityId = idOf(b.activityId),
    planId = idOf(b.planId);
  if (activityId) {
    if (!["strength", "feedback"].includes(kind)) return fail();
    const start = db.prepare("SELECT start_utc FROM activity WHERE id=?").get(activityId)?.start_utc;
    if (typeof start !== "number" || toLocal(start, tz).date !== date) return fail("date");
  }
  if (
    planId &&
    (kind !== "feedback" || !db.prepare("SELECT 1 FROM coach_record WHERE id=? AND kind='plan'").get(planId))
  )
    return fail();
  if (kind === "feedback") {
    if (data.snack==="yes" && activityId) {
      const link = snackLink!==undefined ? snackLink : id ?
        db.prepare("SELECT json_extract(data_json,'$._snackRef') ref FROM coach_record WHERE id=? AND activity_id=?").get(id,activityId)?.ref : null;
      if(typeof link==="string") data._snackRef=link;
    }
    if (data.status === "skipped" ? !planId || activityId : !activityId) return fail("plan");
    if (planId && (!data.status || data.status === "independent")) return fail("plan");
    if (!planId && (data.status === "done" || data.status === "changed")) return fail("plan");
    if ((data.nextRecovery != null || data.nextPain != null) && addDays(date, 1) > today) return fail("date");
  }
  if ((data.musclePain && !data.muscle) || (data.jointPain && !data.joint)) return fail();
  if (
    kind === "body" &&
    ((data.systolic == null) !== (data.diastolic == null) ||
      Number(data.systolic) <= Number(data.diastolic) ||
      Object.keys(data).every((k) => k === "origin"))
  )
    return fail();
  if (kind === "profile") {
    const zones = [1, 2, 3, 4, 5].map((i) => data["zone" + i]);
    if (
      zones.some(Boolean) &&
      zones.some((v, i) => !v || (i > 0 && Number(v) <= Number(zones[i - 1])) || Number(v) > Number(data.maxHr))
    )
      return fail();
  }
  if (mode === "validate") return { valid: true };
  const args = [kind, date, activityId, planId, JSON.stringify(data), Math.max(now, Number(old?.updated_at ?? 0) + 1)];
  try {
    if (id) {
      // Retracting the opt-in erases its frozen trial. An edit cannot relabel a prediction.
      if (kind === "plan" && data.study !== "yes")
        db.prepare("UPDATE coach_record SET trial_json=NULL WHERE id=?").run(id);
      db.prepare(
        "UPDATE coach_record SET kind=?,date=?,activity_id=?,plan_id=?,data_json=?,updated_at=? WHERE id=?",
      ).run(...args, id);
      return { id };
    }
    return {
      id: Number(
        db
          .prepare("INSERT INTO coach_record(kind,date,activity_id,plan_id,data_json,updated_at) VALUES(?,?,?,?,?,?)")
          .run(...args).lastInsertRowid,
      ),
    };
  } catch (e) {
    if (e instanceof Error && e.message.includes("UNIQUE")) return fail("changed");
    throw e;
  }
}
