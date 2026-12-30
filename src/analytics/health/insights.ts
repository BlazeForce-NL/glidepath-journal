import { occurrences, overlaps } from "./context.ts";
import { dashboardSport } from "./comparisons.ts";
import { factorComparisons } from "./factors.ts";
import { SLOT_MS } from "../compute.ts";
import { personalInsights } from "../personal.ts";
import { daysBetween, addDays, toLocal } from "../time.ts";
import { nearestValue, spearman, describeConfidence } from "../sport-glucose.ts";
import { median, HOUR, mean } from "../reactions.ts";
import { type Query, delta, group, interval, iso, numbers, sub } from "./model.ts";
import { quarters, point, daily } from "./series.ts";
import { journal, moments, recovery, workouts } from "./records.ts";
import { compareFood } from "./responses.ts";
import { oneBrand } from "../../wearables/providers.ts";

export function nights(q: Query) {
  const count = daysBetween(q.from, q.to),
    anchor = addDays(q.to, -1);
  const a = personalInsights(q, anchor, count + 13, q.now, "app");
  const full = sub(q, q.a - 24 * HOUR, q.b),
    rs = quarters(full),
    marks = journal(full),
    factors = occurrences(full),
    events = moments(full);
  const rows = [...a.daysData, a.today];
  return rows
    .map((n, i) => {
      const from = n.blocks[0]?.from,
        end = n.awake;
      const prev = rows.slice(Math.max(0, i - 14), i);
      const diff = (key: "hr" | "hrv") => {
        const xs = numbers(prev.filter((r) => r.watch === n.watch).map((r) => r[key])),
          base = median(xs);
        return { n: xs.length, median: base, change: xs.length >= 3 ? delta(base, n[key]) : null };
      };
      const bed = from ? nearestValue(rs, from) : null,
        wake = end ? nearestValue(rs, end) : null;
      // One wake date can contain a morning sleep and a separate late-evening
      // block. Time between those blocks is not by definition sleep.
      const asleep = (a: number, b: number) => n.blocks.some((p) => a < p.to && b > p.from);
      const nearSleep = (a: number, b: number) =>
        !!from && !!end && (asleep(a, b) || (a < from && b > from - 6 * HOUR) || (a < end + HOUR && b > end));
      const relevant = marks.filter((m) => {
        const at = Date.parse(m.at);
        if (m.ongoing) return nearSleep(at, q.now + 1);
        if (m.allDay || m.until) {
          const last = m.until ?? m.localDate;
          return n.blocks.some((p) => at < p.to && last >= toLocal(p.from, q.tz).date);
        }
        return nearSleep(at, m.end ? Date.parse(m.end) : at + 1);
      });
      const overnight = factors.filter((f) => n.blocks.some((p) => overlaps(f, p.from, p.to)));
      const evening =
        from && end ? factors.filter((f) => overlaps(f, from - 6 * HOUR, from) || overnight.includes(f)) : [];
      const earlier = from && end ? events.filter((e) => e.t < end && nearSleep(e.t, e.t + 1)) : [];
      return {
        date: n.date,
        estimated: true,
        status: n.status,
        sleep: iso(from),
        wake: iso(end),
        durationMin: n.duration,
        manualMin: n.manual,
        intervals: n.blocks.map((b) => ({ from: iso(b.from), to: iso(b.to) })),
        interruptions: n.interruptions.map((p) => ({ at: iso(p.t), minutes: p.minutes, change: p.delta })),
        reportedWake: relevant.filter((m) => m.topic === "waking").map((m) => m.at),
        watch: n.watch,
        hr: n.hr,
        minHr: n.minHr,
        hrvMs: n.hrv,
        hrVsPrior14: diff("hr"),
        hrvVsPrior14: diff("hrv"),
        quality: n.quality,
        bedtimeGlucose: bed,
        wakeGlucose: wake,
        change: n.status === "ok" ? delta(bed, wake) : null,
        min: point(n.min),
        max: point(n.max),
        mean: n.mean,
        belowEpisodes: n.lowCount,
        belowObservedMin: n.lowMin,
        n: n.n,
        coverage: n.coverage,
        longestGapMin: n.gap,
        preWakeChange: n.early,
        aroundWakeChange: n.delta,
        morningHigh: point(n.morning?.high),
        morningComplete: n.morning?.complete ?? false,
        firstFood: iso(n.food),
        mealAroundWaking: n.earlyMeal,
        movementAroundWaking: n.movementAtWake,
        alcoholRecorded: evening.some((f) => f.code === "alcohol"),
        illnessRecorded: overnight.some((f) => f.code === "illness"),
        illnessStatus: overnight.some((f) => f.code === "illness") ? "reported" : "unknown",
        dayIllnessRecorded: n.illness,
        overnightFactors: overnight.map((f) => ({
          code: f.code,
          ref: f.key,
          at: iso(f.start),
          end: f.ongoing ? null : iso(f.end),
          allDay: f.allDay,
          ongoing: f.ongoing,
        })),
        eveningFactorRefs: evening.map((f) => f.key),
        contextRefs: [...new Set([...relevant.map((r) => r.ref), ...overnight.map((r) => r.key)])],
        symptoms: relevant.filter((m) => m.layer === "symptoms").map((m) => m.ref),
        medication: relevant.filter((m) => m.layer === "medication").map((m) => m.ref),
        meals: earlier.filter((e) => e.kind === "meal").map((e) => e.key),
        activity: earlier.filter((e) => e.kind === "exercise").map((e) => e.key),
        insulin: earlier
          .filter((e) => e.basal != null || e.bolus != null || e.otherInsulin != null || e.basalPending)
          .map((e) => e.key),
        moves: n.sleepMoves.map((x) => ({ kind: x.kind, from: point(x.start), to: point(x.end) })),
      };
    })
    .filter((n) => n.date >= q.from && n.date < q.to);
}
export function distribution(values: (number | null | undefined)[]) {
  const xs = numbers(values);
  return {
    n: xs.length,
    median: median(xs),
    mean: mean(xs),
    min: xs.length ? Math.min(...xs) : null,
    max: xs.length ? Math.max(...xs) : null,
  };
}
export function recoverySummary(q: Query) {
  // The number of days stays; only what each brand measures in its own way is limited to one brand.
  const r = recovery(q),
    night = oneBrand(r, (x) => x.source, ["nightHrvMs", "nightHr"]);
  return [
    {
      period: interval(q),
      n: r.length,
      estimated: true,
      hrvMs: distribution(night.rows.map((x) => x.nightHrvMs)),
      sleepMin: distribution(r.map((x) => x.sleepMin)),
      hr: distribution(night.rows.map((x) => x.nightHr)),
      balance: distribution(r.map((x) => x.balance)),
      nightWatch: night.provider,
      nightsOfOtherWatch: night.left,
    },
  ];
}
/** Each brand estimates VO2max with its own model. */
const vo2max = (ws: ReturnType<typeof workouts>) => oneBrand(ws, (w) => w.ref.split(":")[0], ["vo2maxEstimate"]).rows;
export function fitness(q: Query) {
  return group(workouts(q), (w) => w.at && toLocal(Date.parse(w.at), q.tz).date.slice(0, 7) + "/" + w.label).map(
    ([period, ws]) => ({
      monthAndSport: period,
      registered: ws.length,
      durationMin: ws.reduce((n, w) => n + w.durationMin, 0),
      vo2maxEstimate: distribution(vo2max(ws).map((w) => w.vo2maxEstimate)),
      speed: distribution(ws.map((w) => w.speedKmh)),
      hr: distribution(ws.map((w) => w.avgHr)),
      power: distribution(ws.map((w) => w.avgPowerW)),
      pte: distribution(ws.map((w) => w.pte)),
      refs: ws.slice(0, 20).map((w) => w.ref),
    }),
  );
}
type Night = ReturnType<typeof nights>[number];
export function baseline(q: Query) {
  const ns = nights(q);
  return [
    {
      ...recoverySummary(q)[0]!,
      days: ns.length,
      dayGlucose: distribution(
        daily(q)
          .filter((d) => (d.coverage.share ?? 0) >= 0.7)
          .map((d) => d.mean),
      ),
      nightGlucose: distribution(ns.map((n) => n.mean)),
      wakeGlucose: distribution(ns.map((n) => n.wakeGlucose)),
      beforeWake: distribution(ns.map((n) => n.preWakeChange)),
      aroundWake: distribution(ns.map((n) => n.aroundWakeChange)),
    },
  ];
}
type Pair = { ref: string; x: number | null; y: number | null };
function evidence(
  q: Query,
  id: string,
  observation: string,
  n: number,
  refs: string[],
  baseline: number | null,
  value: number | null,
  exceptions: number,
  limit: string,
  eligible = n,
) {
  return {
    insightId: id,
    observation,
    period: interval(q),
    n,
    eligible,
    baseline,
    value,
    exceptions,
    references: refs.slice(0, 30),
    referencesTruncated: refs.length > 30,
    causalityEstablished: false,
    confidence: describeConfidence(n),
    justification:
      n < 3 ? "Fewer than three usable observations" : "Exploratory description based on the stated sample only",
    confounders: ["recording gaps", "medication timing", "food", "illness", "activity", "sleep"],
    limitations: [limit, "Wearable data are estimates. Missing logs do not establish absence."],
  };
}
export function association(q: Query, id: string, pairs: Pair[]) {
  const valid = pairs.filter((p) => p.x != null && p.y != null);
  const xs = numbers(valid.map((p) => p.x)),
    ys = numbers(valid.map((p) => p.y));
  const distinct = new Set(xs);
  const sparse = distinct.size === 2 && [...distinct].some((x) => xs.filter((n) => n === x).length < 3);
  const corr = valid.length >= 7 && !sparse ? spearman(xs, ys) : null;
  const usable = corr != null && valid.length >= pairs.length * 0.5;
  return {
    analysis: "association" as const,
    ...evidence(
      q,
      id,
      "Paired Spearman rank association",
      valid.length,
      valid.map((p) => p.ref),
      median(ys),
      usable ? corr.value : null,
      pairs.length - valid.length,
      "At least seven nonconstant pairs, at least half the days and at least three per binary group.",
      pairs.length,
    ),
    confidence: !usable ? "insufficient" : corr.low <= 0 && corr.high >= 0 ? "inconclusive" : "indication",
    justification: !usable
      ? "Sparse or constant pairs"
      : "Approximate 90% interval, exploratory, repeated days may be dependent",
    interval90: usable ? { low: corr.low, high: corr.high } : null,
    pairedExamples: valid.slice(0, 10),
  };
}
// Match only adjacent, fully observed 15-minute slots. Compare changes
// within a day, then describe independent dates instead of inflating n
// with hundreds of serially correlated readings from one night.
function pairedSignals(q: Query) {
  const rs = quarters(q);
  const heart = q.db
    .prepare(
      `SELECT CAST(start_utc/900000 AS INTEGER) slot,AVG(hr_avg) v
    FROM wellness_hr_sample WHERE start_utc>=? AND start_utc<? GROUP BY slot ORDER BY slot`,
    )
    .all(q.a, q.b) as { slot: number; v: number }[];
  const bySlot = new Map(heart.map((h) => [h.slot, h.v]));
  const joined = rs.flatMap((p, i) => {
    const prev = rs[i - 1];
    if (!prev || p.t - prev.t > 20 * 60000 || p.t - prev.t < 10 * 60000) return [];
    const slot = Math.floor(p.t / SLOT_MS),
      last = Math.floor(prev.t / SLOT_MS);
    const v = bySlot.get(slot),
      prior = bySlot.get(last),
      date = toLocal(p.t, q.tz).date;
    if (v == null || prior == null || last + 1 !== slot || toLocal(prev.t, q.tz).date !== date) return [];
    return [{ date, hr: v - prior, glucose: p.v - prev.v }];
  });
  const comparable = group(joined, (p) => p.date).flatMap(([date, ps]) => {
    if (ps.length < 24) return [];
    const c = spearman(
      ps.map((p) => p.hr),
      ps.map((p) => p.glucose),
    );
    return c ? [{ date, pairs: ps.length, rho: c.value }] : [];
  });
  const n = comparable.length,
    eligible = daysBetween(q.from, q.to);
  const enough = n >= 7 && n >= eligible / 2;
  return {
    analysis: "signals" as const,
    ...evidence(
      q,
      "hr-glucose-changes",
      "Median within-day Spearman association of paired 15-minute changes",
      n,
      comparable.map((d) => d.date),
      0,
      enough ? median(comparable.map((p) => p.rho)) : null,
      eligible - n,
      "Watch samples only. No lag correction. Excludes constant signals and sparse dates.",
      eligible,
    ),
    confidence: enough ? "indication" : "insufficient",
    justification: "At least 24 successive-slot pairs per usable date, seven dates and half the selected dates.",
    dailyExamples: comparable.slice(0, 12),
  };
}
export function correlations(q: Query, all = nights(q)) {
  const ns = oneBrand(all, (n) => n.watch, ["hr", "hrvMs"]).rows;
  const ws = vo2max(workouts(q)),
    ds = daily(q);
  const pairs = (id: string, x: (n: Night) => number | null, y: (n: Night) => number | null) =>
    association(
      q,
      id,
      ns.map((n) => ({ ref: n.date, x: x(n), y: y(n) })),
    );
  const day = (n: Night) => {
    const d = ds.find((x) => x.date === n.date);
    return (d?.coverage.share ?? 0) >= 0.7 ? d!.mean : null;
  };
  return [
    pairedSignals(q),
    pairs("sleep-minutes/day-glucose", (n) => n.durationMin, day),
    pairs(
      "night-hr/glucose",
      (n) => n.hr,
      (n) => n.mean,
    ),
    pairs(
      "sleep-breaks/wake-glucose",
      (n) => (n.sleep ? n.interruptions.length : null),
      (n) => n.wakeGlucose,
    ),
    pairs(
      "prior-training-pte/night-hrv",
      (n) =>
        distribution(ws.filter((w) => toLocal(Date.parse(w.at), q.tz).date === addDays(n.date, -1)).map((w) => w.pte))
          .max,
      (n) => n.hrvMs,
    ),
    pairs(
      "alcohol-logged/overnight-change",
      (n) => Number(n.alcoholRecorded),
      (n) => n.change,
    ),
    pairs("illness-logged/day-glucose", (n) => Number(n.dayIllnessRecorded), day),
    pairs(
      "illness-logged/hrv",
      (n) => Number(n.illnessRecorded),
      (n) => n.hrvMs,
    ),
    pairs("night-hrv/day-glucose", (n) => n.hrvMs, day),
    pairs(
      "registered-training-minutes/vo2max",
      (n) => {
        const at = ds.findIndex((d) => d.date === n.date);
        if (at < 6) return null;
        const recent = ws.filter((w) => {
          const d = toLocal(Date.parse(w.at), q.tz).date;
          return d >= addDays(n.date, -6) && d <= n.date;
        });
        return recent.length ? recent.reduce((a, w) => a + w.durationMin, 0) : null;
      },
      (n) =>
        median(numbers(ws.filter((w) => toLocal(Date.parse(w.at), q.tz).date === n.date).map((w) => w.vo2maxEstimate))),
    ),
  ];
}
export function foodPatterns(q: Query) {
  return compareFood(q).map((m) => ({
    analysis: "meal" as const,
    ...evidence(
      q,
      "recipe:" + m.recipe,
      "Median increase for the same registered recipe and portion",
      m.n,
      m.byContext.flatMap((x) => x.refs),
      0,
      m.medianRise,
      m.excluded,
      "Portion and nutrition may be estimates.",
      m.registered,
    ),
    ...m,
  }));
}
export function recurring(q: Query, ns = nights(q)) {
  const good = ns.filter((n) => n.preWakeChange != null),
    rises = good.filter((n) => n.preWakeChange! > 0);
  return [
    {
      analysis: "pre_wake" as const,
      ...evidence(
        q,
        "pre-wake-rise",
        "Last sleep hour minus third-to-last hour",
        good.length,
        good.map((n) => n.date),
        0,
        median(numbers(good.map((n) => n.preWakeChange))),
        good.length - rises.length,
        "Only uninterrupted final three hours with sufficient samples.",
        ns.length,
      ),
      positive: rises.length,
      excluded: ns.length - good.length,
      examples: good.slice(-8).map((n) => ({
        date: n.date,
        wake: n.wake,
        preWakeChange: n.preWakeChange,
        firstFood: n.firstFood,
        rise:
          n.moves
            .filter((m) => m.kind === "rise" && m.to && n.wake && Date.parse(m.to.at) >= Date.parse(n.wake) - 3 * HOUR)
            .at(-1) ?? null,
      })),
    },
    ...dashboardSport(q)
      .filter((s) => s.n >= 2)
      .map((s) => ({
        analysis: "sport" as const,
        ...evidence(
          q,
          "exercise:" + s.group,
          "Median session nadir through four hours after exercise minus starting glucose",
          s.n,
          s.refs,
          0,
          s.medianDrop,
          s.excluded,
          "GlidePath groups nearby sessions. Only the earliest eligible session per day counts.",
          s.registered,
        ),
      })),
    ...foodPatterns(q).filter((m) => m.n >= 2),
  ];
}
export function anomalies(q: Query, ns = nights(q)) {
  return ns.flatMap((n, i) =>
    (["hr", "hrvMs", "mean", "preWakeChange"] as const).flatMap((k) => {
      const ref = ns.slice(Math.max(i - 28, 0), i).filter((d) => d[k] != null && ((k !== "hr" && k !== "hrvMs") || d.watch === n.watch));
      const vals = numbers(ref.map((d) => d[k])),
        m = median(vals),
        v = n[k];
      if (m == null || v == null || vals.length < 7) return [];
      const mad = median(vals.map((x) => Math.abs(x - m)));
      if (!mad || Math.abs(v - m) <= 3 * 1.4826 * mad) return [];
      return [
        {
          analysis: "anomaly" as const,
          ...evidence(
            q,
            k,
            "Outside three scaled median absolute deviations",
            vals.length,
            [n.date, ...ref.map((x) => x.date)],
            m,
            v,
            vals.filter((x) => Math.abs(x - m) > 3 * 1.4826 * mad).length,
            "Rolling prior 28 dates within selection. Statistical flag only.",
          ),
          date: n.date,
          mad,
        },
      ];
    }),
  );
}
export function insights(q: Query) {
  const ns = nights(q);
  return [
    ...recurring(q, ns),
    ...correlations(q, ns),
    ...anomalies(q, ns),
    ...(q.allow.includes("notes:read") ? factorComparisons(q) : []),
  ];
}
