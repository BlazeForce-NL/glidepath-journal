import { sleepNights } from "../../wellness.ts";
import { dayRows, MIN } from "../compute.ts";
import { evidence, excursions, HOUR, mealResponse, median, movements, runs, sliceAt } from "../reactions.ts";
import { addDays, toLocal } from "../time.ts";
import { sessionContext, sessionGlucose } from "../sport-glucose.ts";
import type { Reading } from "../events.ts";
import { type Query, delta, group, iso, sub, numbers } from "./model.ts";
import { journal, moments, workouts, entries, mealLinks, mealLevels, goodEnough } from "./records.ts";
import type { Level } from "../../nutrition-quality.ts";
import { quarters, detail, point } from "./series.ts";

export function area(points: Reading[], base: number | null, high: number) {
  let total = 0,
    above = 0,
    observed = 0;
  for (const part of runs(points))
    for (let i = 1; i < part.length; i++) {
      const a = part[i - 1]!,
        b = part[i]!,
        dt = (b.t - a.t) / MIN;
      if (dt <= 0) continue;
      observed += dt;
      if (a.v > high && b.v > high) above += dt;
      if (base == null) continue;
      const x = a.v - base,
        y = b.v - base;
      if (x >= 0 && y >= 0) total += ((x + y) * dt) / 2;
      else if (x > 0 || y > 0) total += (dt * Math.max(x, y) ** 2) / (2 * Math.abs(y - x));
    }
  return {
    positiveIAUC: base == null || !observed ? null : total,
    aboveMin: observed ? above : null,
    observedMin: observed || null,
  };
}
export function mealReactions(q: Query) {
  const full = sub(q, q.a - 6 * HOUR, Math.min(q.now + 1, q.b + 12 * HOUR));
  if (full.a >= full.b) return [];
  const all = moments(full),
    rs = detail(full),
    slots = quarters(full),
    logs = entries(full),
    levels = mealLevels(full, all, logs),
    links=mealLinks(full,all),
    context = journal(full);
  const sleeps = q.allow.includes("sleep:read") ? sleepNights(q.db, q.from, addDays(q.to, 1)) : null;
  return all
    .filter((e) => e.t >= q.a && e.t < q.b && e.kind === "meal" && (!q.id || e.key === q.id) && goodEnough(q, levels.get(e.key)))
    .map((e) => {
      const standard = mealResponse(e, all, slots, rs, q.now, q.settings.high);
      const start = e.t,
        end = start + q.hours * HOUR,
        log = logs.get(e.logEntryId ?? -1);
      const other = all.filter((m) => m.kind === "meal" && m.key !== e.key && m.t >= start && m.t < end);
      const until = Math.min(q.now + 1, end, other[0]?.t ?? Infinity);
      const exercise = all.filter(
        (m) =>
          (m.kind === "exercise" || m.exerciseMin != null) &&
          m.t < end &&
          (m.t >= start || (m.workoutStats?.endUtc ?? m.t + (m.exerciseMin ?? 0) * MIN) > start),
      );
      const checks = evidence(rs, start, until),
        pts = sliceAt(rs, start, until),
        peak = checks.high,
        base = standard.pre?.v ?? null;
      const linkedInsulin=links(e.logEntryId);
      const stop=all.find(m=>m.kind==="meal"&&m.key!==e.key&&m.t>=start)?.t??Infinity;
      const requested = q.productId ? end : start+4*HOUR;
      const limit=Math.min(stop,q.now+1,requested);
      const four=evidence(rs,start,limit);
      const hourly=[1,2,3,4].filter(hour=>!q.productId || hour<=q.hours).map(hour=>{
        const target=start+hour*HOUR;
        const samples=target>q.now||target>=stop?[]:sliceAt(rs,target-10*MIN,Math.min(stop,q.now+1,target+10*MIN+1,q.productId?end+1:Infinity));
        const nearest=samples.sort((a,b)=>Math.abs(a.t-target)-Math.abs(b.t-target))[0];
        return {hour,reading:point(nearest)};
      });
      const below=excursions(sliceAt(rs,start,limit),q.settings.low,q.settings.high).filter(l=>l.side==="below");
      const fourCheck=q.productId && q.hours>4 ? evidence(rs,start,Math.min(limit,start+4*HOUR)) : four;
      const fullWindow=limit>=start+4*HOUR && fourCheck.adequate && fourCheck.maxGapMin<=20;
      const connected = runs(pts).length === 1 && checks.maxGapMin <= 20;
      const returned =
        connected && peak && base != null && peak.v > base + 0.5
          ? pts.find((p) => p.t > peak.t && Math.abs(p.v - base) <= 0.5)
          : null;
      const later =
        connected && base != null
          ? movements(pts, 20 * MIN, 0.8, 15 * MIN).filter((l) => l.kind === "rise" && l.end.v > base + 0.5)
          : [];
      const complete = connected && checks.adequate && until === end && base != null;
      const med = context.filter(
        (j) => j.layer === "medication" && Date.parse(j.at) >= start - 3 * HOUR && Date.parse(j.at) < end,
      );
      const injection = all.filter(
        (m) =>
          m.t >= start - 3 * HOUR &&
          m.t < end &&
          (m.basal != null || m.bolus != null || m.otherInsulin != null || m.basalPending),
      );
      const nextSleep = sleeps?.get(addDays(e.localDate, 1));
      const workplaces=q.productId ? [...new Set(context.filter(j=>j.place && j.localDate===e.localDate).map(j=>j.place))] : [];
      const night =
        nextSleep &&
        nextSleep.startUtc > start &&
        nextSleep.startUtc - start < 12 * HOUR &&
        !all.some((m) => m.kind === "meal" && m.t > start && m.t < nextSleep.startUtc)
          ? nextSleep.wakeDate
          : null;
      return {
        ref: e.key,
        at: iso(start)!,
        followingNightCandidate: night,
        linkedInsulin, hourly, lowThreshold:q.settings.low, fourHourComplete:fullWindow,
        lowEpisodes:below.length|| ((q.productId?complete:fullWindow)?0:null),
        laterFood:stop<requested,
        activity4h:all.some(m=>(m.kind==="exercise"||!!m.exerciseMin)&&m.t<Math.min(requested,start+4*HOUR)&&
          (m.t>=start||(m.workoutStats?.endUtc??m.t+(m.exerciseMin??0)*MIN)>start)),
        carbRecorded:e.carbs!=null && e.carbsQuality!=="suggested" && e.carbsQuality!=="lower_bound",
        name: log?.mealName ?? null,
        recipe: log?.mealId ?? null,
        portion: log?.portion ?? null,
        carbs: e.carbs,
        dataQuality: levels.get(e.key) ?? null,
        category: log?.moment ?? null,
        windowHours: q.hours,
        observedUntil: iso(until),
        baseline: point(standard.pre),
        peak: point(peak),
        rise: delta(base, peak?.v ?? null),
        peakMin: peak ? (peak.t - start) / MIN : null,
        returnedAt: iso(returned?.t),
        returnMin: returned ? (returned.t - start) / MIN : null,
        tolerance: 0.5,
        ...area(pts, base, q.settings.high),
        delayedPeak: point(
          connected && peak && peak.t >= start + 2 * HOUR && base != null && peak.v > base + 0.5 ? peak : null,
        ),
        secondPeak: point(later.find((l, i) => i > 0 && l.end.t >= later[0]!.end.t + 30 * MIN)?.end),
        exercise: exercise.map((x) => x.key),
        otherMeals: other.map((x) => x.key),
        overlap: !!other.length || !!e.overlap,
        medication: med.map((m) => m.ref),
        insulin: injection.map((m) => m.key),
        workplace: q.productId ? (workplaces.length>1 ? "mixed" : workplaces[0] ?? null)
          : context.find((j) => j.place && toLocal(Date.parse(j.at), q.tz).date === e.localDate)?.place ?? null,
        recordedWalk: exercise.some((m) =>
          /wandelen|walking|walk|wandel/i.test(
            m.workoutStats?.label ?? logs.get(m.logEntryId ?? -1)?.exerciseType ?? "",
          ),
        ),
        n: checks.n,
        coverage: checks.fraction,
        complete,
        eligible: complete && !linkedInsulin?.uncertain && !e.overlap && !e.unverified && !e.exclusion,
        dashboard2hRise: q.productId && q.hours<2 ? null : standard.rise,
      };
    });
}
// Match only comparable snapshots. Hourly observations have their own
// denominators. A truncated 4-hour window cannot establish absence of lows.
export const levelCounts = (rows: { dataQuality: Level | null }[]) => {
  const n = (level: Level | null) => rows.filter((r) => r.dataQuality === level).length;
  return { verified: n("verified"), partial: n("partial"), review: n("review"), unknown: n(null) };
};
export function mealGroups(q:Query, rows=mealReactions(q)) {
  const logs=entries(q), ids=new Map(moments(q).map(e=>[e.key,e.logEntryId]));
  return group(rows,r=>{
    const snapshot=logs.get(ids.get(r.ref)??-1);
    return JSON.stringify([r.recipe??r.name?.trim().toLowerCase()??r.ref,r.portion,
      snapshot?.mealItems??null,snapshot?.carbsExtra??null,r.linkedInsulin?.context??null,r.linkedInsulin?.bolusStatus]);
  }).map(([,items])=>{
    const first=items[0]!, valid=items.filter(m=>m.eligible);
    const lows=numbers(valid.map(r=>r.lowEpisodes));
    return {mode:"context",name:first.name,recipe:first.recipe,portion:first.portion,
      context:first.linkedInsulin?.context??null,bolusStatus:first.linkedInsulin?.bolusStatus??"unknown",
      registered:items.length,n:valid.length,dataQuality:levelCounts(items),windowHours:q.hours,carbRecords:items.filter(i=>i.carbRecorded).length,
      review:items.filter(r=>r.linkedInsulin?.uncertain).length,
      medianCoverage:median(numbers(items.map(r=>r.coverage))),
      medianBaseline:median(numbers(valid.map(r=>r.baseline?.mmolL))),
      medianRise:median(numbers(valid.map(r=>r.rise))),medianPeakMin:median(numbers(valid.map(r=>r.peakMin))),
      hourly:[0,1,2,3].map(i=>{
        const values=numbers(valid.map(m=>m.hourly[i]?.reading?.mmolL));
        return {hour:i+1,n:values.length,median:median(values)};
      }),
      lowThreshold:q.settings.low,observedLowEpisodes:lows.length?lows.reduce((s,n)=>s+n,0):null,
      complete4h:valid.filter(m=>m.fourHourComplete).length,
      exercise:items.filter(r=>r.activity4h).length,laterFood:items.filter(r=>r.laterFood).length,
      examples:items.slice(0,5).map(m=>({ref:m.ref,at:m.at,eligible:m.eligible,coverage:m.coverage,
        injections:m.linkedInsulin?.injections.slice(0,5)??[]}))};
  });
}
export function exerciseReactions(q: Query) {
  const nearby = workouts(sub(q, q.a - 4 * HOUR, q.b + 4 * HOUR));
  const ws = workouts(q).filter((w) => !q.id || w.ref === q.id);
  if (!ws.length) return [];
  const full = sub(
    q,
    Math.min(...ws.map((w) => Date.parse(w.at))) - 6 * HOUR,
    Math.min(q.now + 1, Math.max(...ws.map((w) => Date.parse(w.end!))) + 32 * HOUR),
  );
  const rs = quarters(full),
    all = moments(full),
    marks = journal(full);
  return ws.map((w) => {
    const start = Date.parse(w.at),
      end = Date.parse(w.end!);
    const date = addDays(toLocal(end, q.tz).date, 1);
    const night = dayRows([date], rs, [], q.settings, q.tz)[0];
    const g = sessionGlucose(rs, start, end, q.settings.low, {
      date,
      lowest: night?.nightAdequate ? night.nightLowest : null,
    }).glucose;
    const during = evidence(rs, start, end),
      after = evidence(rs, end, end + 4 * HOUR);
    const adequateDuring=g.duringQuality==="sufficient";
    const change = delta(g.start, g.end);
    const fasting = marks
      .filter((m) => !m.allDay && m.layer === "notes" && Date.parse(m.at) >= start - HOUR && Date.parse(m.at) <= start)
      .flatMap((m) => m.tags ?? [])
      .filter((t) => t === "fed" || t === "fasted");
    return {
      ref: w.ref,
      at: w.at,
      end: w.end,
      sport: w.sport,
      label: w.label,
      intensity: w.intensity,
      fasting: new Set(fasting).size === 1 ? fasting[0]! : null,
      glucose: { ...g, lowReadings: during.n + after.n ? g.lowReadings : null },
      minDuring: point(during.low),
      maxDuring: point(during.high),
      change,
      ratePerMin: change != null && end > start && adequateDuring && !w.classificationReview ? (change * MIN) / (end - start) : null,
      overallQuality:g.quality,
      classificationReview:w.classificationReview,
      sourceResolution:"quarter",
      duringQuality:g.duringQuality,
      duringN: during.n,
      duringCoverage: during.fraction,
      after4hLow: point(after.low),
      recoveryComplete: after.adequate && end + 4 * HOUR <= q.now,
      nightChange: delta(g.end, g.nightLowest),
      intake: sessionContext(all, start, end).intake,
      otherSessions: nearby
        .filter((s) => w.ref !== s.ref && Date.parse(s.at) < end + 4 * HOUR && Date.parse(s.end!) > start - 4 * HOUR)
        .map((s) => s.ref),
    };
  });
}
export function compareFood(q: Query) {
  const logs = entries(q),
    keys = new Map(moments(q).map((e) => [e.key, e]));
  const meals = mealReactions(q).filter((m) => m.recipe != null);
  return group(meals, (m) => {
    const e = keys.get(m.ref),
      l = logs.get(e?.logEntryId ?? -1);
    // Compare the actual snapshot, including ingredient edits. A recipe ID alone can span revisions.
    return JSON.stringify([m.recipe, m.portion, e?.dayPart, l?.carbsExtra ?? 0, l?.mealItems ?? m.ref]);
  }).map(([, rows]) => {
    const comparable = rows.filter((m) => m.eligible);
    return {
      mode: "exact",
      linkedExamples:rows.slice(0,5).map(r=>({ref:r.ref,linkedInsulin:r.linkedInsulin,coverage:r.coverage})),
      exclusions: rows
        .filter((m) => !m.eligible)
        .map((m) => ({
          ref: m.ref,
          reason: m.overlap ? "overlap" : !m.complete ? "incomplete" : "unverified_or_excluded",
        })),
      recipe: rows[0]!.recipe,
      portion: rows[0]!.portion,
      name: rows[0]!.name,
      dayPart: keys.get(rows[0]!.ref)?.dayPart ?? null,
      registered: rows.length,
      n: comparable.length,
      dataQuality: levelCounts(rows),
      medianRise: median(numbers(comparable.map((m) => m.rise))),
      excluded: rows.length - comparable.length,
      byContext: group(
        comparable,
        (m) =>
          (m.workplace ?? "unknown") +
          "/" +
          (m.recordedWalk ? "walk" : m.exercise.length ? "exercise" : "none_recorded"),
      ).map(([context, a]) => ({
        context,
        n: a.length,
        medianRise: median(numbers(a.map((m) => m.rise))),
        refs: a.slice(0, 20).map((m) => m.ref),
      })),
    };
  });
}
export function compareSports(q: Query) {
  return group(exerciseReactions(q), (w) =>
    [w.label, w.intensity ?? "unknown", w.fasting ?? "unreported"].join("/"),
  ).map(([group, rows]) => {
    const rates = rows.filter((w) => w.ratePerMin != null && !w.otherSessions.length);
    return {
      mode: "exact",
      group,
      exclusions: rows
        .filter((w) => w.ratePerMin == null || w.otherSessions.length)
        .map((w) => ({
          ref: w.ref,
          missingRate: w.ratePerMin == null,
          nearbyWorkout: w.otherSessions.length > 0,
        })),
      registered: rows.length,
      n: rates.length,
      medianRate: median(numbers(rates.map((w) => w.ratePerMin))),
      medianChange: median(numbers(rates.map((w) => w.change))),
      excluded: rows.length - rates.length,
      refs: rates.slice(0, 20).map((w) => w.ref),
    };
  });
}
