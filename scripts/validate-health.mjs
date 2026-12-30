// Operator-only after npm run build. A read-only SQLite snapshot and a
// separate in-memory audit store. No ports, external client or issued token.
// Print only contract names and pass/fail flags, never inputs or results.
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../dist/db.js";
import { registerSleepFunctions } from "../dist/manual-sleep.js";
import { loadConfig } from "../dist/config.js";
import { createMcp } from "../dist/mcp/server.js";
import { getSettings } from "../dist/settings.js";
import { permissions } from "../dist/analytics/health/access.js";
import { buildDashboard, loadRange } from "../dist/analytics/dashboard.js";
import { localStartUtc, addDays, toLocal } from "../dist/analytics/time.js";
import { listWorkouts, sleepNights } from "../dist/wellness.js";
import { loadResolvedReadings } from "../dist/analytics/events.js";
import { buildSportGlucose } from "../dist/analytics/sport-glucose.js";
import { personalInsights } from "../dist/analytics/personal.js";
import { signalGaps } from "../dist/analytics/signal-gaps.js";
import { forecastOverview } from "../dist/forecast-lab.js";
import { sharedAthlete } from "../dist/athlete.js";
import { athletePanel } from "../dist/analytics/health/athlete.js";
import { bodySummary } from "../dist/body.js";
import { coachWeek, sharedWithChatGPT } from "../dist/coaching.js";
import { namedIntervals } from "../dist/journal.js";
import { factorEvents } from "../dist/factor-context.js";
import { currentTrend } from "../dist/analytics/live-insights.js";
import { isDeepStrictEqual } from "node:util";

function matches(v, s) {
  if (s.anyOf) return s.anyOf.some((x) => matches(v, x));
  if (Array.isArray(s.type)) return s.type.some((type) => matches(v, { ...s, type }));
  if ("const" in s && s.const !== v) return false;
  if (s.type === "object")
    return (
      !!v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      s.required.every((k) => Object.hasOwn(v, k)) &&
      Object.entries(v).every(([k, x]) => Object.hasOwn(s.properties, k) && matches(x, s.properties[k]))
    );
  if (s.type === "array") return Array.isArray(v) && v.every((x) => matches(x, s.items));
  if (s.type === "integer") return Number.isSafeInteger(v);
  return v === null ? s.type === "null" : typeof v === s.type;
}
const cfg = loadConfig();
const db = new DatabaseSync(cfg.dbPath, { readOnly: true }),
  audit = openDb(":memory:");
registerSleepFunctions(db);
const now = Date.now(),
  tz = cfg.timeZone,
  subject = cfg.access?.allowedEmails[0];
let test = "init";
try {
  db.exec("PRAGMA query_only=ON; BEGIN");
  const marker = db.prepare("SELECT state_json FROM connector_state WHERE name='librelinkup'").get();
  const status = marker ? JSON.parse(marker.state_json) : null;
  const app = createMcp(
    db,
    cfg,
    () => now,
    () => ({ lastSuccessAt: status?.lastSuccessAt ?? null, failed: status ? !!status.lastError : null }),
    audit,
  );
  const grant = { clientId: "internal-validation", subject, scopes: permissions };
  let index = 0;
  const check = (ok, name) => {
    if (!ok) throw new Error(name);
  };
  function request(method, params = {}, g = grant) {
    const res = app.handle({ jsonrpc: "2.0", method, id: ++index, params }, g);
    check(res.status === 200 && !res.body.error && !res.body.result.isError, "rpc");
    return JSON.parse(JSON.stringify(res.body.result));
  }
  request("initialize", { protocolVersion: "2025-11-25" });
  const tools = request("tools/list").tools;
  check(tools.length === 77 && tools.every((t) => t.annotations.readOnlyHint), "discovery");
  const full = { ...grant, scopes: ["glidepath.health"] };
  const fullTools = request("tools/list", {}, full).tools;
  const fullCaps = request("tools/call", { name: "get_capabilities", arguments: {} }, full).structuredContent.data[0];
  check(
    fullTools.length === 78 &&
      isDeepStrictEqual(
        fullCaps.tools,
        fullTools.map((t) => t.name),
      ) &&
      fullTools.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint),
    "full-profile",
  );
  const weekly = { ...grant, scopes: ["glidepath.weekly"] };
  const old = request("tools/list", {}, weekly).tools;
  check(old.length === 1 && old[0].name === "get_glidepath_weekly_summary", "weekly-only");
  const week = request("tools/call", { name: old[0].name, arguments: {} }, weekly).structuredContent;
  check(week.demo === false && week.latest && week.previous, "weekly");
  const end = addDays(toLocal(now, tz).date,-1),
    start = addDays(end, -7),
    date = addDays(end, -1);
  const window = { start, end },
    lastDay = { start: date, end },
    ctx = { db, tz, settings: getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh }) };
  const output = {};
  function invoke(name, args) {
    test = name;
    const r = request("tools/call", { name, arguments: args });
    const v = r.structuredContent;
    check(matches(v, tools.find((t) => t.name === name).outputSchema), "schema");
    check(isDeepStrictEqual(JSON.parse(r.content[0].text), v) && v.demo === false, "result");
    return v;
  }
  const example = {
    start: new Date(localStartUtc(date, tz, 1260)).toISOString(),
    end: new Date(localStartUtc(end, tz, 780)).toISOString(),
    resolution: "5m",
    include: ["glucose", "heart_rate", "sleep", "meals", "medication", "insulin", "activity", "symptoms", "notes"],
  };
  let elapsed = 0;
  for (const tool of tools) {
    const name = tool.name,
      props = tool.inputSchema.properties;
    const args = props.date ? { date } : props.start ? { ...window } : {};
    if (props.comparisonStart) Object.assign(args, { comparisonStart: addDays(start, -7), comparisonEnd: start });
    if (props.resolution) Object.assign(args, lastDay, { resolution: "raw" });
    if (["get_movement_samples","get_recovery_samples","get_workout_streams"].includes(name)) Object.assign(args,lastDay);
    if (name === "get_health_timeline") Object.assign(args, example);
    if (name === "get_time_window_summary") Object.assign(args, lastDay, { include: example.include });
    if (props.id && tool.inputSchema.required.includes("id")) {
      const history = output[name === "get_meal_details" ? "get_meal_history" : "get_workout_history"];
      args.id = history.data[0]?.ref ?? (name==="get_meal_details"?"log:1":"suunto:1");
      if (name==="get_workout_streams" && history.data[0]) {
        args.start=toLocal(Date.parse(history.data[0].at),tz).date;
        args.end=addDays(args.start,1);
      }
    }
    const before = Date.now();
    output[name] = invoke(name, args);
    elapsed = Math.max(elapsed, Date.now() - before);
  }
  test = "coaching";
  const report = coachWeek(db,tz,date,now);
  const review = output.get_coaching_review.data;
  check(isDeepStrictEqual(review[0].current,report.current) && isDeepStrictEqual(review[0].previous,report.previous),"coach-week");
  check(fullCaps.coachingEnabled === sharedWithChatGPT(db),"consent");
  if (!fullCaps.coachingEnabled) {
    for(const name of ["get_coaching_goals","get_coaching_checkins","get_coaching_review"]) {
      const args=name==="get_coaching_review"?{date}:window;
      check(request("tools/call",{name,arguments:args},full).structuredContent.data.length===0,"owner-only");
    }
  }
  test = "athlete";
  const personal=athletePanel(ctx,date,report.monday,report.next,now)
  const brief=output.get_daily_coaching_context.data[0];
  const progress = output.get_athlete_profile.data[0]?.profileProgress;
  const monthly = output.get_athlete_profile.data[0]?.profileReview;
  check(isDeepStrictEqual(brief.profileReview, personal.brief.profileReview) &&
    (monthly ? isDeepStrictEqual(monthly, brief.profileReview) : brief.profileReview.status === "no_profile"),
    "monthly-profile-review");
  check(isDeepStrictEqual(brief.profileProgress, personal.brief.profileProgress) &&
    (progress ? isDeepStrictEqual(progress, brief.profileProgress) : brief.profileProgress.profileDate === null),
    "profile-progress");
  check(isDeepStrictEqual(brief.priorDayLoad,personal.brief.priorDayLoad)&&isDeepStrictEqual(brief.readiness1to10,personal.brief.readiness1to10),"athlete-app")
  test = "body-link";
  const bodyRows = brief.recentMeasurements;
  const measured = bodySummary(db,tz,0,localStartUtc(end,tz),ctx.settings.profile,date).measurements;
  const linked = output.get_athlete_profile.data.flatMap(p=>p.measurements).filter(m=>m.source==="journal");
  const inPeriod = measured.filter(m=>m.date>=start);
  const agrees = (m,w) => !!m && !!w && m.ref==="journal:"+w.id && m.date===w.date && m.at===new Date(w.occurredUtc).toISOString()
    && m.origin===w.device && m.weightKg===w.values.weightKg && m.fatPct===(w.values.fatPct??null)
    && m.fatMassKg===(w.values.fatMassKg??null) && m.muscleKg===(w.values.muscleMassKg??null);
  check(isDeepStrictEqual(bodyRows,personal.brief.recentMeasurements) && new Set(bodyRows.map(m=>m.ref)).size===bodyRows.length,"brief-link");
  check(brief.bodyProfile.heightCm===ctx.settings.profile.heightCm && brief.bodyProfile.targetWeightKg===ctx.settings.profile.targetWeightKg,"settings-link");
  check(linked.length===inPeriod.length && inPeriod.every(w=>agrees(linked.find(m=>m.ref==="journal:"+w.id),w)),"profile-link");
  check(measured.slice(0,3).every(w=>agrees(bodyRows.find(m=>m.ref==="journal:"+w.id),w)),"latest-link");
  test = "athlete";
  check(fullCaps.athleteEnabled===sharedAthlete(db),"athlete-consent");
  const readBrief=request("tools/call",{name:"get_daily_coaching_context",arguments:{date}},full).structuredContent.data;
  check(fullCaps.athleteEnabled?isDeepStrictEqual(readBrief[0],brief):!readBrief.length,"athlete-revocation")
  check(output.get_exercise_forecast_validation.data.length===30&&output.get_exercise_forecast_validation.data.every(v=>v.showForecast===false),"no-forecasts")
  const trainingDetails=output.get_exercise_glucose_profile.data
  for(const entry of trainingDetails) {
    const session=entry.session;
    if(session.duringN<2 || session.classificationReview)check(!session.eligible,"insufficient-session")
    const row=output.get_workout_history.data.find(w=>w.ref===session.ref);
    if(row)check(session.original===row.sport,"source-sport")
  }
  const watch=output.get_suunto_coverage.data[0];
  const count=db.prepare("SELECT count(*) n FROM watch_sample WHERE kind=? AND start_utc>=? AND start_utc<?");
  for(const kind of ["movement","recovery"]) {
    check(watch[kind]===count.get(kind,localStartUtc(start,tz),localStartUtc(end,tz)).n,"coverage");
    const page=output["get_"+kind+"_samples"];
    const n=count.get(kind,localStartUtc(date,tz),localStartUtc(end,tz)).n;
    check(page.data.length<=n && (page.nextCursor===null ? page.data.length===n : page.nextCursor===page.data.length),"page");
  }
  const sample=db.prepare("SELECT value FROM activity_stream WHERE activity_id=? AND stream=? AND seq=?");
  for(const row of output.get_workout_streams.data){
    check(sample.get(Number(row.ref.split(":")[1]),row.metric,row.sequence)?.value===row.value,"stream");
  }
  test = "parity";
  const cohort = buildSportGlucose(ctx, start, end);
  const sports = output.compare_workouts.data.flatMap((r) => r.sessions);
  const eligible = sports
    .filter((s) => s.included)
    .map((s) => s.ref)
    .sort();
  check(
    !output.compare_workouts.nextCursor &&
      sports.length === cohort.dataQuality.sessions &&
      isDeepStrictEqual(
        eligible,
        cohort.sessions
          .filter((s) => s.inComparison)
          .map((s) => "suunto:" + s.id)
          .sort(),
      ),
    "sport-session-parity",
  );
  const appData = personalInsights(ctx, date, 6, now, "factors");
  const mealMatches = new Map(appData.meals.map((m) => [m.key, m.matched]));
  check(
    output.compare_meal_responses.data.every((m) => isDeepStrictEqual(mealMatches.get(m.ref), m.refs)),
    "meal-matches",
  );
  const factors = [...appData.factors.groups, ...appData.factors.combined];
  check(
    output.get_factor_analysis.data
      .filter((r) => r.analysis === "factor")
      .every((r, i) => isDeepStrictEqual(r.codes, factors[i].codes) && r.n === factors[i].n),
    "factor-parity",
  );
  const trial = forecastOverview(db, tz, now);
  check(
    output.get_forecast_validation.data.every(
      (r, i) =>
        r.retrospective.passed === trial.series[i].live.ready &&
        r.retrospective.score?.mae === trial.series[i].live.score?.mae,
    ),
    "forecast-parity",
  );
  const dailyStart = localStartUtc(date, tz),
    dailyEnd = localStartUtc(end, tz);
  const dailyFactors = factorEvents(db, tz, dailyStart, dailyEnd, now);
  check(
    output.get_daily_health_summary.data[0].reportedIllness === dailyFactors.some((f) => f.code === "illness"),
    "day-illness",
  );
  const actualGaps = signalGaps(db, localStartUtc(start, tz), dailyEnd, now, cfg.llu?.intervalMin);
  check(
    output.get_data_quality.data[0].minuteGapCount === actualGaps.length &&
      output.get_signal_gaps.data.every(
        (r, i) =>
          r.status === actualGaps[i].status &&
          r.restoredMinutes === actualGaps[i].restored &&
          r.historicalPoints === actualGaps[i].history,
      ),
    "signal-gaps",
  );
  const selection = namedIntervals(db, localStartUtc(start, tz), now + 1)
    .reverse()
    .find((x) => x.end - x.start >= 60000);
  if (selection) {
    const focus = {
      start: new Date(selection.start + 1000).toISOString(),
      end: new Date(selection.end - 1000).toISOString(),
      include: ["notes"],
    };
    const hit = invoke("get_health_timeline", focus).data.find((r) => r.ref === selection.key);
    check(hit && Date.parse(hit.at) === selection.start && Date.parse(hit.end) === selection.end, "selection-overlap");
  }
  test = "dashboard";
  const d = buildDashboard(ctx, "last7", date, now),
    s = output.get_glucose_statistics.data[0];
  const metrics = [
    "n",
    "mean",
    "min",
    "max",
    "sd",
    "cv",
    "gmiPercent",
    "inRange",
    "low",
    "veryLow",
    "high",
    "veryHigh",
  ];
  for (const key of metrics) check(d.stats[key] === s[key], "dashboard-" + key);
  check(d.coverage === s.coverage.share, "coverage");
  const begin = localStartUtc(date, tz),
    stop = localStartUtc(end, tz);
  test = "source";
  for (const [name, sql] of [
    [
      "get_glucose_history",
      "SELECT measured_at_utc t,value_mmol_l v FROM glucose_reading WHERE measured_at_utc>=? AND measured_at_utc<? ORDER BY t",
    ],
    [
      "get_heart_rate_history",
      "SELECT start_utc t,hr_avg v FROM wellness_hr_sample WHERE start_utc>=? AND start_utc<? UNION ALL SELECT t_utc,bpm FROM hr_sample WHERE t_utc>=? AND t_utc<? ORDER BY t",
    ],
  ]) {
    const src = db.prepare(sql).all(...(name === "get_glucose_history" ? [begin, stop] : [begin, stop, begin, stop]));
    const out = output[name].data;
    check(
      out.length > 0 && out.every((p) => src.some((x) => x.t === Date.parse(p.at) && x.v === p.value)),
      "originals",
    );
  }
  const w = listWorkouts(db, localStartUtc(start, tz), stop, "en", true);
  check(w.length === output.get_workout_history.data.length && w.length > 0, "sports");
  const sl = sleepNights(db, start, end);
  check(
    output.get_night_analysis.data.some((r) => r.sleep) &&
      output.get_night_analysis.data.every(
        (r) => !r.sleep || (sl.get(r.date)?.hrvAvg === r.hrvMs && sl.get(r.date)?.hrAvg === r.hr),
      ),
    "recovery",
  );
  const meals = loadRange(ctx, start, end).events.filter((e) => e.kind === "meal" && !e.sameAs);
  check(
    meals.length > 0 &&
      meals.every((m) => output.get_meal_history.data.some((r) => r.ref === m.key && r.carbsG === m.carbs)),
    "food",
  );
  const recent = loadResolvedReadings(db, now - 86400000, now + 1, true).readings;
  const last = output.get_current_glucose.data[0];
  check(
    recent.at(-1)?.v === last.measurement?.mmolL &&
      currentTrend(recent, now, last.staleAfterMin * 60000).trend === last.trend,
    "today",
  );
  const rows = [...output.get_health_timeline.data];
  let page = output.get_health_timeline;
  while (page.nextCursor != null && index < 85) {
    page = invoke("get_health_timeline", { ...example, cursor: page.nextCursor });
    rows.push(...page.data);
  }
  test = "timeline";
  check(page.nextCursor === null && rows.every((r, i) => !i || r.at >= rows[i - 1].at), "chronology");
  const data = loadResolvedReadings(db, Date.parse(example.start), Date.parse(example.end), true).readings;
  const bins = rows.filter((r) => r.kind === "glucose");
  check(
    bins.length > 0 &&
      rows.some((r) => r.kind === "heart_rate") &&
      rows.some((r) => r.kind === "sleep") &&
      bins.reduce((s, p) => s + p.n, 0) === data.length &&
      bins.every((r) => {
        const ps = data.filter((p) => p.t >= Date.parse(r.at) && p.t < Date.parse(r.end));
        return ps.length === r.n && r.value === ps.reduce((s, p) => s + p.v, 0) / ps.length;
      }),
    "buckets",
  );
  check(
    audit.prepare("SELECT count(*) n FROM mcp_audit WHERE outcome!='ok' OR args_json!='{}'").get().n === 0,
    "audit",
  );
  console.log(
    JSON.stringify({
      passed: true,
      contracts: tools.length,
      weeklyOnly: true,
      fullReadOnlyTools: fullTools.length,
      selectionTested: !!selection,
      metrics: metrics.length + 1,
      sourceChecks: [
        "glucose",
        "heart_rate",
        "food",
        "workouts",
        "sleep_hr_hrv",
        "today",
        "all_5m_bins",
        "grouped_sessions",
        "meal_matches",
        "factors",
        "minute_gaps",
        "forecast_gates",
        "coach_week",
        "coach_grant",
        "athlete_app", "athlete_consent", "body_link", "sport_validation", "sport_classification",
        "watch_coverage",
        "watch_points",
        "training_streams",
      ],
      maxMs: elapsed,
      readOnly: true,
    }),
  );
} catch (e) {
  console.log(
    JSON.stringify({ passed: false, test, reason: /^([a-z0-9_-]+)$/i.test(e.message) ? e.message : "internal" }),
  );
  process.exitCode = 1;
} finally {
  db.close();
  audit.close();
}
