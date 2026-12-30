import {researchApi} from "./research/api.ts";
import {ResearchError,localViewer} from "./research/access.ts";
import { SourceAuditError, auditSummary, decideIssue, issueHistory, lastRuns, runSourceAudit, sourceIssues } from "./sources/audit.ts";
import { sourceDays, sourceSummary } from "./sources/inventory.ts";
import { compass } from "./analytics/compass.ts";
import { changeLife, highlights, lifeCalendar, lifeOverview, lifeToday, HIGHLIGHT_PERIODS } from "./life.ts";
import { SCREENS, changeScreenUse, screenUse } from "./usage.ts";
import { changeStrength, strengthOverview, strengthProgress, strengthSession, strengthToday } from "./strength.ts";
import { careOverview, changeCare, recentStrength } from "./care.ts";
import { changeGroup, changeRating, groupOverview, ratingPrompt } from "./meal-rating.ts";
import { changeTrial, trialOverview } from "./trials.ts";
import { mealGroups } from "./analytics/health/responses.ts";
import { draft, saveHistory, product } from "./insulin-history.ts";
import { ownerHistory, historyPreview, productComparison, productObservations } from "./analytics/health/baseline.ts";
import { insulinTotals } from "./analytics/health/records.ts";
import { library, selectTypes, saveAgreement, agreements } from "./insulin.ts";
import { saveMealInsulin, linkChoices, linkIndex, pendingMealLinks } from "./meal-insulin.ts";
import {athletePanel,localQuery} from "./analytics/health/athlete.ts"
import {athleteChange} from "./athlete.ts"
import { dayStart, workoutReview, answerReview } from "./analytics/health/sport-review.ts";
import {profileReviewDue, recordProfileReview} from "./profile-review.ts"
import {chatAccess,setChatAccess,setProfileAccess} from "./coach-access.ts"
import {exerciseProfile,matchTolerance,validation as exerciseValidation} from "./analytics/health/exercise.ts"
import {coachWeek,changeCoach,CoachingError,sharedWithChatGPT,validDay} from "./coaching.ts";
import {watchCoverage} from "./analytics/health/coaching.ts";
import { sportLabel } from "./wellness.ts";
import { recoveryWindow } from "./analytics/recovery.ts";
import type { IncomingMessage } from "node:http";
import type { Config } from "./config.ts";
import { inTransaction, type Db } from "./db.ts";
import { gmiStory } from "./analytics/gmi.ts";
import { glucosePicture } from "./analytics/glucose-picture.ts";
import { dayCurves, mealCurves } from "./analytics/curves.ts";
import { buildDashboard, buildDayOverview, buildWindow, insulinUseLookup, loadRange, PERIOD_KINDS, type Ctx, type PeriodKind, defaultAnchor } from "./analytics/dashboard.ts";
import { forecastOverview, setForecast } from "./forecast-lab.ts";
import { screenWindow, sgvEntries, sportSignal, sportSnapshot } from "./analytics/sport-display.ts";
import { contextStudy } from "./analytics/health/exercise.ts";
import { mealPrompt } from "./meal-prompt.ts";
import { loadEvents, loadLibreEvents, loadReadings, loadResolvedReadings, lastReadingUtc } from "./analytics/events.ts";
import { addDays, daysBetween, isDate, localStartUtc, toLocal } from "./analytics/time.ts";
import { compareMoment, dailyRecap, displayWindow, minuteCurve, quarterCurve, rangeStreak, recentChanges, timelineDetails, currentTrend } from "./analytics/live-insights.ts";
import { momentChart } from "./analytics/moment-chart.ts";
import { signalGaps } from "./analytics/signal-gaps.ts";
import { MIN } from "./analytics/compute.ts";
import { suuntoTimeline, todayHeartRate } from "./analytics/suunto-timeline.ts";
import type { LluService } from "./llu-service.ts";
import { monitor } from "./monitor.ts";
import { PORTIE } from "./portions.ts";
import { changePortionProfile, portionProfile } from "./portion-profile.ts";
import { photoRecipeCache } from "./photo-recipe-cache.ts";
import { AI_MAX_BODY, createMealAi } from "./meal-ai.ts";
import { auditNotice, batchFromFindings, decideItems, discardBatch, getBatch, listBatches, openFindings, runAudit, seeAudits, undoItems } from "./nutrition-batch.ts";
import { audit, dismissed, qualityOverview, setDismissed } from "./nutrition-quality.ts";
import { decideFoodProposal, foodProposals, pendingFoodCount } from "./food-proposal.ts";
import { searchNevo, mealCatalogue } from "./nevo.ts";
import { computeDose, DOSE_CURRENT_MIN } from "./dose.ts";
import { dextroseMeal, dextroseTablet, offerDextrose } from "./dextrose.ts";
import { changeMealLink, deleteEntry, getEntry, listEntries, mealLinks, mealRevisions, MOMENTS, recentBolus, saveEntry } from "./logbook.ts";
import { checkJournalVersion, checkLogVersion, createLogRemoval, logVersion } from "./moment-removal.ts";
import {
  RefDataError, createAssistedMeal, createNevoIngredient, mealCarbs, deleteIngredient, deleteMeal, listFactors, listIngredients, listMeals,
  saveFactor, saveInsulinType, saveMeal, setMealFavorite, saveIngredient,
} from "./reference.ts";
import { answerBasal, basalDays, markBasalDeleted, markBasalEdited, reconcileBasal } from "./basal-schedule.ts";
import { getSettings, SettingsError, updateSettings, type Settings } from "./settings.ts";
import { tr } from "./i18n.ts";
import { bodySummary } from "./body.ts";
import { sportNutrition } from "./analytics/nutrition.ts";
import { buildFitness } from "./analytics/fitness.ts";
import { buildSport } from "./analytics/sport.ts";
import { buildSportGlucose } from "./analytics/sport-glucose.ts";
import { intervalMatch, recentInterval } from "./analytics/interval-patterns.ts";
import { insightOverview, OVERVIEW_DAYS } from "./analytics/overview.ts";
import { personalInsights } from "./analytics/personal.ts";
import { confirmPhrase, deletePreview, deleteRange, exportData, inventory, listDeletedPeriods, parseRange } from "./privacy.ts";
import { addWorkoutEntry, changeWorkoutLink, workoutPlans, workoutReport } from "./workout-links.ts";
import { syncStatus, wellnessHours, workoutGlucose } from "./wellness.ts";
import {
  createEntry, entryHistory, getJournalEntry, isKind, listJournal, listProposals, parseEntryBody, removeEntry, restoreEntry, updateEntry, weightSummary,
  type JournalKind,
} from "./journal.ts";

/**
 * JSON API for the logbook, reference data and dashboard (/api/v1/...).
 * Authentication and CSRF checks happen in server.ts before this is called.
 * Responses contain health values, so they are never logged.
 */

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MAX_JSON = 64 * 1024;
const MAX_RANGE_DAYS = 400;

async function readJson(req: IncomingMessage, max = MAX_JSON): Promise<Record<string, unknown>> {
  if (Number(req.headers["content-length"]) > max) throw new ApiError(413, "request body too large");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new ApiError(413, "request body too large");
    chunks.push(c as Buffer);
  }
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new ApiError(415, "send application/json");
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "body is not a JSON object");
  }
}

// "dagboek" is the old name of the journal screen.
const feedbackScreens = new Set<string>([...SCREENS, "dagboek"]);

export function createApi(db: Db, cfg: Config, llu?: LluService) {
  const screens = screenWindow();
  const removals = createLogRemoval(db);
  const photoCache = photoRecipeCache(db);
  const ai = createMealAi(Boolean(cfg.access?.allowedEmails.length || (cfg.authUser && cfg.authPassword)), process.env, photoCache);
  const base: Partial<Settings> = { low: cfg.targetLow, high: cfg.targetHigh };
  const tz = cfg.timeZone;
  const ctx = (): Ctx => ({ db, tz, settings: getSettings(db, base), liveIntervalMin:cfg.llu?.intervalMin });

  const range = (url: URL, defDays: number): { from: string; to: string } => {
    const anchor = defaultAnchor(ctx());
    const to = url.searchParams.get("to") ?? addDays(anchor, 1);
    const from = url.searchParams.get("from") ?? addDays(to, -defDays);
    if (!isDate(from) || !isDate(to)) throw new ApiError(400, "from/to must be YYYY-MM-DD");
    const n = daysBetween(from, to);
    if (n < 1 || n > MAX_RANGE_DAYS) throw new ApiError(400, `range must be 1 to ${MAX_RANGE_DAYS} days`);
    return { from, to };
  };

  const id = (s: string | undefined): number => {
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1) throw new ApiError(404, "not found");
    return n;
  };

  /** Logbook view for [from, to): moments with their sensor reaction, the user's entries and meal suggestions. */
  function logbook(from: string, to: string) {
    const c = ctx();
    const l = loadRange(c, from, to);
    const entries = new Map(listEntries(db, l.fromUtc, l.toUtc, tz).map((e) => [e.id, e]));
    const index = linkIndex(db,l.fromUtc,l.toUtc);
    const plans = workoutPlans(l.events);
    const workouts = l.events.filter((e) => e.workoutStats);
    const readings = workouts.length ? loadReadings(db, l.fromUtc - 20 * MIN,
      Math.max(...workouts.map((e) => e.workoutStats!.endUtc)) + 5 * MIN) : [];
    const withEntry = (e: (typeof l.events)[number]) => ({
      ...e, timeZone:tz, doseLink:index.dose(e.logEntryId), mealLink:e.kind==="meal"?index.meal(e.logEntryId):null,
      entry: e.logEntryId !== null ? (entries.get(e.logEntryId) ?? getEntry(db, e.logEntryId, tz)) : null,
    });
    const choices = (options: { token: string; add: typeof l.events }[]) => options.map(({ token, add }) => ({ token,
      sources: add.map(({ source, description, localMinute }) => ({ source, description, localMinute })) }));
    const rows = l.events.filter((e) => !e.workoutLink || !e.sameAs || !plans.has(e.sameAs)).map((e) => {
      const row = withEntry(e);
      const plan = plans.get(e.key);
      const links = row.entry && !e.workoutLink && e.kind === "meal" && e.source === "log" ? mealLinks(db, row.entry, tz) : [];
      const glucose = e.workoutStats ? workoutGlucose(readings, e.t, e.workoutStats.endUtc, c.settings.language) : null;
      return {
        ...row,
        ...(links.length ? { mealLinks: links } : {}),
        ...(glucose ? { workoutGlucose: { end: glucose.end, lowest: glucose.lowestDuring, incomplete: glucose.incomplete } } : {}),
        ...(plan && (plan.undo || plan.options.length || plan.alternatives.length) ? { workout: {
          parts: plan.parts.map(withEntry), undo: plan.undo,
          options: choices(plan.options), alternatives: choices(plan.alternatives),
        } } : {}),
      };
    });
    return { from, to, rows, settings: c.settings };
  }

  /**
   * Dose helper preview. POST with a JSON body, so glucose and carbs never end up in a URL or a
   * request log (GP-025). Input is validated with the same ranges as saving a logbook entry, before
   * anything is computed (GP-001). Fail closed: any doubt gives a status without a number.
   */
  function dose(b: Record<string, unknown>, now = Date.now()) {
    const c = ctx();
    const date = typeof b.date === "string" ? b.date : "";
    const time = typeof b.time === "string" ? b.time : "";
    if (!isDate(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new ApiError(400, "date and time required");
    const minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const t = localStartUtc(date, tz, minute);
    const n = (k: string, min: number, max: number, label: string): number | null => {
      const v = b[k];
      if (v === null || v === undefined || v === "") return null;
      const x = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+([.,]\d+)?\s*$/.test(v) ? Number(v.replace(",", ".")) : NaN;
      if (!Number.isFinite(x) || x < min || x > max) throw new ApiError(400, `${label} moet tussen ${min} en ${max} liggen`);
      return x;
    };
    const carbs = n("carbs", 0, 500, "KH");
    const glucose = n("glucose", 1, 35, "Glucose (mmol/L)");
    const exclude = typeof b.exclude === "number" ? b.exclude : null;

    // A meal preview must use the selected recipe or its saved snapshot. Never trust a browser
    // completeness flag on its own, including when a partial sum is zero. Manual inputs stay separate.
    if (c.settings.dose.enabled && b.mealId != null) {
      const prior = exclude && Number.isSafeInteger(exclude) ? getEntry(db, exclude, tz) : null;
      const snapshot = prior?.mealName != null && (prior.mealId ?? "snap") === b.mealId;
      const meal = !snapshot && typeof b.mealId === "number" && Number.isSafeInteger(b.mealId) ? mealCarbs(db, b.mealId) : null;
      const items = snapshot ? prior.mealItems : meal?.items;
      const complete = snapshot ? prior.carbsComplete : meal?.complete;
      const base = snapshot ? prior.carbsMeal : meal?.carbs;
      const portion = n("portion", 0.1, 10, "Portie") ?? 1;
      const extra = n("carbsExtra", 0, 500, "Extra KH") ?? 0;
      if (items?.some((item) => "estimated" in item && item.estimated)) {
        return { status: "blocked", reasons: [tr(c.settings.language, "dose.carbsUnconfirmed")] };
      }
      if (items?.some((item) => item.nevo)) {
        return { status: "blocked", reasons: [tr(c.settings.language, "dose.nevoBlocked")] };
      }
      if (!complete || b.carbsComplete !== true || base == null || carbs === null || Math.abs(base * portion + extra - carbs) > 0.00001) {
        return { status: "blocked", reasons: [tr(c.settings.language, "dose.checkMeal")] };
      }
    }

    // GP-033. Always evaluate current evidence as well as the entered time. Bound
    // the query for historical entries, which are ineligible regardless.
    const recent = Math.abs(t - now) <= DOSE_CURRENT_MIN * MIN;
    const anchor = recent ? now : t;
    const start = Math.min(t, anchor) - 30 * MIN;
    const end = Math.max(t + 5 * MIN, anchor) + 1;
    const { readings, conflicts } = loadResolvedReadings(db, start, end);
    const latest = readings.filter(r => r.t <= anchor && r.t >= anchor - 20 * MIN).at(-1);
    // A lower raw scan or duplicate may have been filtered out of the trend.
    const low = db.prepare(`SELECT min(value_mmol_l) AS v FROM glucose_reading
      WHERE measured_at_utc >= ? AND measured_at_utc < ?`).get(start, end) as { v: number | null };
    const rapidMs = c.settings.rapidActionHours * 3_600_000;
    const raw = loadEvents(db, tz, Math.min(start, anchor - rapidMs), end, { includeLibre: true, insulinUse: insulinUseLookup(db), lang: c.settings.language });
    const lows = [low.v, ...raw.filter(e => e.t >= start).map(e => e.loggedGlucose)].filter((v): v is number => v != null);
    const relevant = raw.filter(e => e.t >= anchor - rapidMs && e.t <= anchor);
    // Editing an insulin entry must not hide an intervening dose from the safety check.
    const intervening = relevant.some(e => e.t > t && (e.bolus !== null || e.basal !== null || e.otherInsulin !== null));
    const bolusEvents = relevant.map((e) => ({ t: e.t, bolus: e.bolus === null && e.otherInsulin === null ? null : (e.bolus ?? 0) + (e.otherInsulin ?? 0) }));
    // No runtime flag or client setting can re-enable numbers before independent review.
    const reason = conflicts.length ? "dose.conflict" : intervening ? "dose.intervening"
      : !latest || t > now ? "dose.notCurrent" : "dose.review";
    return computeDose(c.settings, {
      holdReason: tr(c.settings.language, reason),
      minuteOfDay: minute,
      carbs,
      enteredGlucose: glucose,
      sensorGlucose: latest?.v ?? null,
      sensorLowest: lows.length ? Math.min(...lows) : null,
      recentBolus: recentBolus(anchor, c.settings, bolusEvents),
      carbsComplete: b.carbsComplete === true,
      uncertainInsulin: relevant.filter((e) => e.unverified && (e.bolus !== null || e.basal !== null)).length,
      minutesFromNow: (now - t) / 60_000,
    });
  }

  function status() {
    const g = db
      .prepare(
        `SELECT series, COUNT(*) AS n, MIN(measured_at_utc) AS first, MAX(measured_at_utc) AS last FROM glucose_reading GROUP BY series`,
      )
      .all() as { series: string; n: number; first: number; last: number }[];
    const libre = loadLibreEvents(db, tz);
    const counts = db.prepare("SELECT (SELECT COUNT(*) FROM log_entry) AS log, (SELECT COUNT(*) FROM journal_entry WHERE deleted_at IS NULL) AS journal").get() as { log: number; journal: number };
    const last = lastReadingUtc(db);
    return {
      glucose: g,
      libreMoments: libre.length,
      logEntries: counts.log,
      journalEntries: counts.journal,
      lastReadingUtc: last,
      lastReadingLocal: last ? toLocal(last, tz) : null,
      timeZone: tz,
    };
  }

  /** One workout with Suunto details (zones, laps, fitness) and its extra streams. GPS is never stored. */
  function workoutDetail(activityId: number) {
    const a = db
      .prepare("SELECT id, start_utc AS s, duration_s AS d, details_json AS details FROM activity WHERE id = ?")
      .get(activityId) as { id: number; s: number; d: number; details: string } | undefined;
    if (!a) throw new ApiError(404, "not found");
    const r = buildSport(ctx(), toLocal(a.s, tz).date, addDays(toLocal(a.s, tz).date, 1)).workouts.find((w) => w.id === a.id);
    const streams: Record<string, [number, number][]> = {};
    for (const row of db.prepare("SELECT stream, t_offset_s AS t, value AS v FROM activity_stream WHERE activity_id = ? ORDER BY stream, seq").all(a.id) as { stream: string; t: number; v: number }[]) {
      (streams[row.stream] ??= []).push([row.t, row.v]);
    }
    return { workout: r ?? null, details: JSON.parse(a.details) as unknown, streams };
  }

  /** Returns undefined when the route is not an API v1 route. */
  return async function handle(req: IncomingMessage, url: URL, signal?: AbortSignal, owner?:string): Promise<{ status: number; body: unknown; type?: string } | undefined> {
    const p = url.pathname;
    if (!p.startsWith("/api/v1/")) return undefined;
    const m = req.method ?? "GET";
    const parts = p.slice("/api/v1/".length).split("/");
    const [res, sub] = parts;
    if (["owner","ownerId","userId","accountId"].some(k=>url.searchParams.has(k)))return {status:400,body:{error:"unexpected owner"}};
    if (["meal-insulin","meal-insulin-report","insulin-list","meal-agreements","insulin-history","meal-baseline"].includes(res??"") && (parts.length!==1 || (m!=="GET"&&url.search)))
      return {status:400,body:{error:"insulin_invalid"}};
    const ok = (body: unknown, status = 200) => ({ status, body });
    try {
      if (p === "/api/v1/sport-signal" && m === "GET" && !url.search) {
        return ok(sportSnapshot(db,llu?.status().state??null,Date.now()));
      }
      if (p === "/api/v1/sport-validation" && m === "GET") {
        const now=Date.now(), to=addDays(toLocal(now,tz).date,1);
        const days=url.searchParams.get("days")??"90";
        if(!["28","90","180"].includes(days)||[...url.searchParams].some(([k])=>k!=="days")||
          url.searchParams.getAll("days").length>1)throw new ApiError(400,"invalid period");
        const from=addDays(to,-Number(days));
        const rows=contextStudy(localQuery(ctx(),from,to,now));
        return ok({from,to,now,rows});
      }
      if (p === "/api/v1/sport-screen" || p === "/api/v1/entries/sgv.json" || p === "/api/v1/status.json") {
        if(!owner)throw new ApiError(403,"owner login required");
        const now=Date.now();
        if(p==="/api/v1/sport-screen"&&!url.search) {
          if(m==="GET")return ok(screens.status(owner,now));
          if(m==="POST"){
            const body=await readJson(req,128);
            if(Object.keys(body).length!==1||typeof body.enabled!=="boolean")throw new ApiError(400,"expected enabled");
            return ok(screens.change(owner,Date.now(),body.enabled));
          }
        }
        if(m!=="GET")throw new ApiError(405,"read only");
        const count=url.searchParams.get("count")??"12";
        if(p==="/api/v1/sport-screen" || (p==="/api/v1/status.json" && url.search) ||
          [...url.searchParams].some(([k])=>k!=="count")||url.searchParams.getAll("count").length>1||
          !/^[1-9]\d{0,2}$/.test(count)||Number(count)>240)throw new ApiError(400,"invalid display query");
        const code=screens.request(owner,now);
        if(code!==200)throw new ApiError(code,"screen unavailable");
        if(p==="/api/v1/status.json")return ok({settings:{units:ctx().settings.glucoseUnit==="mmol"?"mmol":"mg/dl"}});
        const signal=sportSignal(db,llu?.status().state??null,Date.now());
        if(signal.state!=="current")throw new ApiError(503,signal.state);
        return ok(sgvEntries(signal,Number(count)));
      }
      if(res==="research"){
        if(!owner||!sub||parts.length!==2||(m!=="GET"&&url.search))throw new ApiError(403,"research_access");
        const args=m==="POST"?await readJson(req,16384):Object.fromEntries(url.searchParams);
        return ok(researchApi({db,cfg,viewer:localViewer(owner),now:Date.now()},m,sub,args));
      }
      if (res==="insulin-history" || res==="meal-baseline") {
        if (!owner || (cfg.access && (cfg.access.allowedEmails.length!==1 || cfg.access.allowedEmails[0]!==owner)))
          throw new ApiError(403,"history_owner");
        const now=Date.now(), today=toLocal(now,tz).date;
        const baseQuery = () => ({...localQuery(ctx(),today,addDays(today,1),now),historyOwner:owner});
        if (m==="POST" && res==="insulin-history") {
          const b=await readJson(req,MAX_JSON);
          if (b.action==="preview") {
            const candidate=draft(db,owner,tz,now,b);
            return ok(historyPreview({...baseQuery(),productId:candidate.productId},candidate));
          }
          return ok(saveHistory(db,owner,tz,b,now),201);
        }
        if (m!=="GET") throw new ApiError(405,"method not allowed");
        const params=url.searchParams;
        const keys=res==="insulin-history"?["productId"]:["productId","from","to","hours","baselineStart","baselineEnd"];
        if ([...params.keys()].some(k=>!keys.includes(k)||params.getAll(k).length!==1) || !/^[1-9]\d*$/.test(params.get("productId")??""))
          throw new ApiError(400,"insulin_invalid");
        const productId=product(db,Number(params.get("productId"))).id;
        if (res==="insulin-history") return ok(ownerHistory({...baseQuery(),productId}));
        const {from,to}=range(url,28);
        const hours=Number(params.get("hours")??2);
        if (![1,2,3,4,6].includes(hours)) throw new ApiError(400,"history_date");
        const q={...localQuery(ctx(),from,to,now),historyOwner:owner,productId,hours};
        const start=params.get("baselineStart"),end=params.get("baselineEnd");
        if (start===null && end===null) return ok({data:productObservations(q)});
        if (!start || !end || !isDate(start) || !isDate(end) || start>=end || daysBetween(start,end)>MAX_RANGE_DAYS)
          throw new ApiError(400,"history_date");
        return ok({data:productComparison({...q,mode:"product",baseline:{a:localStartUtc(start,tz),b:localStartUtc(end,tz)}})});
      }
      if (p === "/api/v1/day-start" && m === "GET") {
        const now = Date.now(), date = toLocal(now,tz).date;
        return ok(dayStart(localQuery(ctx(),date,addDays(date,1),now)));
      }
      if (p === "/api/v1/workout-review") {
        if(m!=="GET"&&m!=="POST") throw new ApiError(405,"method not allowed");
        const id=Number(url.searchParams.get("id")), days=Number(url.searchParams.get("days")??28);
        if(!Number.isSafeInteger(id)||id<1||![7,28,90].includes(days))throw new ApiError(400,"invalid selection");
        const input=m==="POST"?await readJson(req,1024):null;
        const start=db.prepare("SELECT start_utc FROM activity WHERE id=?").get(id)?.start_utc;
        if(typeof start!=="number")throw new ApiError(404,"unknown workout");
        const date=toLocal(start,tz).date;
        const q=localQuery(ctx(),date,addDays(date,1),Date.now());
        if(input)return ok(inTransaction(db,()=>answerReview(q,id,input)));
        return ok(workoutReview(q,id,days));
      }
      if (p === "/api/v1/coach") {
        if (m === "POST" && !url.search) {
          const body = await readJson(req, 12288);
          if(body.action==="profileReview")return ok(inTransaction(db,()=>recordProfileReview(db,tz,body)));
          if(body.action==="shareCoachWrite")return ok(inTransaction(db,()=>setChatAccess(db,cfg,body,Date.now())));
          if(body.action==="shareProfileWrite")return ok(inTransaction(db,()=>setProfileAccess(db,cfg,body,Date.now())));
          return ok(inTransaction(db, () => ["shareAthlete","record","removeRecord"].includes(String(body.action))?athleteChange(db,tz,body):changeCoach(db, tz, body)));
        }
        if (m !== "GET") throw new ApiError(405, "method not allowed");
        const now = Date.now(),
          workout = url.searchParams.get("workout");
        const time =
          workout && /^\d{1,12}$/.test(workout)
            ? db.prepare("SELECT start_utc FROM activity WHERE id=?").get(Number(workout))?.start_utc
            : null;
        const date =
          typeof time === "number"
            ? toLocal(time, tz).date
            : validDay(url.searchParams.get("date") ?? toLocal(now, tz).date);
        if(url.searchParams.get("exercise")==="1"){
          const end=addDays(date,1),q=localQuery(ctx(),addDays(end,-90),end,now)
          return ok({sessions:exerciseProfile(q),validation:exerciseValidation(q),matchTolerance})
        }
        const week = coachWeek(db, tz, date, now);
        const lang = ctx().settings.language;
        const sports = (
          db
            .prepare("SELECT DISTINCT sport FROM activity WHERE sport IS NOT NULL AND sport != '' ORDER BY sport")
            .all() as { sport: string }[]
        ).map((row) => row.sport);
        const sportLabels = Object.fromEntries(sports.map((s) => [s, sportLabel(s, null, lang)]));
        return ok({
          ...week,
          athlete:athletePanel(ctx(),date,week.monday,week.next,now),
          sports,
          sportLabels,
          shared: sharedWithChatGPT(db),
          chatAccess: chatAccess(db,cfg,now),
          timeZone: tz,
          plans: db
            .prepare("SELECT id,title,start,until,archived,review FROM coach_goal ORDER BY archived,review,id")
            .all(),
          coverage: watchCoverage(db, tz, week.monday, week.next),
        });
      }
      if (["compass","care","trials"].includes(res!) && parts.length === 1 && !url.search) {
        if (m === "GET") return ok(res === "compass" ? compass(ctx()) : res === "trials" ? trialOverview(ctx()) :
          { ...careOverview(db, tz), strength: recentStrength(db, tz) });
        if (m !== "POST" || res === "compass") throw new ApiError(405, "method not allowed");
        const body = await readJson(req, 4096);
        return ok(inTransaction(db, () => res === "care" ? changeCare(db, tz, body) : changeTrial(ctx(), body)), 201);
      }
      if (res === "life") {
        if (p === "/api/v1/life" && m === "POST" && !url.search) {
          const body = await readJson(req, 16 * 1024);
          return ok(inTransaction(db, () => changeLife(ctx(), body)), 201);
        }
        if (m !== "GET") throw new ApiError(405, "method not allowed");
        if (p === "/api/v1/life" && !url.search) return ok(lifeOverview(ctx()));
        if (p === "/api/v1/life/today" && !url.search) return ok(lifeToday(ctx()));
        if (p === "/api/v1/life/highlights") {
          const period = HIGHLIGHT_PERIODS.find((x) => x === (url.searchParams.get("period") ?? "month"));
          if (!period) throw new ApiError(400, "invalid period");
          return ok(highlights(ctx(), period));
        }
        const file = p === "/api/v1/life/calendar" ? lifeCalendar(ctx(), url.searchParams.get("kind"), url.searchParams.get("id")) : null;
        if (!file) throw new ApiError(404, "not found");
        return { status: 200, body: file, type: "text/calendar; charset=utf-8" };
      }
      if ((res === "meal-ratings" || res === "meal-groups") && parts.length === 1 && !url.search) {
        if (m === "GET") return ok(res === "meal-ratings" ? { open: ratingPrompt(db) } : groupOverview(db));
        if (m !== "POST") throw new ApiError(405, "method not allowed");
        const body = await readJson(req, 2048);
        return ok(inTransaction(db, () => res === "meal-ratings" ? changeRating(db, body) : changeGroup(db, body)));
      }
      if (res === "food-proposals" && !url.search) {
        if (m === "GET" && parts.length === 1) return ok(foodProposals(db, tz));
        if (m === "POST" && parts.length === 2) return ok(decideFoodProposal(db, tz, id(sub), (await readJson(req, 256)).accept));
        throw new ApiError(405, "method not allowed");
      }
      if (res === "sources") {
        const now = Date.now(), args = { db, tz, now, liveMin: cfg.llu?.intervalMin };
        if (m === "GET" && !sub && !url.search) return ok({ summary: auditSummary(db), runs: lastRuns(db), automatic: getSettings(db).sourceCheck, sources: sourceSummary(args) });
        if (m === "GET" && sub === "issues" && parts.length === 2) {
          const state = url.searchParams.get("state") ?? "open";
          if ([...url.searchParams.keys()].some((k) => k !== "state") || !["open", "known", "resolved"].includes(state)) throw new ApiError(400, "invalid state");
          {
            const lang = getSettings(db).language;
            const name = (v: unknown) => (typeof v === "string" ? sportLabel(v, null, lang) : undefined);
            return ok(sourceIssues(db, { state }).map((i) => ({ ...i, detail: { ...i.detail,
              ...("sport" in i.detail ? { sport: name(i.detail.sport) ?? sportLabel(null, null, lang) } : {}), ...("otherSport" in i.detail ? { otherSport: name(i.detail.otherSport) ?? sportLabel(null, null, lang) } : {}) } })));
          }
        }
        if (m === "GET" && sub === "issues" && parts.length === 3 && !url.search) return ok(issueHistory(db, id(parts[2])));
        if (m === "GET" && sub === "days" && parts.length === 2) {
          const from = url.searchParams.get("from") ?? "", to = url.searchParams.get("to") ?? "";
          if (!isDate(from) || !isDate(to) || to <= from || daysBetween(from, to) > 92) throw new ApiError(400, "invalid period");
          return ok(sourceDays(args, from, to));
        }
        if (m === "POST" && sub === "audit" && parts.length === 2 && !url.search) return ok(runSourceAudit(db, cfg, "manual", "full", now));
        if (m === "POST" && sub === "issues" && parts.length === 3 && !url.search) return ok(decideIssue(db, id(parts[2]), await readJson(req, 2048), now));
        throw new ApiError(405, "method not allowed");
      }
      if (res === "nutrition" && !url.search) {
        const lang = getSettings(db).language, now = Date.now();
        if (m === "GET" && parts.length === 1) {
          const all = audit(db, tz, lang, now), aside = dismissed(db);
          return ok({ overview: qualityOverview(db, all), notice: auditNotice(db), automatic: getSettings(db).nutritionCheck, batches: listBatches(db),
            findings: all.map(({ proposal, ...f }) => ({ ...f, canPropose: proposal !== null, dismissed: aside.has(f.key) })) });
        }
        if (m === "GET" && parts.length === 3 && sub === "batches") return ok(getBatch(db, tz, id(parts[2]), now));
        if (m === "GET" && parts.length === 3 && sub === "revisions") return ok(mealRevisions(db, id(parts[2])));
        if (m !== "POST") throw new ApiError(405, "method not allowed");
        const body = await readJson(req, 32_768);
        const list = (v: unknown, type: "string" | "number"): unknown[] => {
          if (!Array.isArray(v) || !v.length || v.length > 300 || v.some((x) => typeof x !== type)) throw new ApiError(400, "invalid list");
          return v;
        };
        if (sub === "audit" && parts.length === 2) return ok(runAudit(db, tz, lang, "manual", "full", now));
        if (sub === "seen" && parts.length === 2) { seeAudits(db, now); return ok({ ok: true }); }
        if (sub === "findings" && parts.length === 2) {
          if (typeof body.key !== "string" || !/^[0-9a-f]{20}$/.test(body.key) || typeof body.dismissed !== "boolean") throw new ApiError(400, "invalid finding");
          setDismissed(db, body.key, body.dismissed, now);
          return ok({ ok: true });
        }
        if (sub === "batches" && parts.length === 2) {
          const keys = new Set(list(body.keys, "string"));
          if (typeof body.title !== "string" || !body.title.trim()) throw new ApiError(400, "title is required");
          return ok(batchFromFindings(db, tz, body.title, openFindings(db, audit(db, tz, lang, now)).filter((f) => keys.has(f.key)), "owner", now), 201);
        }
        if (sub === "batches" && parts.length === 3) {
          const batch = id(parts[2]), ids = () => list(body.ids, "number") as number[];
          if (body.action === "apply" || body.action === "reject") return ok(decideItems(db, tz, batch, ids(), body.action === "apply", now));
          if (body.action === "undo") return ok(undoItems(db, batch, ids(), now));
          if (body.action === "discard") return ok(discardBatch(db, tz, batch, now));
          throw new ApiError(400, "invalid action");
        }
        throw new ApiError(404, "not found");
      }
      if (res === "strength") {
        if (p === "/api/v1/strength" && m === "POST" && !url.search) {
          const body = await readJson(req);
          return ok(inTransaction(db, () => changeStrength(ctx(), body)), 201);
        }
        if (m !== "GET" || url.search) throw new ApiError(405, "method not allowed");
        if (parts.length === 1) return ok(strengthOverview(ctx()));
        if (p === "/api/v1/strength/today") return ok(strengthToday(ctx()));
        if (p === "/api/v1/strength/progress") return ok(strengthProgress(ctx()));
        const session = /^\/api\/v1\/strength\/sessions\/(\d{1,12})$/.exec(p);
        if (!session) throw new ApiError(404, "not found");
        return ok(strengthSession(ctx(), id(session[1])));
      }
      if (p === "/api/v1/usage" && !url.search) {
        if (m === "POST") changeScreenUse(db, tz, await readJson(req, 128));
        else if (m !== "GET") throw new ApiError(405, "method not allowed");
        return ok(m === "GET" ? screenUse(db, tz) : { ok: true });
      }
      if (p === "/api/v1/forecast" && !url.search) {
        if (m === "POST") {
          const body = await readJson(req, 256);
          if (typeof body.enabled !== "boolean" || Object.keys(body).length !== 1)
            throw new ApiError(400, "invalid experiment setting");
          setForecast(db, body.enabled);
        } else if (m !== "GET") throw new ApiError(405, "method not allowed");
        return ok(forecastOverview(db, tz));
      }
      // Private, read-only analysis. Only the time bounds or a journal ID cross
      // the wire, never the entered label or any notes in the request URL.
      if (p === "/api/v1/glucose/interval-match" && m === "POST" && !url.search) {
        const body = await readJson(req, 256);
        const now = Date.now();
        if (body.recent === true && Object.keys(body).length === 1)
          return ok({suggestion:llu?.status().state?.lastError ? null : recentInterval(ctx(),now)});
        const {start,end,id,...extra} = body;
        if (Object.keys(extra).length || typeof start !== "number" || !Number.isSafeInteger(start) ||
            typeof end !== "number" || !Number.isSafeInteger(end) || start < Date.UTC(2000,0,1) ||
            end <= start || end > now || end - start > 48*3600000 ||
            (id !== undefined && (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)))
          throw new ApiError(400,"invalid interval");
        const result = intervalMatch(ctx(),{start,end},id);
        if (!result) throw new ApiError(404,"interval unavailable");
        return ok(result);
      }
      if ((p === "/api/v1/glucose/compare" || p === "/api/v1/glucose/moment-chart") && m === "POST" && !url.search) {
        const { key, at, before, after, workout, ...other } = await readJson(req, 512);
        const now = Date.now();
        if (typeof key !== "string" || !/^(?:log|libre|suunto|garmin|journal):[0-9]{1,16}$/.test(key) ||
            typeof at !== "number" || !Number.isSafeInteger(at) || at < Date.UTC(2000,0,1) || at > now)
          throw new ApiError(400,"invalid moment");
        if (p.endsWith("/moment-chart")) {
          if (typeof before !== "number" || ![0,30,60,120,240].includes(before) ||
              typeof after !== "number" || ![30,60,120,180,240,360].includes(after) ||
              typeof workout !== "boolean" || Object.keys(other).length)
            throw new ApiError(400,"invalid window");
          const chart = momentChart(ctx(),key,at,before,after,workout,now);
          if (!chart) throw new ApiError(404,"moment unavailable");
          return ok(chart);
        }
        const match = compareMoment(ctx(),key,at,now);
        if (!match) throw new ApiError(404,"moment unavailable");
        return ok(match);
      }
      if (p === "/api/v1/librelinkup" && !url.search && llu) {
        if (m === "GET") return ok(llu.status());
        if (m !== "POST" && m !== "DELETE") throw new ApiError(405, "method not allowed");
        const result = m === "POST" ? await llu.connect(await readJson(req, 4096)) : llu.disconnect();
        if (result.error) return ok(result, result.error === "limited" ? 429 : result.error === "disabled" ? 403 : 400);
        return ok(result);
      }
      if (p === "/api/v1/monitor" && m === "GET") return ok(monitor(db, cfg));
      if (res === "feedback") {
        if (url.search || parts.length > 2 || sub === "") throw new ApiError(400, "invalid path");
        if (!sub && m === "GET") {
          return ok({ items: db.prepare(`SELECT id, created_at AS createdAt, screen, kind, message,
            resolved_at AS resolvedAt FROM feedback ORDER BY id DESC`).all() });
        }
        if (!sub && m === "POST") {
          const body = await readJson(req, 8192);
          const { kind, screen, message } = body;
          if (Object.keys(body).length !== 3 || typeof kind !== "string" || !["friction", "idea", "positive"].includes(kind)
              || typeof screen !== "string" || !feedbackScreens.has(screen) || typeof message !== "string"
              || !message.trim() || message.length > 1000 || message.includes("\0")) throw new ApiError(400, "invalid feedback");
          const row = db.prepare("INSERT INTO feedback (created_at, screen, kind, message) VALUES (?,?,?,?)")
            .run(Date.now(), screen, kind, message.trim());
          return ok({ id: Number(row.lastInsertRowid) }, 201);
        }
        if (sub && (m === "DELETE" || m === "PUT")) {
          const key = id(sub);
          let changes;
          if (m === "DELETE") changes = db.prepare("DELETE FROM feedback WHERE id=?").run(key).changes;
          else {
            const body = await readJson(req, 128);
            if (Object.keys(body).length !== 1 || typeof body.resolved !== "boolean") throw new ApiError(400, "invalid status");
            changes = db.prepare("UPDATE feedback SET resolved_at=? WHERE id=?").run(body.resolved ? Date.now() : null, key).changes;
          }
          if (!changes) throw new ApiError(404, "not found");
          return ok({ id: key });
        }
        throw new ApiError(405, "method not allowed");
      }
      if (p === "/api/v1/portion-profile" && !url.search) {
        if (m === "GET") return ok(portionProfile(db));
        if (m === "POST") return ok(changePortionProfile(db, await readJson(req, 8192)));
        throw new ApiError(405, "method not allowed");
      }
      if (p === "/api/v1/meal-ai/cache" && m === "DELETE" && !url.search) {
        photoCache.clear();
        return ok({ cleared:true });
      }
      if (p === "/api/v1/meal-ai") {
        if (url.search) throw new ApiError(400, "ai_input");
        if (m === "GET") return ok({ providers: ai.providers });
        if (m !== "POST") throw new ApiError(405, "method not allowed");
        if (!ai.providers.length) throw new ApiError(503, "ai_disabled");
        const payload = await readJson(req, AI_MAX_BODY);
        // Re-read consent after the upload, including requests from older open tabs.
        return await ai.analyze(payload, signal, ctx().settings.mealAssistant);
      }
      if (m === "GET") {
        switch (res) {
          case "meal-photo": {
            if (parts.length !== 2) throw new ApiError(404, "not found");
            const row = db.prepare("SELECT photo FROM recipe_details WHERE meal_id=?").get(id(sub));
            if (!row?.photo) throw new ApiError(404, "not found");
            return ok({ photo: row.photo });
          }
          case "dashboard": {
            const period = (url.searchParams.get("period") ?? "last14") as PeriodKind;
            if (!PERIOD_KINDS.includes(period)) throw new ApiError(400, "unknown period");
            const c = ctx();
            const d = buildDashboard(c, period, url.searchParams.get("date") ?? undefined);
            const sp = buildSport(c, d.period.start, d.period.end);
            return ok({ ...d, picture: glucosePicture(c, d), mealCurves: mealCurves(c, d.events), events: workoutReport(d.events), sport: { summary: sp.summary, perDay: sp.days.map((x) => ({ date: x.date, steps: x.wellness?.steps ?? null, sleepH: x.sleep?.periods ? x.sleep.durationS / 3600 : null, trainingMin: x.workouts.minutes, balance: x.wellness?.balanceAvg ?? null })) } });
          }
          case "days": {
            const r = range(url, 31);
            const c = ctx();
            return ok({ ...r, days: buildDayOverview(c, r.from, r.to), curves: dayCurves(c, r.from, r.to), sport: buildSport(c, r.from, r.to).days });
          }
          case "sport": {
            const r = range(url, 30);
            const context = ctx();
            const overview = buildSport(context, r.from, r.to);
            return ok({ ...overview, nutrition: sportNutrition(context, overview.workouts) });
          }
          case "fitness": {
            const r = range(url, 28);
            return ok(buildFitness(ctx(), r.from, r.to));
          }
          case "insights": {
            const now = Date.now(), today = toLocal(now,tz).date;
            const date = url.searchParams.get("date") ?? today;
            const days = Number(url.searchParams.get("days") ?? "28");
            if (parts.length !== 1 || !isDate(date) || date < "2000-01-01" || date > today ||
              ![7,28,90].includes(days)) throw new ApiError(400,"invalid insights range");
            return ok(personalInsights(ctx(),date,days,now,url.searchParams.get("factors")==="1"?"factors":"app"));
          }
          case "overview": {
            const now = Date.now(), today = toLocal(now, tz).date;
            const date = url.searchParams.get("date") ?? today, days = Number(url.searchParams.get("days") ?? "28");
            if (parts.length !== 1 || !isDate(date) || date < "2000-01-01" || date > today || !OVERVIEW_DAYS.includes(days))
              throw new ApiError(400, "invalid overview range");
            return ok(insightOverview(ctx(), date, days, now));
          }
          case "gmi": {
            const now = Date.now(), today = toLocal(now, tz).date;
            if (parts.length !== 1) throw new ApiError(404, "not found");
            // Without a period: the last 14 finished days.
            if (!url.search) return ok(gmiStory(ctx(), addDays(today, -14), today, now));
            const date = url.searchParams.get("date") ?? today, days = Number(url.searchParams.get("days"));
            if (!isDate(date) || date < "2000-01-01" || date > today || !OVERVIEW_DAYS.includes(days)) throw new ApiError(400, "invalid gmi range");
            return ok(gmiStory(ctx(), addDays(date, 1 - days), addDays(date, 1), now));
          }
          case "sport-glucose": {
            if (sub === "timeline" && parts.length === 2) {
              const mode = url.searchParams.get("mode");
              const date = url.searchParams.get("date") ?? "";
              if (mode === "training") {
                const session = url.searchParams.get("id") ?? "";
                if (!/^[1-9]\d{0,14}$/.test(session)) throw new ApiError(400, "invalid training id");
                const timeline = suuntoTimeline(ctx(), { mode, id: Number(session) });
                if (!timeline) throw new ApiError(404, "session unavailable");
                return ok(timeline);
              }
              if ((mode !== "night" && mode !== "day") || !isDate(date) || date < "2000-01-01" || date > "2100-12-31")
                throw new ApiError(400, "invalid timeline window");
              return ok(suuntoTimeline(ctx(), { mode, date }));
            }
            // Sport & glucose (docs/sport-glucose.md): sessions, curves and patterns. Descriptive only.
            if (sub) throw new ApiError(404, "not found");
            const r = range(url, 90);
            return ok(buildSportGlucose(ctx(), r.from, r.to));
          }
          case "basal": {
            // Fixed long-acting insulin schedule (docs/basal-schedule.md): fill in passed days, then report them.
            if (sub) throw new ApiError(404, "not found");
            const c = ctx();
            reconcileBasal(db, c.settings, tz);
            const type = db.prepare("SELECT name FROM insulin_type WHERE id = ?").get(c.settings.basalSchedule.insulinTypeId ?? -1) as { name: string } | undefined;
            return ok({ today: toLocal(Date.now(), tz).date, schedule: c.settings.basalSchedule, insulinName: type?.name ?? null, days: basalDays(db, c.settings, tz) });
          }
          case "meal-prompt": {
            if (parts.length!==1 || url.search) throw new ApiError(400,"invalid request");
            const now = Date.now();
            return ok({suggestion:mealPrompt(ctx(), now), pending:pendingMealLinks(db,tz,now), today:toLocal(now,tz).date});
          }
          case "glucose": {
            // Today screen (plan S1): the newest sensor readings and a descriptive trend, never a
            // prediction. A trend needs a fresh value (<= 5 min with minute sync, otherwise at most 30 min) and one 10-20 min before it.
            if (sub !== "latest") throw new ApiError(404, "not found");
            const now = Date.now();
            // Graph, events, totals and logged list follow the requested period.
            // Browsing history never changes the current header, latest food or daily recap.
            const rangeKind = url.searchParams.get("range") ?? "24h";
            const c = ctx();
            const view = displayWindow(rangeKind, url.searchParams.get("at"), c.tz, now);
            if (!view) throw new ApiError(400,"invalid time window");
            const { from, to } = view;
            const today = toLocal(now, c.tz).date;
            const loaded = loadResolvedReadings(db, view.pinned ? now - 24 * 3_600_000 :
              Math.min(from, now - 24 * 3_600_000), now + 1, true).readings;
            const readings = view.pinned ? loadResolvedReadings(db, from, Math.min(to,now+1),true).readings
              : loaded.filter(r=>r.t>=from && r.t<to);
            const recent = loaded.filter(r => r.t >= now - 24 * 3_600_000);
            const w = buildWindow(c, from, to, now);
            const { sleep, activities, intervals, dayEntries, factors, moments:events } = timelineDetails(c, w.events, readings, from, to, now);
            const last = recent.at(-1) ?? null;
            const lately = loadEvents(db,tz,now - 8*3_600_000,now+1,{ includeLibre:c.settings.includeLibreCarbsInsulin,
              insulinUse:insulinUseLookup(db),lang:c.settings.language });
            const food = lately.filter(e=>e.kind==="meal").at(-1);
            // The newest dose as logged, long-acting excluded. No active insulin and no advice. Without a record, or when its
            // meaning is unverified, nothing is sent: unknown is not zero, and an older dose is not the latest one.
            const dose = lately.filter(e=>e.bolus || e.otherInsulin || (e.unverified && e.kind==="insulin")).at(-1);
            const lastBolus = dose && !dose.unverified ? { at:dose.t,units:(dose.bolus ?? 0) + (dose.otherInsulin ?? 0) } : null;
            const lastFood = food ? { at:food.t,description:food.description,carbs:food.carbs,quality:food.carbsQuality } : null;
            const poll = llu?.status().state;
            const live = cfg.llu ? { staleMinutes: Math.max(5, 3 * cfg.llu.intervalMin),
              lastSuccessAt: poll?.lastSuccessAt, nextAttemptAt: poll?.nextAttemptAt, failed: !!poll?.lastError } : null;
            const {trend,ratePerMin,trendMinutes}=currentTrend(recent,now,Math.min(30,live?.staleMinutes??30)*MIN);
            const streak = rangeStreak(recent,c.settings.low,c.settings.high,now,Math.min(30,live?.staleMinutes??30)*MIN);
            const changes = recentChanges(recent,now,Math.min(30,live?.staleMinutes ?? 30)*MIN);
            const recap = url.searchParams.get("recap")==="1" ? dailyRecap(c,now) : undefined;
            const curveMinutes = minuteCurve(db, from, Math.min(to, now + 1));
            const curveQuarters = quarterCurve(db, from, Math.min(to, now + 1), readings);
            const heart = url.searchParams.get("heart") === "1" ? todayHeartRate(c, from, to, now) : undefined;
            const recovery = url.searchParams.get("recovery") === "1" ? recoveryWindow(c, from, to, now) : undefined;
            const interruptions = signalGaps(db,from,to,now,c.liveIntervalMin);
            return ok({ live, latest: last, trend, ratePerMin, trendMinutes, changes, sleep, activities, intervals, dayEntries, factors, recap, lastFood, lastBolus, streak, dextrose: offerDextrose(db, recent, now), timeZone:c.tz, interruptions,
              ...(heart ? { heart } : {}), ...(recovery ? { recovery } : {}),
              pinned:view.pinned, viewDate:view.date, range: rangeKind, today, from, to, now, readings, curveMinutes, curveQuarters, events, source: w.source, stats: w.stats, quality: w.quality, totals: w.totals, pendingProposals: listProposals(db, "pending").length + pendingFoodCount(db), nutritionNotice: auditNotice(db),
              morningCheck:toLocal(now,tz).minute>=300&&toLocal(now,tz).minute<720&&!db.prepare("SELECT 1 FROM coach_record WHERE kind='readiness' AND date=?").get(today),
              profileReviewDue:!!recap&&!view.pinned&&profileReviewDue(db,today),
              settings: c.settings });
          }
          case "sync":
            return ok(syncStatus(db));
          case "workouts": {
            if (!sub) throw new ApiError(404, "not found");
            return ok(workoutDetail(id(sub)));
          }
          case "wellness-hours": {
            const r = range(url, 1);
            if (daysBetween(r.from, r.to) > 31) throw new ApiError(400, "at most 31 days");
            return ok({ ...r, hours: wellnessHours(db, localStartUtc(r.from, tz), localStartUtc(r.to, tz)) });
          }
          case "comparison-moments": {
            const now = Date.now();
            const today = toLocal(now,tz).date;
            const at = Number(url.searchParams.get("at") ?? now);
            if (sub || !Number.isSafeInteger(at) || at < Date.UTC(2000,0,1) || at > now)
              throw new ApiError(400,"invalid moment");
            const date = toLocal(at,tz).date;
            const anchor = date < addDays(today,-89) ? addDays(date,44) : today;
            const query = new URL(url);
            if (!query.searchParams.has("to")) query.searchParams.set("to",addDays(anchor,1));
            const r = range(query,90);
            if (daysBetween(r.from,r.to) > 90 || r.from < "1999-10-01" || r.to > "2101-01-01")
              throw new ApiError(400,"invalid period");
            // A picker needs only event metadata, not months of sensor values.
            const from = localStartUtc(r.from,tz), to = localStartUtc(r.to,tz);
            const c = ctx();
            const events = loadEvents(db,tz,from-24*60*MIN,to+24*60*MIN,{
              includeLibre:c.settings.includeLibreCarbsInsulin, lunchWalkMinutes:c.settings.lunchWalkMinutes,
              insulinUse:insulinUseLookup(db), lang:c.settings.language,
            }).filter(e => !e.sameAs && (e.kind === "meal" || e.kind === "exercise") && e.t >= from && e.t < to && e.t <= now)
              .map(({key,t,kind,description,activityId}) => ({key,t,kind,description,activityId}));
            return ok({ ...r, events, today, timeZone:tz });
          }
          case "events": {
            const r = range(url, 14);
            const l = loadRange(ctx(), r.from, r.to);
            return ok({ ...r, events: workoutReport(l.events) });
          }
          case "logbook":
            if (sub === "dose" || sub === "meal-link" || sub === "workout-link") throw new ApiError(405, "use POST with a JSON body");
            if (sub) {
              const e = getEntry(db, id(sub), tz);
              if (!e) throw new ApiError(404, "not found");
              return ok({ ...e, workoutLink: logVersion(db, e.id)?.workoutLink ?? null });
            } else {
              const r = range(url, 1);
              return ok(logbook(r.from, r.to));
            }
          case "settings":
            return ok(ctx().settings);
          case "nevo":
            if (sub === "catalogue" && parts.length === 2) return ok(mealCatalogue(db));
            if (sub !== "search" || parts.length !== 2) throw new ApiError(404, "not found");
            return ok(searchNevo(db, url.searchParams.get("q") ?? ""));
          case "meal-insulin-report": {
            const {from,to}=range(url,7);
            const q=localQuery(ctx(),from,to,Date.now());
            return ok({from,to,totals:insulinTotals(q),groups:mealGroups(q)});
          }
          case "meal-insulin":
            if (sub || [...url.searchParams.keys()].some(k=>k!=="date")) throw new ApiError(400,"insulin_invalid");
            return ok({entries:linkChoices(db,tz,url.searchParams.get("date")??"")});
          case "reference":
            return ok({
              portie: PORTIE,
              lunchWalkMinutes: ctx().settings.lunchWalkMinutes,
              ingredients: listIngredients(db),
              meals: listMeals(db),
              ...library(db), mealAgreements:agreements(db),
              historyAvailable:!!owner && (!cfg.access || (cfg.access.allowedEmails.length===1 && cfg.access.allowedEmails[0]===owner)),
              historyProducts:owner ? db.prepare(`SELECT type_id id,start_day start,end_day end FROM current_insulin_use
                WHERE owner=? AND state='confirmed' ORDER BY end_day DESC, declaration_id DESC`).all(owner) : [],
              dextrose: dextroseTablet(db),
              factors: listFactors(db),
              moments: MOMENTS,
            });
          case "status":
            return ok(status());
          case "body": {
            if (sub) throw new ApiError(404, "not found");
            const r = range(url, 365);
            const c = ctx();
            return ok({ ...r, timeZone:tz, ...bodySummary(db, tz, localStartUtc(r.from, tz), localStartUtc(r.to, tz), c.settings.profile, toLocal(Date.now(), tz).date) });
          }
          case "journal": {
            if (sub) {
              const e = getJournalEntry(db, id(sub), tz);
              if (!e) throw new ApiError(404, "not found");
              return ok({ entry: e, history: entryHistory(db, e.id), ...(e.data.intervalEndUtc ? {now:Date.now()} : {}) });
            }
            const r = range(url, 30);
            const kindsRaw = url.searchParams.get("kind");
            const kinds = kindsRaw ? kindsRaw.split(",") : [];
            if (!kinds.every(isKind)) throw new ApiError(400, "unknown kind");
            const fromUtc = localStartUtc(r.from, tz);
            const toUtc = localStartUtc(r.to, tz);
            return ok({
              ...r,
              entries: listJournal(db, tz, fromUtc, toUtc, { kinds: kinds as JournalKind[], withDeleted: url.searchParams.get("deleted") === "1" }),
              weight: weightSummary(db, tz, fromUtc, toUtc),
            });
          }
          case "data": {
            // GP-031: inventory, export and delete preview. All read-only.
            let r: ReturnType<typeof parseRange>;
            try {
              r = parseRange(url.searchParams.get("from"), url.searchParams.get("to"), isDate);
            } catch (e) {
              throw new ApiError(400, (e as Error).message);
            }
            const lang = ctx().settings.language;
            if (sub === "inventory") return ok({ ...inventory(db, cfg.rawDir, Date.now(), lang), deletedPeriods: listDeletedPeriods(db) });
            if (sub === "export") {
              if (!r && url.search) throw new ApiError(400, "A filtered export requires from and to");
              return ok(exportData(db, tz, r, Date.now(), lang, {
                photos: url.searchParams.get("photos") === "1", settings: url.searchParams.get("settings") === "1",
              }));
            }
            if (sub === "delete-preview") {
              if (!r) throw new ApiError(400, "from and to are required");
              return ok({ ...deletePreview(db, tz, r, lang), confirmPhrase: confirmPhrase(r) });
            }
            break;
          }
        }
        throw new ApiError(404, "not found");
      }

      const body: Record<string, unknown> = m === "DELETE" ? {} : await readJson(req, res === "meals" ? AI_MAX_BODY : MAX_JSON);
      if ((res === "journal" || res === "logbook") && parts.length > 2 &&
          !(m === "POST" && parts.length === 3 && (parts[2] === "remove" || parts[2] === "restore"))) {
        throw new ApiError(405, "method not allowed");
      }
      const key = `${m} ${res}${sub ? "/:id" : ""}`;
      if (["owner","ownerId","userId","accountId"].some(k=>k in body)) throw new ApiError(400,"unexpected owner");
      switch (key) {
        case "PUT insulin-list":
          return ok(inTransaction(db,()=>selectTypes(db,body)));
        case "POST meal-agreements":
          return ok(inTransaction(db,()=>saveAgreement(db,body)),201);
        case "POST meal-insulin":
          return ok(saveMealInsulin(db,body,tz),201);
        case "PUT settings": {
          const settings = updateSettings(db,body,base);
          // Edits on the separate glucose limits card never need to reconcile journal entries.
          const limits = ["low", "high", "veryLow", "veryHigh", "tightHigh", "changeLowMargin", "changeHighMargin", "lineLow", "lineHigh"];
          if (Object.keys(body).every(k => limits.includes(k))) return ok(settings);
          reconcileBasal(db, settings, tz);
          if (!settings.mealAssistant.photoRecipe) photoCache.clear();
          return ok(settings);
        }
        case "POST logbook": {
          if (body.mealPrompt!==undefined) {
            const current=mealPrompt(ctx());
            if (!current || body.mealPrompt!==current.part || body.date!==current.date || body.mealId!==current.id)
              throw new ApiError(409,"meal_prompt_changed");
          }
          const now = Date.now();
          const eaten = body.dextroseTablets === undefined ? undefined : dextroseMeal(db, body, ctx().settings.language, now);
          const saved = saveEntry(db, null, body, tz, now, eaten);
          if (body.insulinUnits) reconcileBasal(db, ctx().settings, tz);
          return ok({ id: saved, version: logVersion(db, saved)?.version }, 201);
        }
        case "POST logbook/:id":
          if (parts[2] === "remove") return ok(removals.remove(id(sub), body));
          if (parts[2] === "restore") return ok(removals.restore(id(sub), body.undo));
          if (sub === "dose") return ok(dose(body));
          if (sub === "workout-entry" && parts.length === 2) return ok(addWorkoutEntry(ctx(), body), 201);
          if (sub === "workout-link" && parts.length === 2) return ok(changeWorkoutLink(ctx(), body));
          if (sub === "meal-link" && parts.length === 2) return ok(changeMealLink(db, body, tz));
          break;
        case "PUT logbook/:id":
          return inTransaction(db, () => {
            if ("version" in body) checkLogVersion(db, id(sub), body);
            const saved = saveEntry(db, id(sub), body, tz);
            if (body.confirmBasal === true) markBasalEdited(db, saved);
            return ok({ id: saved });
          });
        case "DELETE logbook/:id":
          return inTransaction(db, () => {
            markBasalDeleted(db, id(sub));
            deleteEntry(db, id(sub));
            return ok({ ok: true });
          });
        case "POST basal/:id":
          if (parts.length !== 2) break;
          answerBasal(db, ctx().settings, tz, sub!, body);
          return ok({ ok: true });
        case "POST data/:id": {
          // Deleting a period for good (US-003, GP-031). Irreversible: the body must repeat the period as
          // typed by the user ("2026-12-01 t/m 2026-12-03"), so a stray or replayed request cannot do it.
          if (sub !== "delete" || parts.length !== 2) break;
          let r: ReturnType<typeof parseRange>;
          try {
            r = parseRange(typeof body.from === "string" ? body.from : null, typeof body.to === "string" ? body.to : null, isDate);
          } catch (e) {
            throw new ApiError(400, (e as Error).message);
          }
          if (!r) throw new ApiError(400, "from and to are required");
          if (daysBetween(r.from, r.to) > MAX_RANGE_DAYS) throw new ApiError(400, `at most ${MAX_RANGE_DAYS} days at once`);
          if (typeof body.confirm !== "string" || body.confirm.trim() !== confirmPhrase(r)) {
            throw new ApiError(400, `type "${confirmPhrase(r)}" to confirm`);
          }
          removals.clear();
          return ok(deleteRange(db, tz, cfg.rawDir, r, Date.now(), ctx().settings.language));
        }
        case "POST journal": {
          if(body.kind==="insulin") throw new ApiError(409,"insulin_unavailable");
          const saved = createEntry(db, parseEntryBody(body, tz), tz);
          const entry = getJournalEntry(db, saved, tz)!;
          return ok({ id: saved, version: entry.updatedAt ?? entry.createdAt }, 201);
        }
        case "POST journal/:id":
          if (parts[2] === "remove") {
            const n = id(sub), at = Date.now();
            checkJournalVersion(db, n, body.version);
            if (!removeEntry(db, n, at)) throw new ApiError(409, "moment_changed");
            return ok({ ok:true, undo:at });
          }
          if (parts[2] !== "restore" || parts.length !== 3) break;
          if ("undo" in body && getJournalEntry(db, id(sub), tz)?.deletedAt !== body.undo) throw new ApiError(409, "moment_changed");
          if (!restoreEntry(db, id(sub))) throw new ApiError(409, "entry is not deleted");
          return ok({ ok: true });
        case "PUT journal/:id": {
          const n = id(sub);
          const { version, ...fields } = body;
          if (version !== undefined) checkJournalVersion(db, n, version);
          // An older editor must not silently turn a day or interval into a point.
          const previous = getJournalEntry(db,n,tz)?.data;
          if (previous?.allDay && (version === undefined || typeof fields.allDay !== "boolean"))
            throw new ApiError(409, "moment_changed");
          if (previous?.factorId && fields.factorId!==previous.factorId || previous?.durationMin && !("durationMin" in fields))
            throw new ApiError(409, "moment_changed");
          const input = parseEntryBody(fields, tz);
          if(input.kind==="insulin" && (getJournalEntry(db,n,tz)?.kind!=="insulin" ||
            previous?.insulinUnits!==input.data.insulinUnits || previous?.insulinType!==input.data.insulinType))
            throw new ApiError(409,"insulin_unavailable");
          const wasInterval = !!previous?.intervalEndUtc;
          if (wasInterval !== !!input.data.intervalEndUtc || (wasInterval && version === undefined))
            throw new ApiError(409, "moment_changed");
          if (!updateEntry(db, n, input)) throw new ApiError(getJournalEntry(db, n, tz) ? 409 : 404, "entry is deleted or unknown");
          return ok({ id: n });
        }
        case "DELETE journal/:id": {
          const n = id(sub);
          if (!removeEntry(db, n)) throw new ApiError(getJournalEntry(db, n, tz) ? 409 : 404, "entry is already deleted or unknown");
          return ok({ ok: true });
        }
        case "POST nevo/:id":
          if (sub === "ingredients" && parts.length === 2) return ok({ id: createNevoIngredient(db, body) }, 201);
          break;
        case "POST ingredients":
          return ok({ id: saveIngredient(db, null, body) }, 201);
        case "PUT ingredients/:id":
          saveIngredient(db, id(sub), body);
          return ok({ ok: true });
        case "DELETE ingredients/:id":
          inTransaction(db, () => deleteIngredient(db, id(sub)));
          return ok({ ok: true });
        case "POST meals/:id":
          if (sub === "assisted" && parts.length === 2) {
            const mealId = createAssistedMeal(db, body);
            return ok({ meal: listMeals(db).find((m) => m.id === mealId) }, 201);
          }
          break;
        case "POST meals":
          return ok({ id: saveMeal(db, null, body) }, 201);
        case "PUT meal-favorite/:id":
          if (parts.length !== 2) throw new ApiError(404, "not found");
          setMealFavorite(db, id(sub), body.favorite);
          return ok({ favorite: body.favorite });
        case "PUT meals/:id":
          return ok({ id: saveMeal(db, id(sub), body) });
        case "DELETE meals/:id":
          deleteMeal(db, id(sub));
          return ok({ ok: true });
        case "POST insulins":
          return ok(inTransaction(db,()=>{
            const created=saveInsulinType(db,null,body);
            if(body.enabledForEntry===true) selectTypes(db,{ids:[...library(db).insulins.filter(i=>i.enabledForEntry).map(i=>i.id),created],revision:body.revision});
            return {id:created};
          }),201);
        case "PUT insulins/:id":
          return ok({ id: saveInsulinType(db, id(sub), body) });
        case "POST factors":
          return ok({ id: saveFactor(db, null, body) }, 201);
        case "PUT factors/:id":
          return ok({ id: saveFactor(db, id(sub), body) });
      }
      throw new ApiError(m === "GET" ? 404 : 405, "not found");
    } catch (e) {
      if(e instanceof ResearchError)return {status:e.status,body:{error:e.message}};
      if (e instanceof SourceAuditError) return { status: 400, body: { error: e.message } };
      if (e instanceof CoachingError) return {status:e.message==="changed"?409:400,body:{error:e.message}};
      if (e instanceof ApiError) return { status: e.status, body: { error: e.message } };
      if (e instanceof RefDataError) return { status: e.status, body: { error: e.message } };
      if (e instanceof SettingsError) return { status: 400, body: { error: e.message } };
      throw e;
    }
  };
}
