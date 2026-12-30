import type { Db } from "./db.ts";
import type { Ctx } from "./analytics/dashboard.ts";
import { DAY_MIN_COVERAGE, TIR_TARGET } from "./analytics/dashboard.ts";
import { coverage, sensorWindow } from "./analytics/compute.ts";
import { loadResolvedReadings, type Reading } from "./analytics/events.ts";
import { HOUR, MIN, median, sliceAt } from "./analytics/reactions.ts";
import { addDays, dateRange, daysBetween, isDate, localStartUtc, toLocal } from "./analytics/time.ts";
import { careOverview, CHECKS } from "./care.ts";
import { factorEvents } from "./factor-context.ts";
import { cleanText } from "./journal.ts";
import { RefDataError } from "./reference.ts";
import { listWorkouts } from "./wellness.ts";

/**
 * Life around diabetes: things to look forward to, supplies, an emergency card and what went well.
 * A plan is prepared, enjoyed and looked back on, and what was learnt comes back with the next plan of the
 * same kind. Glidepath repeats the owner's own notes, agreements and measurements, and gives no advice on
 * insulin or treatment (docs/life.md).
 */
export const PLAN_KINDS = ["dinner", "party", "active", "trip", "busy", "other"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const HIGHLIGHT_PERIODS = ["week", "month", "year"] as const;
const DAY = 24 * HOUR;
/** Days looked back for "a usual day at this time", and how many of them are needed to say anything. */
const USUAL_DAYS = 28, USUAL_MIN = 5;
/** Alcohol and exercise can lower glucose until long after, so the hours after a plan are shown as well. */
const AFTER = 12 * HOUR;
const REVIEW_DAYS = 14, SOON_DAYS = 7;

interface Item { text: string; done: boolean }
export interface Plan {
  id: number; kind: PlanKind; title: string; start: number; end: number; allDay: boolean; items: Item[];
  joy: number | null; worked: string | null; nextTime: string | null; reviewedAt: number | null;
}

const fail = (message: string, status = 400): never => {
  throw new RefDataError(message, status);
};

function plans(db: Db): Plan[] {
  const rows = db.prepare(`SELECT id,kind,title,start_utc start,end_utc end,all_day allDay,items_json items,joy,worked,next_time nextTime,
    reviewed_at reviewedAt FROM life_plan ORDER BY start_utc,id`).all() as unknown as (Omit<Plan, "items" | "allDay"> & { items: string; allDay: number })[];
  return rows.map((r) => ({ ...r, allDay: r.allDay === 1, items: JSON.parse(r.items) as Item[] }));
}

// ---------- what the sensor saw ----------

/** Share in range, lowest and highest over [from, to), or null when too little was measured to say anything. */
function measured(rows: Reading[], from: number, to: number, s: Ctx["settings"], now: number) {
  const rs = sliceAt(rows, from, to);
  if (!rs.length || to > now) return null;
  const enough = to - from <= DAY ? sensorWindow(rs, from, to).adequate : (coverage(rs, from, to, now).share ?? 0) >= DAY_MIN_COVERAGE;
  if (!enough) return null;
  let low = rs[0]!, high = rs[0]!, inside = 0;
  for (const r of rs) {
    if (r.v < low.v) low = r;
    if (r.v > high.v) high = r;
    if (r.v >= s.low && r.v <= s.high) inside++;
  }
  return { tir: inside / rs.length, min: low.v, max: high.v, belowLow: low.v < s.low };
}

/** The same hours on the 28 days before, without days with another plan or logged illness. */
function usual(ctx: Ctx, plan: Plan, all: Plan[], now: number) {
  const { db, tz, settings } = ctx, length = plan.end - plan.start;
  if (length > DAY || plan.allDay) return null;
  const { date, minute } = toLocal(Math.min(plan.start, now), tz), clock = toLocal(plan.start, tz).minute;
  const first = addDays(date, -USUAL_DAYS), rows = loadResolvedReadings(db, localStartUtc(first, tz), localStartUtc(date, tz, minute) + DAY).readings;
  const ill = factorEvents(db, tz, localStartUtc(first, tz), now, now).filter((f) => f.code === "illness");
  const days = dateRange(first, date).flatMap((d) => {
    const from = localStartUtc(d, tz, clock), to = from + length;
    if (all.some((p) => p.start < to && p.end > from) || ill.some((f) => f.start < to && (f.end ?? f.start + 1) > from)) return [];
    return measured(rows, from, to, settings, now) ?? [];
  });
  if (days.length < USUAL_MIN) return { n: days.length, need: USUAL_MIN, tir: null, min: null, max: null, lows: 0 };
  return {
    n: days.length, need: USUAL_MIN, tir: median(days.map((d) => d.tir)), min: median(days.map((d) => d.min)), max: median(days.map((d) => d.max)),
    lows: days.filter((d) => d.belowLow).length,
  };
}

function lookBack(ctx: Ctx, p: Plan, now: number) {
  const rows = loadResolvedReadings(ctx.db, p.start, Math.min(p.end + AFTER, now)).readings;
  return {
    during: measured(rows, p.start, p.end, ctx.settings, now),
    after: p.end - p.start <= DAY ? measured(rows, p.end, p.end + AFTER, ctx.settings, now) : null,
  };
}

// ---------- supplies ----------

interface SupplyRow { id: number; name: string; count: number; countedOn: string; lastsDays: number; orderDays: number }
function supplies(db: Db, today: string) {
  const rows = db.prepare("SELECT id,name,count,counted_on countedOn,lasts_days lastsDays,order_days orderDays FROM supply").all() as unknown as SupplyRow[];
  return rows.map((r) => {
    const total = r.count * r.lastsDays, daysLeft = Math.max(0, Math.floor(total - daysBetween(r.countedOn, today) + 1e-9));
    const runsOut = addDays(r.countedOn, Math.floor(total + 1e-9)), orderBy = addDays(runsOut, -r.orderDays);
    return {
      ...r, daysLeft, runsOut, orderBy, left: Math.max(0, r.count - daysBetween(r.countedOn, today) / r.lastsDays),
      state: daysLeft === 0 ? ("empty" as const) : orderBy <= today ? ("order" as const) : ("ok" as const),
    };
  }).sort((a, b) => a.daysLeft - b.daysLeft || a.id - b.id);
}

/** What a trip takes, once and doubled, against what is expected to be left on the day of departure. */
function tripNeeds(p: Plan, stock: ReturnType<typeof supplies>, today: string, tz: string) {
  const leave = toLocal(p.start, tz).date, days = Math.max(1, daysBetween(leave, toLocal(p.end - 1, tz).date) + 1);
  const wait = Math.max(0, daysBetween(today, leave));
  return stock.map((s) => {
    const need = Math.ceil(days / s.lastsDays - 1e-9), left = Math.max(0, s.left - wait / s.lastsDays);
    return { id: s.id, name: s.name, need, double: need * 2, left, state: left + 1e-9 < need ? "short" : left + 1e-9 < need * 2 ? "tight" : "enough" };
  });
}

// ---------- emergency card and own agreements ----------

const CARD_KEY = "life_card";
const CARD_TEXT = { name: 80, treatment: 200, allergies: 200, contactName: 80, contactPhone: 30 } as const;
/** Agreements made with the care team, in the owner's own words. Glidepath never fills these in. */
export const AGREEMENTS = ["low", "sick", "active", "party", "trip"] as const;
type CardText = keyof typeof CARD_TEXT;
export interface LifeCard { fields: Partial<Record<CardText, string>>; insulin: boolean; agreements: Partial<Record<(typeof AGREEMENTS)[number], string>> }

export function lifeCard(db: Db): LifeCard {
  const row = db.prepare("SELECT value_json v FROM app_setting WHERE key=?").get(CARD_KEY) as { v: string } | undefined;
  return row ? (JSON.parse(row.v) as LifeCard) : { fields: {}, insulin: false, agreements: {} };
}

function saveCard(db: Db, b: Record<string, unknown>, now: number) {
  const read = <K extends string>(raw: unknown, limits: Record<K, number>): Partial<Record<K, string>> => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw) || Object.keys(raw).some((k) => !Object.hasOwn(limits, k))) return fail("Onbekend veld");
    const out: Partial<Record<K, string>> = {};
    for (const [k, v] of Object.entries(raw) as [K, unknown][]) {
      const s = cleanText(v);
      if (s.length > limits[k]) return fail(`Tekst is langer dan ${limits[k]} tekens`);
      if (s) out[k] = s;
    }
    return out;
  };
  const fields = read(b.fields, CARD_TEXT), agreements = read(b.agreements, { low: 600, sick: 600, active: 600, party: 600, trip: 600 });
  if (fields.contactPhone && !/^\+?[\d ()-]{6,}$/.test(fields.contactPhone)) return fail("Vul een geldig telefoonnummer in");
  if (typeof b.insulin !== "boolean") return fail("Ongeldige keuze");
  db.prepare("INSERT INTO app_setting(key,value_json,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
    .run(CARD_KEY, JSON.stringify({ fields, insulin: b.insulin, agreements } satisfies LifeCard), now);
}

// ---------- screens ----------

export function lifeOverview(ctx: Ctx, now = Date.now()) {
  const { db, tz } = ctx, today = toLocal(now, tz).date, all = plans(db), stock = supplies(db, today), card = lifeCard(db);
  const past = all.filter((p) => p.end <= now).reverse().slice(0, 40).map((p) => ({ ...p, ...lookBack(ctx, p, now), usual: usual(ctx, p, all, now) }));
  return {
    today, now, timeZone: tz, low: ctx.settings.low, high: ctx.settings.high,
    upcoming: all.filter((p) => p.end > now).map((p) => ({
      ...p, usual: usual(ctx, p, all, now),
      before: past.filter((x) => x.kind === p.kind && x.reviewedAt !== null).slice(0, 3),
      supplies: p.kind === "trip" ? tripNeeds(p, stock, today, tz) : [],
      agreement: (AGREEMENTS as readonly string[]).includes(p.kind) ? (card.agreements[p.kind as "trip"] ?? null) : null,
    })),
    past,
    /** The list of the latest plan per kind, including what was added to it, to start the next one with. */
    lists: Object.fromEntries(PLAN_KINDS.flatMap((k) => { const last = all.filter((p) => p.kind === k && p.items.length).at(-1); return last ? [[k, last.items.map((i) => i.text)]] : []; })),
    supplies: stock, card,
  };
}

export function lifeToday(ctx: Ctx, now = Date.now()) {
  const { db, tz } = ctx, today = toLocal(now, tz).date, all = plans(db);
  const next = all.find((p) => p.end > now && p.start < localStartUtc(addDays(today, SOON_DAYS + 1), tz)) ?? null;
  const review = all.findLast((p) => p.end <= now && p.end > now - REVIEW_DAYS * DAY && p.reviewedAt === null) ?? null;
  const ill = factorEvents(db, tz, now - 1, now + 1, now).some((f) => f.code === "illness" && f.start <= now);
  return {
    today, now, timeZone: tz,
    next: next && { id: next.id, kind: next.kind, title: next.title, start: next.start, allDay: next.allDay, open: next.items.filter((i) => !i.done).length, items: next.items.length },
    review: review && { id: review.id, title: review.title },
    supplies: supplies(db, today).filter((s) => s.state !== "ok").map(({ id, name, daysLeft, state }) => ({ id, name, daysLeft, state })),
    ill, sick: ill ? (lifeCard(db).agreements.sick ?? null) : null,
    spark: spark(ctx, today, now),
  };
}

/** One true, positive fact about last night or yesterday, or nothing. */
function spark(ctx: Ctx, today: string, now: number) {
  const { db, tz, settings: s } = ctx, yesterday = addDays(today, -1), from = localStartUtc(yesterday, tz), midnight = localStartUtc(today, tz);
  const rows = loadResolvedReadings(db, from, now).readings;
  if (measured(rows, midnight, localStartUtc(today, tz, 360), s, now)?.tir === 1) return { key: "night" };
  const day = measured(rows, from, midnight, s, now);
  if (day && !day.belowLow && day.tir >= 0.9) return { key: "day", tir: day.tir };
  const minutes = listWorkouts(db, from, midnight).reduce((a, w) => a + w.durationMin, 0);
  return minutes >= 20 ? { key: "active", minutes: Math.round(minutes) } : null;
}

/** What went well in a period. Counts and records only; every count carries what it is out of. */
export function highlights(ctx: Ctx, period: (typeof HIGHLIGHT_PERIODS)[number], now = Date.now()) {
  const { db, tz, settings: s } = ctx, today = toLocal(now, tz).date;
  const from = period === "week" ? addDays(today, -6) : period === "month" ? addDays(today, -29) : today.slice(0, 4) + "-01-01";
  const start = localStartUtc(from, tz), rows = loadResolvedReadings(db, start, now + 1).readings;
  const days: { date: string; tir: number; belowLow: boolean }[] = [];
  let nights = 0, calmNights = 0;
  for (const date of dateRange(from, addDays(today, 1))) {
    const a = localStartUtc(date, tz), b = localStartUtc(addDays(date, 1), tz);
    const night = measured(rows, a, localStartUtc(date, tz, 360), s, now), day = measured(rows, a, b, s, now);
    if (night) { nights++; if (night.tir === 1) calmNights++; }
    if (day) days.push({ date, tir: day.tir, belowLow: day.belowLow });
  }
  // Longest stretch in range. A gap in the measurements ends it: what was not measured is not claimed.
  let longest: { from: number; to: number } | null = null, run: { from: number; to: number } | null = null;
  for (const r of rows) {
    if (r.v < s.low || r.v > s.high) { run = null; continue; }
    run = run && r.t - run.to <= 45 * MIN ? { from: run.from, to: r.t } : { from: r.t, to: r.t };
    if (!longest || run.to - run.from > longest.to - longest.from) longest = run;
  }
  const best = days.filter((d) => !d.belowLow).reduce<(typeof days)[number] | null>((a, d) => (!a || d.tir > a.tir ? d : a), null);
  const work = listWorkouts(db, start, now + 1, s.language), far = work.reduce<(typeof work)[number] | null>((a, w) => (!a || w.durationMin > a.durationMin ? w : a), null);
  const felt = db.prepare(`SELECT occurred_utc t, json_extract(data_json,'$.score') score FROM journal_entry
    WHERE kind='wellbeing' AND deleted_at IS NULL AND occurred_utc>=? AND occurred_utc<=?`).all(start, now) as { t: number; score: number | null }[];
  const feltDays = new Set(felt.filter((x) => x.score != null).map((x) => toLocal(x.t, tz).date)), goodDays = new Set(felt.filter((x) => (x.score ?? 0) >= 4).map((x) => toLocal(x.t, tz).date));
  return {
    period, from, to: today,
    measuredDays: days.length, goalDays: days.filter((d) => d.tir > TIR_TARGET && !d.belowLow).length, noLowDays: days.filter((d) => !d.belowLow).length,
    nights, calmNights, best: best && best.tir > TIR_TARGET ? { date: best.date, tir: best.tir } : null,
    longest: longest && longest.to - longest.from >= 12 * HOUR ? { ...longest, hours: (longest.to - longest.from) / HOUR } : null,
    sport: work.length ? { count: work.length, hours: work.reduce((a, w) => a + w.durationMin, 0) / 60, km: work.reduce((a, w) => a + (w.distanceKm ?? 0), 0),
      longest: { label: far!.label, minutes: far!.durationMin, date: toLocal(far!.startUtc, tz).date } } : null,
    felt: feltDays.size ? { good: goodDays.size, days: feltDays.size } : null,
    moments: plans(db).filter((p) => p.end > start && p.end <= now && (p.joy ?? 0) >= 4).reverse().map((p) => ({ id: p.id, title: p.title, joy: p.joy!, date: toLocal(p.start, tz).date })),
  };
}

// ---------- changes ----------

const number = (v: unknown, min: number, max: number, label: string): number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fail(`${label} moet tussen ${min} en ${max} liggen`);
const text = (v: unknown, max: number, label: string): string => {
  const s = cleanText(v);
  return s && s.length <= max ? s : fail(`${label}: vul een tekst van maximaal ${max} tekens in`);
};
const optional = (v: unknown): string | null => {
  const s = cleanText(v) || null;
  return s && s.length > 400 ? fail("Tekst is langer dan 400 tekens") : s;
};
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function items(v: unknown): string {
  if (!Array.isArray(v) || v.length > 40) return fail("De lijst heeft maximaal 40 regels");
  return JSON.stringify(v.map((x: unknown) => {
    const i = x as Partial<Item> | null;
    return { text: text(i?.text, 120, "Lijst"), done: i?.done === true } satisfies Item;
  }));
}

function window(b: Record<string, unknown>, tz: string, today: string) {
  const { date, until } = b, time = b.time || null, untilTime = b.untilTime || null;
  if (typeof date !== "string" || !isDate(date) || date < addDays(today, -90) || date > addDays(today, 730)) return fail("Kies een datum van maximaal 90 dagen terug en twee jaar vooruit");
  if (typeof until !== "string" || !isDate(until) || until < date || daysBetween(date, until) > 90) return fail("Het einde ligt na het begin, hooguit 90 dagen later");
  if ((time === null) !== (untilTime === null)) return fail("Vul een begin- en eindtijd in, of laat beide leeg");
  if (time === null) return { start: localStartUtc(date, tz), end: localStartUtc(addDays(until, 1), tz), allDay: 1 };
  if (typeof time !== "string" || typeof untilTime !== "string" || !TIME.test(time) || !TIME.test(untilTime)) return fail("Ongeldige tijd");
  const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const start = localStartUtc(date, tz, minutes(time)), end = localStartUtc(until, tz, minutes(untilTime));
  return end > start ? { start, end, allDay: 0 } : fail("Het einde ligt na het begin");
}

const FIELDS: Record<string, string[]> = {
  plan: ["id", "kind", "title", "date", "time", "until", "untilTime", "items"], items: ["id", "items"], review: ["id", "joy", "worked", "nextTime"], removePlan: ["id"],
  supply: ["id", "name", "count", "lastsDays", "orderDays"], received: ["id", "count"], removeSupply: ["id"], card: ["fields", "insulin", "agreements"],
};

export function changeLife(ctx: Ctx, body: Record<string, unknown>, now = Date.now()): { id: number | null } {
  const { db, tz } = ctx, { action, ...b } = body, today = toLocal(now, tz).date;
  if (typeof action !== "string" || !Object.hasOwn(FIELDS, action)) return fail("Ongeldige keuze");
  if (Object.keys(b).some((k) => !FIELDS[action]!.includes(k))) return fail("Onbekend veld");
  const known = (table: "life_plan" | "supply"): number => {
    if (typeof b.id !== "number" || !Number.isSafeInteger(b.id) || !db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(b.id)) return fail("Niet gevonden", 404);
    return b.id;
  };
  switch (action) {
    case "plan": {
      if (!PLAN_KINDS.includes(b.kind as PlanKind)) return fail("Kies een soort");
      const w = window(b, tz, today), title = text(b.title, 80, "Titel"), list = items(b.items);
      if (b.id == null) return { id: Number(db.prepare("INSERT INTO life_plan(kind,title,start_utc,end_utc,all_day,items_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(b.kind as string, title, w.start, w.end, w.allDay, list, now, now).lastInsertRowid) };
      const id = known("life_plan");
      db.prepare("UPDATE life_plan SET kind=?,title=?,start_utc=?,end_utc=?,all_day=?,items_json=?,updated_at=? WHERE id=?").run(b.kind as string, title, w.start, w.end, w.allDay, list, now, id);
      return { id };
    }
    case "items": {
      const id = known("life_plan");
      db.prepare("UPDATE life_plan SET items_json=?,updated_at=? WHERE id=?").run(items(b.items), now, id);
      return { id };
    }
    case "review": {
      const id = known("life_plan"), joy = b.joy == null ? null : number(b.joy, 1, 5, "Je oordeel");
      if (joy !== null && !Number.isInteger(joy)) return fail("Kies 1 tot 5");
      if (plans(db).find((p) => p.id === id)!.end > now) return fail("Terugkijken kan als het voorbij is");
      db.prepare("UPDATE life_plan SET joy=?,worked=?,next_time=?,reviewed_at=?,updated_at=? WHERE id=?").run(joy, optional(b.worked), optional(b.nextTime), now, now, id);
      return { id };
    }
    case "supply": {
      const name = text(b.name, 60, "Naam"), count = number(b.count, 0, 10_000, "Aantal"), lasts = number(b.lastsDays, 0.01, 366, "Dagen per stuk"), order = number(b.orderDays, 0, 120, "Dagen vooraf");
      if (!Number.isInteger(order)) return fail("Vul hele dagen in");
      if (count * lasts > 3650) return fail("Deze voorraad gaat langer dan tien jaar mee. Controleer de getallen.");
      if (b.id == null) return { id: Number(db.prepare("INSERT INTO supply(name,count,counted_on,lasts_days,order_days,updated_at) VALUES(?,?,?,?,?,?)").run(name, count, today, lasts, order, now).lastInsertRowid) };
      const id = known("supply");
      db.prepare("UPDATE supply SET name=?,count=?,counted_on=?,lasts_days=?,order_days=?,updated_at=? WHERE id=?").run(name, count, today, lasts, order, now, id);
      return { id };
    }
    case "received": {
      const id = known("supply"), extra = number(b.count, 0.01, 10_000, "Aantal"), left = supplies(db, today).find((s) => s.id === id)!;
      if ((left.left + extra) * left.lastsDays > 3650) return fail("Deze voorraad gaat langer dan tien jaar mee. Controleer de getallen.");
      db.prepare("UPDATE supply SET count=?,counted_on=?,updated_at=? WHERE id=?").run(left.left + extra, today, now, id);
      return { id };
    }
    case "card":
      saveCard(db, b, now);
      return { id: null };
    default: {
      const table = action === "removePlan" ? "life_plan" : "supply", id = known(table);
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id);
      return { id };
    }
  }
}

// ---------- calendar ----------

const escape = (s: string) => s.replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");
/** RFC 5545: at most 75 octets per line; continuation lines start with a space. */
function fold(line: string): string {
  const out: string[] = [];
  let part = "", size = 0;
  for (const c of line) {
    const n = Buffer.byteLength(c);
    if (size + n > 74) { out.push(part); part = ""; size = 0; }
    part += c; size += n;
  }
  return [...out, part].join("\r\n ");
}

/**
 * One calendar event, so the phone can remind the owner. Only the title and time leave the app: the list,
 * notes and values stay here. Null when there is nothing to plan.
 */
export function lifeCalendar(ctx: Ctx, kind: string | null, id: string | null, now = Date.now()): string | null {
  const { db, tz, settings } = ctx, today = toLocal(now, tz).date, en = settings.language === "en";
  const day = (d: string) => d.replaceAll("-", ""), stamp = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const wholeDay = (from: string, to: string) => [`DTSTART;VALUE=DATE:${day(from)}`, `DTEND;VALUE=DATE:${day(to)}`];
  let title: string, when: string[], alarm: string;
  if (kind === "plan") {
    const p = plans(db).find((x) => String(x.id) === id);
    if (!p) return null;
    title = p.title;
    when = p.allDay ? wholeDay(toLocal(p.start, tz).date, toLocal(p.end, tz).date) : [`DTSTART:${stamp(p.start)}`, `DTEND:${stamp(p.end)}`];
    alarm = "-P1D";
  } else if (kind === "supply") {
    const s = supplies(db, today).find((x) => String(x.id) === id);
    if (!s) return null;
    const date = s.orderBy < today ? today : s.orderBy;
    title = (en ? "Order: " : "Bestellen: ") + s.name;
    when = wholeDay(date, addDays(date, 1));
    alarm = "PT9H";
  } else if (kind === "check" && (CHECKS as readonly (string | null)[]).includes(id)) {
    const c = careOverview(db, tz, now).checks.find((x) => x.item === id);
    if (!c?.next) return null;
    title = en ? { bloodUrine: "Blood and urine test", eyes: "Eye check", feet: "Foot check", review: "Check-up" }[c.item] : { bloodUrine: "Bloed- en urineonderzoek", eyes: "Oogcontrole", feet: "Voetcontrole", review: "Controle" }[c.item];
    when = wholeDay(c.next, addDays(c.next, 1));
    alarm = "-P7D";
  } else return null;
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Glidepath//NONSGML v1//EN", "BEGIN:VEVENT", `UID:${kind}-${id}@glidepath`, `DTSTAMP:${stamp(now)}`, ...when,
    `SUMMARY:${escape(title)}`, "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${escape(title)}`, `TRIGGER:${alarm}`, "END:VALARM", "END:VEVENT", "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
