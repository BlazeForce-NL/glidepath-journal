import type { Ctx } from "./dashboard.ts";
import { buildDayOverview, loadRange, DAY_MIN_COVERAGE, TIR_TARGET } from "./dashboard.ts";
import { coverage, glucoseStats, type DayRow } from "./compute.ts";
import { addDays, localStartUtc, toLocal, weekday } from "./time.ts";
import { mean, median } from "./reactions.ts";
import { personalInsights } from "./personal.ts";
import { bootstrapDiff } from "./sport-glucose.ts";
import { sleepNights, wellnessDays } from "../wellness.ts";
import { trialOverview } from "../trials.ts";
import { oneBrand } from "../wearables/providers.ts";

/**
 * The insight overview: one period, one day grid and one ranked list of findings over every source.
 *
 * Every comparison runs through the same two rules, so a finding about food weighs the same as one about
 * sleep. About fifteen comparisons run at once and some would look striking by chance alone, so:
 * - "indication" needs MIN_N observations per group and a 90% interval without zero;
 * - "clear" needs CLEAR_N per group and a 99% interval without zero.
 * A difference below the smallest relevant step is never shown. What was checked without result is
 * returned as well, so an empty list is not mistaken for "nothing was looked at".
 * Descriptive only: no cause, no treatment, no prediction.
 */
export const OVERVIEW_DAYS = [7, 28, 90];
export const MIN_N = 5;
export const CLEAR_N = 8;
const RECENT = 7;

export type Theme = "glucose" | "food" | "sleep" | "sport" | "context";
type Unit = "tir" | "glucose" | "delta" | "hours" | "hrv" | "hr";
export type Certainty = "clear" | "indication" | "count";
export interface Bar { key: string; label?: string; value: number; n: number }
export interface Finding {
  id: string;
  /** Text key in the client's catalog; differs from the id when the direction matters. */
  text: string;
  theme: Theme;
  tone: "good" | "attention" | "neutral";
  certainty: Certainty;
  unit: Unit | null;
  bars: Bar[];
  diff: { value: number; low: number; high: number } | null;
  params: Record<string, number | string>;
  /** Days behind the finding, to mark in the day grid. */
  dates: string[];
  score: number;
}
export interface Check { id: string; theme: Theme; status: "found" | "none" | "few"; have: number; need: number; label?: string }

interface Sample { date: string; v: number }
interface Rule {
  id: string; theme: Theme; unit: Unit;
  /** Smallest difference worth showing, in the unit of the values. */
  step: number;
  /** Which direction is the wished-for one for the second group; null when that is not for us to say. */
  better?: "higher" | "lower" | null;
  keys: [string, string]; label?: string; boost?: number;
}

/** Compare two groups with the shared rules. Returns the finding (or null) and what to list under "checked". */
export function judge(rule: Rule, a: Sample[], b: Sample[]): { finding: Finding | null; check: Check } {
  const have = Math.min(a.length, b.length);
  const check = (status: Check["status"]): Check => ({ id: rule.id, theme: rule.theme, status, have, need: MIN_N, ...(rule.label ? { label: rule.label } : {}) });
  if (have < MIN_N) return { finding: null, check: check("few") };
  const va = a.map((s) => s.v), vb = b.map((s) => s.v);
  const wide = bootstrapDiff(va, vb), strict = bootstrapDiff(va, vb, 2000, 42, 0.005);
  const apart = (d: { low: number; high: number }) => d.low > 0 || d.high < 0;
  if (!apart(wide) || Math.abs(wide.value) < rule.step) return { finding: null, check: check("none") };
  const clear = have >= CLEAR_N && apart(strict), up = wide.value > 0;
  const tone = !rule.better ? "neutral" : up === (rule.better === "higher") ? "good" : "attention";
  return {
    check: check("found"),
    finding: {
      id: rule.id, text: rule.id + (up ? ".up" : ".down"), theme: rule.theme, tone, certainty: clear ? "clear" : "indication", unit: rule.unit,
      bars: [{ key: rule.keys[0], value: median(va)!, n: a.length }, { key: rule.keys[1], value: median(vb)!, n: b.length }],
      diff: clear ? strict : wide, params: rule.label ? { label: rule.label } : {}, dates: b.map((s) => s.date),
      score: (clear ? 40 : 15) + Math.min(4, Math.abs(wide.value) / rule.step) * 8 + (rule.boost ?? 0),
    },
  };
}

/** One letter per local hour: l = a low reading, i = in range, h = high, v = very high, "-" = not enough readings. */
export function hourCodes(readings: { t: number; v: number }[], tz: string, s: Ctx["settings"]): Map<string, string> {
  const days = new Map<string, number[][]>();
  for (const r of readings) {
    const { date, minute } = toLocal(r.t, tz);
    let hours = days.get(date);
    if (!hours) days.set(date, (hours = Array.from({ length: 24 }, () => [])));
    hours[Math.floor(minute / 60)]!.push(r.v);
  }
  return new Map([...days].map(([date, hours]) => [date, hours.map((vs) => {
    if (vs.some((v) => v < s.low)) return "l";
    if (vs.length < 2) return "-";
    const m = mean(vs)!;
    return m > s.veryHigh ? "v" : m > s.high ? "h" : "i";
  }).join("")]));
}

export function insightOverview(ctx: Ctx, anchor: string, days: number, now = Date.now()) {
  const { db, tz, settings: s } = ctx;
  const from = addDays(anchor, 1 - days), to = addDays(anchor, 1), prevFrom = addDays(from, -days);
  // "Last week against the three weeks before" needs four weeks, also when a single week is chosen.
  const start = [prevFrom, addDays(anchor, -4 * RECENT)].sort()[0]!;
  const range = loadRange(ctx, start, to);
  const rows = buildDayOverview(ctx, start, to, range);
  const nights = sleepNights(db, start, to), watch = wellnessDays(db, start, to);
  // HRV and night heart rate are only compared within one brand: that of the newest night.
  const own = new Map(oneBrand([...nights.values()].sort((a, b) => (a.wakeDate < b.wakeDate ? -1 : 1)), (n) => n.provider, ["hrvAvg", "hrMin"]).rows.map((n) => [n.wakeDate, n]));
  const comparable = (date: string) => { const n = own.get(date); return n?.periods ? n : null; };
  // Same calendar days as the figures: `days` days up to and including the chosen date.
  const p = personalInsights(ctx, anchor, days - 1, now, "factors");
  const factors = p.factors!;
  const codes = new Map(factors.days.map((d) => [d.date, d.codes]));
  const hours = hourCodes(range.readings, tz, s);

  const closed = (d: DayRow) => localStartUtc(addDays(d.date, 1), tz) <= now;
  const whole = (d: DayRow) => closed(d) && d.dayAdequate && d.sensor.inRange !== null;
  const inPeriod = rows.filter((d) => d.date >= from);
  const ill = (date: string) => codes.get(date)?.includes("illness") ?? false;
  const good = inPeriod.filter((d) => whole(d) && !ill(d.date));
  const night = (date: string) => { const n = nights.get(date); return n?.periods ? n : null; };
  const asleep = (date: string) => { const n = night(date); return n && n.durationS > 0 ? n.durationS / 3600 : null; };

  // ---------- the day grid ----------
  const grid = inPeriod.map((d) => {
    const n = night(d.date);
    return {
      date: d.date, whole: whole(d), open: !closed(d), hours: hours.get(d.date) ?? "-".repeat(24),
      tir: d.sensor.inRange, below: d.sensor.belowRange, mean: d.sensor.mean, min: d.sensor.min, max: d.sensor.max, morning: d.fasting,
      sleep: asleep(d.date), hrv: n?.hrvAvg ?? null, hr: n?.hrMin ?? null, watch: n?.provider ?? watch.get(d.date)?.provider ?? null, balance: watch.get(d.date)?.balanceAvg ?? null, steps: watch.get(d.date)?.steps ?? null,
      training: d.exerciseMin || null, sessions: p.sports.filter((z) => z.localDate === d.date).map((z) => ({ id: z.id, label: z.label, minutes: z.duration, drop: z.glucose.drop })),
      carbs: d.carbsKnownCount || d.carbsEstimateCount ? d.carbs : null, carbsPartial: d.mealsWithoutCarbs > 0 || d.partialCount > 0,
      meals: d.meals, bigPeaks: d.bigPeaks, basal: d.basal || null, bolus: d.bolus || null,
      // Training and short sleep already have a row of their own.
      factors: (codes.get(d.date) ?? []).filter((c) => !["training", "intense", "shortSleep"].includes(c)),
    };
  });

  // ---------- key figures: the same definitions as the Glucose page ----------
  const slice = (a: string, b: string) => {
    const f = localStartUtc(a, tz), u = Math.min(localStartUtc(b, tz), now + 1);
    const rs = range.readings.filter((r) => r.t >= f && r.t < u);
    const share = coverage(rs, f, u, now).share;
    const dates = rows.filter((d) => d.date >= a && d.date < b).map((d) => d.date);
    const known = (f: (date: string) => number | null) => { const xs = dates.map(f).filter((v): v is number => v !== null); return { value: xs.length >= Math.min(MIN_N, dates.length) ? mean(xs) : null, n: xs.length }; };
    const g = glucoseStats(rs.map((r) => r.v), s);
    const watched = dates.filter((d) => watch.has(d) || nights.has(d) || rows.some((r) => r.date === d && r.exerciseMin > 0)).length;
    const minutes = rows.filter((d) => d.date >= a && d.date < b).reduce((sum, d) => sum + d.exerciseMin, 0);
    return {
      coverage: share, representative: share !== null && share >= DAY_MIN_COVERAGE, readings: g.n,
      tir: g.n ? g.inRange : null, below: g.n ? g.low + g.veryLow : null, mean: g.mean, cv: g.cv,
      sleep: known(asleep), hrv: known((d) => comparable(d)?.hrvAvg ?? null), training: { value: watched >= Math.min(MIN_N, dates.length) ? minutes / (dates.length / 7) : null, n: watched },
    };
  };
  const cur = slice(from, to), old = slice(prevFrom, from);
  const glucose = (key: "tir" | "below" | "mean" | "cv") => ({ key, value: cur[key], previous: old.representative ? old[key] : null });
  const watchFigure = (key: "sleep" | "hrv" | "training") => ({ key, value: cur[key].value, previous: old[key].value });
  const figures = [glucose("tir"), glucose("below"), glucose("mean"), watchFigure("sleep"), watchFigure("hrv"), watchFigure("training")];

  // ---------- findings ----------
  const findings: Finding[] = [];
  const checked: Check[] = [];
  const run = (rule: Rule, a: Sample[], b: Sample[]) => {
    const { finding, check } = judge(rule, a, b);
    checked.push(check);
    if (finding) findings.push(finding);
  };
  const samples = <T extends { date: string }>(xs: T[], f: (x: T) => number | null | undefined): Sample[] =>
    xs.flatMap((x) => { const v = f(x); return v == null ? [] : [{ date: x.date, v }]; });
  const points = (d: DayRow) => d.sensor.inRange! * 100;

  // 1. Lows first: how often and around which time of day.
  if (good.length >= MIN_N) {
    const lows = good.filter((d) => hours.get(d.date)?.includes("l"));
    checked.push({ id: "lows", theme: "glucose", status: lows.length >= 3 || !lows.length ? "found" : "none", have: good.length, need: MIN_N });
    if (lows.length >= 3) {
      const blocks = Array.from({ length: 8 }, (_, b) => ({ b, days: lows.filter((d) => hours.get(d.date)!.slice(b * 3, b * 3 + 3).includes("l")) }));
      const top = blocks.reduce((x, y) => (y.days.length > x.days.length ? y : x));
      const shared = top.days.length >= 3;
      findings.push({ id: "lows", text: shared ? "lows.block" : "lows.spread", theme: "glucose", tone: "attention", certainty: "count", unit: null, bars: [], diff: null,
        params: { count: lows.length, total: good.length, block_days: shared ? top.days.length : 0, from: top.b * 3, to: top.b * 3 + 3 },
        dates: (shared ? top.days : lows).map((d) => d.date), score: 90 + (lows.length / good.length) * 40 });
    } else if (!lows.length && good.length >= 7) {
      findings.push({ id: "lows", text: "lows.none", theme: "glucose", tone: "good", certainty: "count", unit: null, bars: [], diff: null, params: { total: good.length }, dates: [], score: 22 });
    }
    // 2. The part of the day that is above range most often: at least two of its three hours.
    const highs = Array.from({ length: 8 }, (_, b) => ({ b, days: good.filter((d) => [...hours.get(d.date)!.slice(b * 3, b * 3 + 3)].filter((c) => c === "h" || c === "v").length >= 2) }));
    const top = highs.reduce((x, y) => (y.days.length > x.days.length ? y : x));
    const often = top.days.length >= 3 && top.days.length / good.length >= 1 / 3;
    checked.push({ id: "highs", theme: "glucose", status: often ? "found" : "none", have: good.length, need: MIN_N });
    if (often) findings.push({ id: "highs", text: "highs.block", theme: "glucose", tone: "attention", certainty: "count", unit: null, bars: [], diff: null,
      params: { count: top.days.length, total: good.length, from: top.b * 3, to: top.b * 3 + 3 }, dates: top.days.map((d) => d.date), score: 45 + (top.days.length / good.length) * 40 });
  } else for (const id of ["lows", "highs"]) checked.push({ id, theme: "glucose", status: "few", have: good.length, need: MIN_N });

  // 3. The last seven days against the three weeks before. Independent of the chosen period.
  const lastWeek = addDays(anchor, 1 - RECENT), month = rows.filter((d) => d.date >= addDays(anchor, 1 - 4 * RECENT));
  const change = (id: string, theme: Theme, unit: Unit, step: number, better: Rule["better"], f: (d: DayRow) => number | null | undefined) => {
    const xs = samples(month.filter((d) => !ill(d.date)), f);
    run({ id, theme, unit, step, better, keys: ["before", "recent"], boost: 14 }, xs.filter((x) => x.date < lastWeek), xs.filter((x) => x.date >= lastWeek));
  };
  change("changeTir", "glucose", "tir", 5, "higher", (d) => (whole(d) ? points(d) : null));
  change("changeSleep", "sleep", "hours", 0.5, "higher", (d) => asleep(d.date));
  change("changeHrv", "sleep", "hrv", 5, "higher", (d) => comparable(d.date)?.hrvAvg);
  change("changeHr", "sleep", "hr", 3, "lower", (d) => comparable(d.date)?.hrMin);

  // 4. Weekdays and weekend.
  run({ id: "weekend", theme: "glucose", unit: "tir", step: 5, better: null, keys: ["weekday", "weekend"] },
    samples(good.filter((d) => weekday(d.date) <= 5), points), samples(good.filter((d) => weekday(d.date) > 5), points));

  // 5. Food: movement within two hours, and the part of the day with the highest rise.
  const meals = p.meals.filter((m) => m.usable && m.rise != null && !ill(m.date)).map((m) => ({ ...m, rise: m.rise! }));
  run({ id: "mealMove", theme: "food", unit: "delta", step: 0.5, better: null, keys: ["still", "moved"] },
    samples(meals.filter((m) => !m.exercise.length), (m) => m.rise), samples(meals.filter((m) => m.exercise.length), (m) => m.rise));
  const parts = ["breakfast", "lunch", "dinner", "snack"].map((key) => ({ key, rows: meals.filter((m) => m.part === key) })).filter((x) => x.rows.length >= MIN_N);
  if (parts.length >= 2) {
    const top = parts.reduce((x, y) => (median(y.rows.map((m) => m.rise))! > median(x.rows.map((m) => m.rise))! ? y : x));
    const rest = parts.filter((x) => x !== top).flatMap((x) => x.rows);
    const { finding, check } = judge({ id: "mealPart", theme: "food", unit: "delta", step: 0.7, better: null, keys: ["rest", top.key] }, samples(rest, (m) => m.rise), samples(top.rows, (m) => m.rise));
    // The highest group is picked afterwards, so only the strict interval counts here.
    const sure = finding?.certainty === "clear" ? finding : null;
    checked.push({ ...check, status: sure ? "found" : "none" });
    if (sure) findings.push({ ...sure, text: "mealPart", params: { part: top.key }, bars: parts.map((x) => ({ key: x.key, value: median(x.rows.map((m) => m.rise))!, n: x.rows.length })) });
  } else checked.push({ id: "mealPart", theme: "food", status: "few", have: parts.length ? Math.min(...parts.map((x) => x.rows.length)) : meals.length, need: MIN_N });

  // 6. Own meals: only a remark when the two ends are really apart. Ranking needs three usable times each.
  const trials = trialOverview(ctx, now);
  const ranked = trials.cards.filter((c) => c.n >= 3);
  const low = ranked[0], high = ranked.at(-1);
  const apart = !!low && !!high && low !== high && high.rise! - low.rise! >= 1;
  checked.push({ id: "mealRank", theme: "food", status: ranked.length < 2 ? "few" : apart ? "found" : "none", have: ranked.length, need: 2 });
  if (apart) findings.push({ id: "mealRank", text: "mealRank", theme: "food", tone: "neutral", certainty: "count", unit: "delta", diff: null, params: { low: low.name, high: high.name },
    bars: [low, high].map((c) => ({ key: "meal", label: c.name, value: c.rise!, n: c.n })), dates: [], score: 24 + Math.min(4, high.rise! - low.rise!) * 4 });

  // 7. Sleep: shorter against longer nights than usual, and how late the last meal was.
  const pd = [...p.daysData].filter((d) => !ill(d.date));
  const split = (id: string, theme: Theme, unit: Unit, step: number, keys: [string, string], xs: { date: string; by: number; v: number }[]) => {
    const middle = median(xs.map((x) => x.by));
    run({ id, theme, unit, step, better: null, keys }, xs.filter((x) => x.by > middle!), xs.filter((x) => x.by < middle!));
  };
  split("shortNight", "sleep", "glucose", 0.4, ["longer", "shorter"], pd.flatMap((d) => (d.duration != null && d.dayMean != null ? [{ date: d.date, by: d.duration, v: d.dayMean }] : [])));
  const lastMeal = new Map<string, number>();
  for (const m of p.meals) if (m.minute >= 15 * 60) lastMeal.set(m.date, Math.max(lastMeal.get(m.date) ?? 0, m.minute));
  split("lateMeal", "food", "glucose", 0.4, ["earlier", "later"], pd.flatMap((d) => { const by = lastMeal.get(addDays(d.date, -1)); return by != null && d.mean != null ? [{ date: d.date, by: -by, v: d.mean }] : []; }));

  // 8. Mornings: the same direction on at least three out of four measured mornings.
  const morning = (id: string, xs: { n: number; up: number; median: number | null; dates: string[] }, step: number) => {
    const steady = xs.n >= MIN_N && xs.up / xs.n >= 0.75 && (xs.median ?? 0) >= step;
    checked.push({ id, theme: "sleep", status: xs.n < MIN_N ? "few" : steady ? "found" : "none", have: xs.n, need: MIN_N });
    if (steady) findings.push({ id, text: id, theme: "sleep", tone: "neutral", certainty: "count", unit: "delta", bars: [], diff: null,
      params: { count: xs.up, total: xs.n, median: xs.median! }, dates: xs.dates, score: 30 + Math.min(4, xs.median! / step) * 6 });
  };
  morning("morningRise", p.morning.all, 0.8);
  morning("earlyRise", p.overnight, 0.5);

  // 9. Sport: the usual fall, lows around sessions and the effect of intensity and of hard days on HRV.
  const sessions = p.sports.filter((x) => x.inComparison && x.glucose.drop !== null && x.localDate >= from);
  const drop = median(sessions.map((x) => x.glucose.drop!)), lowAround = sessions.filter((x) => x.glucose.lowReadings > 0);
  const falls = sessions.length >= MIN_N && drop !== null && drop <= -1.5;
  checked.push({ id: "sportDrop", theme: "sport", status: sessions.length < MIN_N ? "few" : falls ? "found" : "none", have: sessions.length, need: MIN_N });
  if (falls) findings.push({ id: "sportDrop", text: lowAround.length ? "sportDrop.lows" : "sportDrop.plain", theme: "sport", tone: lowAround.length >= 2 ? "attention" : "neutral", certainty: "count", unit: "delta",
    bars: [], diff: null, params: { median: drop, total: sessions.length, minutes: Math.round(median(sessions.map((x) => x.glucose.nadirMin!))!), count: lowAround.length },
    dates: sessions.map((x) => x.localDate), score: 34 + Math.min(5, -drop) * 5 + (lowAround.length >= 2 ? 18 : 0) });
  run({ id: "sportHard", theme: "sport", unit: "delta", step: 0.7, better: null, keys: ["easier", "hard"] },
    sessions.filter((x) => x.intensity === "low" || x.intensity === "moderate").map((x) => ({ date: x.localDate, v: x.glucose.drop! })),
    sessions.filter((x) => x.intensity === "high").map((x) => ({ date: x.localDate, v: x.glucose.drop! })));
  const hard = new Set(p.sports.filter((x) => x.intensity === "high").map((x) => addDays(x.localDate, 1)));
  const hrv = samples(pd, (d) => comparable(d.date)?.hrvAvg);
  run({ id: "hardNight", theme: "sport", unit: "hrv", step: 5, better: null, keys: ["otherNight", "hardNight"] }, hrv.filter((x) => !hard.has(x.date)), hrv.filter((x) => hard.has(x.date)));

  // 10. Logged circumstances against their matched control days (rules in factor-analysis.ts).
  const tirOf = new Map(factors.days.map((d) => [d.date, d.tir]));
  for (const g of factors.groups) {
    const code = g.codes[0]!;
    if (code === "shortSleep" || code === "intense" || g.days < 3) continue;
    const diffs = g.pairs.flatMap(([day, control]) => { const a = tirOf.get(day!), b = tirOf.get(control!); return a != null && b != null ? [{ date: day!, v: (a - b) * 100, a: a * 100, b: b * 100 }] : []; });
    const label = factors.labels[code] ?? "";
    // Paired per day, so the difference is tested against zero instead of against the other group.
    const { finding, check } = judge({ id: "factor", theme: code === "training" ? "sport" : "context", unit: "tir", step: 5, better: null, keys: ["without", "with"], label: code },
      diffs.map((x) => ({ date: x.date, v: 0 })), diffs);
    // An unequal long-acting dose can explain the whole difference; then it stays an indication.
    checked.push(check);
    if (finding) findings.push({ ...finding, certainty: g.confidence === "repeated" ? finding.certainty : "indication", params: { code, name: label, dose: g.basalChanged },
      bars: [{ key: "without", value: median(diffs.map((x) => x.b))!, n: diffs.length }, { key: "with", value: median(diffs.map((x) => x.a))!, n: diffs.length }] });
  }

  // 11. Finished experiments are the strongest thing we have; a running one only shows its progress.
  for (const x of trials.trials) {
    if (!x.closedAt) findings.push({ id: "trial", text: "trial.running", theme: "food", tone: "neutral", certainty: "count", unit: null, bars: [], diff: null,
      params: { title: x.title, count: Math.min(x.sides.a.n, x.perVariant) + Math.min(x.sides.b.n, x.perVariant), total: 2 * x.perVariant }, dates: [], score: 28 });
    else if ((x.verdict === "a_lower" || x.verdict === "b_lower") && x.closedAt >= localStartUtc(from, tz)) findings.push({ id: "trial", text: "trial.done", theme: "food", tone: "neutral", certainty: "clear", unit: "delta",
      bars: (["a", "b"] as const).map((k) => ({ key: "variant", label: x[k], value: x.sides[k].rise!, n: x.sides[k].n })), diff: x.difference,
      params: { title: x.title, name: x.verdict === "a_lower" ? x.a : x.b }, dates: [], score: 80 });
  }
  findings.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  // ---------- what is missing, and the two days worth a look ----------
  const past = inPeriod.filter(closed);
  const mealsAll = inPeriod.reduce((a, d) => a + d.meals, 0), without = inPeriod.reduce((a, d) => a + d.mealsWithoutCarbs, 0);
  const gaps = [
    { key: "glucose", missing: past.filter((d) => !d.dayAdequate).length, total: past.length },
    { key: "sleep", missing: past.filter((d) => !night(d.date)).length, total: past.length },
    { key: "meals", missing: past.filter((d) => !d.meals).length, total: past.length },
    { key: "carbs", missing: without, total: mealsAll },
  ].filter((g) => g.total > 0 && g.missing / g.total >= 0.2);
  const order = [...good].sort((a, b) => b.sensor.inRange! - a.sensor.inRange! || a.date.localeCompare(b.date));
  const ends = order.length >= MIN_N && order[0]!.sensor.inRange! > order.at(-1)!.sensor.inRange! ? { best: order[0]!.date, hardest: order.at(-1)!.date } : null;

  return {
    anchor, from, to, days, now, zone: tz, wholeDays: good.length, illDays: inPeriod.filter((d) => ill(d.date)).length, coverage: cur.coverage, representative: cur.representative,
    figures, grid, findings, checked, gaps, ends, labels: factors.labels, targetTir: TIR_TARGET,
    settings: { low: s.low, high: s.high, veryHigh: s.veryHigh }, rules: { minN: MIN_N, clearN: CLEAR_N, recent: RECENT },
  };
}
export type InsightOverview = ReturnType<typeof insightOverview>;
