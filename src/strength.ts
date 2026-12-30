import type { Db } from "./db.ts";
import type { Ctx } from "./analytics/dashboard.ts";
import type { Lang } from "./i18n.ts";
import type { Row } from "./athlete.ts";
import { readRows } from "./athlete.ts";
import { loadReadings } from "./analytics/events.ts";
import { addDays, daysBetween, localStartUtc, toLocal } from "./analytics/time.ts";
import { factorEvents } from "./factor-context.ts";
import { cleanText } from "./journal.ts";
import { RefDataError } from "./reference.ts";
import { getSettings } from "./settings.ts";
import { EQUIPMENT, EQUIPMENT_GROUPS, EXERCISES, HOME_BASE, LOADS, MUSCLE_NAMES, MUSCLES, SHORTS, TEMPLATES, word, type Day, type Exercise, type Item, type Load, type Muscle } from "./strength-catalogue.ts";
import { CHALLENGES, compare, game, MAX_GOAL, NO_CHOICES, weekOf, type ChallengeKey, type GameChoices } from "./strength-game.ts";
import { listWorkouts, workoutGlucose, type WorkoutRow } from "./wellness.ts";
import { workoutRef } from "./wearables/providers.ts";

/**
 * Strength training: library, programme, logging and the link with the Suunto workout (docs/strength.md).
 * A programme only changes when the owner changes it or accepts a proposal of the coach. The suggested weight
 * is a fixed rule on the owner's own sets, shown with its reason; it is never written into the programme.
 */
const MIN = 60_000, HOUR = 60 * MIN;
const LIMITS = { shorts: 12, days: 7, items: 16, sets: 200 };
/** After more than this many days without an exercise the suggestion starts this much lighter. */
const BREAKS = [[84, 0.3], [42, 0.2], [21, 0.1]] as const;
/** After illness the first session is lighter, for this long. */
const RECOVER_DAYS = 14;
/** Large movements, where light sets first make sense. */
const COMPOUND = new Set(["squat", "lunge", "hinge", "hip", "hpush", "vpush", "hpull", "vpull"]);

const fail = (message: string, status = 400): never => { throw new RefDataError(message, status); };
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function number(v: unknown, label: string, min: number, max: number, whole = true): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max || (whole && !Number.isInteger(v))) return fail(`${label} moet tussen ${min} en ${max} liggen`);
  return whole ? v : Math.round(v * 100) / 100;
}
const optional = (v: unknown, label: string, min: number, max: number, whole = true) => (v === null || v === undefined ? null : number(v, label, min, max, whole));
function text(v: unknown, label: string, max: number, required = false): string | null {
  const s = cleanText(v);
  if (v !== null && v !== undefined && typeof v !== "string") return fail(`${label} is ongeldig`);
  if (s.length > max) return fail(`${label} mag maximaal ${max} tekens bevatten`);
  return s || (required ? fail(`${label} ontbreekt`) : null);
}
function only(b: Record<string, unknown>, keys: string[]) {
  const extra = Object.keys(b).find((k) => !keys.includes(k));
  if (extra) fail(`Onbekend veld: ${extra.slice(0, 40)}`);
}

// ---------- library ----------

const off = (db: Db): Set<string> => {
  const row = db.prepare("SELECT value_json v FROM app_setting WHERE key='strength_unavailable'").get() as { v: string } | undefined;
  return new Set(row ? (JSON.parse(row.v) as string[]).filter((k) => Object.hasOwn(EQUIPMENT, k)) : []);
};

/** What is at home, as a list of what is there: most of a gym is not. */
const atHome = (db: Db): Set<string> => {
  const row = db.prepare("SELECT value_json v FROM app_setting WHERE key='strength_home'").get() as { v: string } | undefined;
  return new Set(row ? (JSON.parse(row.v) as string[]).filter((k) => Object.hasOwn(EQUIPMENT, k)) : HOME_BASE);
};
/** The equipment that is missing in the gym or at home. */
function missing(db: Db, place: Day["place"]): Set<string> {
  if (place !== "home") return off(db);
  const there = atHome(db);
  return new Set(Object.keys(EQUIPMENT).filter((k) => !there.has(k)));
}

export type Thumb = 1 | -1;
/** What the owner thought of a training: as a whole and per exercise. */
export interface Thumbs { all?: Thumb; by?: Record<string, Thumb> }
/** The latest thumb per exercise. */
function lastThumbs(db: Db): Map<string, Thumb> {
  const rows = db.prepare("SELECT thumbs_json v FROM strength_session WHERE thumbs_json<>'{}' ORDER BY start_utc,id").all() as { v: string }[];
  return new Map(rows.flatMap((r) => Object.entries((JSON.parse(r.v) as Thumbs).by ?? {})));
}

interface Own { name: string; muscle: Muscle; also: Muscle[]; needs: string[]; load: Load; step: number }
type Known = Exercise & { own: boolean; hidden: boolean; thumb: Thumb | null; note: string | null; video: string | null };

/** Every exercise, own ones included. A removed own exercise stays known, so old sessions keep their name. */
function library(db: Db): Map<string, Known> {
  const rows = db.prepare("SELECT key,custom_json custom,note,video,step FROM strength_exercise").all() as { key: string; custom: string | null; note: string | null; video: string | null; step: number | null }[];
  const extra = new Map(rows.map((r) => [r.key, r])), thumbs = lastThumbs(db);
  const out = new Map<string, Known>();
  for (const e of EXERCISES) out.set(e.key, { ...e, step: extra.get(e.key)?.step ?? e.step, own: false, hidden: false, thumb: thumbs.get(e.key) ?? null, note: extra.get(e.key)?.note ?? null, video: extra.get(e.key)?.video ?? null });
  for (const r of rows) {
    if (!r.custom) continue;
    const c = JSON.parse(r.custom) as Own & { removed?: boolean };
    out.set(r.key, { key: r.key, name: [c.name, c.name], muscle: c.muscle, also: c.also, needs: c.needs, load: c.load, step: c.step, pattern: "own", cues: { nl: [], en: [] }, own: true, hidden: !!c.removed, thumb: thumbs.get(r.key) ?? null, note: r.note, video: r.video });
  }
  return out;
}
const usable = (e: Known | Exercise, unavailable: Set<string>) => !("hidden" in e && e.hidden) && e.needs.every((k) => !unavailable.has(k));

/** Replacements on available equipment: same movement and muscle first, then the movement, then the muscle. The same kind of equipment goes first, an exercise with a thumb down last. */
function alternatives(e: Known, all: Map<string, Known>, unavailable: Set<string>): string[] {
  const rank = (x: Known) => (x.pattern === e.pattern && x.muscle === e.muscle && x.pattern !== "own" ? 0 : x.pattern === e.pattern && x.pattern !== "own" ? 1 : x.muscle === e.muscle ? 2 : 9);
  const group = (x: Known) => EQUIPMENT[x.needs[0] ?? ""]?.group, other = (x: Known) => (group(x) === group(e) ? 0 : 1);
  return [...all.values()].filter((x) => x.key !== e.key && usable(x, unavailable) && rank(x) < 9).sort((a, b) => Number(a.thumb === -1) - Number(b.thumb === -1) || rank(a) - rank(b) || other(a) - other(b)).slice(0, 6).map((x) => x.key);
}

function catalogue(db: Db, lang: Lang) {
  const all = library(db), unavailable = off(db), notHome = missing(db, "home");
  return [...all.values()].map((e) => ({
    key: e.key, name: word(e.name, lang), muscle: e.muscle, also: e.also, needs: e.needs, load: e.load, step: e.step, side: !!e.side, compound: COMPOUND.has(e.pattern), own: e.own, hidden: e.hidden, home: usable(e, notHome),
    cues: e.cues[lang], note: e.note, video: e.video, thumb: e.thumb, available: usable(e, unavailable), alternatives: alternatives(e, all, unavailable), homeAlternatives: alternatives(e, all, notHome),
  }));
}

// ---------- programme ----------

/** Validates training days. `strict` refuses exercises on equipment that is switched off (proposals of the coach). */
export function parseDays(db: Db, raw: unknown, strict = false): Day[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > LIMITS.days) return fail(`Een programma heeft 1 tot ${LIMITS.days} trainingen`);
  const all = library(db);
  return raw.map((d: unknown, i): Day => {
    if (!isObject(d)) return fail("Ongeldige training");
    only(d, ["name", "weekday", "place", "items"]);
    if (d.place != null && d.place !== "home" && d.place !== "gym") return fail("Kies sportschool of thuis");
    const place = d.place === "home" ? "home" : undefined, unavailable = missing(db, place);
    const name = text(d.name, `Naam van training ${i + 1}`, 60, true)!;
    if (!Array.isArray(d.items) || !d.items.length || d.items.length > LIMITS.items) return fail(`${name}: kies 1 tot ${LIMITS.items} oefeningen`);
    return {
      name, weekday: optional(d.weekday, "Weekdag", 1, 7), ...(place ? { place } : {}),
      items: d.items.map((x: unknown): Item => {
        if (!isObject(x)) return fail("Ongeldige oefening");
        only(x, ["exercise", "sets", "min", "max", "rest", "kg", "rir", "note"]);
        const e = all.get(String(x.exercise));
        if (!e) return fail(`Onbekende oefening: ${cleanText(x.exercise).slice(0, 60)}`);
        if (strict && !usable(e, unavailable)) {
          const swap = alternatives(e, all, unavailable);
          return fail(`${e.key} needs equipment that is not available ${place ? "at home" : "in the gym"} (${e.needs.filter((k) => unavailable.has(k)).join(", ") || "removed"}). Available alternatives: ${swap.join(", ") || "none"}`);
        }
        const label = word(e.name, "nl"), top = e.load === "time" ? 7200 : 100;
        const min = number(x.min, `${label}: minimum`, 1, top), max = number(x.max, `${label}: maximum`, 1, top);
        if (max < min) return fail(`${label}: het maximum ligt onder het minimum`);
        const kg = optional(x.kg, `${label}: gewicht`, 0, 600, false), rir = optional(x.rir, `${label}: herhalingen over`, 0, 5), note = text(x.note, `${label}: notitie`, 200);
        return { exercise: e.key, sets: number(x.sets, `${label}: sets`, 1, 12), min, max, rest: number(x.rest ?? 90, `${label}: rust`, 0, 900),
          ...(kg === null ? {} : { kg }), ...(rir === null ? {} : { rir }), ...(note === null ? {} : { note }) };
      }),
    };
  });
}

/** `short`: one separate session next to the programme, such as core or a home gym workout. Never active and never part of the rotation. */
type Kind = "program" | "short";
interface Program { id: number; kind: Kind; name: string; version: number; days: Day[]; author: "own" | "coach"; reason: string | null; since: number }
const PROGRAM = `SELECT p.id,p.kind,p.name,p.version,v.days_json days,v.author,v.reason,v.created_at since
  FROM strength_program p JOIN strength_program_version v ON v.program_id=p.id AND v.version=p.version`;
const toProgram = (r: Record<string, unknown> | undefined): Program | null => (r ? ({ ...r, days: JSON.parse(String(r.days)) } as unknown as Program) : null);
const activeProgram = (db: Db) => toProgram(db.prepare(PROGRAM + " WHERE p.active=1").get());
const shortPrograms = (db: Db) => db.prepare(PROGRAM + " WHERE p.kind='short' ORDER BY p.created_at,p.id").all().map((r) => toProgram(r)!);
const oneDay = (days: Day[]): Day[] => (days.length === 1 ? days : fail("Een losse training bestaat uit één training"));
const programById = (db: Db, id: number) => toProgram(db.prepare(PROGRAM + " WHERE p.id=?").get(id)) ?? fail("Dit programma bestaat niet meer", 404);

function createProgram(db: Db, name: string, days: Day[], author: "own" | "coach", reason: string | null, now: number, kind: Kind = "program"): number {
  if (kind === "short") {
    oneDay(days);
    if (shortPrograms(db).length >= LIMITS.shorts) return fail(`Je kunt ${LIMITS.shorts} losse trainingen bewaren`);
  } else db.prepare("UPDATE strength_program SET active=0 WHERE active=1").run();
  const id = Number(db.prepare("INSERT INTO strength_program(name,kind,active,version,created_at,updated_at) VALUES(?,?,?,1,?,?)").run(name, kind, kind === "short" ? 0 : 1, now, now).lastInsertRowid);
  db.prepare("INSERT INTO strength_program_version VALUES(?,1,?,?,?,?)").run(id, JSON.stringify(days), author, reason, now);
  return id;
}
function newVersion(db: Db, id: number, name: string, days: Day[], author: "own" | "coach", reason: string | null, now: number) {
  const old = programById(db, id);
  if (old.kind === "short") oneDay(days);
  if (JSON.stringify(old.days) === JSON.stringify(days) && old.name === name) return;
  const version = Number(db.prepare("SELECT MAX(version) v FROM strength_program_version WHERE program_id=?").get(id)!.v) + 1;
  db.prepare("INSERT INTO strength_program_version VALUES(?,?,?,?,?,?)").run(id, version, JSON.stringify(days), author, reason, now);
  db.prepare("UPDATE strength_program SET name=?,version=?,updated_at=? WHERE id=?").run(name, version, now, id);
}

/** A starting point in the owner's language, on the equipment that is available. */
function fromTemplate(db: Db, key: unknown, lang: Lang) {
  const template = [...TEMPLATES, ...SHORTS].find((x) => x.key === key) ?? fail("Onbekend startprogramma");
  const home = SHORTS.includes(template), all = library(db), unavailable = missing(db, home ? "home" : undefined);
  const days = template.days.map((d): Day => {
    const used = new Set<string>();
    const items = d.slots.flatMap(([exercise, sets, min, max, rest]): Item[] => {
      const e = all.get(exercise)!, wanted = new Set(d.slots.map((s) => s[0]));
      const pick = usable(e, unavailable) ? exercise : alternatives(e, all, unavailable).find((k) => !used.has(k) && !wanted.has(k) && all.get(k)!.pattern === e.pattern && (all.get(k)!.load === "time") === (e.load === "time"));
      if (!pick) return [];
      used.add(pick);
      return [{ exercise: pick, sets, min, max, rest }];
    });
    return { name: word(d.name, lang), weekday: null, ...(home ? { place: "home" as const } : {}), items };
  }).filter((d) => d.items.length);
  if (!days.length) return fail("Zet eerst meer apparatuur aan");
  return { name: word(template.name, lang), days, kind: (home ? "short" : "program") as Kind };
}

interface DayHead { name: string; weekday: number | null; place: "gym" | "home" }
const head = (d: Day): DayHead => ({ name: d.name, weekday: d.weekday, place: d.place ?? "gym" });
export interface Change { day: string; kind: "dayAdded" | "dayRemoved" | "dayChanged" | "added" | "removed" | "changed"; exercise?: string; from?: Partial<Item> & Partial<DayHead>; to?: Partial<Item> & Partial<DayHead> }
/** What a proposal changes, per training day. Days belong together by name, otherwise by position. */
export function diffDays(old: Day[], next: Day[]): Change[] {
  const out: Change[] = [], left = new Set(old);
  const pair = next.map((d) => { const m = old.find((o) => o.name === d.name); if (m && left.delete(m)) return m; return null; });
  next.forEach((d, i) => { if (!pair[i] && old[i] && left.has(old[i]!) && !next.some((x) => x.name === old[i]!.name)) { pair[i] = old[i]!; left.delete(old[i]!); } });
  next.forEach((d, i) => {
    const o = pair[i];
    if (!o) return void out.push({ day: d.name, kind: "dayAdded" });
    if (o.name !== d.name || o.weekday !== d.weekday || o.place !== d.place) out.push({ day: d.name, kind: "dayChanged", from: head(o), to: head(d) });
    const rest = [...o.items];
    for (const item of d.items) {
      const j = rest.findIndex((x) => x.exercise === item.exercise);
      if (j < 0) { out.push({ day: d.name, kind: "added", exercise: item.exercise, to: item }); continue; }
      const before = rest.splice(j, 1)[0]!;
      const keys = (["sets", "min", "max", "rest", "kg", "rir", "note"] as const).filter((k) => before[k] !== item[k]);
      if (keys.length) out.push({ day: d.name, kind: "changed", exercise: item.exercise, from: Object.fromEntries(keys.map((k) => [k, before[k]])), to: Object.fromEntries(keys.map((k) => [k, item[k]])) });
    }
    for (const gone of rest) out.push({ day: d.name, kind: "removed", exercise: gone.exercise, from: gone });
  });
  for (const o of left) out.push({ day: o.name, kind: "dayRemoved" });
  return out;
}

interface Proposal { id: number; kind: Kind; programId: number | null; name: string; days: Day[]; reason: string; createdAt: number }
/** One proposal can wait for the programme and one for a separate session, so a quick session never pushes the weekly review aside. */
function pendingProposal(db: Db, kind: Kind): Proposal | null {
  const r = db.prepare("SELECT id,kind,program_id programId,name,days_json days,reason,created_at createdAt FROM strength_proposal WHERE status='pending' AND kind=? ORDER BY id DESC LIMIT 1").get(kind);
  return r ? ({ ...r, days: JSON.parse(String(r.days)) } as unknown as Proposal) : null;
}
/** Estimated minutes, as the app shows them (minutes() in public/js/strength-session.js), but not rounded to five. */
export function dayMinutes(db: Db, day: Day): number {
  const all = library(db);
  return Math.round(day.items.reduce((sum, i) => { const e = all.get(i.exercise); return sum + i.sets * ((e?.load === "time" ? i.max * (e.side ? 2 : 1) : 45) + i.rest); }, 0) / 60);
}
/** Called by the coach through MCP. Stores a proposal; the programme changes only when the owner accepts it. */
export function proposeProgram(db: Db, input: { mode: "adjust" | "new" | "short"; shortId?: number | null; name?: string | null; minutes?: number | null; days: unknown; reason: string }, by: string, now = Date.now()) {
  const current = activeProgram(db);
  if (input.mode === "adjust" && !current) return fail("There is no active programme yet. Use mode new.");
  const kind: Kind = input.mode === "short" ? "short" : "program";
  const base = input.mode === "adjust" ? current : input.mode === "short" && input.shortId != null ? (shortPrograms(db).find((p) => p.id === input.shortId) ?? fail("This short session does not exist. Read get_strength_program first.")) : null;
  // A day that says nothing about the place stays where it was.
  const raw = !base || !Array.isArray(input.days) ? input.days : input.days.map((d: unknown) => {
    if (!isObject(d) || d.place != null) return d;
    return { ...d, place: (kind === "short" ? base.days[0] : base.days.find((o) => o.name === cleanText(d.name)))?.place };
  });
  const days = parseDays(db, raw, true);
  if (kind === "short") {
    if (days.length !== 1) return fail("A short session is exactly one day.");
    const wanted = input.minutes ?? null, takes = dayMinutes(db, days[0]!);
    if (wanted !== null && Math.abs(takes - wanted) > Math.max(3, wanted * 0.15)) return fail(`This session takes about ${takes} minutes and the user asked for ${wanted}. Change the number of sets, exercises or the rest and try again.`);
  }
  const name = input.name ?? base?.name ?? fail("name is required for a new programme");
  const changes = base ? diffDays(base.days, days) : [];
  if (base && !changes.length && JSON.stringify(base.days) === JSON.stringify(days) && base.name === name) return fail("This is the same as the active programme.");
  db.prepare("UPDATE strength_proposal SET status='rejected',decided_at=? WHERE status='pending' AND kind=?").run(now, kind);
  const id = Number(db.prepare("INSERT INTO strength_proposal(program_id,kind,name,days_json,reason,proposed_by,status,created_at) VALUES(?,?,?,?,?,?,'pending',?)")
    .run(base?.id ?? null, kind, name, JSON.stringify(days), input.reason, by, now).lastInsertRowid);
  return { id, changes, minutes: days.map((d) => dayMinutes(db, d)) };
}

// ---------- sessions ----------

export interface SetRow { exercise: string; warmup: boolean; kg: number | null; reps: number | null; seconds: number | null; rir: number | null; doneAt: number | null }
export interface Session {
  id: number; key: string; programId: number | null; day: number | null; name: string; start: number; end: number | null;
  activityId: number | null; link: "auto" | "manual" | "none"; effort: number | null; note: string | null; plan: Item[]; pain: string[]; thumbs: Thumbs; place: "gym" | "home" | null; sets: SetRow[];
}
export function sessions(db: Db, from = 0, to = Number.MAX_SAFE_INTEGER): Session[] {
  const rows = db.prepare(`SELECT id,client_key key,program_id programId,day_index day,name,start_utc start,end_utc end,activity_id activityId,link,effort,note,plan_json plan,pain_json pain,thumbs_json thumbs,place
    FROM strength_session WHERE start_utc>=? AND start_utc<? ORDER BY start_utc,id`).all(from, to) as unknown as (Omit<Session, "sets" | "plan" | "pain" | "thumbs"> & { plan: string; pain: string; thumbs: string })[];
  const sets = new Map<number, SetRow[]>();
  for (const { sid, warmup, ...s } of db.prepare(`SELECT session_id sid,exercise,warmup,kg,reps,seconds,rir,done_utc doneAt FROM strength_set
    WHERE session_id IN (SELECT id FROM strength_session WHERE start_utc>=? AND start_utc<?) ORDER BY session_id,seq`).all(from, to) as unknown as (Omit<SetRow, "warmup"> & { sid: number; warmup: number })[]) {
    if (!sets.has(sid)) sets.set(sid, []);
    sets.get(sid)!.push({ ...s, warmup: !!warmup });
  }
  return rows.map((r) => ({ ...r, plan: JSON.parse(r.plan) as Item[], pain: JSON.parse(r.pain) as string[], thumbs: JSON.parse(r.thumbs) as Thumbs, sets: sets.get(r.id) ?? [] }));
}

const thumbOf = (v: unknown): Thumb | null => (v === null || v === 1 || v === -1 ? v : fail("Kies een duim omhoog of omlaag"));
function parseThumbs(v: unknown, all: Map<string, Known>): Thumbs {
  if (!isObject(v) || (v.by !== undefined && !isObject(v.by))) return fail("Ongeldige beoordeling");
  only(v, ["all", "by"]);
  const by = Object.entries((v.by ?? {}) as Record<string, unknown>).flatMap(([k, x]): [string, Thumb][] => { const t = thumbOf(x); return t && all.has(k) ? [[k, t]] : []; }), whole = thumbOf(v.all ?? null);
  return { ...(whole ? { all: whole } : {}), ...(by.length ? { by: Object.fromEntries(by.slice(0, 40)) } : {}) };
}
function saveSession(db: Db, b: Record<string, unknown>, now: number): number {
  only(b, ["action", "key", "programId", "day", "name", "start", "end", "effort", "note", "plan", "pain", "thumbs", "place", "sets", "activityId"]);
  const all = library(db);
  if (typeof b.key !== "string" || !/^[\w-]{8,64}$/.test(b.key)) return fail("Ongeldige training");
  const start = number(b.start, "Starttijd", Date.UTC(2000, 0, 1), now + 5 * MIN), end = optional(b.end, "Eindtijd", start, now + 5 * MIN);
  if (end !== null && end - start > 12 * HOUR) return fail("Een training duurt maximaal 12 uur");
  if (!Array.isArray(b.sets) || b.sets.length > LIMITS.sets) return fail("Te veel sets");
  const sets = b.sets.map((s: unknown): SetRow => {
    if (!isObject(s)) return fail("Ongeldige set");
    only(s, ["exercise", "warmup", "kg", "reps", "seconds", "rir", "doneAt"]);
    const e = all.get(String(s.exercise)) ?? fail("Onbekende oefening");
    const timed = e.load === "time";
    return { exercise: e.key, warmup: s.warmup === true, kg: optional(s.kg, "Gewicht", 0, 600, false), reps: timed ? null : number(s.reps, "Herhalingen", 0, 1000), seconds: timed ? number(s.seconds, "Tijd in seconden", 1, 14400) : null,
      rir: optional(s.rir, "Herhalingen over", 0, 5), doneAt: optional(s.doneAt, "Tijd van set", start - HOUR, now + 5 * MIN) };
  });
  if (end !== null && !sets.length) return fail("Vink minstens één set af");
  // The plan is a snapshot for looking back; an exercise that is gone since then is dropped from it.
  const plan = Array.isArray(b.plan) && b.plan.length ? parseDays(db, [{ name: "x", items: b.plan }])[0]!.items : [];
  const pain = b.pain ?? [];
  if (!Array.isArray(pain) || pain.length > 40 || pain.some((k) => typeof k !== "string" || !all.has(k))) return fail("Onbekende oefening");
  const hurt = JSON.stringify([...new Set(pain)]), thumbs = b.thumbs === undefined ? null : JSON.stringify(parseThumbs(b.thumbs, all));
  const name = text(b.name, "Naam", 60, true)!, note = text(b.note, "Notitie", 500), effort = optional(b.effort, "Inspanning", 1, 10);
  const program = b.programId != null && db.prepare("SELECT 1 FROM strength_program WHERE id=?").get(Number(b.programId)) ? Number(b.programId) : null;
  const day = optional(b.day, "Training", 0, 6), place = b.place === "home" || b.place === "gym" ? b.place : null;
  const old = db.prepare("SELECT id FROM strength_session WHERE client_key=?").get(b.key) as { id: number } | undefined;
  let id: number;
  if (old) {
    id = old.id;
    // A late "still busy" message never reopens a finished session.
    db.prepare("UPDATE strength_session SET name=?,start_utc=?,end_utc=COALESCE(?,end_utc),effort=?,note=?,plan_json=?,pain_json=?,thumbs_json=COALESCE(?,thumbs_json),place=COALESCE(?,place),updated_at=? WHERE id=?").run(name, start, end, effort, note, JSON.stringify(plan), hurt, thumbs, place, now, id);
    db.prepare("DELETE FROM strength_set WHERE session_id=?").run(id);
  } else {
    const activity = b.activityId == null ? null : activityFor(db, b.activityId, null);
    id = Number(db.prepare(`INSERT INTO strength_session(client_key,program_id,day_index,name,start_utc,end_utc,activity_id,link,effort,note,plan_json,pain_json,thumbs_json,place,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(b.key, program, day, name, start, end, activity, activity ? "manual" : "auto", effort, note, JSON.stringify(plan), hurt, thumbs ?? "{}", place, now, now).lastInsertRowid);
  }
  const insert = db.prepare("INSERT INTO strength_set(session_id,seq,exercise,warmup,kg,reps,seconds,rir,done_utc) VALUES(?,?,?,?,?,?,?,?,?)");
  sets.forEach((s, i) => insert.run(id, i, s.exercise, s.warmup ? 1 : 0, s.kg, s.reps, s.seconds, s.rir, s.doneAt));
  return id;
}

function activityFor(db: Db, raw: unknown, session: number | null): number {
  const id = number(raw, "Horlogetraining", 1, Number.MAX_SAFE_INTEGER);
  if (!db.prepare("SELECT 1 FROM activity WHERE id=?").get(id)) return fail("Deze horlogetraining bestaat niet", 404);
  if (db.prepare("SELECT 1 FROM strength_session WHERE activity_id=? AND id IS NOT ?").get(id, session)) return fail("Deze horlogetraining hoort al bij een andere krachttraining", 409);
  return id;
}

/** Sports that are certainly not a strength session. Strength on the watch is often recorded as CrossFit or gym training. */
const OTHER_SPORT = /run|hardlo|walk|wandel|hik|cycl|bik|fiets|swim|zwem|row|roei|ski|skat|sail|golf/i;
/**
 * The watch workout of each session. A choice by hand always wins. Otherwise the workout that overlaps most,
 * when it covers at least half of the shorter of the two; works on every read, so a late sync is no problem.
 */
export function matchWorkouts(list: Session[], workouts: WorkoutRow[]): Map<number, WorkoutRow> {
  const byId = new Map(workouts.map((w) => [w.id, w])), out = new Map<number, WorkoutRow>(), used = new Set<number>();
  for (const s of list) if (s.link === "manual" && s.activityId !== null && byId.has(s.activityId)) { out.set(s.id, byId.get(s.activityId)!); used.add(s.activityId); }
  const pairs = list.filter((s) => s.link === "auto" && s.end !== null).flatMap((s) => workouts.filter((w) => !used.has(w.id) && !OTHER_SPORT.test(w.sport ?? "")).map((w) => {
    const overlap = Math.min(s.end!, w.endUtc) - Math.max(s.start, w.startUtc);
    return { s, w, overlap, share: overlap / Math.max(MIN, Math.min(s.end! - s.start, w.endUtc - w.startUtc)) };
  })).filter((p) => p.overlap > 0 && p.share >= 0.5).sort((a, b) => b.overlap - a.overlap);
  for (const { s, w } of pairs) if (!out.has(s.id) && !used.has(w.id)) { out.set(s.id, w); used.add(w.id); }
  return out;
}
/** Strength on the watch, whatever name it got there. */
const looksLikeStrength = (w: WorkoutRow): boolean => !OTHER_SPORT.test(w.sport ?? "") && /cross|strength|weight|kracht|gym|fitness|circuit|functional/i.test(`${w.sport} ${w.label}`);
const matched = (db: Db, list: Session[], lang: Lang) => (list.length ? matchWorkouts(list, listWorkouts(db, Math.min(...list.map((s) => s.start)) - 12 * HOUR, Math.max(...list.map((s) => s.end ?? s.start)) + 12 * HOUR, lang)) : new Map<number, WorkoutRow>());

// ---------- progress ----------

/** Estimated one-repetition maximum (Epley), only up to 12 repetitions, where the estimate is still usable. */
export const oneRep = (kg: number, reps: number): number | null => (reps < 1 || reps > 12 || kg <= 0 ? null : reps === 1 ? kg : kg * (1 + reps / 30));
const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;
const work = (s: Session, exercise?: string) => s.sets.filter((x) => !x.warmup && (x.reps !== 0) && (exercise === undefined || x.exercise === exercise));

/** The figure an exercise is followed by: estimated maximum, repetitions, seconds or the least help. */
function best(load: Load, sets: SetRow[]): number | null {
  const values = sets.flatMap((s) => {
    const v = load === "time" ? s.seconds : load === "body" ? s.reps : load === "help" ? s.kg : s.kg === null || s.reps === null ? null : oneRep(s.kg, s.reps);
    return v === null ? [] : [v];
  });
  return values.length ? round1(load === "help" ? Math.min(...values) : Math.max(...values)) : null;
}

export interface Best { exercise: string; kind: "kg" | "max" | "reps" | "seconds" | "help"; value: number; before: number }
/** Records per session, oldest first. The first time an exercise is done is a starting point, not a record. */
function records(list: Session[], all: Map<string, Known>): Map<number, Best[]> {
  const top = new Map<string, number>(), out = new Map<number, Best[]>();
  for (const s of list) {
    const found: Best[] = [];
    for (const key of new Set(work(s).map((x) => x.exercise))) {
      const e = all.get(key), sets = work(s, key);
      // Nothing to celebrate on an exercise that hurt.
      if (!e || s.pain.includes(key)) continue;
      const kinds: [Best["kind"], number | null][] = e.load === "kg" || e.load === "hand"
        ? [["kg", sets.some((x) => x.kg) ? Math.max(...sets.map((x) => x.kg ?? 0)) : null], ["max", best(e.load, sets)]]
        : [[e.load === "time" ? "seconds" : e.load === "help" ? "help" : "reps", best(e.load, sets)]];
      let shown = false;
      for (const [kind, value] of kinds) {
        if (value === null) continue;
        const id = key + "|" + kind, before = top.get(id), better = before !== undefined && (kind === "help" ? value < before : value > before);
        // One line per exercise: a heavier weight says more than the estimate that follows from it.
        if (better && !shown) { found.push({ exercise: key, kind, value, before }); shown = true; }
        if (before === undefined || better) top.set(id, value);
      }
    }
    if (found.length) out.set(s.id, found);
  }
  return out;
}

const volume = (s: Session, all: Map<string, Known>) => Math.round(work(s).reduce((sum, x) => {
  const load = all.get(x.exercise)?.load;
  return sum + (load === "help" || x.kg === null || x.reps === null ? 0 : x.kg * x.reps * (load === "hand" ? 2 : 1));
}, 0));

// ---------- play ----------

const GAME = "strength_game";
function gameChoices(db: Db): GameChoices {
  const row = db.prepare("SELECT value_json v FROM app_setting WHERE key=?").get(GAME) as { v: string } | undefined;
  return { ...NO_CHOICES, ...(row ? (JSON.parse(row.v) as Partial<GameChoices>) : {}) };
}
/** Streak, badges and challenge, from the log. Null when the owner switched it off. */
function play(ctx: Ctx, list: Session[], all: Map<string, Known>, now: number) {
  const { db, tz } = ctx, choices = gameChoices(db);
  if (choices.off) return null;
  const today = toLocal(now, tz).date, rows = list.filter((s) => s.end !== null).flatMap((s) => {
    const fine = { ...s, sets: work(s).filter((x) => !s.pain.includes(x.exercise)) };
    if (!fine.sets.length) return [];
    const kinds = fine.sets.flatMap((x) => { const e = all.get(x.exercise); return e && e.muscle !== "cardio" ? [e.muscle] : []; });
    return [{ id: s.id, date: toLocal(s.start, tz).date, kg: volume(fine, all), exercises: [...new Set(fine.sets.map((x) => x.exercise))], home: s.place === "home",
      core: kinds.filter((m) => m === "core" || m === "lower_back").length > kinds.length / 2, pullUp: fine.sets.some((x) => (x.exercise === "pull_up" || x.exercise === "chin_up") && (x.reps ?? 0) > 0) }];
  });
  const ill = new Set<string>();
  if (rows.length) for (const f of factorEvents(db, tz, localStartUtc(weekOf(rows[0]!.date), tz), now + 1, now)) {
    if (f.code !== "illness") continue;
    const last = toLocal(Math.min(now, Math.max(f.start, (f.end ?? f.start + 48 * HOUR) - 1)), tz).date;
    for (let w = weekOf(toLocal(f.start, tz).date); w <= last; w = addDays(w, 7)) ill.add(w);
  }
  return { ...game(rows, choices, ill, today), paused: choices.pauses.includes(weekOf(today)) };
}
function changeGame(db: Db, b: Record<string, unknown>, today: string, now: number) {
  only(b, ["action", "off", "goal", "pause", "challenge"]);
  const c = structuredClone(gameChoices(db)), week = weekOf(today);
  if (b.off !== undefined) c.off = b.off === true;
  if (b.goal !== undefined) c.goals = [...c.goals.filter(([from]) => from < week), [week, number(b.goal, "Weekdoel", 1, MAX_GOAL)]];
  if (b.pause !== undefined) {
    // This week, or last week when it was not marked in time.
    if (!isObject(b.pause) || (b.pause.week !== week && b.pause.week !== addDays(week, -7)) || typeof b.pause.on !== "boolean") return fail("Ongeldige week");
    const w = String(b.pause.week);
    c.pauses = [...c.pauses.filter((x) => x !== w), ...(b.pause.on ? [w] : [])].sort();
  }
  if (b.challenge !== undefined) {
    const month = today.slice(0, 7);
    if (b.challenge === null) delete c.challenges[month];
    else if (typeof b.challenge === "string" && Object.hasOwn(CHALLENGES, b.challenge)) c.challenges[month] = b.challenge as ChallengeKey;
    else return fail("Onbekende uitdaging");
  }
  db.prepare("INSERT INTO app_setting(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(GAME, JSON.stringify(c), now);
  return { ok: true };
}

/** The hardest weight that was used in at least half of the sets, so one heavy try does not set the bar. */
function workingWeight(sets: SetRow[], help: boolean) {
  const asHard = (a: number, b: number) => (help ? a <= b : a >= b), kgs = sets.map((s) => s.kg ?? 0);
  const kg = [...kgs].sort((a, b) => (help ? a - b : b - a)).find((k) => kgs.filter((x) => asHard(x, k)).length * 2 >= kgs.length)!;
  return { kg, sets: sets.filter((s) => asHard(s.kg ?? 0, kg)) };
}

export type Why = "first" | "program" | "up" | "easy" | "same" | "cap" | "down" | "break" | "ill" | "recover" | "pain";
export interface Suggestion { kg: number | null; reps: number | null; seconds: number | null; why: Why; last: { date: string; sets: SetRow[] } | null }
interface Done { at: number; date: string; sets: SetRow[]; pain?: boolean }
/** `recoveredAt`: the end of an illness in the last two weeks. */
export interface Condition { today: string; ill: boolean; recoveredAt: number | null; programSince: number }
/**
 * Weight and repetitions to start with (double progression): first more repetitions within the range, then one
 * step heavier. Illness, a long break and pain come before any progress. A fixed weight in a newer programme
 * counts, but never above what a break or illness allows.
 */
export function suggest(e: Pick<Exercise, "key" | "load" | "step" | "muscle">, item: Item, history: Done[], o: Condition): Suggestion {
  const last = history.at(-1), timed = e.load === "time", help = e.load === "help", weight = e.load === "kg" || e.load === "hand" || help;
  const base = { kg: item.kg ?? null, reps: timed ? null : item.min, seconds: timed ? item.min : null };
  if (!last) return { ...base, why: "first", last: null };
  const shown = { date: last.date, sets: last.sets };
  // Cardio follows the plan; a warm-up does not have to become longer every week.
  if (e.muscle === "cardio") return { ...base, why: "program", last: shown };
  const amount = (s: SetRow) => (timed ? s.seconds : s.reps) ?? 0, asHard = (a: number, b: number) => (help ? a <= b : a >= b), easier = (a: number, b: number) => (asHard(a, b) ? b : a);
  const working = (d: Done) => workingWeight(d.sets, help);
  const { kg: top, sets: at } = working(last), low = Math.min(...at.map(amount)), loaded = e.step > 0 && (weight || top > 0);
  const move = (kg: number) => Math.max(0, e.step ? Math.round(kg / e.step) * e.step : kg);
  /** Lighter by a share, and always at least one step. */
  const lighter = (kg: number, share: number) => (!loaded ? kg : help ? Math.max(kg + e.step, move(kg * (1 + share))) : Math.max(0, Math.min(kg - e.step, move(kg * (1 - share)))));
  const result = (kg: number, n: number, why: Why): Suggestion => ({ kg: weight || kg > 0 ? round2(kg) : null, reps: timed ? null : n, seconds: timed ? n : null, why, last: shown });
  const fixed = item.kg !== undefined && o.programSince > last.at ? item.kg : null, within = (kg: number) => (fixed === null ? kg : easier(fixed, kg));
  const gap = daysBetween(last.date, o.today), share = BREAKS.find(([days]) => gap > days)?.[1] ?? 0, back = share ? lighter(top, share) : top;
  if (o.ill) return result(within(back), item.min, "ill");
  if (share) return result(within(back), item.min, "break");
  if (o.recoveredAt !== null && last.at < o.recoveredAt) return result(within(lighter(top, 0.1)), item.min, "recover");
  if (last.pain) return result(within(lighter(top, 0.1)), item.min, "pain");
  if (fixed !== null) return { ...base, why: "program", last: shown };
  const full = at.length >= item.sets, step = () => result(top + (help ? -Math.min(e.step, top) : e.step), item.min, "up");
  if (full && low >= item.max) return loaded && !(help && top === 0) ? step() : result(top, item.max, "cap");
  if (full && loaded && low >= item.min && at.every((s) => s.rir !== null && s.rir >= 4) && !(help && top === 0)) return { ...step(), why: "easy" };
  const missed = (d: Done) => { const w = working(d); return w.sets.filter((s) => amount(s) < item.min).length * 2 >= w.sets.length; };
  const before = history.at(-2);
  if (loaded && before && missed(last) && missed(before)) return result(lighter(top, 0.05), item.min, "down");
  return result(top, low < item.min ? item.min : Math.min(item.max, low + (timed ? 5 : 1)), "same");
}

const history = (list: Session[], exercise: string, tz: string) => list.filter((s) => s.end !== null && work(s, exercise).length)
  .map((s) => ({ at: s.start, date: toLocal(s.start, tz).date, sets: work(s, exercise), pain: s.pain.includes(exercise) }));
const monday = (date: string) => addDays(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));
/** Illness now, or the end of one in the last two weeks. A single note without an end counts for two days. */
function illness(ctx: Ctx, now: number): { ill: boolean; recoveredAt: number | null } {
  const ends = factorEvents(ctx.db, ctx.tz, now - (RECOVER_DAYS + 2) * 24 * HOUR, now + 1, now).filter((f) => f.code === "illness" && f.start <= now).map((f) => f.end ?? f.start + 48 * HOUR);
  const end = ends.length ? Math.max(...ends) : 0;
  return { ill: end > now, recoveredAt: end && end <= now && end > now - RECOVER_DAYS * 24 * HOUR ? end : null };
}

/** The training to do next: planned on this weekday, otherwise the one after the last. */
function nextDay(program: Program, list: Session[], today: string): { day: number; weekday: number | null } {
  const mine = list.filter((s) => s.programId === program.id && s.end !== null && s.day !== null && s.day < program.days.length);
  const iso = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7 + 1, planned = program.days.findIndex((d) => d.weekday === iso);
  if (planned >= 0) return { day: planned, weekday: iso };
  const last = mine.at(-1), day = last ? (last.day! + 1) % program.days.length : 0;
  return { day, weekday: program.days[day]!.weekday };
}

function weeks(list: Session[], all: Map<string, Known>, tz: string, today: string, count: number) {
  const first = addDays(monday(today), -7 * (count - 1));
  return Array.from({ length: count }, (_, i) => {
    const from = addDays(first, 7 * i), to = addDays(from, 7), mine = list.filter((s) => { const d = toLocal(s.start, tz).date; return s.end !== null && d >= from && d < to; });
    const sets = new Map<Muscle, number>();
    // A set counts fully for the main muscle and half for the muscles that help.
    for (const x of mine.flatMap((s) => work(s))) {
      const e = all.get(x.exercise);
      if (!e || e.muscle === "cardio") continue;
      for (const [m, share] of [[e.muscle, 1], ...e.also.map((a) => [a, 0.5])] as [Muscle, number][]) sets.set(m, (sets.get(m) ?? 0) + share);
    }
    return { from, sessions: mine.length, volumeKg: mine.reduce((a, s) => a + volume(s, all), 0), sets: Object.fromEntries(sets) };
  });
}

function summary(s: Session, all: Map<string, Known>, tz: string, w: WorkoutRow | undefined, prs: Best[]) {
  return { id: s.id, name: s.name, date: toLocal(s.start, tz).date, start: s.start, end: s.end, minutes: s.end === null ? null : Math.round((s.end - s.start) / MIN), sets: work(s).length,
    volumeKg: volume(s, all), effort: s.effort, records: prs, workout: w ? { id: w.id, label: w.label, avgHr: w.avgHr, energyKcal: w.energyKcal } : null };
}

// ---------- brakes ----------

/**
 * When to slow down, most important first. Cautious rules of thumb with their numbers, not a prediction of
 * injuries, and never a lock: logging always works. Too little data means no warning (docs/strength.md).
 */
export interface Brake { id: "pain" | "ill" | "return" | "hardDays" | "allOut" | "longRun" | "sets"; level: "stop" | "slow" | "notice"; key: string; exercise?: string; muscle?: Muscle; from?: number; to?: number; dismissed?: boolean }
type Week = ReturnType<typeof weeks>[number];
/** The highest week per muscle of the last four full weeks, once there was strength training in three of them. */
function usualSets(five: Week[]): Record<string, number> | null {
  const before = five.slice(0, -1);
  if (before.filter((w) => w.sessions).length < 3) return null;
  return Object.fromEntries(MUSCLES.map((m) => [m, Math.max(...before.map((w) => w.sets[m] ?? 0))]));
}
export const manyMore = (now: number, usual: number): boolean => now - usual >= 4 && now > usual * 1.3;

const DISMISSED = "strength_dismissed";
function dismissed(db: Db): Record<string, number> {
  const row = db.prepare("SELECT value_json v FROM app_setting WHERE key=?").get(DISMISSED) as { v: string } | undefined;
  return row ? (JSON.parse(row.v) as Record<string, number>) : {};
}
export function strengthBrakes(ctx: Ctx, now = Date.now(), withDismissed = false): Brake[] {
  const { db, tz } = ctx, today = toLocal(now, tz).date, all = library(db), list = sessions(db).filter((s) => s.end !== null), out: Brake[] = [], light = lightSession(db);
  const day = (t: number) => toLocal(t, tz).date, workouts = listWorkouts(db, now - 33 * 24 * HOUR, now + 1, ctx.settings.language), last = list.filter((s) => !light(s)).at(-1);
  // Pain in two of the last three times. Two times without pain clear it.
  for (const key of new Set(list.flatMap((s) => s.pain))) {
    const times = list.filter((s) => work(s, key).length && daysBetween(day(s.start), today) <= 42).slice(-3);
    if (times.filter((s) => s.pain.includes(key)).length >= 2) out.push({ id: "pain", level: "stop", key: "pain:" + key, exercise: key });
  }
  const { ill, recoveredAt } = illness(ctx, now);
  if (ill) out.push({ id: "ill", level: "stop", key: "ill" });
  else if (last) {
    const lifted = Math.max(last.start, ...workouts.filter(looksLikeStrength).map((w) => w.startUtc));
    if ((recoveredAt !== null && lifted < recoveredAt) || daysBetween(day(lifted), today) > 21) out.push({ id: "return", level: "slow", key: "return:" + last.id });
  }
  const hard = (date: string) => workouts.some((w) => day(w.startUtc) === date && (w.pte ?? 0) >= 4) || list.some((s) => day(s.start) === date && (s.effort ?? 0) >= 8);
  const end = hard(today) ? today : addDays(today, -1);
  if ([0, 1, 2].every((i) => hard(addDays(end, -i)))) out.push({ id: "hardDays", level: "slow", key: "hardDays:" + end });
  const two = list.slice(-2);
  if (two.length === 2 && two.every((s) => (s.effort ?? 0) >= 9 && daysBetween(day(s.start), today) <= 14)) out.push({ id: "allOut", level: "slow", key: "allOut:" + two[1]!.id });
  // One run far beyond the longest of the month before it. Needs four runs over at least 30 days of history.
  const runs = listWorkouts(db, now - 90 * 24 * HOUR, now + 1, ctx.settings.language).filter((w) => /run|hardlo/i.test(w.sport ?? "") && w.distanceKm !== null).sort((a, b) => a.startUtc - b.startUtc);
  for (const run of runs.filter((w) => w.startUtc > now - 48 * HOUR).reverse()) {
    const before = runs.filter((w) => w.startUtc < run.startUtc && w.startUtc >= run.startUtc - 30 * 24 * HOUR), longest = Math.max(0, ...before.map((w) => w.distanceKm!));
    if (before.length < 4 || runs[0]!.startUtc > run.startUtc - 28 * 24 * HOUR || run.distanceKm! <= longest * 1.1 || run.distanceKm! < longest + 1) continue;
    out.push({ id: "longRun", level: "slow", key: "longRun:" + run.id, from: round1(longest), to: round1(run.distanceKm!) });
    break;
  }
  const five = weeks(list, all, tz, today, 5), usual = usualSets(five), week = five.at(-1)!;
  if (usual) for (const m of MUSCLES) {
    const sets = week.sets[m] ?? 0;
    if (manyMore(sets, usual[m]!)) out.push({ id: "sets", level: "notice", key: `sets:${m}:${week.from}:${Math.floor(sets / 2)}`, muscle: m, from: usual[m]!, to: sets });
  }
  const seen = dismissed(db);
  return out.map((b) => (b.level !== "stop" && seen[b.key] ? { ...b, dismissed: true } : b)).filter((b) => withDismissed || !b.dismissed);
}

/**
 * A separate session that is not a full workout, such as fifteen minutes of core: fewer than three large movements.
 * It does not count as the planned training, nor as being back after a break. A workout in the home gym does.
 */
function lightSession(db: Db): (s: Session) => boolean {
  const apart = separate(db), all = library(db);
  return (s) => apart(s) && new Set(work(s).map((x) => x.exercise).filter((k) => COMPOUND.has(all.get(k)?.pattern ?? ""))).size < 3;
}
/** Sessions next to the programme: the saved ones, and one the coach made for once (a training day without a programme). */
function separate(db: Db): (s: Session) => boolean {
  const ids = new Set<number | null>(shortPrograms(db).map((p) => p.id));
  return (s) => ids.has(s.programId) || (s.programId === null && s.day !== null);
}

const unfinished = (list: Session[], now: number) => list.filter((s) => s.end === null && now - s.start < 12 * HOUR).at(-1) ?? null;

/** For Today: only what is relevant now. A training planned for this weekday disappears once one is done today. */
export function strengthToday(ctx: Ctx, now = Date.now()) {
  const { db, tz } = ctx, today = toLocal(now, tz).date, list = sessions(db, now - 60 * 24 * HOUR), program = activeProgram(db), open = unfinished(list, now);
  const next = program && nextDay(program, list, today), weekday = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7 + 1;
  const shorts = shortPrograms(db), light = lightSession(db), todays = list.filter((s) => s.end !== null && toLocal(s.start, tz).date === today);
  const done = todays.some((s) => !light(s)), main = program && next && next.weekday === weekday && !done ? program.days[next.day]! : null;
  const day = open ? null : main ?? shorts.find((p) => p.days[0]!.weekday === weekday && !todays.some((s) => s.programId === p.id))?.days[0] ?? null;
  return { brake: strengthBrakes(ctx, now)[0]?.id ?? null, open: open && { name: open.name, sets: work(open).length }, proposal: !!(pendingProposal(db, "program") ?? pendingProposal(db, "short")),
    planned: day && { name: day.name, exercises: day.items.length, short: day !== main } };
}

export function strengthOverview(ctx: Ctx, now = Date.now()) {
  const { db, tz } = ctx, lang = ctx.settings.language, today = toLocal(now, tz).date;
  const all = library(db), unavailable = off(db), list = sessions(db), program = activeProgram(db), proposal = pendingProposal(db, "program"), once = pendingProposal(db, "short"), health = illness(ctx, now), shorts = shortPrograms(db), home = atHome(db);
  const done = list.filter((s) => s.end !== null), recent = done.slice(-12).reverse(), links = matched(db, recent, lang), prs = records(done, all);
  const shown = [...new Set([...[program, once, ...shorts].flatMap((p) => p?.days.flatMap((d) => d.items) ?? []).map((i) => i.exercise)])];
  const past = new Map(shown.map((k) => [k, history(list, k, tz)]));
  const targets = (p: { days: Day[]; since: number }) => p.days.map((d) => d.items.map((i) => suggest(all.get(i.exercise)!, i, past.get(i.exercise)!, { today, ...health, programSince: p.since })));
  const open = unfinished(list, now);
  // Every exercise ever done, for a swapped or added exercise during a training. Same rules, without a range of its own.
  const last: Record<string, { date: string; sets: SetRow[]; kg: number | null; why: Why; recent: { kg: number; easy: boolean } | null }> = {};
  for (const key of new Set(done.flatMap((s) => work(s).map((x) => x.exercise)))) {
    const past = history(done, key, tz), s = all.has(key) ? suggest(all.get(key)!, { exercise: key, sets: 1, min: 1, max: 7200, rest: 0 }, past, { today, ...health, programSince: 0 }) : null;
    if (!s?.last) continue;
    // What was usual in the last six weeks, to ask once more when someone types a much heavier weight.
    const help = all.get(key)!.load === "help", six = past.filter((x) => daysBetween(x.date, today) <= 42), kgs = six.map((x) => workingWeight(x.sets, help).kg);
    last[key] = { ...s.last, kg: s.kg, why: s.why, recent: six.length < 2 ? null : { kg: help ? Math.min(...kgs) : Math.max(...kgs), easy: s.last.sets.every((x) => x.rir !== null && x.rir >= 4) } };
  }
  const changes = (p: Proposal) => (p.programId === null ? null : diffDays(programById(db, p.programId).days, p.days));
  // Watch workouts of the last two weeks that look like strength and have no log yet.
  const taken = new Set([...matched(db, done.filter((s) => s.start > now - 15 * 24 * HOUR), lang).values()].map((w) => w.id));
  const unlogged = listWorkouts(db, now - 14 * 24 * HOUR, now, lang).filter((w) => !taken.has(w.id) && looksLikeStrength(w))
    .slice(0, 3).map((w) => ({ id: w.id, label: w.label, start: w.startUtc, end: w.endUtc, avgHr: w.avgHr }));
  return {
    now, today, timeZone: tz, ill: health.ill,
    muscles: MUSCLES.map((key) => ({ key, name: word(MUSCLE_NAMES[key], lang) })),
    equipment: Object.entries(EQUIPMENT).map(([key, e]) => ({ key, group: e.group, name: word(e.name, lang), available: !unavailable.has(key), home: home.has(key) })), groups: EQUIPMENT_GROUPS,
    exercises: catalogue(db, lang),
    templates: TEMPLATES.map((x) => ({ key: x.key, name: word(x.name, lang), about: word(x.about, lang), days: x.days.length })),
    program: program && { ...program, targets: targets(program), next: nextDay(program, list, today) },
    shorts: shorts.map((p) => ({ ...p, targets: targets(p) })),
    homeGym: [...home].some((k) => !HOME_BASE.includes(k)),
    shortTemplates: SHORTS.map((x) => ({ key: x.key, name: word(x.name, lang), about: word(x.about, lang), gear: !!x.gear })),
    programs: db.prepare("SELECT id,name,active,version,updated_at updatedAt FROM strength_program WHERE kind='program' ORDER BY active DESC,updated_at DESC").all(),
    versions: program ? db.prepare("SELECT version,author,reason,created_at createdAt FROM strength_program_version WHERE program_id=? ORDER BY version DESC LIMIT 12").all(program.id) : [],
    proposal: proposal && { ...proposal, changes: changes(proposal) },
    shortProposal: once && { ...once, changes: changes(once), minutes: dayMinutes(db, once.days[0]!), targets: targets({ days: once.days, since: once.createdAt }) },
    brakes: strengthBrakes(ctx, now), usual: usualSets(weeks(done, all, tz, today, 5)),
    game: play(ctx, done, all, now), open, last, unlogged, week: weeks(done, all, tz, today, 1)[0]!,
    sessions: recent.map((s) => summary(s, all, tz, links.get(s.id), prs.get(s.id) ?? [])),
  };
}

export function strengthProgress(ctx: Ctx, count = 12, now = Date.now()) {
  const { db, tz } = ctx, all = library(db), list = sessions(db).filter((s) => s.end !== null), today = toLocal(now, tz).date, prs = records(list, all);
  const keys = [...new Set(list.flatMap((s) => work(s).map((x) => x.exercise)))];
  return {
    today, weeks: weeks(list, all, tz, today, count),
    exercises: keys.map((key) => {
      const e = all.get(key)!, points = history(list, key, tz).flatMap((x) => { const value = best(e.load, x.sets); return value === null ? [] : [{ date: x.date, value, sets: x.sets.map(({ kg, reps, seconds }) => ({ kg, reps, seconds })) }]; });
      return { key, name: word(e.name, ctx.settings.language), muscle: e.muscle, load: e.load, points };
    }).filter((e) => e.points.length).sort((a, b) => b.points.length - a.points.length || (a.points.at(-1)!.date < b.points.at(-1)!.date ? 1 : -1)),
    records: list.flatMap((s) => (prs.get(s.id) ?? []).map((r) => ({ ...r, date: toLocal(s.start, tz).date, session: s.id }))).reverse().slice(0, 20),
    totals: ((volumeKg) => ({ sessions: list.length, volumeKg, compare: compare(volumeKg) }))(list.reduce((a, s) => a + volume(s, all), 0)),
  };
}

/** One session with its watch workout, heart rate and glucose. */
export function strengthSession(ctx: Ctx, id: number) {
  const { db, tz } = ctx, lang = ctx.settings.language, all = library(db), list = sessions(db), s = list.find((x) => x.id === id);
  if (!s) return fail("Deze training bestaat niet meer", 404);
  const end = s.end ?? s.start, nearby = listWorkouts(db, s.start - 12 * HOUR, end + 12 * HOUR, lang);
  const w = matchWorkouts(list.filter((x) => Math.abs(x.start - s.start) < 24 * HOUR), nearby).get(s.id);
  const from = Math.min(s.start, w?.startUtc ?? s.start), to = Math.max(end, w?.endUtc ?? end);
  const bucket = Math.max(10_000, Math.ceil((to - from) / 240));
  const hr = w ? db.prepare("SELECT MIN(t_utc) t, AVG(bpm) v FROM hr_sample WHERE activity_id=? GROUP BY (t_utc-?)/? ORDER BY t").all(w.id, from, bucket) as { t: number; v: number }[] : [];
  const readings = loadReadings(db, from - 30 * MIN, to + 6 * HOUR + 30 * MIN), g = workoutGlucose(readings, from, to, lang);
  const done = list.filter((x) => x.end !== null);
  return {
    ...s, date: toLocal(s.start, tz).date, timeZone: tz, from, to, volumeKg: volume(s, all), compare: compare(volume(s, all)), records: records(done, all).get(s.id) ?? [],
    workout: w ? { id: w.id, label: w.label, start: w.startUtc, end: w.endUtc, minutes: w.durationMin, avgHr: w.avgHr, maxHr: w.maxHr, energyKcal: w.energyKcal, pte: w.pte, recoveryTimeH: w.recoveryTimeH } : null,
    candidates: nearby.map((x) => ({ id: x.id, label: x.label, start: x.startUtc, end: x.endUtc })),
    hr: hr.map((p) => ({ t: p.t, v: Math.round(p.v) })), glucose: { start: g.start, end: g.end, lowest: g.lowestDuring, lowestAfter: g.lowestAfter6h, incomplete: g.incomplete },
    readings: readings.filter((r) => r.t >= from - 30 * MIN && r.t <= to + 30 * MIN).map((r) => ({ t: r.t, v: r.v })),
  };
}

// ---------- changes ----------

export function changeStrength(ctx: Ctx, b: Record<string, unknown>, now = Date.now()): Record<string, unknown> {
  const { db } = ctx, id = () => number(b.id, "Nummer", 1, Number.MAX_SAFE_INTEGER);
  switch (b.action) {
    case "equipment": {
      // The gym keeps what is missing, home keeps what is there.
      const home = b.home !== undefined, list = home ? b.home : b.off;
      if (!Array.isArray(list) || list.some((k) => typeof k !== "string" || !Object.hasOwn(EQUIPMENT, k))) return fail("Onbekend apparaat");
      db.prepare("INSERT INTO app_setting(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
        .run(home ? "strength_home" : "strength_unavailable", JSON.stringify([...new Set(list)]), now);
      return { ok: true };
    }
    case "template": {
      const t = fromTemplate(db, b.key, ctx.settings.language);
      return { id: createProgram(db, t.name, t.days, "own", null, now, t.kind) };
    }
    case "program": {
      const name = text(b.name, "Naam", 60, true)!, days = parseDays(db, b.days);
      if (b.kind !== undefined && b.kind !== "program" && b.kind !== "short") return fail("Onbekende training");
      if (b.id == null) return { id: createProgram(db, name, days, "own", null, now, b.kind ?? "program") };
      const old = programById(db, id());
      if (old.version !== b.version) return fail("Dit programma is intussen gewijzigd. Open het opnieuw.", 409);
      newVersion(db, old.id, name, days, "own", null, now);
      return { id: old.id };
    }
    case "activate": {
      const p = programById(db, id());
      if (p.kind === "short") return fail("Een losse training staat naast je programma");
      db.prepare("UPDATE strength_program SET active=0 WHERE active=1").run();
      db.prepare("UPDATE strength_program SET active=1,updated_at=? WHERE id=?").run(now, p.id);
      return { id: p.id };
    }
    case "removeProgram": {
      const p = programById(db, id());
      db.prepare("DELETE FROM strength_program WHERE id=?").run(p.id);
      return { ok: true };
    }
    case "restore": {
      const p = programById(db, id()), row = db.prepare("SELECT days_json d FROM strength_program_version WHERE program_id=? AND version=?").get(p.id, number(b.version, "Versie", 1, 1e6)) as { d: string } | undefined;
      if (!row) return fail("Deze versie bestaat niet meer", 404);
      newVersion(db, p.id, p.name, JSON.parse(row.d) as Day[], "own", null, now);
      return { id: p.id };
    }
    case "decide": {
      const p = [pendingProposal(db, "program"), pendingProposal(db, "short")].find((x) => x && x.id === b.id);
      if (!p || typeof b.accept !== "boolean") return fail("Dit voorstel is niet meer actueel", 409);
      // `once`: the owner starts this session right away and does not keep it.
      if (b.once !== undefined && (b.once !== true || p.kind !== "short" || p.programId !== null)) return fail("Alleen een nieuwe losse training kun je meteen starten");
      if (b.accept && !b.once) {
        const days = parseDays(db, p.days);
        if (p.programId === null) createProgram(db, p.name, days, "coach", p.reason, now, p.kind);
        else { newVersion(db, p.programId, p.name, days, "coach", p.reason, now); if (p.kind === "program") changeStrength(ctx, { action: "activate", id: p.programId }, now); }
      }
      db.prepare("UPDATE strength_proposal SET status=?,decided_at=? WHERE id=?").run(b.accept ? "accepted" : "rejected", now, p.id);
      return { ok: true };
    }
    case "exercise": return { key: saveExercise(db, b, now) };
    case "removeExercise": {
      const e = library(db).get(String(b.key));
      if (!e?.own) return fail("Alleen eigen oefeningen kun je verwijderen");
      const used = [activeProgram(db), ...shortPrograms(db)].some((p) => p?.days.some((d) => d.items.some((i) => i.exercise === e.key)));
      if (used) return fail("Haal deze oefening eerst uit je programma of losse training");
      db.prepare("UPDATE strength_exercise SET custom_json=json_set(custom_json,'$.removed',json('true')),updated_at=? WHERE key=?").run(now, e.key);
      return { ok: true };
    }
    case "session": return { id: saveSession(db, b, now) };
    case "rate": {
      const s = sessions(db).find((x) => x.id === b.id) ?? fail("Deze training bestaat niet meer", 404), value = thumbOf(b.value);
      const by: Record<string, unknown> = { ...s.thumbs.by };
      if (b.exercise != null) {
        if (!s.sets.some((x) => x.exercise === b.exercise)) return fail("Deze oefening zat niet in deze training");
        by[String(b.exercise)] = value;
      }
      const next = parseThumbs({ all: b.exercise == null ? value : s.thumbs.all ?? null, by }, library(db));
      db.prepare("UPDATE strength_session SET thumbs_json=?,updated_at=? WHERE id=?").run(JSON.stringify(next), now, s.id);
      return { thumbs: next };
    }
    case "game": return changeGame(db, b, toLocal(now, ctx.tz).date, now);
    case "removeSession": {
      if (!db.prepare("DELETE FROM strength_session WHERE id=?").run(id()).changes) return fail("Deze training bestaat niet meer", 404);
      return { ok: true };
    }
    case "dismiss": {
      const seen = dismissed(db), brake = strengthBrakes(ctx, now).find((x) => x.key === b.key) ?? fail("Deze melding is er niet meer", 409);
      if (brake.level === "stop") return fail("Deze melding blijft staan zolang ze geldt");
      const keep = Object.fromEntries(Object.entries({ ...seen, [brake.key]: now }).filter(([, at]) => at > now - 60 * 24 * HOUR));
      db.prepare("INSERT INTO app_setting(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at").run(DISMISSED, JSON.stringify(keep), now);
      return { ok: true };
    }
    case "link": {
      const session = id(), none = b.activityId === null;
      if (!db.prepare("SELECT 1 FROM strength_session WHERE id=?").get(session)) return fail("Deze training bestaat niet meer", 404);
      db.prepare("UPDATE strength_session SET activity_id=?,link=?,updated_at=? WHERE id=?").run(none ? null : activityFor(db, b.activityId, session), none ? "none" : "manual", now, session);
      return { ok: true };
    }
    default: return fail("Onbekende actie");
  }
}

/** Own note, video link and weight step with any exercise, or an own exercise. */
function saveExercise(db: Db, b: Record<string, unknown>, now: number): string {
  only(b, ["action", "key", "note", "video", "step", "custom"]);
  const note = text(b.note, "Notitie", 300), video = text(b.video, "Link", 300);
  const step = optional(b.step, "Stap", 0.25, 25, false);
  if (video !== null) {
    let ok = false;
    try { const u = new URL(video); ok = u.protocol === "https:" && !u.username; } catch { /* refused below */ }
    if (!ok) return fail("Een link begint met https://");
  }
  let custom: string | null = null;
  const old = b.key == null ? null : (library(db).get(String(b.key)) ?? fail("Onbekende oefening"));
  if (b.custom != null) {
    if (!isObject(b.custom) || (old && !old.own)) return fail("Deze oefening kun je niet wijzigen");
    const c = b.custom;
    only(c, ["name", "muscle", "also", "needs", "load", "step"]);
    const muscle = (v: unknown) => MUSCLES.find((m) => m === v) ?? fail("Kies een spiergroep");
    const array = (v: unknown) => (v === undefined ? [] : Array.isArray(v) && v.length <= 6 ? v : fail("Ongeldige keuze"));
    const own: Own = { name: text(c.name, "Naam", 60, true)!, muscle: muscle(c.muscle), also: array(c.also).map(muscle), load: LOADS.find((l) => l === c.load) ?? fail("Kies hoe je deze oefening telt"),
      needs: array(c.needs).map((k) => (typeof k === "string" && Object.hasOwn(EQUIPMENT, k) ? k : fail("Onbekend apparaat"))), step: number(c.step ?? 2.5, "Stap", 0, 25, false) };
    // How it is counted decides how earlier sets are read, so that stays as it was.
    if (old && old.load !== own.load && db.prepare("SELECT 1 FROM strength_set WHERE exercise=?").get(old.key)) return fail("Er zijn al sets gelogd, dus de manier van tellen kan niet meer veranderen");
    custom = JSON.stringify(own);
  } else if (!old) return fail("Onbekende oefening");
  const key = old?.key ?? "own" + (Number(db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(key,4) AS INTEGER)),0) n FROM strength_exercise WHERE custom_json IS NOT NULL").get()!.n) + 1);
  db.prepare(`INSERT INTO strength_exercise(key,custom_json,note,video,step,updated_at) VALUES(?,?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET custom_json=COALESCE(excluded.custom_json,custom_json),note=excluded.note,video=excluded.video,step=excluded.step,updated_at=excluded.updated_at`).run(key, custom, note, video, step, now);
  return key;
}

// ---------- other parts of the app ----------

/** Logged sessions as rows of equal sets, next to the older single entries, for the coach analyses and Kompas. */
export function strengthRows(db: Db, tz: string, from: string, to: string): Row<"strength">[] {
  const lang = getSettings(db).language, all = library(db), list = sessions(db, localStartUtc(from, tz), localStartUtc(to, tz)).filter((s) => s.end !== null), links = matched(db, list, lang);
  const logged = list.flatMap((s) => {
    const groups = new Map<string, Row<"strength">>();
    for (const x of work(s)) {
      const e = all.get(x.exercise);
      if (!e || x.reps === null) continue;
      const kg = e.load === "help" ? 0 : (x.kg ?? 0) * (e.load === "hand" ? 2 : 1), id = `${x.exercise}|${kg}|${x.reps}`, g = groups.get(id);
      if (g) g.values = { ...g.values, sets: g.values.sets! + 1 };
      // Negative numbers keep these apart from the ids of the single entries.
      else groups.set(id, { id: -(s.id * 1000 + groups.size), kind: "strength", date: toLocal(s.start, tz).date, activityId: links.get(s.id)?.id ?? null, planId: null, revision: s.start,
        values: { exercise: word(e.name, lang), muscle: word(MUSCLE_NAMES[e.muscle], lang), sets: 1, reps: x.reps, kg, ...(s.effort ? { rpe: s.effort } : {}) } });
    }
    return [...groups.values()];
  });
  return [...readRows(db, "strength", from, to), ...logged].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export const thumbWord = (v: Thumb) => (v === 1 ? "up" : "down");
/** For the coach: what was planned and done per session, and per exercise how it develops. */
export function strengthReview(ctx: Ctx, count: number, now = Date.now()) {
  const { db, tz } = ctx, lang = ctx.settings.language, all = library(db), today = toLocal(now, tz).date, from = localStartUtc(addDays(monday(today), -7 * (count - 1)), tz);
  const everything = sessions(db).filter((s) => s.end !== null), list = everything.filter((s) => s.start >= from), links = matched(db, list, lang), prs = records(everything, all), progress = strengthProgress(ctx, count, now), apart = separate(db);
  const readings = list.length ? loadReadings(db, list[0]!.start - HOUR, list.at(-1)!.end! + 7 * HOUR) : [];
  return {
    today, loadWarnings: strengthBrakes(ctx, now, true), illnessLoggedNow: illness(ctx, now).ill, illnessEndedAt: ((t) => t && new Date(t).toISOString())(illness(ctx, now).recoveredAt), weeks: progress.weeks,
    sessions: list.slice(-40).map((s) => {
      const w = links.get(s.id), g = workoutGlucose(readings, s.start, s.end!, lang);
      return { ref: "strength-session:" + s.id, ...summary(s, all, tz, w, prs.get(s.id) ?? []), start: new Date(s.start).toISOString(), end: new Date(s.end!).toISOString(), programDay: s.day, ...(apart(s) ? { shortSession: true } : {}), ...(s.thumbs.all ? { userThumb: thumbWord(s.thumbs.all) } : {}), ...(s.thumbs.by ? { exerciseThumbs: Object.fromEntries(Object.entries(s.thumbs.by).map(([k, v]) => [k, thumbWord(v)])) } : {}), userNote: s.note, painfulExercises: s.pain,
        workout: w ? { ref: workoutRef(w.provider, w.id), sport: w.sport, avgHr: w.avgHr, maxHr: w.maxHr, energyKcal: w.energyKcal, peakTrainingEffect: w.pte, recoveryTimeH: w.recoveryTimeH } : null,
        glucoseMmolL: { start: g.start, end: g.end, lowestDuring: g.lowestDuring, lowestAfter6h: g.lowestAfter6h },
        planned: s.plan.map(({ exercise, sets, min, max }) => ({ exercise, sets, min, max })),
        done: [...new Set(s.sets.map((x) => x.exercise))].map((exercise) => ({ exercise, sets: work(s, exercise).map(({ kg, reps, seconds, rir }) => ({ kg, ...(seconds === null ? { reps } : { seconds }), ...(rir === null ? {} : { rir }) })) })) };
    }),
    exercises: progress.exercises.map(({ key, name, load, points }) => ({ exercise: key, name, load, sessions: points.length, first: points[0], latest: points.at(-1), highest: load === "help" ? Math.min(...points.map((p) => p.value)) : Math.max(...points.map((p) => p.value)) })),
    records: progress.records,
    ...((g) => (g ? { motivation: { weekGoal: g.goal, trainingDaysThisWeek: g.week.days, weekOff: g.week.state === "off", streakWeeks: g.streak, bestStreakWeeks: g.best, monthlyChallenge: g.challenge, badges: g.badges.length } } : {}))(play(ctx, everything, all, now)),
  };
}
export const strengthState = (db: Db, lang: Lang) => {
  const program = activeProgram(db), proposal = pendingProposal(db, "program"), shortProposal = pendingProposal(db, "short");
  return { program, proposal, shortProposal, shorts: shortPrograms(db), exercises: catalogue(db, lang).filter((e) => !e.hidden), unavailable: [...off(db)], home: [...atHome(db)] };
};
