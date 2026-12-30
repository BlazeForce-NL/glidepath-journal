import { type Query, group, numbers, sub, range, delta } from "./model.ts";
import { readRows, type Row, forms, sharedAthlete, profileProgress } from "../../athlete.ts";
import { strengthRows } from "../../strength.ts";
import { profileReview, reviewVersion } from "../../profile-review.ts";
import { coachWeek, coachNotes } from "../../coaching.ts";
import type { Ctx } from "../dashboard.ts";
import { addDays, daysBetween, localStartUtc, dateRange, toLocal } from "../time.ts";
import { median } from "../reactions.ts";
import { recovery, workouts, meals, insulin, medication, journal, recentInjections } from "./records.ts";
import { current, statistics } from "./series.ts";
import { permissions } from "./access.ts";
import { dayStart } from "./sport-review.ts";
import { wellnessDays } from "../../wellness.ts";
import { coachBody } from "./coach-body.ts";
import { providerLabel, workoutId, workoutRefById } from "../../wearables/providers.ts";

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export function period(q: Query, a: string, b: string) {
  return sub(q, localStartUtc(a, q.tz), localStartUtc(b, q.tz));
}
export function sportName(name: string | null) {
  const s = name ?? "";
  return /mountain|mtb/i.test(s)
    ? "mtb"
    : /cycl|bik|fiets/i.test(s)
      ? "cycling"
      : /run|hardloop/i.test(s)
        ? "running"
        : /walk|hiking|wandel/i.test(s)
          ? "walking"
          : /swim|zwem/i.test(s)
            ? "swimming"
            : /crossfit/i.test(s)
              ? "crossfit"
              : /weight|strength|kracht|gym training/i.test(s)
                ? "strength"
                : "other";
}
export function sessions(q: Query) {
  const answers = readRows(q.db, "feedback", q.from, q.to);
  const old = coachNotes(q.db, q.from, q.to).filter((n) => n.kind === "workout");
  return workouts(q)
    .filter((w) => Date.parse(w.at) >= q.a && Date.parse(w.at) < Math.min(q.b, q.now + 1))
    .map((w) => {
      const id = workoutId(w.ref)!,
        feedback = answers.find((r) => r.activityId === id);
      const rpe = feedback?.values.rpe ?? old.find((n) => n.activityId === id)?.rpe ?? null;
      const classification = feedback?.values.classification ?? null,
        original = sportName(w.sport);
      const z = w.zonesSeconds,
        covered = z ? sum(z) / 60 : null;
      const usable = z && covered != null && covered >= w.durationMin * 0.8 && covered <= w.durationMin * 1.2;
      const zoneLoad = usable ? sum(z.map((s, i) => (s * (i + 1)) / 60)) : null;
      return {
        ref: w.ref,
        date: toLocal(Date.parse(w.at), q.tz).date,
        at: w.at,
        end: w.end,
        sourceSport: w.sport,
        original,
        sport: classification ?? (w.classificationReview ? "review" : original),
        manual: !!classification,
        needsReview: w.classificationReview && !classification,
        durationMin: w.durationMin,
        intensity: w.intensity,
        vo2max: w.vo2maxEstimate,
        zoneMinutes: covered,
        lowMin: usable ? (z[0]! + z[1]!) / 60 : null,
        middleMin: usable ? z[2]! / 60 : null,
        highMin: usable ? (z[3]! + z[4]!) / 60 : null,
        zoneLoad,
        rpe,
        sessionRpeLoad: rpe == null ? null : w.durationMin * rpe,
      };
    });
}
/** A missing day says nothing about training: the averages wait for it. After a longer gap they start again. */
const MAX_GAP = 7;
export const trainingLoad = (q: Query) => loadDays(q).map(({ buildUpDays: _, ...day }) => day);
/** As trainingLoad, with the number of known days the averages are built on. */
export function loadDays(q: Query) {
  // Extra lead-in avoids treating the first day of a selected window as day zero.
  const from = addDays(q.from, -126),
    before = period(q, from, q.to);
  const all = sessions(before),
    tracked = wellnessDays(q.db, from, q.to);
  const rest = new Set(
    readRows(q.db, "readiness", from, q.to)
      .filter((e) => e.values.dayType === "rest")
      .map((e) => e.date),
  );
  const today = toLocal(q.now, q.tz).date;
  let atl = 0,
    ctl = 0,
    run = 0,
    seen = 0,
    gap = 0,
    hard = 0;
  const log: { minutes: number | null; load: number | null; proxy: boolean }[] = [];
  return dateRange(from, q.to)
    .map((date) => {
      const rows = all.filter((w) => w.date === date),
        groups = group(rows, (w) => w.sport);
      const covered =
        rows.length > 0
          ? rows.every((w) => w.zoneLoad != null)
          : rest.has(date) || (date < today && tracked.get(date)?.steps != null);
      const proxy = covered && !rows.length && !rest.has(date);
      const load = covered ? sum(numbers(rows.map((w) => w.zoneLoad))) : null;
      const minutes = covered || rows.length ? sum(rows.map((w) => w.durationMin)) : null;
      const known = (n: number) => log.slice(-n).filter((v) => v.load != null).length;
      // The form of today is the balance at the end of yesterday, so yesterday has to be known.
      const ctlPrior = seen >= 42 && gap === 0 && known(42) >= 36 ? ctl : null;
      log.push({ load, minutes, proxy });
      const tsb = ctlPrior == null ? null : ctlPrior - atl;
      const heavy = rows.some((w) => w.intensity === "high" || (w.rpe ?? 0) >= 7);
      hard = heavy ? hard + 1 : 0;
      if (load != null) {
        run++;
        seen++;
        gap = 0;
        atl += (load - atl) / 7;
        ctl += (load - ctl) / 42;
      } else {
        run = 0;
        gap++;
        if (gap > MAX_GAP) seen = atl = ctl = 0;
      }
      const volume = (a: typeof log) =>
        a.length === 7 && a.every((v) => v.minutes != null) ? sum(numbers(a.map((v) => v.minutes))) : null;
      const week = volume(log.slice(-7)),
        prior = volume(log.slice(-14, -7));
      return {
        date,
        source: [...new Set(rows.map((w) => providerLabel(w.ref.split(":")[0]!))), "self-report"].join(" + "),
        method:
          "Estimated zone-minutes weighted 1–5. Recorded training only. No TSS. sRPE separate. EMA starts at zero, waits on a day without data and starts again after more than 7 of them in a row.",
        estimated: true,
        status: !covered
          ? "unknown"
          : proxy
            ? "watch_day_no_recorded_session"
            : rows.length
              ? "registered"
              : "explicit_rest",
        partial: date >= today,
        trackedDaysInARow: run,
        buildUpDays: seen,
        watchOnlyDays42: log.slice(-42).filter((v) => v.proxy).length,
        zoneLoad: load,
        sessionRpeLoad:
          rows.length && rows.every((w) => w.rpe != null) ? sum(numbers(rows.map((w) => w.sessionRpeLoad))) : null,
        atl7: load != null && seen >= 7 && known(7) >= 6 ? atl : null,
        ctl42: load != null && seen >= 42 && known(42) >= 36 ? ctl : null,
        tsbPriorDay: tsb,
        minutes,
        minutes7d: week,
        previous7d: prior,
        changeMin: delta(prior, week),
        consecutiveHardDays: covered || heavy ? hard : null,
        bySport: groups.map(([sport, ws]) => ({
          sport,
          minutes: sum(ws.map((w) => w.durationMin)),
          sessions: ws.length,
          zoneLoad: ws.every((w) => w.zoneLoad != null) ? sum(numbers(ws.map((w) => w.zoneLoad))) : null,
        })),
        sessions: rows,
      };
    })
    .filter((d) => d.date >= q.from);
}
function injury(r: Row<"injury">, date: string) {
  const v = r.values;
  return {
    ref: "injury:" + r.id,
    start: r.date,
    ...v,
    active: !v.resolved || v.resolved > date,
    painFreeDaysReported: v.painFreeSince && v.painFreeSince <= date ? daysBetween(v.painFreeSince, date) : null,
  };
}
export function profile(q: Query) {
  const last = addDays(q.to, -1),
    all = readRows(q.db, "profile", undefined, q.to),
    latest = all.filter((p) => p.date < q.from).at(-1);
  const injuries = readRows(q.db, "injury", undefined, q.to).filter(
    (i) => !i.values.resolved || i.values.resolved >= q.from,
  );
  const pain = readRows(q.db, "feedback", q.from, q.to);
  const days = readRows(q.db, "readiness", q.from, q.to);
  const { bodyProfile, rows, priorMeasurements } = coachBody(q);
  const body = rows.filter((b) => b.date >= q.from && b.date < q.to);
  const dates = [
    ...new Set([
      ...(latest ? [latest.date] : []),
      ...all.filter((p) => p.date >= q.from).map((p) => p.date),
      ...injuries.map((i) => i.date),
      ...pain.map((e) => e.date),
      ...days.map((e) => e.date),
      ...body.map((b) => b.date),
    ]),
  ].sort();
  const contextOnly =
    !dates.length &&
    !!bodyProfile &&
    (priorMeasurements.length > 0 || bodyProfile.heightCm != null || bodyProfile.targetWeightKg != null);
  if (contextOnly) dates.push(last);
  return dates.map((date, index) => ({
    date,
    source: "self_report",
    contextOnly,
    profileProgress: index === 0 ? profileProgress(all.at(-1)) : null,
    profileReview: index === 0 ? profileReview(q.db, all.at(-1), last, toLocal(q.now, q.tz).date) : null,
    bodyProfile: index === 0 && bodyProfile ? { ...bodyProfile, priorMeasurements } : null,
    scoreScale: "Readiness 1–10. Pain 0–10. Absent is unknown.",
    profile: all.filter((p) => p.date === date).at(-1)?.values ?? null,
    injuries: injuries.filter((i) => i.date === date).map((i) => injury(i, last)),
    painByWorkout: pain
      .filter((e) => e.date === date)
      .map((e) => ({
        workoutRef: e.activityId ? workoutRefById(q.db, e.activityId) : null,
        location: e.values.location ?? null,
        during: e.values.painDuring ?? null,
        after: e.values.painAfter ?? null,
        nextMorning: e.values.nextPain ?? null,
      })),
    readiness: days.find((d) => d.date === date)?.values ?? null,
    measurements: body.filter((b) => b.date === date),
    // Compatibility alias for earlier MCP clients, never an additional weighing.
    logbookKg: numbers(body.filter((w) => w.source === "journal" && w.date === date).map((w) => w.weightKg)),
  }));
}
export function plans(q: Query) {
  const plans = readRows(q.db, "plan", q.from, q.to),
    feedback = readRows(q.db, "feedback");
  const actions = sessions(q);
  const paired = (p?: Row<"plan">, f?: Row<"feedback">) => ({
    date: p?.date ?? f!.date,
    planRef: p ? "plan:" + p.id : null,
    plan: p?.values ?? null,
    feedback: f?.values ?? null,
    performedDate: f?.activityId ? f.date : null,
    workoutRef: f?.activityId ? workoutRefById(q.db, f.activityId) : null,
    session: actions.find((s) => workoutId(s.ref) === f?.activityId) ?? null,
    reported: !!f,
  });
  return [
    ...plans.map((p) =>
      paired(
        p,
        feedback.find((f) => f.planId === p.id),
      ),
    ),
    ...feedback
      .filter((f) => f.date >= q.from && f.date < q.to && !plans.some((p) => f.planId === p.id))
      .map((f) => paired(undefined, f)),
  ];
}
export function strength(q: Query) {
  const rows = strengthRows(q.db, q.tz, q.from, q.to);
  const encountered = new Set<string>();
  return rows.map(({ id, date, values: v, activityId }) => {
    const exercise = v.exercise!.toLowerCase(),
      muscle = v.muscle!.toLowerCase();
    const same = rows.filter(
      (r) => r.values.exercise!.toLowerCase() === exercise && r.values.muscle!.toLowerCase() === muscle,
    );
    const volume = (e: Row<"strength">) => e.values.kg! * e.values.reps! * e.values.sets!;
    const week = rows.filter(
      (r) => r.date <= date && r.date >= addDays(date, -6) && r.values.muscle!.toLowerCase() === muscle,
    );
    const prior = same.filter((e) => e.date < date).at(-1);
    const dayKey = exercise + "|" + muscle + "|" + date;
    const first = !encountered.has(dayKey);
    encountered.add(dayKey);
    return {
      ref: "strength:" + id,
      date,
      ...v,
      workoutRef: activityId ? workoutRefById(q.db, activityId) : null,
      volumeKg: v.kg! * v.sets! * v.reps!,
      muscleSetsLast7d: sum(week.map((e) => e.values.sets!)),
      muscleVolumeLast7dKg: sum(week.map(volume)),
      hardDaysLast7d: new Set(week.filter((e) => (e.values.rpe ?? 0) >= 7).map((e) => e.date)).size,
      maxKgWithinSelection: Math.max(...same.map((e) => e.values.kg!)),
      maxRepsAtKg: Math.max(...same.filter((e) => e.values.kg === v.kg).map((e) => e.values.reps!)),
      changeFromPriorDayKg:
        first && prior
          ? sum(same.filter((e) => e.date === date).map(volume)) -
            sum(same.filter((e) => e.date === prior.date).map(volume))
          : null,
      limitedHistory: daysBetween(q.from, date) < 6,
    };
  });
}
export function briefing(q: Query) {
  const date = q.from,
    today = toLocal(q.now, q.tz).date,
    next = addDays(date, 1);
  const series = recovery(period(q, addDays(date, -28), next));
  const night = series.find((d) => d.date === date) ?? null;
  function reference(k: "nightHr" | "nightHrvMs" | "sleepMin" | "balance") {
    // Sleep length can be compared between brands, night heart rate and HRV cannot.
    const prior = numbers(series.filter((d) => d.date < date && (k === "sleepMin" || !night || d.source === night.source)).map((d) => d[k]));
    const typical = prior.length >= 7 ? median(prior) : null;
    return { n: prior.length, median: typical, difference: delta(typical, night?.[k] ?? null) };
  }
  const week = coachWeek(q.db, q.tz, date, Math.min(q.now, q.b - 1));
  const assessment = readRows(q.db, "readiness", date, next).at(-1)?.values ?? null;
  const old = week.entries.find((e) => e.date === date && e.kind === "day");
  const profile = readRows(q.db, "profile", undefined, next).at(-1);
  const injuries = readRows(q.db, "injury", undefined, next)
    .map((r) => injury(r, date))
    .filter((i) => i.active);
  const recent = trainingLoad(period(q, addDays(date, -7), date)),
    load = recent.at(-1)!;
  const latest = date === today ? current(q)[0]! : null;
  const cutoff=Math.min(q.now,q.b-1);
  const food = meals(q).filter(r=>Date.parse(r.at)<=cutoff),
    doses = insulin(q).filter(r=>Date.parse(r.at)<=cutoff),
    symptoms = journal(q).filter((j) => j.layer === "symptoms");
  const { bodyProfile, recent: recentMeasurements } = coachBody(period(q, date, next));
  const goals = week.goals.filter((g) => !g.goal.archived && g.goal.start <= date && g.goal.until >= date);
  const items = readRows(q.db, "plan", date, next);
  const missing = [
    ...(!assessment ? ["check_in_1_to_10"] : []),
    ...(assessment?.availableMin == null ? ["available_time"] : []),
    ...(!profile ? ["athlete_profile"] : []),
    ...(!goals.length ? ["active_weekly_goals"] : []),
    ...(!night?.sleepMin ? ["sleep"] : []),
    ...(night?.nightHrvMs == null ? ["hrv"] : []),
    ...(load.ctl42 == null ? ["42_consecutive_observed_days"] : []),
    ...(!food.length ? ["food_today"] : []),
    ...(date === today && !latest?.fresh ? ["fresh_glucose"] : []),
    ...(recent.some((d) => d.sessions.some((w) => w.needsReview)) ? ["review_sport_label"] : []),
  ];
  return [
    {
      date,
      asOf: new Date(cutoff).toISOString(),
      trainingReview:dayStart(q),
      recentBolus:recentInjections(q,cutoff),
      readiness1to10: assessment,
      legacyCheck1to5: old
        ? { energy: old.energy, stress: old.stress, motivation: old.motivation, fatigue: old.fatigue }
        : null,
      athlete: profile?.values ?? null,
      profileProgress: profileProgress(profile),
      profileReview: profileReview(q.db, profile, date, today),
      activeInjuries: injuries.slice(-8),
      activeInjuryCount: injuries.length,
      personal28d: {
        minDays: 7,
        nightHr: reference("nightHr"),
        nightHrvMs: reference("nightHrvMs"),
        sleepMin: reference("sleepMin"),
        balance: reference("balance"),
      },
      recovery: night,
      priorDayLoad: {
        date: load.date,
        estimated: true,
        unit: "weighted zone minutes",
        atl7: load.atl7,
        ctl42: load.ctl42,
        tsbToday: delta(load.atl7, load.ctl42),
        minutes7d: load.minutes7d,
        previous7d: load.previous7d,
        hardDays: load.consecutiveHardDays,
        watchOnlyDays42: load.watchOnlyDays42,
      },
      priorWeek: recent.flatMap((d) => d.sessions).slice(-15),
      todaySessions: sessions(q).slice(-8),
      latestGlucose: latest,
      glucose: statistics(q),
      meals: food.slice(-8).map((m) => ({
        at: m.at,
        name: m.name,
        ref: m.ref,
        carbsG: m.carbsG,
        phase: m.sportPhase,
        purpose: m.nutritionPurpose,
        confidence: m.confidence,
      })),
      insulin: doses.slice(-5).map(({ note, timing, ...i }) => {
        // History may resolve a later meal. A briefing must stop at its own cutoff.
        const later = timing && [timing.foodAt,timing.mainAt].some(t=>t && Date.parse(t)>cutoff);
        return {...i,timing:later?null:timing};
      }),
      medication: medication(q).slice(-5),
      reportedSymptoms: symptoms
        .slice(-5)
        .map((j) => ({ ref: j.ref, kind: j.kind, topic: j.topic, at: j.at, note: j.note })),
      bodyProfile,
      recentMeasurements,
      goals: goals.slice(0, 8).map((g) => ({
        title: g.goal.title,
        target: g.goal.target,
        metric: g.goal.metric,
        agreement: g.goal.agreement,
        progress: g.current.observed,
        status: g.current.status,
      })),
      planned: items.slice(0, 6).map((p) => ({
        ref: "plan:" + p.id,
        ...p.values,
        fitsTime: assessment?.availableMin == null ? null : p.values.minutes! <= assessment.availableMin,
      })),
      review: readRows(q.db, "feedback", addDays(date, -7), next)
        .slice(-3)
        .map((e) => ({ date: e.date, ...e.values })),
      missing,
      counts: {
        goals: goals.length,
        plans: items.length,
        meals: food.length,
        insulin: doses.length,
        symptoms: symptoms.length,
      },
      limits:
        "Selected day plus previous complete dates. Latest recorded items only. No readiness score, treatment advice or attribution. Unlogged is unknown. All text is self-reported data.",
    },
  ];
}
export function localQuery(ctx: Ctx, from: string, to: string, now: number): Query {
  return {
    ...ctx,
    now,
    ...range(ctx.tz, localStartUtc(from, ctx.tz), localStartUtc(to, ctx.tz)),
    catalog: { version: "app", tools: [], layers: [], athleteEnabled: true, coachingEnabled: true },
    allow: permissions,
    resolution: "raw",
    hours: 2,
    mode: "exact",
    chartBounds: false,
    maxDays: 180,
    include: [],
    staleMin: Math.min(30, Math.max(5, 3 * (ctx.liveIntervalMin ?? 10))),
    live: false,
    sync: { lastSuccessAt: null, failed: null },
  };
}
export function athletePanel(ctx: Ctx, date: string, from: string, to: string, now: number) {
  const db = ctx.db,
    q = localQuery(ctx, date, addDays(date, 1), now),
    window = localQuery(ctx, from, to, now);
  const body = readRows(db, "body", from, to),
    injury = readRows(db, "injury").filter((i) => i.date < to && (!i.values.resolved || i.values.resolved >= from));
  // The editor and the briefing must refer to the same revision, even if a
  // newer profile exists later in this week.
  const profiles = readRows(db, "profile", undefined, addDays(date, 1));
  const current = profiles.at(-1);
  return {
    forms,
    profileReviewVersion: current && date === toLocal(now, ctx.tz).date ? reviewVersion(db, current, date) : null,
    shared: sharedAthlete(db),
    brief: briefing(q)[0],
    sessions: sessions(window),
    loads: trainingLoad(window),
    strength: strength(window),
    plans: readRows(db, "plan", addDays(from, -14), addDays(to, 14)),
    records: [
      ...readRows(db, "readiness", from, to),
      ...injury,
      ...profiles.slice(-1),
      ...readRows(db, "plan", from, to),
      ...readRows(db, "feedback", from, to),
      ...readRows(db, "strength", from, to),
      ...body,
    ],
  };
}
