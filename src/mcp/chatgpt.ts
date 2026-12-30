import { insulinTotals } from "../analytics/health/records.ts";
import { cohortReport } from "../analytics/health/baseline.ts";
import { productField } from "./health.ts";
import { weeklyShape } from "./health-shapes.ts";
import { localQuery } from "../analytics/health/athlete.ts";
import { coverage, glucoseStats } from "../analytics/compute.ts";
import type { Ctx } from "../analytics/dashboard.ts";
import { loadReadings } from "../analytics/events.ts";
import { buildSport } from "../analytics/sport.ts";
import { addDays, localStartUtc, toLocal } from "../analytics/time.ts";
import { getSettings } from "../settings.ts";
import { ToolInputError, type ToolContext, type ToolDef } from "./tools.ts";
import { providerLabel, usedProviders } from "../wearables/providers.ts";

// No free-form dates, notes or raw measurements. Only the full profile
// accepts a catalogue product ID for optional aggregate counts.
// Use the dashboard's 15-minute slots, local calendar and overlap rules.
function week(ctx: Ctx, end: string, now: number, extended:boolean, productId?:number, historyOwner?:string) {
  const from = addDays(end, -7);
  const a = localStartUtc(from, ctx.tz), b = localStartUtc(end, ctx.tz);
  const readings = loadReadings(ctx.db, a, b);
  const { share } = coverage(readings, a, b, now);
  const glucose = glucoseStats(readings.map(r => r.v), ctx.settings);
  const { summary, days } = buildSport(ctx, from, end);
  const nights = days.filter(d => d.sleep?.periods);
  const hrNights = nights.filter(d => d.sleep?.hrAvg != null).length;
  const hrvNights = nights.filter(d => d.sleep?.hrvAvg != null).length;
  const sportDays = days.filter(d => d.synced).length;
  const glucoseDays = days.filter(d => d.glucose.n > 0).length;
  const percent = (v: number) => Math.round(v * 1000) / 10;
  return {
    ...(extended?{insulinTotals:insulinTotals(localQuery(ctx,from,end,now))}:{}),
    ...(extended && productId ? {productCohorts:cohortReport({...localQuery(ctx,from,end,now),productId,historyOwner})} : {}),
    from, through: addDays(end, -1), glucoseDays,
    coveragePercent: share === null ? null : percent(share),
    meanMmolL: glucoseDays >= 2 && glucose.mean !== null ? Math.round(glucose.mean * 10) / 10 : null,
    inRangePercent: glucoseDays >= 2 ? percent(glucose.inRange) : null,
    sportDaysWithData: sportDays, loggedWorkouts: sportDays ? summary.workouts : null,
    loggedMinutes: sportDays ? summary.minutes : null,
    sleepNights: nights.length, meanSleepHours: nights.length >= 2 ? summary.sleepHoursAvg : null,
    hrNights, meanSleepBpm: hrNights >= 2 ? summary.sleepHrAvg : null,
    hrvNights, meanSleepHrvMs: hrvNights >= 2 ? summary.sleepHrvAvg : null,
  };
}

function weeklySummary({ db, cfg, now, subject }: ToolContext, extended:boolean, productId?:number) {
  const time = now();
  const settings = getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh });
  const ctx = { db, tz: cfg.timeZone, settings };
  const end = toLocal(time, ctx.tz).date;
  return {
    demo: false, source: ["GlidePath · Libre", ...(usedProviders(db).length ? usedProviders(db) : ["suunto"]).map(providerLabel)].join(" & "),
    note: "Laatste twee perioden van zeven volledige lokale dagen. Ontbrekende cijfers zijn onbekend. Beoordeel de dekking per periode. Een ontbrekende training betekent niet automatisch een rustdag.",
    targetMmolL: [settings.low, settings.high],
    latest: week(ctx, end, time, extended,productId,subject?.toLowerCase()),
    previous: week(ctx, addDays(end, -7), time, extended,productId,subject?.toLowerCase()),
  };
}

// A constant fixture, independent of user settings, current time and storage.
const DEMO: ReturnType<typeof weeklySummary> = {
  demo: true, source: "Fictieve voorbeeldgegevens · GlidePath",
  note: "Dit zijn verzonnen testcijfers. Ze zeggen niets over de gebruiker.",
  targetMmolL: [3.9, 10],
  latest: {
    from: "2025-02-10", through: "2025-02-16", glucoseDays: 7, coveragePercent: 96,
    meanMmolL: 7.3, inRangePercent: 82, sportDaysWithData: 7, loggedWorkouts: 3, loggedMinutes: 135,
    sleepNights: 6, meanSleepHours: 7.4, hrNights: 6, meanSleepBpm: 58, hrvNights: 6, meanSleepHrvMs: 52,
  },
  previous: {
    from: "2025-02-03", through: "2025-02-09", glucoseDays: 7, coveragePercent: 94,
    meanMmolL: 7.8, inRangePercent: 76, sportDaysWithData: 6, loggedWorkouts: 2, loggedMinutes: 90,
    sleepNights: 5, meanSleepHours: 6.9, hrNights: 5, meanSleepBpm: 61, hrvNights: 5, meanSleepHrvMs: 46,
  },
};

export type WeeklyProjection = ReturnType<typeof weeklySummary>;

export function comparisonTool(demo: boolean, extended=false): ToolDef {
  return {
    name: "get_glidepath_weekly_summary",
    title: "GlidePath weekvergelijking",
    description: (extended?"Optional productId adds product cohort counts with provenance next to unchanged insulin totals. ":"No inputs. ")+"Compare two consecutive seven-day periods of glucose, workouts, sleep and recovery. If demo is true, always label all values as fictional examples and never draw conclusions about the user.",
    scope: demo ? "glidepath.demo" : "glidepath.weekly",
    inputSchema: { type: "object", properties: extended && !demo ? {productId:productField} : {}, additionalProperties: false },
    ...(extended && !demo ? {outputSchema:weeklyShape} : {}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    auditKeys: [],
    run(args, ctx) {
      if (Object.keys(args).length) {
        if (!extended || demo) throw new ToolInputError("This tool takes no arguments.");
        if (Object.keys(args).length!==1 || !Number.isSafeInteger(args.productId) || Number(args.productId)<1 ||
          !ctx.subject || ctx.cfg.access?.allowedEmails.length!==1 || ctx.cfg.access.allowedEmails[0]!==ctx.subject.toLowerCase() ||
          !ctx.db.prepare("SELECT 1 FROM insulin_type WHERE id=?").get(Number(args.productId))) throw new ToolInputError("Invalid productId.");
      }
      return { result: demo ? DEMO : weeklySummary(ctx,extended,args.productId as number|undefined), items: 2 };
    },
  };
}
