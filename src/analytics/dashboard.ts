import { activeMinutesIn, listWorkouts } from "../wellness.ts";
import type { Db } from "../db.ts";
import { DEFAULT_SETTINGS, type Settings } from "../settings.ts";
import { listMeals, type UseKind } from "../reference.ts";
import { suggestMeal } from "../logbook.ts";
import { analyseEvents, coverage, DAY_PARTS, dayRows, eventTotals, glucoseStats, halfHourProfile, SLOT_MS, type DayPart, type DayRow, type EventView, type GlucoseStats, type ProfileBlock } from "./compute.ts";
import { LIBRE_MATCH_MS, lastReadingUtc, loadEvents, loadResolvedReadings, type Reading } from "./events.ts";
import { addDays, addMonths, dateRange, daysBetween, isDate, localStartUtc, toLocal, weekday } from "./time.ts";
import { fmtDayMonth, fmtGlucose, fmtGlucoseDelta, fmtNum, fmtPct, fmtSigned, glucoseUnitLabel, tr, type MessageKey, type Params } from "../i18n.ts";
import { isWatch } from "../wearables/providers.ts";

export const PERIOD_KINDS = ["day", "week", "month", "last7", "last14", "last28", "last30", "last90"] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

export interface Period {
  kind: PeriodKind;
  anchor: string;
  start: string;
  /** Exclusive. */
  end: string;
  days: number;
  prevStart: string;
}

/** Same periods as the Excel dashboard ("Weergave" + "Datum"). */
export function resolvePeriod(kind: PeriodKind, anchor: string): Period {
  let start: string, end: string;
  switch (kind) {
    case "day": start = anchor; end = addDays(anchor, 1); break;
    case "week": start = addDays(anchor, 1 - weekday(anchor)); end = addDays(start, 7); break;
    case "month": start = `${anchor.slice(0, 8)}01`; end = addMonths(start, 1); break;
    default: {
      const n = Number(kind.slice(4));
      end = addDays(anchor, 1);
      start = addDays(end, -n);
    }
  }
  const days = daysBetween(start, end);
  return { kind, anchor, start, end, days, prevStart: kind === "month" ? addMonths(start, -1) : addDays(start, -days) };
}

/** Request context. Language and glucose unit travel in settings (settings.language, settings.glucoseUnit). */
export interface Ctx {
  db: Db;
  tz: string;
  settings: Settings;
  liveIntervalMin?: number;
}

export function insulinUseLookup(db: Db): (name: string) => UseKind | null {
  const types = db.prepare("SELECT name, use_kind AS u FROM insulin_type").all() as { name: string; u: UseKind }[];
  return (name: string) => {
    const l = name.toLowerCase().trim();
    if (!l) return null;
    const hit = types.find((t) => t.name.toLowerCase().split(/\s*\/\s*/).some((n) => l.includes(n) || n.includes(l)));
    if (hit) return hit.u;
    if (/basa|lang|long/.test(l)) return "basal";
    if (/snel|rapid|bolus|maaltijd|correctie/.test(l)) return "bolus";
    return null;
  };
}

export function defaultAnchor(ctx: Ctx, now = Date.now()): string {
  const last = lastReadingUtc(ctx.db);
  return toLocal(last ?? now, ctx.tz).date;
}

interface Loaded {
  readings: Reading[];
  events: EventView[];
  /** Sensor slots left out because sources disagree (GP-009). */
  conflicts: number;
}

/** Readings and analysed events for [start, end), with margin so windows at the edges are complete. */
export function loadRange(ctx: Ctx, start: string, end: string): Loaded & { fromUtc: number; toUtc: number } {
  const fromUtc = localStartUtc(start, ctx.tz);
  const toUtc = localStartUtc(end, ctx.tz);
  const marginMs = (ctx.settings.windowHours + 3) * 3_600_000;
  const resolved = loadResolvedReadings(ctx.db, fromUtc - marginMs, toUtc + marginMs);
  const readings = resolved.readings;
  // Events after the end too, so a meal just after the period still marks an overlap (GP-013).
  const raw = loadEvents(ctx.db, ctx.tz, fromUtc - Math.max(marginMs,LIBRE_MATCH_MS), toUtc + Math.max(LIBRE_MATCH_MS,ctx.settings.overlapHours * 3_600_000), {
    includeLibre: ctx.settings.includeLibreCarbsInsulin,
    lunchWalkMinutes: ctx.settings.lunchWalkMinutes,
    insulinUse: insulinUseLookup(ctx.db),
    lang: ctx.settings.language,
  });
  const meals = listMeals(ctx.db);
  const events = analyseEvents(raw, readings, ctx.settings, ctx.tz)
    .filter((e) => e.t >= fromUtc && e.t < toUtc)
    .map((e) => {
      if (e.source !== "libre" || (e.logEntryId !== null && e.carbs !== null) || e.kind !== "meal") return e;
      const suggested = suggestMeal(meals, ctx.settings, e.libreMealNote ?? e.description, e.localMinute);
      // Excel behaviour: with prefill on, the suggested meal's carbs count unless Libre already has a number.
      // When Libre values are switched off the user logs meals themselves, so nothing is prefilled (no double count).
      const prefill = ctx.settings.prefillMeals && ctx.settings.includeLibreCarbsInsulin && e.libreCarbs == null && suggested;
      const carbs = e.carbs ?? (prefill ? suggested.carbs : null);
      // A prefilled suggestion is an estimate, never a confirmed value (GP-005).
      const carbsQuality = e.carbs !== null ? (e.carbsQuality ?? "confirmed") : prefill ? "suggested" as const : null;
      return { ...e, suggested, carbs, carbsQuality };
    });
  return {
    readings: readings.filter((r) => r.t >= fromUtc && r.t < toUtc),
    events,
    conflicts: resolved.conflicts.filter((c) => c.t >= fromUtc && c.t < toUtc).length,
    fromUtc,
    toUtc,
  };
}

export interface Quality {
  /** Elapsed 15-minute slots in the period (future time excluded) and slots with a sensor value. */
  elapsedSlots: number;
  measuredSlots: number;
  /** Sensor slots left out because sources disagree. */
  conflicts: number;
  /** Requires sensor data, at least one closed local day and 70% of completed slots. */
  representative: boolean;
  standardBands: boolean;
  /** Why GMI is not shown, in the user's language (null when it is). */
  gmiReason: string | null;
  /** The period is still running (part of it lies in the future). */
  open: boolean;
}

export interface Dashboard {
  period: Period;
  source: "sensor" | "logboek" | "none";
  dataUntilUtc: number | null;
  stats: GlucoseStats;
  previous: { source: "sensor" | "logboek" | "none"; n: number; mean: number | null; inRange: number | null; representative: boolean };
  coverage: number | null;
  quality: Quality;
  totals: {
    carbs: number; carbsConfirmed: number; carbsEstimated: number; mealsWithoutCarbs: number;
    carbsKnownCount: number; carbsEstimateCount: number; carbsSuggestionCount: number; partialCount: number;
    insulinUncertain: boolean; bolus: number; basal: number; other: number; insulin: number; exerciseMin: number; estimatedExerciseMin: number;
  };
  fasting: { days: number; mean: number | null; first: number | null; last: number | null; firstDate: string | null; lastDate: string | null };
  basal: { days: number; first: number | null; last: number | null; firstDate: string | null; lastDate: string | null };
  meals: {
    n: number; assessed: number; bigPeaks: number; overlapping: number; insufficient: number;
    byPart: { part: DayPart; n: number; avgStart: number | null; avgRise: number | null }[];
  };
  exercise: { n: number; avgDrop: number | null };
  profile: ProfileBlock[];
  days: DayRow[];
  topRises: EventView[];
  events: EventView[];
  insights: string[];
  settings: Settings;
}

/** Consensus target for time in range: more than 70% (Battelino 2019). One rule for tiles and text (GP-010). */
export const TIR_TARGET = 0.7;
export const meetsTirTarget = (inRange: number): boolean => inRange > TIR_TARGET;
/** A day is ranked or compared only when closed and at least 70% measured. */
export const DAY_MIN_COVERAGE = 0.7;
/** GMI needs at least 14 days and 70% sensor coverage (Bergenstal 2018, Battelino 2019). */
export const GMI_MIN_DAYS = 14;

function sourceValues(l: Loaded): { source: Dashboard["source"]; values: number[] } {
  if (l.readings.length) return { source: "sensor", values: l.readings.map((r) => r.v) };
  const logged = l.events.map((e) => e.loggedGlucose).filter((v): v is number => v !== null);
  return logged.length ? { source: "logboek", values: logged } : { source: "none", values: [] };
}

const r = (x: number, d = 1): number => Math.round(x * 10 ** d) / 10 ** d;

/**
 * Numbers for any window up to now, for the home screen (2026-12-19): the last 24 hours, or
 * today from 00:00. Same sources and rules as the dashboard (resolved sensor values, else finger
 * pricks; moments analysed with their surroundings), but without period comparison or verdicts.
 */
export function buildWindow(ctx: Ctx, fromUtc: number, toUtc: number, now = Date.now()) {
  const end = Math.min(toUtc, now + 1);
  const first = toLocal(fromUtc, ctx.tz).date;
  const last = toLocal(end, ctx.tz).date;
  const l = loadRange(ctx, first, addDays(last, 1));
  const inWin = (t: number) => t >= fromUtc && t < end;
  const cur = { readings: l.readings.filter((x) => inWin(x.t)), events: l.events.filter((e) => inWin(e.t)), conflicts: 0 };
  const { source, values } = sourceValues(cur);
  const stats = glucoseStats(values, ctx.settings);
  const cov = coverage(cur.readings, fromUtc, end, now);
  return {
    fromUtc, toUtc, source, stats,
    quality: { elapsedSlots: cov.elapsed, measuredSlots: cov.measured, share: cov.share,
      representative: source === "sensor" && cov.share !== null && cov.share >= DAY_MIN_COVERAGE },
    totals: eventTotals(cur.events),
    events: cur.events,
  };
}

export function buildDashboard(ctx: Ctx, kind: PeriodKind, anchorIn?: string, now = Date.now()): Dashboard {
  const anchor = anchorIn && isDate(anchorIn) ? anchorIn : defaultAnchor(ctx, now);
  const period = resolvePeriod(kind, anchor);
  const s = ctx.settings;
  const cur = loadRange(ctx, period.start, period.end);
  const prev = loadRange(ctx, period.prevStart, period.start);
  const { source, values } = sourceValues(cur);
  const stats = glucoseStats(values, s);
  const pv = sourceValues(prev);
  const pStats = glucoseStats(pv.values, s);

  const lastUtc = lastReadingUtc(ctx.db);
  const cov = coverage(cur.readings, cur.fromUtc, cur.toUtc, now);
  const pCov = coverage(prev.readings, prev.fromUtc, prev.toUtc, now);
  // GP-034. Live observations stay available. No daily verdict until at
  // least one whole local day has closed (including short/long DST days).
  const firstDayEnd = localStartUtc(addDays(period.start, 1), ctx.tz);
  const representative = source === "sensor" && now >= firstDayEnd && cov.share !== null && cov.share >= DAY_MIN_COVERAGE;
  const elapsedDays = cov.elapsed / 96;
  const gmiReason =
    source !== "sensor" ? tr(s.language, "gmi.sensorOnly")
      : elapsedDays < GMI_MIN_DAYS ? tr(s.language, "gmi.minDays", { days: GMI_MIN_DAYS })
        : !representative ? tr(s.language, "gmi.lowCoverage")
          : null;
  // Finger pricks and thin sensor data never give a GMI (GP-007).
  if (gmiReason) {
    stats.gmiMmolMol = null;
    stats.gmiPercent = null;
  }

  const days = applyWorkoutDays(ctx, dayRows(dateRange(period.start, period.end), cur.readings, cur.events, s, ctx.tz), cur);
  const sum = (f: (d: DayRow) => number): number => r(days.reduce((a, d) => a + f(d), 0));
  const doseTotals=eventTotals(cur.events);
  const totals = {
    insulinUncertain:doseTotals.insulinUncertain,
    carbs: sum((d) => d.carbs), carbsConfirmed: sum((d) => d.carbsConfirmed), carbsEstimated: sum((d) => d.carbsEstimated),
    carbsKnownCount: sum(d => d.carbsKnownCount), carbsEstimateCount: sum(d => d.carbsEstimateCount),
    carbsSuggestionCount: sum(d => d.carbsSuggestionCount), partialCount: sum(d => d.partialCount),
    mealsWithoutCarbs: days.reduce((a, d) => a + d.mealsWithoutCarbs, 0), bolus: doseTotals.bolus, basal: doseTotals.basal, other: doseTotals.otherInsulin,
    insulin: doseTotals.insulinTotal, exerciseMin: sum((d) => d.exerciseMin),
    estimatedExerciseMin: sum((d) => d.estimatedExerciseMin),
  };
  const fastingDays = days.filter((d) => d.fasting !== null);
  const basalDays = days.filter((d) => d.basal > 0);

  const meals = cur.events.filter((e) => e.kind === "meal");
  const cleanMeals = meals.filter((e) => e.exclusion === null && e.rise !== null);
  const byPart = DAY_PARTS.map((part) => {
    const xs = cleanMeals.filter((e) => e.dayPart === part);
    return {
      part,
      n: xs.length,
      avgStart: xs.length ? xs.reduce((a, e) => a + e.start!, 0) / xs.length : null,
      avgRise: xs.length ? xs.reduce((a, e) => a + e.rise!, 0) / xs.length : null,
    };
  });
  const moves = cur.events.filter((e) => e.kind === "exercise" && e.drop !== null && e.exclusion === null);
  const topRises = [...cleanMeals].sort((a, b) => b.rise! - a.rise!).slice(0, 5);
  const profile = halfHourProfile(cur.readings, s, ctx.tz);

  const d: Dashboard = {
    period,
    source,
    dataUntilUtc: lastUtc,
    stats,
    previous: {
      source: pv.source, n: pStats.n, mean: pStats.mean, inRange: pStats.n ? pStats.inRange : null,
      representative: cur.toUtc <= now && pv.source === "sensor" && pCov.share !== null && pCov.share >= DAY_MIN_COVERAGE,
    },
    coverage: source === "sensor" ? cov.share : null,
    quality: {
      elapsedSlots: cov.elapsed, measuredSlots: cov.measured, conflicts: cur.conflicts, representative, gmiReason,
      open: cur.toUtc > now,
      standardBands: (["low", "veryLow", "high", "veryHigh"] as const).every(k => s[k] === DEFAULT_SETTINGS[k]),
    },
    totals,
    fasting: {
      days: fastingDays.length,
      mean: fastingDays.length ? fastingDays.reduce((a, x) => a + x.fasting!, 0) / fastingDays.length : null,
      first: fastingDays[0]?.fasting ?? null,
      last: fastingDays.at(-1)?.fasting ?? null,
      firstDate: fastingDays[0]?.date ?? null,
      lastDate: fastingDays.at(-1)?.date ?? null,
    },
    basal: {
      days: basalDays.length, first: basalDays[0]?.basal ?? null, last: basalDays.at(-1)?.basal ?? null,
      firstDate: basalDays[0]?.date ?? null, lastDate: basalDays.at(-1)?.date ?? null,
    },
    meals: {
      n: meals.length,
      assessed: cleanMeals.length,
      bigPeaks: cleanMeals.filter((e) => e.assessment === "big_peak").length,
      overlapping: meals.filter((e) => e.overlap).length,
      insufficient: meals.filter((e) => e.exclusion !== null && !e.overlap).length,
      byPart,
    },
    exercise: { n: moves.length, avgDrop: moves.length ? moves.reduce((a, e) => a + e.drop!, 0) / moves.length : null },
    profile,
    days,
    topRises,
    events: cur.events,
    insights: [],
    settings: s,
  };
  d.insights = insights(d, ctx.tz, now);
  return d;
}

/** Closed days with at least 70% of their slots measured; only these are ranked (GP-010). */
function representativeDays(d: Dashboard, tz: string, now: number): DayRow[] {
  return d.days.filter((x) => {
    const from = localStartUtc(x.date, tz);
    const to = localStartUtc(addDays(x.date, 1), tz);
    if (to > now || x.sensor.inRange === null) return false;
    return x.measuredSlots / Math.round((to - from) / SLOT_MS) >= DAY_MIN_COVERAGE;
  });
}

/**
 * The text insights of the Excel dashboard. Observations only, never advice on doses or causes.
 * Each sentence says what it is based on; a statement is only made when the data supports it.
 */
export function insights(d: Dashboard, tz = "Europe/Amsterdam", now = Date.now()): string[] {
  const s = d.settings;
  const st = d.stats;
  const q = d.quality;
  const out: string[] = [];
  // Formatting in the user's language and unit; all values arrive in mmol/L.
  const lang = s.language;
  const t = (key: MessageKey, params?: Params): string => tr(lang, key, params);
  const unit = glucoseUnitLabel(s.glucoseUnit);
  const g = (v: number): string => fmtGlucose(v, s.glucoseUnit, lang);
  const delta = (v: number): string => fmtGlucoseDelta(v, s.glucoseUnit, lang, true);
  const pct = (x: number, dd = 1): string => fmtPct(x, lang, dd);
  const num = (x: number, dd = 1): string => fmtNum(x, lang, dd);
  const dm = (date: string): string => fmtDayMonth(date, lang);
  const covText = d.coverage === null ? "" : t("ins.coverageSuffix", { pct: pct(d.coverage, 0) });

  if (st.n === 0) {
    out.push(t("ins.noData"));
  } else if (d.source === "logboek") {
    out.push(t("ins.fingerOnly", { n: st.n, mean: g(st.mean!), unit, min: g(st.min!), max: g(st.max!) }));
  } else if (q.open && !q.representative && now < localStartUtc(addDays(d.period.start, 1), tz)) {
    out.push(t("ins.observations", { n: st.n }));
  } else if (!q.standardBands) {
    out.push(t("ins.personalBand", { low: g(s.low), high: g(s.high), unit, pct: pct(st.inRange) }));
  } else if (!q.representative) {
    out.push(t("ins.tirNotRepresentative", { pct: pct(st.inRange), cov: covText }));
  } else {
    out.push(
      meetsTirTarget(st.inRange)
        ? t("ins.tirAbove", { pct: pct(st.inRange), cov: covText })
        : t("ins.tirBelow", { pct: pct(st.inRange), cov: covText, diff: num(r((TIR_TARGET - st.inRange) * 100, 1)) }),
    );
  }
  if (d.source === "sensor" && st.n > 0 && q.representative && q.standardBands) {
    const below = st.low + st.veryLow;
    out.push(
      below === 0
        ? t("ins.noLows", { low: g(s.low), gap: q.measuredSlots < q.elapsedSlots ? t("ins.noLowsGap") : "" })
        : below < 0.04
          ? t("ins.belowSmall", { pct: pct(below), min: g(st.min!), unit })
          : t("ins.belowHigh", { pct: pct(below), low: g(s.low), min: g(st.min!), unit }),
    );
    // Lows per half hour: count distinct days, not readings, and only call it a pattern from 2 days (GP-014).
    const top = d.profile.reduce((a, b) => (b.lowDays > a.lowDays ? b : a), d.profile[0]!);
    if (top && top.lowDays >= 2) out.push(t("ins.lowPattern", { days: top.lowDays, time: top.time }));
    const withMean = d.profile.filter((b) => b.mean !== null && b.n >= 4);
    if (withMean.length) {
      const hi = withMean.reduce((a, b) => (b.mean! > a.mean! ? b : a));
      const lo = withMean.reduce((a, b) => (b.mean! < a.mean! ? b : a));
      out.push(t("ins.profileExtremes", { hiTime: hi.time, hiMean: g(hi.mean!), unit, hiN: hi.n, loTime: lo.time, loMean: g(lo.mean!), loN: lo.n }));
    }
  }
  if (d.source === "sensor" && q.representative && st.cv !== null) {
    out.push(t("ins.cv", { pct: pct(st.cv) }));
  }
  // Compare only like with like: same source, both representative (GP-010).
  if (st.n === 0 || d.previous.n === 0 || d.previous.mean === null || st.mean === null) {
    out.push(t("ins.compareNoData"));
    // An unfinished day hardly moves the shares of a week or longer, but a part of one day compares badly.
  } else if ((q.open && d.period.days < 7) || d.source !== d.previous.source || (d.source === "sensor" && (!q.representative || !d.previous.representative))) {
    out.push(t("ins.compareMismatch"));
  } else if (d.source === "sensor") {
    const diff = st.mean - d.previous.mean;
    const dTir = r((st.inRange - d.previous.inRange!) * 100, 1);
    out.push(t("ins.compare", {
      mean: Math.abs(diff) < 0.05 ? t("ins.same") : t(diff < 0 ? "ins.meanLower" : "ins.meanHigher", { delta: delta(diff), unit }),
      tir: dTir === 0 ? t("ins.same") : t("ins.points", { delta: fmtSigned(dTir, lang) }),
    }));
  }
  const scored = representativeDays(d, tz, now);
  if (d.period.days > 1 && scored.length >= 2) {
    const best = scored.reduce((a, b) => (b.sensor.inRange! > a.sensor.inRange! ? b : a));
    const worst = scored.reduce((a, b) => (b.sensor.inRange! < a.sensor.inRange! ? b : a));
    if (best.sensor.inRange! > worst.sensor.inRange!) {
      out.push(t("ins.rank", { n: scored.length, best: dm(best.date), bestPct: pct(best.sensor.inRange!), worst: dm(worst.date), worstPct: pct(worst.sensor.inRange!) }));
    }
  }
  if (d.source === "sensor" && d.coverage !== null && d.coverage < 0.7) {
    out.push(t("ins.lowCoverage", { pct: pct(d.coverage, 0), measured: q.measuredSlots, elapsed: q.elapsedSlots }));
  }
  if (q.conflicts > 0) out.push(t("ins.conflicts", { n: q.conflicts }));
  if (d.source === "sensor" && st.n > 0 && q.representative && q.standardBands) {
    out.push(t("ins.tight", { low: g(s.low), high: g(s.tightHigh), pct: pct(st.tight) }));
  }
  const f = d.fasting;
  const win = t("ins.fastingWindow", { from: s.fastingFrom, to: s.fastingTo });
  if (f.days === 1 && f.mean !== null) out.push(t("ins.fastingOne", { win, mean: g(f.mean), unit }));
  if (f.days >= 2 && f.mean !== null) {
    out.push(t("ins.fastingMany", { win, mean: g(f.mean), unit, days: f.days, first: g(f.first!), firstDate: dm(f.firstDate!), last: g(f.last!), lastDate: dm(f.lastDate!) }));
    const b = d.basal;
    if (b.days >= 2 && b.first !== b.last) {
      out.push(t("ins.basal", { first: num(b.first!), firstDate: dm(b.firstDate!), last: num(b.last!), lastDate: dm(b.lastDate!) }));
    }
  }
  if (d.meals.n === 0) {
    out.push(t("ins.noMeals"));
  } else {
    const part = (p: DayPart): string => {
      const x = d.meals.byPart.find((b) => b.part === p)!;
      return x.n ? `${delta(x.avgRise!)} (n=${x.n})` : "–";
    };
    const top = d.topRises[0];
    out.push(t("ins.meals", {
      breakfast: part("breakfast"), lunch: part("lunch"), dinner: part("dinner"), snack: part("snack"), unit,
      assessed: d.meals.assessed, n: d.meals.n, overlapping: d.meals.overlapping, hours: num(s.overlapHours), insufficient: d.meals.insufficient,
      top: top ? t("ins.mealsTop", { rise: delta(top.rise!), desc: top.description.slice(0, 45), date: dm(top.localDate) }) : "",
    }));
  }
  if (d.totals.carbsEstimateCount > 0 || d.totals.mealsWithoutCarbs > 0) {
    out.push(t("ins.carbs", { confirmed: num(d.totals.carbsConfirmed, 0), estimated: num(d.totals.carbsEstimated, 0), without: d.totals.mealsWithoutCarbs }));
  }
  if (d.exercise.n > 0) {
    out.push(t("ins.exercise", { n: d.exercise.n, hours: num(s.windowHours, 0), drop: fmtGlucoseDelta(d.exercise.avgDrop!, s.glucoseUnit, lang), unit }));
  }
  return out;
}

/** Day overview table (Excel tab Dagoverzicht). */
function applyWorkoutDays(ctx: Ctx, rows: DayRow[], range: ReturnType<typeof loadRange>): DayRow[] {
  const workouts = listWorkouts(ctx.db, range.fromUtc, range.toUtc, ctx.settings.language, true);
  if (!workouts.length) return rows;
  for (const row of rows) {
    const a = localStartUtc(row.date, ctx.tz);
    const b = localStartUtc(addDays(row.date, 1), ctx.tz);
    const logged = range.events.filter(e => e.localDate === row.date && isWatch(e.source))
      .reduce((n, e) => n + (e.exerciseMin ?? 0), 0);
    row.exerciseMin += workouts.reduce((n, w) => n + activeMinutesIn(w, a, b), 0) - logged;
  }
  return rows;
}

export function buildDayOverview(ctx: Ctx, start: string, end: string, l = loadRange(ctx, start, end)): DayRow[] {
  return applyWorkoutDays(ctx, dayRows(dateRange(start, end), l.readings, l.events, ctx.settings, ctx.tz), l);
}
