import { MANUAL } from "../../manual-sleep.ts";
import { linkIndex } from "../../meal-insulin.ts";
import type { RawEvent } from "../events.ts";
import { sub } from "./model.ts";
import { basalDays } from "../../basal-schedule.ts";
import { listEntries } from "../../logbook.ts";
import { journalWindow } from "../../journal.ts";
import { timing, legacyFactors } from "./context.ts";
import { loadRange } from "../dashboard.ts";
import { nutrient } from "../nutrition.ts";
import { mealQuality, type Level } from "../../nutrition-quality.ts";
import { localStartUtc, toLocal } from "../time.ts";
import { listWorkouts, wellnessDays, sleepNights } from "../../wellness.ts";
import { intensityOf, zonesOf, reviewSport } from "../sport-glucose.ts";
import { MIN } from "../compute.ts";
import { iso, text, type Query, type Layer } from "./model.ts";
import { isWatch, providerLabel, watchTable, workoutRef } from "../../wearables/providers.ts";
import { trainingSources } from "../../wearables/resolve.ts";

export const moments = (q: Query) =>
  loadRange(q, q.from, q.to)
    .events.filter((e) => !e.sameAs && e.t >= q.a && e.t < q.b)
    .sort((a, b) => a.t - b.t || a.key.localeCompare(b.key));
export const entries = (q: Query) => new Map(listEntries(q.db, q.a, q.b, q.tz).map((e) => [e.id, e]));
export function mealLinks(q:Query, all=moments(q)) {
  const index=linkIndex(q.db,q.a,q.b);
  const seen=new Set(all.filter(e=>e.possibleDuplicateOf?.length).map(e=>e.key));
  return (id:number|null)=>{
    if(!q.allow.includes("insulin:read")) return null;
    const link=index.meal(id);
    const injections=link.injections.map(i=>{
      const at=Date.parse(i.injectedAt);
      const review=at>=q.a&&at<q.b?seen.has(i.ref):moments(sub(q,at,at+1)).some(e=>e.key===i.ref&&e.possibleDuplicateOf?.length);
      return {...i,possibleDuplicate:review,confirmed:!review && at<=q.now};
    });
    const uncertain=injections.some(i=>!i.confirmed);
    return {...link,injections,uncertain,bolusStatus:uncertain?"unknown":link.bolusStatus};
  };
}
const quality = ({ correctedAt, ...rest }: ReturnType<typeof mealQuality>) => ({ ...rest, correctedAt: iso(correctedAt) });
const LEVELS: Level[] = ["review", "partial", "verified"];
/** How far the nutritional data of each food moment can be trusted. Null for a moment without a logged composition. */
export function mealLevels(q: Query, all = moments(q), logs = entries(q)): Map<string, Level | null> {
  return new Map(all.map((e) => {
    const l = logs.get(e.logEntryId ?? -1);
    return [e.key, l?.mealItems?.length ? mealQuality(q.db, l).level : null];
  }));
}
/** Without a requested minimum everything counts. With one, a meal of unknown quality does not. */
export const goodEnough = (q: Query, level: Level | null | undefined): boolean =>
  !q.minQuality || (!!level && LEVELS.indexOf(level) >= LEVELS.indexOf(q.minQuality));
export function meals(q: Query) {
  const all=moments(q);
  const links=q.allow.includes("insulin:read")?mealLinks(q,all):null;
  const logs = entries(q);
  return all
    .filter((e) => e.kind === "meal" || e.carbs != null)
    .map((e) => {
      const l = logs.get(e.logEntryId ?? -1) ?? null;
      return {
        kind: "meal",
        linkedInsulin:links?.(e.logEntryId)??null,
        at: iso(e.t)!,
        ref: e.key,
        source: e.source,
        name: l?.mealName ?? null,
        recipeId: l?.mealId ?? null,
        category: l?.moment ?? null,
        portion: l?.portion ?? null,
        carbsG: e.carbs,
        confidence: e.carbsQuality ?? null,
        sportPhase: l?.sportPhase ?? null,
        nutritionPurpose: l?.nutritionPurpose ?? null,
        note: text(q, l?.note ?? (e.source !== "log" ? (e.libreMealNote ?? e.description) : null)),
        sugarsG: nutrient(l, "sugars"),
        proteinG: nutrient(l, "protein"),
        fatG: nutrient(l, "fat"),
        fibreG: nutrient(l, "fibre"),
        kcal: nutrient(l, "kcal"),
        dataQuality: l?.mealItems?.length ? quality(mealQuality(q.db, l)) : null,
        ingredients:
          l?.mealItems?.map((i) => ({
            ingredient: i.ingredient,
            grams: i.amount * (l.portion ?? 1),
            carbsG: i.carbs == null ? null : i.carbs * (l.portion ?? 1),
            source: i.nevo ? "NEVO" : "log",
            estimated: i.estimated ?? null,
          })) ?? null,
      };
    });
}
export function confirmedInjection(e:RawEvent, now:number) {
  return e.t<=now && !e.basalPending && !e.unverified && !e.possibleDuplicateOf?.length &&
    !!(e.basal||e.bolus||e.otherInsulin);
}
export function insulin(q: Query) {
  const links=linkIndex(q.db,q.a,q.b);
  const logs = entries(q);
  return moments(q)
    .filter(
      (e) => e.kind === "insulin" || e.basal != null || e.bolus != null || e.otherInsulin != null || e.basalPending,
    )
    .map((e) => {
      const l = logs.get(e.logEntryId ?? -1);
      return {
        at: iso(e.t)!,
        kind: "insulin",
        productId:l?.insulinTypeId??null,
        timing:q.allow.includes("nutrition:read")?links.dose(e.logEntryId):null,
        possibleDuplicate:!!e.possibleDuplicateOf?.length,
        reviewRefs:e.possibleDuplicateOf??[],
          confirmed:confirmedInjection(e,q.now),
        ref: e.key,
        source: e.source,
        name: l?.insulinName ?? null,
        unit: "EH",
        basal: e.basalPending ? null : e.basal,
        bolus: e.basalPending ? null : e.bolus,
        other: e.basalPending ? null : e.otherInsulin,
        plannedUnits: e.basalPending ? (l?.insulinUnits ?? null) : null,
        status: e.basalPending ? "awaiting_confirmation" : e.unverified ? "unknown" : (l?.basalStatus ?? "recorded"),
        note: text(q, l?.note ?? (e.source === "journal" ? e.description : null)),
      };
    });
}
export function insulinTotals(q:Query, rows=insulin(q)) {
  const confirmed=rows.filter(r=>r.confirmed);
  function total(field:"basal"|"bolus"|"other",matches=confirmed) {
    const values=matches.flatMap(r=>r[field]==null?[]:[r[field]]);
    return values.length?Math.round(values.reduce((a,b)=>a+b,0)*100)/100:null;
  }
  const meals=confirmed.filter(r=>r.timing?.mealRef);
  const optional=confirmed.filter(r=>r.timing?.agreementId!=null);
  return {unit:"EH",confirmedCount:confirmed.length,basal:total("basal"),bolus:total("bolus"),other:total("other"),
    linkedMealBolus:q.allow.includes("nutrition:read")?total("bolus",meals):null,
    optionalUses:q.allow.includes("nutrition:read")?optional.length:null,
    pending:rows.filter(r=>r.status==="awaiting_confirmation").length,
    reviewCount:rows.filter(r=>r.possibleDuplicate).length,uncertain:confirmed.length!==rows.length,
    missingBasal:!confirmed.some(r=>r.basal!=null),missingBolus:!confirmed.some(r=>r.bolus!=null)};
}
export function recentInjections(q:Query, at:number) {
  if(!q.allow.includes("insulin:read")) return null;
  const cutoff=Math.min(q.now,at),from=cutoff-6*60*MIN;
  const rows=insulin(sub(q,from,cutoff+1)).filter(r=>r.bolus!=null);
  const injections=rows.filter(r=>r.confirmed).map(r=>({ref:r.ref,at:r.at,units:r.bolus,unit:"EH",
    elapsedMin:Math.floor((cutoff-Date.parse(r.at))/MIN)}));
  return {cutoff:iso(cutoff),lookbackHours:6,generatedAt:iso(q.now),injections,
    latestAgeMin:injections.at(-1)?.elapsedMin??null,uncertain:rows.some(r=>!r.confirmed)};
}
const tags = [
  "restriction",
  "extra_exercise",
  "monitoring",
  "preventive_carbs",
  "low_intervention",
  "fatigue",
  "headache",
  "fever",
  "blurred_vision",
  "gastrointestinal",
  "travel",
  "sitting",
  "fasted",
  "fed",
  "drink",
  "sensor_change",
  "no_illness",
  "missed",
  "delayed",
] as const;
export function journal(q: Query) {
  const win = journalWindow(q.a, q.b, q.tz, q.now);
  const rows = q.db
    .prepare(
      `SELECT id,occurred_utc t,kind,text,data_json details FROM journal_entry
    WHERE deleted_at IS NULL AND ((${win.sql}) OR (occurred_utc < ? AND occurred_utc < ? AND (
      json_extract(data_json,'$.intervalEndUtc') > ? OR
      occurred_utc + json_extract(data_json,'$.durationMin') * 60000 > ? OR
      json_extract(data_json,'$.until') >= ? OR (json_extract(data_json,'$.ongoing')=1 AND ? <= ?)))) ORDER BY occurred_utc,id`,
    )
    .all(...win.params, q.b, q.a, q.a, q.a, q.from, q.a, q.now) as {
    id: number;
    t: number;
    kind: string;
    text: string;
    details: string;
  }[];
  return rows.map((r) => {
    const d = JSON.parse(r.details) as Record<string, unknown>;
    const str = (k: string) => (typeof d[k] === "string" ? d[k] : null);
    const num = (k: string) => (typeof d[k] === "number" ? d[k] : null);
    const topic = str("topic");
    const duration = num("durationMin"),
      intervalEnd = num("intervalEndUtc");
    const isInterval = intervalEnd != null;
    const end = intervalEnd ?? (duration != null ? r.t + duration * MIN : null);
    const layer: Layer =
      topic === "medication"
        ? "medication"
        : topic === "alcohol" || r.kind === "meal"
          ? "meals"
          : r.kind === "insulin"
            ? "insulin"
            : r.kind === "weight"
              ? "weight"
              : ["stress", "symptom", "wellbeing"].includes(r.kind)
                ? "symptoms"
                : "notes";
    return {
      at: iso(r.t)!,
      ref: "journal:" + r.id,
      kind: isInterval ? "interval" : r.kind,
      layer,
      source: "journal",
      ...timing(q, r.t, end),
      factorId: num("factorId"),
      label: isInterval ? text(q, r.text) : null,
      intervalNote: isInterval ? text(q, str("intervalNote")) : null,
      topic,
      note: text(q, r.text),
      state: str("state"),
      quantity: num("quantity"),
      unit: str("unit"),
      place: str("place"),
      condition: str("condition"),
      allDay: num("allDay") === 1,
      localDate: toLocal(r.t, q.tz).date,
      severity: num("severity"),
      ongoing: num("ongoing") === 1,
      until: str("until"),
      energy: num("energy"),
      wellbeing: num("score"),
      kg: num("weightKg"),
      tags: q.allow.includes("notes:read") ? tags.filter((t) => r.text.includes("[" + t + "]")) : null,
    };
  });
}
export const medication = (q: Query) =>
  journal(q)
    .filter((j) => j.layer === "medication")
    .map((j) => ({
      at: j.at,
      ref: j.ref,
      kind: "medication",
      state: j.state,
      quantity: j.quantity,
      unit: j.unit,
      reportedText: j.note,
      explicitlyMissed: j.tags?.includes("missed") ?? null,
      explicitlyDelayed: j.tags?.includes("delayed") ?? null,
      scheduledAt: j.state === "planned" ? j.at : null,
      registeredAt: j.state === "confirmed" ? j.at : null,
      prescriptionVerified: false,
    }));
export function schedule(q: Query) {
  const s = q.settings.basalSchedule;
  const type = s.insulinTypeId ? q.db.prepare("SELECT name FROM insulin_type WHERE id=?").get(s.insulinTypeId) : null;
  return [
    {
      kind: "basal",
      name: typeof type?.name === "string" ? type.name : null,
      source: "user_settings",
      enabled: s.enabled,
      localTime: s.time,
      since: iso(s.sinceUtc),
      units: s.units,
      typeId: s.insulinTypeId,
      prescriptionVerified: false,
    },
  ];
}
export function adherence(q: Query) {
  const s = q.settings.basalSchedule;
  const rows = q.db
    .prepare(
      `SELECT b.date,b.status,b.log_entry_id id,l.occurred_utc t FROM basal_day b
    LEFT JOIN log_entry l ON l.id=b.log_entry_id WHERE b.date>=? AND b.date<? ORDER BY date`,
    )
    .all(q.from, q.to) as { date: string; status: string; id: number | null; t: number | null }[];
  const recent = basalDays(q.db, q.settings, q.tz, q.now).filter((r) => r.date >= q.from && r.date < q.to);
  for (const d of recent) {
    const row = rows.find((r) => r.date === d.date);
    const latest = {
      date: d.date,
      status: d.status,
      id: d.entry?.id ?? null,
      t: d.entry?.occurredUtc ?? d.libre?.t ?? null,
    };
    if (row) Object.assign(row, latest);
    else rows.push(latest);
  }
  return rows
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => {
      const at = localStartUtc(r.date, q.tz, Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3)));
      const planned = s.enabled && s.sinceUtc != null && at >= s.sinceUtc ? at : null;
      const logged = ["confirmed", "libre", "manual"].includes(r.status) ? r.t : null;
      return {
        date: r.date,
        status: r.status === "auto" ? "awaiting_confirmation" : r.status,
        ref: r.id ? "log:" + r.id : null,
        configuredTime: iso(planned),
        recordedTime: iso(logged),
        registeredOffsetMin: planned != null && logged != null ? (logged - planned) / MIN : null,
        actualAdministrationTime: null,
      };
    });
}
export function workouts(q: Query) {
  const hr = q.allow.includes("heart_rate:read"),
    recovery = q.allow.includes("recovery:read");
  const stmt = q.db.prepare(
    "SELECT details_json d,descent_m,avg_cadence,avg_temp_c,max_speed_kmh,elapsed_s FROM activity_all WHERE id=?",
  );
  return listWorkouts(q.db, q.a, q.b, "en", true, q.provider)
    .map((w) => {
      const extra = stmt.get(w.id) as {
        d: string;
        descent_m: number | null;
        avg_cadence: number | null;
        avg_temp_c: number | null;
        max_speed_kmh: number | null;
        elapsed_s: number | null;
      };
      const detail=JSON.parse(extra.d) as {max_cadence?:number;summary?:Record<string,unknown>;fitness?:Record<string,unknown>;swimming?:Record<string,unknown>};
      const value=(n:unknown)=>typeof n==="number"&&Number.isFinite(n)?n:null;
      const data = hr ? extra.d : null;
      const zones = typeof data === "string" ? zonesOf(JSON.parse(data)) : null;
      const hard = zones ? (zones[3]! + zones[4]!) / zones.reduce((s, n) => s + n, 0) : null;
      return {
        kind: "workout",
        ref: workoutRef(w.provider, w.id),
        at: iso(w.startUtc)!,
        end: iso(w.endUtc),
        source: w.source,
        sport: w.sport,
        classificationReview: reviewSport(w.sport,w.avgSpeedKmh,zones),
        label: w.label,
        durationMin: w.durationMin,
        distanceKm: w.distanceKm,
        ascentM: w.ascentM,
        descentM: extra.descent_m,
        avgCadence: extra.avg_cadence,
        avgAmbientC: extra.avg_temp_c,
        maxSpeedKmh: extra.max_speed_kmh,
        elapsedSeconds: extra.elapsed_s,
        speedKmh: w.avgSpeedKmh,
        paceMinKm: w.avgSpeedKmh && w.avgSpeedKmh > 0 ? 60 / w.avgSpeedKmh : null,
        avgPowerW: w.avgPowerW,
        maxPowerW:value(detail.summary?.max_power_w),
        maxCadenceRpm:value(detail.max_cadence)??value(detail.summary?.max_cadence_rpm),
        swimSwolf:value(detail.swimming?.avg_swolf),
        swimStrokeRate:value(detail.swimming?.avg_stroke_rate),
        poolLengthM:value(detail.swimming?.pool_length),
        feeling1to5:w.feeling,
        fitnessAgeEstimate:recovery?value(detail.fitness?.fitness_age):null,
        kcal: w.energyKcal,
        steps: w.steps,
        avgHr: hr ? w.avgHr : null,
        maxHr: hr ? w.maxHr : null,
        zonesSeconds: zones,
        hrSamples: hr ? w.hrSamples : null,
        pte: w.pte,
        peakEpoc: w.peakEpoc,
        intensity: intensityOf(w.pte, hard),
        tss: null,
        vo2maxEstimate: w.vo2max,
        recoveryHoursEstimate: recovery ? w.recoveryTimeH : null,
        ...(q.includeSources ? { alsoRecordedBy: (trainingSources(q.db, w.id)?.others ?? []).filter((o) => o.sameTraining).map((o) => workoutRef(o.provider, o.id)) } : {}),
      };
    })
    .sort((a, b) => a.at.localeCompare(b.at) || a.ref.localeCompare(b.ref));
}
export function activity(q: Query) {
  return [...wellnessDays(q.db, q.from, q.to, q.provider).values()].map((w) => ({
    date: w.date,
    steps: w.steps,
    kcal: w.energyKcal,
    source: providerLabel(w.provider),
  }));
}
export function sleep(q: Query) {
  const hr = q.allow.includes("heart_rate:read"),
    recovery = q.allow.includes("recovery:read");
  const rows = q.db
    .prepare(
      `SELECT id,provider,start_utc a,end_utc b,is_nap nap,duration_s duration,deep_s deep,light_s light,rem_s rem,
    awake_s awake,onset_latency_s latency,spo2_max_pct maxOxygen,hr_avg hr,hr_min min,hrv_avg_ms hrv,quality_score quality FROM ${watchTable("sleep_session", q.provider)}
    WHERE start_utc<? AND end_utc>? ORDER BY start_utc`,
    )
    .all(q.b, q.a) as {
    id: number;
    provider: string;
    a: number;
    b: number;
    nap: number;
    duration: number;
    deep: number | null;
    light: number | null;
    rem: number | null;
    awake: number | null;
    latency:number|null;
    maxOxygen:number|null;
    hr: number | null;
    min: number | null;
    hrv: number | null;
    quality: number | null;
  }[];
  return rows.map((r) => ({
    kind: "sleep",
    ref: r.provider === MANUAL ? "journal:" + -r.id : "sleep:" + r.id,
    at: iso(r.a)!,
    end: iso(r.b),
    estimated: true,
    source: providerLabel(r.provider),
    nap: !!r.nap,
    seconds: r.duration,
    deepS: r.deep,
    lightS: r.light,
    remS: r.rem,
    awakeS: r.awake,
    sleepOnsetLatencyS:r.latency,
    maxSpo2Pct:recovery?r.maxOxygen:null,
    avgHr: hr ? r.hr : null,
    minHr: hr ? r.min : null,
    hrvMs: recovery ? r.hrv : null,
    quality: r.quality,
  }));
}
export function recovery(q: Query) {
  const nights = sleepNights(q.db, q.from, q.to, q.provider),
    well = wellnessDays(q.db, q.from, q.to, q.provider);
  return [...new Set([...nights.keys(), ...well.keys()])].sort().map((date) => {
    const d = well.get(date),
      n = nights.get(date);
    return {
      date,
      kind: "recovery",
      estimated: true,
      source: providerLabel(n?.provider ?? d!.provider),
      daySource: d ? providerLabel(d.provider) : null,
      dailyHrvMs: d?.hrv ?? null,
      nightHrvMs: n?.hrvAvg ?? null,
      balance: d?.balanceAvg ?? null,
      balanceDefinition: "Suunto balance_pct_avg, daily mean (0–100%). Wearable estimate. Inputs, weights and individual accuracy unknown. Not CTL minus ATL. Always null for Garmin, whose Body Battery is a separate metric in get_wearable_daily_metrics.",
      stress: d?.stress ?? null,
      sleepMin: q.allow.includes("sleep:read") && n ? n.durationS / 60 : null,
      nightHr: q.allow.includes("heart_rate:read") ? (n?.hrAvg ?? null) : null,
    };
  });
}
export function logbook(q: Query) {
  const factors = new Map(legacyFactors(q).map((f) => [f.ref, f]));
  const events = moments(q).filter((e) => e.source !== "journal" && !isWatch(e.source));
  const logs = entries(q);
  return events
    .filter(
      (e) =>
        e.kind === "note" ||
        (e.kind === "meal" && q.allow.includes("nutrition:read")) ||
        (e.kind === "measurement" && q.allow.includes("glucose:read")) ||
        (e.kind === "exercise" && q.allow.includes("workouts:read")) ||
        (e.kind === "insulin" && q.allow.includes("insulin:read")),
    )
    .map((e) => ({
      at: iso(e.t)!,
      ref: e.key,
      kind: e.kind,
      factorCode: factors.get(e.key)?.factorCode ?? null,
      factorLabel: factors.get(e.key)?.factorLabel ?? null,
      source: e.source,
      note: text(
        q,
        logs.get(e.logEntryId ?? -1)?.note ?? (e.source === "libre" && e.kind === "note" ? e.description : null),
      ),
      glucose: q.allow.includes("glucose:read") ? e.loggedGlucose : null,
      durationMin: q.allow.includes("workouts:read") ? e.exerciseMin : null,
      estimatedDuration: q.allow.includes("workouts:read") ? !!e.exerciseEstimated : null,
    }));
}

/** Daily movement and recovery summaries are separate from these complete
 * hourly intervals. No clock instant is assigned to an all-day value. */
export function hours(q: Query) {
  const rows = q.db
    .prepare(
      `SELECT provider,start_utc t,steps,energy_kcal kcal,hrv_ms hrv,balance_avg balance FROM ${watchTable("wellness_hour", q.provider)}
    WHERE start_utc>=? AND start_utc+3600000<=? ORDER BY start_utc`,
    )
    .all(q.a, q.b) as {
    provider: string;
    t: number;
    steps: number | null;
    kcal: number | null;
    hrv: number | null;
    balance: number | null;
  }[];
  return rows.map((h) => ({
    ref: "watch-hour:" + h.t,
    at: iso(h.t)!,
    end: iso(h.t + 3600000)!,
    method: "hourly_summary" as const,
    source: providerLabel(h.provider),
    estimated: true,
    steps: h.steps,
    kcal: h.kcal,
    hrvMs: h.hrv,
    balance: h.balance,
  }));
}
export const recoveryHours = (q: Query) =>
  hours(q)
    .filter((h) => h.hrvMs != null || h.balance != null)
    .map(({ steps, kcal, ...r }) => ({ ...r, kind: "recovery_hour" }));
export const movementHours = (q: Query) =>
  hours(q)
    .filter((h) => h.steps != null || h.kcal != null)
    .map(({ hrvMs, balance, ...r }) => ({ ...r, kind: "activity_hour" }));
