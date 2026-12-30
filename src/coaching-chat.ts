import { isDeepStrictEqual } from "node:util";
import type { Db } from "./db.ts";
import { changeCoach, coachGoals, coachNotes, CoachingError, metrics, validDay } from "./coaching.ts";
import { athleteChange, forms, profileProgress, readRows } from "./athlete.ts";
import { profileReview, recordProfileReview, reviewVersion } from "./profile-review.ts";
import { addDays, toLocal } from "./analytics/time.ts";
import { localToUtc } from "./lib/time.ts";
import { sportLabel } from "./wellness.ts";

type Fields = Record<string, unknown>;
/** Coaches write about sport and lifestyle only; text about medicines or doses is refused. */
export const treatmentText =
  /\b(insulin\w*|bolus|basaal|dosering\w*|medicati\w*|metformine?|glucosegrens\w*|dose|dosage)\b|\d\s*(eh|iu|mg|mcg)\b/iu;
export class PlanError extends Error {}
function reject(message: string): never {
  throw new PlanError(message);
}
const text = (maxLength: number, description?: string) =>
  ({ type: "string", minLength: 1, maxLength, ...(description ? { description } : {}) }) as const;
const options = <T extends readonly string[]>(choices: T, description?: string) => ({
  ...text(36, description),
  enum: choices,
});
const date = { ...text(10, "Local YYYY-MM-DD"), format: "date" };
const heartRate = (description: string) => ({
  type: "integer", minimum: forms.profile.maxHr[0], maximum: forms.profile.maxHr[1], description,
} as const);
const zone = (n: number) => heartRate("Zone " + n + " lower bound in bpm. Set all five ascending bounds together when new.");
// Explicit allowlist. Adding an app field must not implicitly grant a new write.
export const profileFields = {
  sports: text(300, "Preferred sports"),
  equipment: text(300, "Available equipment"),
  availableDays: text(300, "Available days and time"),
  limitations: text(300, "User-reported constraints"),
  aerobicGoal: text(300, "Aerobic fitness goal"),
  muscleGoal: text(300, "Strength or muscle goal"),
  recoveryGoal: text(300, "Recovery goal"),
  agreedGlucoseGoal: text(300, "User-reported note already agreed with the care team. Never propose a target. Does not change settings."),
  otherGoal: text(300, "Other personal goal"),
  maxHr: heartRate("Reported maximum heart rate in bpm"),
  thresholdHr: heartRate("Reported threshold heart rate in bpm"),
  zone1: zone(1), zone2: zone(2), zone3: zone(3), zone4: zone(4), zone5: zone(5),
} as const satisfies Record<keyof typeof forms.profile, object>;
const profileLabels: Record<keyof typeof profileFields, string> = {
  sports: "Sporten", equipment: "Apparatuur", availableDays: "Beschikbare tijd", limitations: "Randvoorwaarden",
  aerobicGoal: "Conditie", muscleGoal: "Spierkracht", recoveryGoal: "Herstel", otherGoal: "Overig doel",
  agreedGlucoseGoal: "Afspraak met behandelteam (alleen tekst)", maxHr: "Maximale hartslag", thresholdHr: "Lactaatdrempel",
  zone1: "Ondergrens zone 1", zone2: "Ondergrens zone 2", zone3: "Ondergrens zone 3",
  zone4: "Ondergrens zone 4", zone5: "Ondergrens zone 5",
};
const goalFields = {
  goalRef: text(24, "Use goal:N to update only the fields supplied. Never guess a reference."),
  title: text(90),
  agreement: text(360, "What the user agreed to do and when. For a stand-alone habit use metric habit."),
  metric: options(
    metrics,
    "Weekly habit days, sessions, minutes, km, average steps per tracked day or hours per night.",
  ),
  target: { type: "number", exclusiveMinimum: 0 },
  sport: text(60, "Use the exact activity label from the intake for sport-specific goals."),
  start: date,
  until: date,
  review: date,
  priority: { type: "integer", minimum: 1, maximum: 3 },
  why: text(360),
  constraints: text(360),
  fallback: text(360),
} as const;
const planFields = {
  planRef: text(24, "Use plan:N to change a future plan."),
  date,
  time: { ...text(5), pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
  sport: options(forms.plan.sport),
  minutes: { type: "integer", minimum: 1, maximum: 1440 },
  intensity: options(forms.plan.intensity),
  goal: text(300, "Purpose of this session."),
  repeatWeeks: {
    type: "integer",
    minimum: 1,
    maximum: 8,
    description: "New sessions only. Number of weekly occurrences including the first.",
  },
} as const;
const agreementFields = {
  goalRef: goalFields.goalRef,
  date,
  status: options(["done", "partial", "skipped"] as const, "Only explicitly reported results."),
  reflection: text(360),
} as const;
const group = (properties: Fields, maxItems: number, description: string) => ({
  type: "array",
  maxItems,
  description,
  items: { type: "object", properties, additionalProperties: false, minProperties: 1 },
});
export const intakeSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    goals: group(
      goalFields,
      5,
      "Create or adjust goals and their agreements. Inclusive end. Defaults to today, four weeks, first review after seven days.",
    ),
    plans: group(planFields, 8, "One-off or weekly training plans, up to 24 sessions in total. No completed workouts."),
    agreements: group(
      agreementFields,
      7,
      "Log the outcome of an existing agreement by goalRef. Defaults to today. Never infer adherence.",
    ),
  },
};

export const profileIntakeSchema = {
  ...intakeSchema,
  properties: {
    ...intakeSchema.properties,
    profile: {
      type: "object", properties: profileFields, minProperties: 1, additionalProperties: false,
      description: "Only the fields the user wants changed in their current sports profile. No deletion. Leave everything else out.",
    },
    profileReview: options(["confirm", "later"] as const,
      "Explicit monthly review decision only. Confirm after reviewing goals, availability and constraints, or defer a due check for 7 days. Omit for ordinary edits."),
  },
};

type Spec = Record<
  string,
  { type: string; maxLength?: number; enum?: readonly string[]; minimum?: number; maximum?: number; pattern?: string }
>;
type Input<S extends Spec> = {
  [K in keyof S]?: S[K] extends { enum: readonly (infer E)[] } ? E : S[K]["type"] extends "string" ? string : number;
};
const normal = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
function parse<S extends Spec>(value: unknown, spec: S, limit: number): Input<S>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) reject("Ongeldige lijst of te veel wijzigingen.");
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) || !Object.keys(item).length)
      reject("Een wijziging mist gegevens.");
    const clean: Fields = {};
    for (const [key, x] of Object.entries(item)) {
      if (!Object.hasOwn(spec, key)) reject("Dit veld hoort niet bij deze wijziging.");
      const rule = spec[key]!;
      if (rule.type === "string") {
        if (
          typeof x !== "string" ||
          !x.trim() ||
          x.length > rule.maxLength! ||
          /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(x) ||
          (rule.enum && !rule.enum.includes(x)) ||
          (rule.pattern && !new RegExp(rule.pattern).test(x))
        )
          reject("Controleer het veld " + key + ".");
        if (
          treatmentText.test(
            normal(x),
          )
        )
          reject("Gebruik de coach alleen voor sport en leefstijl. Behandeling en medicatie zijn uitgesloten.");
        clean[key] = x.trim();
      } else {
        if (
          typeof x !== "number" ||
          !Number.isFinite(x) ||
          x <= 0 ||
          x < (rule.minimum ?? 0) ||
          (rule.type === "integer" && !Number.isSafeInteger(x)) ||
          x > (rule.maximum ?? 200000)
        )
          reject("Controleer het getal voor " + key + ".");
        clean[key] = x;
      }
    }
    return clean as Input<S>;
  });
}
type Change = { kind: "goal" | "plan" | "agreement" | "profile" | "profileReview"; command: Fields; line: string };
const units = {
  habit: "dagen per week",
  sessions: "trainingen per week",
  minutes: "minuten per week",
  distance: "km per week",
  steps: "stappen per dag gemiddeld",
  sleep: "uur slaap per nacht gemiddeld",
};
const planNames = {
  running: "Hardlopen",
  walking: "Wandelen",
  cycling: "Fietsen",
  mtb: "Mountainbiken",
  swimming: "Zwemmen",
  strength: "Krachttraining",
  crossfit: "CrossFit",
  other: "Overig",
};
const intensities = { easy: "rustig", moderate: "gemiddeld", hard: "zwaar" };
const outcomes = { done: "gelukt", partial: "deels gelukt", skipped: "overgeslagen" };
function activeGoals(db: Db) {
  return coachGoals(db, "1900-01-01", "2200-01-01").filter((g) => !g.archived);
}
function availableSports(db: Db) {
  return (
    db
      .prepare(
        "SELECT DISTINCT sport FROM activity WHERE sport IS NOT NULL AND sport<>'' AND length(sport)<=60 ORDER BY sport LIMIT 100",
      )
      .all() as { sport: string }[]
  ).map(({ sport }) => ({ sport, label: sportLabel(sport) }));
}
export function coachIntake(db: Db, tz: string, now: number) {
  const today = toLocal(now, tz).date;
  const profile = readRows(db, "profile", undefined, addDays(today, 1)).at(-1);
  return {
    today,
    timeZone: tz,
    profileProgress: profileProgress(profile),
    profileReview: profileReview(db, profile, today, today),
    sports: availableSports(db),
    goals: activeGoals(db)
      .filter((g) => g.until >= today)
      .slice(0, 12)
      .map((g) => ({
        ref: "goal:" + g.id,
        title: g.title,
        metric: g.metric,
        target: g.target,
        agreement: g.agreement,
        sport: g.sport,
        start: g.start,
        until: g.until,
        review: g.review,
      })),
    plans: readRows(db, "plan", today, addDays(today, 28))
      .slice(0, 24)
      .map((p) => ({
        ref: "plan:" + p.id,
        date: p.date,
        time: p.values.time ?? null,
        sport: p.values.sport!,
        minutes: p.values.minutes!,
      })),
  };
}
function slot(date: string, time: string, tz: string) {
  const [year, month, day] = date.split("-").map(Number),
    [hour, minute] = time.split(":").map(Number);
  const v = localToUtc({ year: year!, month: month!, day: day!, hour: hour!, minute: minute! }, tz);
  if (v.resolution !== "exact") reject("Dit tijdstip valt op de klokwissel. Kies een ander tijdstip.");
  return v.utcMs;
}
function ensureAvailable(db: Db, id: number) {
  if (
    db
      .prepare("SELECT 1 FROM coach_record WHERE (id=? AND trial_json IS NOT NULL) OR (kind='feedback' AND plan_id=?)")
      .get(id, id)
  )
    reject("Deze training heeft al een evaluatie of een lopende proef.");
}

export function coachingPreview(db: Db, tz: string, now: number, input: Fields, profileWrite = false) {
  const schema = profileWrite ? profileIntakeSchema : intakeSchema;
  if (Object.keys(input).some((k) => !Object.hasOwn(schema.properties, k)))
    reject("Onbekend onderdeel van het coachplan.");
  const groups = intakeSchema.properties;
  const goals = parse(input.goals, goalFields, groups.goals.maxItems);
  const plans = parse(input.plans, planFields, groups.plans.maxItems);
  const reports = parse(input.agreements, agreementFields, groups.agreements.maxItems);
  const today = toLocal(now, tz).date;
  const existing = activeGoals(db),
    sports = availableSports(db);
  const changes: Change[] = [],
    questions: string[] = [];
  const edited = new Set<string>();
  const once = (key: string) => {
    if (edited.has(key)) reject("Voeg wijzigingen aan dezelfde afspraak of training samen.");
    edited.add(key);
  };
  const reserved: {
    title: string;
    agreement: string;
    start: string;
    until: string;
    metric: string;
    target: number;
    sport: string | null;
  }[] = [];
  const skipped: string[] = [];
  if (profileWrite && (input.profile !== undefined || input.profileReview !== undefined)) {
    const old = readRows(db, "profile", undefined, addDays(today, 1)).at(-1);
    // Validate the decision against the exact profile and goals reviewed. Apply
    // it first in the same transaction so the approved edits do not stale it.
    if (input.profileReview !== undefined) {
      const decision = input.profileReview;
      if (decision !== "confirm" && decision !== "later") reject("Kies bevestigen of zeven dagen uitstellen.");
      const review = profileReview(db, old, today, today);
      if (!old || !review.dueOn) reject("Vul eerst je sportprofiel in. Dan start de maandcheck vanzelf.");
      if (decision === "later" && !review.prompt) reject("Je hebt op dit moment geen openstaande maandcheck.");
      if (review.lastConfirmedOn === today) skipped.push("profileReview:" + today);
      else {
        const command = { action: "profileReview", decision, version: reviewVersion(db, old, today) };
        recordProfileReview(db, tz, command, now, "validate");
        changes.push({ kind: "profileReview", command, line: decision === "confirm"
          ? "Maandcheck sportprofiel bevestigen op " + today + " · doelen, beschikbare tijd en randvoorwaarden gecontroleerd"
          : "Maandcheck sportprofiel uitstellen tot " + addDays(today, 7) });
      }
    }
    if (input.profile !== undefined) {
      const patch = parse([input.profile], profileFields, 1)[0]!;
      const fields = (Object.keys(patch) as (keyof typeof profileFields)[]).filter((k) => patch[k] !== old?.values[k]);
      if (!fields.length && old) skipped.push("profile:" + old.id);
      else {
        const command = {
          action: "record", kind: "profile", date: old?.date ?? today, values: { ...old?.values, ...patch },
          ...(old ? { id: old.id, revision: old.revision } : {}),
        };
        athleteChange(db, tz, command, now, "validate");
        const lines = fields.map((k) => profileLabels[k] + " · " +
          (typeof patch[k] === "number" ? patch[k] + " bpm" : JSON.stringify(patch[k])));
        changes.push({ kind: "profile", command,
          line: [old ? "Sportprofiel wijzigen" : "Sportprofiel aanmaken", ...lines].join("\n") });
      }
    }
  }
  for (const [i, g] of goals.entries()) {
    const old = existing.find((r) => "goal:" + r.id === g.goalRef);
    if (g.goalRef && !old) reject("Dit doel is onbekend of gearchiveerd. Lees je doelen opnieuw.");
    if (old) once("goal:" + old.id);
    const agreement = g.agreement ?? old?.agreement,
      metric = g.metric ?? old?.metric,
      target = g.target ?? old?.target;
    const title = g.title ?? old?.title ?? agreement?.slice(0, 90);
    const prefix = "Doel " + (i + 1) + " · ";
    if (!agreement) questions.push(prefix + "Wat wil je precies doen en wanneer?");
    if (!metric) questions.push(prefix + "Hoe wil je de voortgang bijhouden?");
    if (target == null) questions.push(prefix + "Welk aantal wil je halen?");
    if (!title || !agreement || !metric || target == null) continue;
    const start = validDay(g.start ?? old?.start ?? today);
    const until = validDay(g.until ?? old?.until ?? addDays(start, 27));
    const review = validDay(g.review ?? old?.review ?? (addDays(start, 6) < until ? addDays(start, 6) : until));
    const requested = g.sport;
    const sport = requested
      ? (
          sports.find((s) => s.sport === requested) ??
          sports.find((s) => normal(s.label) === normal(requested) || normal(s.sport) === normal(requested))
        )?.sport
      : (old?.sport ?? null);
    if (sport === undefined) {
      questions.push(
        prefix + "Welke sport uit je eigen activiteiten bedoel je? Kies anders een handmatig bijgehouden gewoonte.",
      );
      continue;
    }
    const data = {
      title,
      agreement,
      metric,
      target,
      sport,
      start,
      until,
      review,
      priority: g.priority ?? old?.priority ?? 2,
      why: g.why ?? old?.why ?? null,
      fallback: g.fallback ?? old?.fallback ?? null,
      constraints: g.constraints ?? old?.constraints ?? null,
    };
    const command = { action: "goal", ...data, ...(old ? { id: old.id, revision: old.revision } : {}) };
    changeCoach(db, tz, command, now, "validate");
    const same = (o: (typeof existing)[number]) =>
      Object.keys(data).every((k) => data[k as keyof typeof data] === o[k as keyof typeof data]);
    const match = existing.find(same);
    if (match && (!old || match.id === old.id)) {
      skipped.push("goal:" + match.id);
      continue;
    }
    const clash = (o: (typeof reserved)[number]) =>
      o.start <= until &&
      o.until >= start &&
      (normal(o.title) === normal(title) ||
        (metric === "habit" && o.metric === metric && normal(o.agreement) === normal(agreement)) ||
        (metric !== "habit" && o.metric === metric && sport === o.sport));
    const conflict = existing.find((o) => o.id !== old?.id && clash(o));
    if (conflict) reject("Er is al een vergelijkbaar doel. Vraag of je goal:" + conflict.id + " moet aanpassen.");
    if (reserved.some(clash)) reject("Twee doelen in het voorstel overlappen. Combineer ze eerst.");
    reserved.push(data);
    const more = [
      data.why && "Waarom · " + data.why,
      data.constraints && "Randvoorwaarden · " + data.constraints,
      data.fallback && "Alternatief · " + data.fallback,
    ].filter(Boolean);
    const line = [
      old ? "Doel wijzigen (" + old.title + ", " + old.target + " " + units[old.metric] + ")" : "Nieuw doel",
      title,
      target + " " + units[metric],
      sport && sportLabel(sport),
      start + " t/m " + until,
      "evaluatie " + review,
      "prioriteit " + data.priority,
      agreement,
      ...more,
    ]
      .filter(Boolean)
      .join(" · ");
    changes.push({ kind: "goal", command, line });
  }

  const scheduled = plans.length ? readRows(db, "plan", addDays(today, -1)) : [];
  const slots = scheduled.map((p) => ({
    date: p.date,
    time: p.values.time,
    sport: p.values.sport,
    minutes: p.values.minutes!,
    id: p.id,
  }));
  const pending = scheduled.filter((p) => p.date >= today);
  let total = 0;
  for (const [i, p] of plans.entries()) {
    const old = pending.find((r) => "plan:" + r.id === p.planRef);
    if (p.planRef && !old) reject("Kies een bestaande, nog geplande training.");
    if (old) {
      once("plan:" + old.id);
      if (p.repeatWeeks != null) reject("Wijzig één bestaande training per verwijzing.");
      if (old.values.study === "yes" || (old.values.time && slot(old.date, old.values.time, tz) <= now))
        reject("Deze training is al begonnen of onderdeel van een proef.");
      ensureAvailable(db, old.id);
    }
    const { date, planRef, repeatWeeks = 1, ...patch } = p;
    total += repeatWeeks;
    if (total > 24) reject("Plan maximaal 24 trainingen tegelijk.");
    const values = { ...old?.values, ...patch };
    const start = date ?? old?.date;
    const prefix = "Training " + (i + 1) + " · ";
    if (!start) questions.push(prefix + "Op welke dag wil je trainen?");
    if (!values.sport) questions.push(prefix + "Welke sport wil je doen?");
    if (!values.minutes) questions.push(prefix + "Hoeveel minuten heb je in gedachten?");
    if (!start || !values.sport || !values.minutes) continue;
    validDay(start);
    for (let week = 0; week < repeatWeeks; week++) {
      const day = validDay(addDays(start, 7 * week));
      const time = values.time;
      const at = time ? slot(day, time, tz) : null;
      if (day < today || (at != null && at <= now)) reject("Kies een nog geplande training.");
      const command = {
        action: "record",
        kind: "plan",
        date: day,
        values,
        ...(old ? { id: old.id, revision: old.revision } : {}),
      };
      athleteChange(db, tz, command, now, "validate");
      const match = pending.find((x) => x.date === day && isDeepStrictEqual(x.values, values));
      if (match && (!old || match.id === old.id)) {
        skipped.push("plan:" + match.id);
        continue;
      }
      const clash = slots.find((s) => {
        if (s.id === old?.id) return false;
        if (at == null || !s.time) return s.date === day && s.sport === values.sport;
        if (Math.abs(Date.parse(s.date) - Date.parse(day)) > 86400000) return false;
        const other = slot(s.date, s.time, tz);
        return other < at + values.minutes! * 60000 && at < other + s.minutes * 60000;
      });
      if (clash)
        reject(
          clash.id
            ? "Training overlapt met plan:" + clash.id + ". Vraag welke tijd of wijziging bedoeld is."
            : "De voorgestelde trainingen overlappen.",
        );
      slots.push({ date: day, time, minutes: values.minutes, sport: values.sport, id: 0 });
      const line = [
        old
          ? "Training wijzigen (" +
            old.date +
            " " +
            (old.values.time ?? "") +
            " " +
            planNames[old.values.sport!] +
            " " +
            old.values.minutes +
            " min)"
          : "Nieuwe training",
        day,
        time,
        planNames[values.sport],
        values.minutes + " min",
        values.intensity && intensities[values.intensity],
        values.goal,
      ]
        .filter(Boolean)
        .join(" · ");
      changes.push({ kind: "plan", command, line });
    }
  }
  for (const r of reports) {
    const date = validDay(r.date ?? today);
    const goal = existing.find((g) => "goal:" + g.id === r.goalRef);
    if (!goal) {
      questions.push("Over welke bestaande afspraak gaat het?");
      continue;
    }
    if (!r.status) {
      questions.push("Is de afspraak gelukt, deels gelukt of overgeslagen?");
      continue;
    }
    if (date > today || date < goal.start || date > goal.until)
      reject("De datum valt buiten de afspraak of ligt in de toekomst.");
    const change = changes.find((c) => c.kind === "goal" && c.command.id === goal.id);
    if (change && (date < String(change.command.start) || date > String(change.command.until)))
      reject("De terugblik valt buiten de gewijzigde afspraak.");
    once("agreement:" + goal.id + ":" + date);
    const old = coachNotes(db, date, addDays(date, 1)).find((n) => n.kind === "agreement" && n.goalId === goal.id);
    const reflection = r.reflection ?? old?.reflection ?? null;
    if (old && old.status === r.status && reflection === old.reflection) {
      skipped.push("coach:" + old.id);
      continue;
    }
    const command = {
      action: "note",
      kind: "agreement",
      date,
      goalId: goal.id,
      status: r.status,
      reflection,
      ...(old ? { id: old.id, revision: old.revision } : {}),
    };
    changeCoach(db, tz, command, now, "validate");
    changes.push({
      kind: "agreement",
      command,
      line: [old ? "Terugblik wijzigen" : "Afspraak", goal.title, date, outcomes[r.status], reflection]
        .filter(Boolean)
        .join(" · "),
    });
  }
  const summary = changes.map((c) => c.line).join("\n");
  if (summary.length > 3600) reject("Splits dit voorstel op in kleinere stappen.");
  return { changes, summary, questions, skipped };
}

export function storeCoachChanges(db: Db, tz: string, now: number, changes: Change[]) {
  return changes.map(({ kind, command }) => {
    if (kind === "profileReview") {
      const review = recordProfileReview(db, tz, command, now);
      return "profileReview:" + review.asOf;
    }
    const result = kind === "plan" || kind === "profile" ? athleteChange(db, tz, command, now) : changeCoach(db, tz, command, now);
    if (!("id" in result) || !result.id) throw new CoachingError("invalid");
    return (kind === "agreement" ? "coach" : kind) + ":" + result.id;
  });
}
