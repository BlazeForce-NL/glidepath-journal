import { freezeExerciseTrial } from "./analytics/health/exercise.ts";
import { inTransaction, type Db } from "./db.ts";
import { features, history, modelVersion, near, passes, predict, quantile90, summarize, MIN, type Horizon, type Reading } from "./analytics/forecast.ts";
import { addDays, localStartUtc, toLocal } from "./analytics/time.ts";
import { loadLibreEvents } from "./analytics/events.ts";
import { factorEvents } from "./factor-context.ts";
import { factorMask, factorScore } from "./analytics/factor-trial.ts";

const DAY = 1440 * MIN;
const FRESH = 3 * MIN;
const RETENTION = 42 * DAY;
const LAG = 2 * MIN;
const MIN_LEARNING = 24;
const WEEK = 7 * DAY;
type Report = ReturnType<typeof history>;
type Trial = {
  origin: number; target: number; horizon: Horizon; value: number; raw: number; estimate: number;
  radius: number; context: number; sampled: number; issued: number;
  factor_mask:number|null;factor_base:number|null;factor_trial:number|null;
};
type Resolved = Trial & { actual: number; measured: number; scored: number };
const cache = new WeakMap<Db, { key: string; report: Report }>();

// Only complete local dates take part. Also invalidate after backfill/deletion.
function reportFor(db: Db, tz: string, now: number) {
  const end = toLocal(now, tz).date;
  const stamp = db.prepare(`SELECT COUNT(*) n,MAX(id) last FROM glucose_reading
    WHERE measured_at_utc>=? AND measured_at_utc<? AND series IN ('llu','historic')`)
    .get(localStartUtc(addDays(end, -42), tz), localStartUtc(end, tz));
  const key = JSON.stringify([tz, end, stamp, db.prepare("SELECT MAX(id) id FROM deleted_period").get(),
    db.prepare("SELECT COUNT(*) n,MAX(COALESCE(updated_at,created_at)) t FROM journal_entry WHERE deleted_at IS NULL").get(),
    db.prepare("SELECT COUNT(*) n,MAX(updated_at) t FROM log_entry WHERE factor_id IS NOT NULL").get()]);
  const prev = cache.get(db);
  if (prev?.key === key) return prev.report;
  const report = history(db, tz, now);
  cache.set(db, { key, report });
  return report;
}

function enabled(db: Db) {
  return db.prepare("SELECT value_json FROM app_setting WHERE key='forecast'").get()?.value_json === "true";
}
export function setForecast(db: Db, on: boolean, now = Date.now()) {
  db.prepare(`INSERT INTO app_setting(key,value_json,updated_at) VALUES('forecast',?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at`)
    .run(JSON.stringify(on), now);
}

function readings(db: Db, from: number, to: number) {
  return db.prepare(`SELECT measured_at_utc t, MIN(value_mmol_l) v FROM glucose_reading
    WHERE series='llu' AND measured_at_utc BETWEEN ? AND ?
    GROUP BY measured_at_utc HAVING MIN(value_mmol_l)=MAX(value_mmol_l) ORDER BY t`)
    .all(from, to) as Reading[];
}
function liveInput(db: Db, tz: string, now: number) {
  const poll = db.prepare("SELECT state_json FROM connector_state WHERE name='librelinkup'").get();
  const status = poll && JSON.parse(String(poll.state_json));
  const success = status?.lastSuccessAt;
  if (!Number.isFinite(success) || success > now || now - success >= FRESH || status.lastError) return { reason: "offline" as const };
  const rows = readings(db, now - 66 * MIN, now);
  const last = rows.at(-1);
  if (!last || now - last.t >= FRESH) return { reason: "stale" as const };
  const x = features(rows, last, tz);
  if (!x || rows.some((r, i) => i > 0 && r.t > last.t - 60 * MIN && r.t - rows[i - 1]!.t > 6 * MIN)) return { reason: "gap" as const };
  return { last, rows, x, expires: Math.min(success, last.t) + FRESH };
}

// Snapshot at issuance only. Never reconstruct context from later edits/imports.
// Bits: meal (2 h), recorded insulin (3 h), exercise (3 h), known sleep < 7 h
// or >= 7 h (latest completed main sleep in the last day). Unknown stays distinct.
function contextAtIssue(db: Db, tz: string, t: number, now: number) {
  const from = t - 180 * MIN, meal = t - 120 * MIN;
  const log = db.prepare(`SELECT MAX(occurred_utc>=? AND (meal_name IS NOT NULL OR carbs_meal_g>0 OR carbs_extra_g>0)) meal,
    MAX(insulin_units>0 AND NOT EXISTS(SELECT 1 FROM basal_day b WHERE b.log_entry_id=l.id AND b.status='auto')) insulin,
    MAX(exercise_min>0) exercise FROM log_entry l WHERE occurred_utc BETWEEN ? AND ? AND updated_at<=?`).get(meal, from, t, now)!;
  const journal = db.prepare(`SELECT MAX(kind='meal' AND occurred_utc>=?) meal,MAX(kind='insulin') insulin FROM journal_entry
    WHERE deleted_at IS NULL AND occurred_utc BETWEEN ? AND ? AND COALESCE(updated_at,created_at)<=?`).get(meal, from, t, now)!;
  const workout = db.prepare(`SELECT 1 FROM activity a JOIN source_record r ON r.id=a.source_record_id
    JOIN import_job j ON r.import_job_id=j.id WHERE a.start_utc BETWEEN ? AND ? AND a.start_utc+a.duration_s*1000 BETWEEN ? AND ?
    AND j.imported_at<=? LIMIT 1`).get(t - DAY, t, from, t, now);
  const sleep = db.prepare(`SELECT duration_s FROM sleep_session WHERE is_nap=0 AND end_utc BETWEEN ? AND ?
    AND start_utc>=? AND updated_at<=? ORDER BY end_utc DESC LIMIT 1`).get(t - DAY, t, t - DAY, now);
  const libre = loadLibreEvents(db, tz, from, t + 1).filter(r => !r.unverified);
  const food = log.meal || journal.meal || libre.some(r => r.t >= meal && (r.recordType === "5" || r.carbs));
  const insulin = log.insulin || journal.insulin || libre.some(r => r.rapid || r.long);
  return (food ? 1 : 0) | (insulin ? 2 : 0) | (workout || log.exercise ? 4 : 0) | (sleep ? (Number(sleep.duration_s) < 7 * 3600 ? 8 : 16) : 0);
}

function sample(db: Db, horizon: Horizon, now: number) {
  return db.prepare(`SELECT * FROM glucose_forecast WHERE version=? AND horizon=? AND sampled=1 AND origin>=?
    AND scored<=? AND measured<=? ORDER BY origin`).all(modelVersion, horizon, now - WEEK, now, now) as Resolved[];
}

// Learn a bounded offset from errors of the unadjusted model. One observation
// per quarter-hour, shrink towards zero. The logged prediction never changes.
export function adjustment(rows: Pick<Resolved, "context" | "actual" | "raw" | "estimate">[], context: number) {
  const matched = rows.filter(r => r.context === context);
  const specific = matched.length >= MIN_LEARNING;
  const group = (specific ? matched : rows).slice(-192);
  const count = group.length;
  const delta = count >= MIN_LEARNING ? group.reduce((sum, r) => sum + r.actual - r.raw, 0) / (count + 48) : 0;
  const radius = count >= 96 ? quantile90(group.map(r => Math.abs(r.estimate - r.actual))) : 0;
  return { count, specific, delta: Math.max(-0.5, Math.min(0.5, delta)), radius };
}

// Allow the nearest minute to arrive before resolving a target. Missing outcomes
// remain eligible for a real late backfill. Do not fill holes with guesses.
function reconcile(db: Db, now: number) {
  const due = db.prepare(`SELECT origin,target,horizon,issued FROM glucose_forecast
    WHERE actual IS NULL AND target<=? AND version=? ORDER BY target`).all(now - LAG, modelVersion) as Trial[];
  if (!due.length) return;
  // A single missed value from weeks ago must not trigger a scan of all
  // intervening readings on every tick. Read only the hours with open targets.
  let points: Reading[] = [], through = 0;
  const update = db.prepare(`UPDATE glucose_forecast SET actual=?,measured=?,scored=?
    WHERE origin=? AND horizon=? AND actual IS NULL`);
  for (const p of due) {
    if (p.target + MIN > through) {
      through = Math.min(now, p.target + 61 * MIN);
      points = readings(db, p.target - MIN, through);
    }
    const value = near(points, p.target, MIN);
    if (value && value.t > p.issued) update.run(value.v, value.t, now, p.origin, p.horizon);
  }
}

function liveScore(trials:Resolved[],tz:string){
  return summarize(trials.map(r => ({
    day: toLocal(r.origin, tz).date, value: r.value,
    estimate: r.estimate, actual: r.actual, radius: r.radius
  })));
}

function pairedScore(db:Db,rows:Resolved[],mask:number,h:Horizon,tz:string,now:number) {
  const missing=db.prepare(`SELECT COUNT(*) n FROM glucose_forecast WHERE version=? AND horizon=? AND sampled=1
    AND origin>=? AND target<=? AND actual IS NULL AND factor_mask=? AND factor_trial IS NOT NULL`)
    .get(modelVersion,h,now-WEEK,now-LAG,mask);
  return factorScore(rows.flatMap(r=>r.factor_mask===mask&&r.factor_base!=null&&r.factor_trial!=null?
    [{t:r.origin,actual:r.actual,base:r.factor_base,trial:r.factor_trial,mask}]:[]),tz,Number(missing?.n??0));
}

export function tickForecast(db: Db, tz: string, now = Date.now()) {
  db.prepare("DELETE FROM glucose_forecast WHERE origin<?").run(now - RETENTION);
  if (!enabled(db)) return;
  inTransaction(db, () => {
    reconcile(db, now);
    const input = liveInput(db, tz, now);
    if (!input.last) return;
    const { last, x } = input;
    if (db.prepare("SELECT 1 FROM glucose_forecast WHERE origin=?").get(last.t)) return;
    const report = reportFor(db, tz, now);
    const context = contextAtIssue(db, tz, last.t, now);
    const mask=factorMask(factorEvents(db,tz,last.t-60*MIN,last.t+1,now),last.t);
    const insert = db.prepare(`INSERT INTO glucose_forecast(origin,horizon,version,issued,target,value,raw,estimate,radius,context,sampled,training_end,factor_mask,factor_base,factor_trial)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const { model, horizon, passed } of report.results) {
      if (!model || last.v < model.min || last.v > model.max) continue;
      const previous = db.prepare("SELECT MAX(origin) t FROM glucose_forecast WHERE sampled=1 AND horizon=? AND version=?").get(horizon, modelVersion);
      const sampled = last.t - Number(previous?.t ?? 0) >= 15 * MIN;
      const prior=sample(db,horizon,now);
      const learned = adjustment(prior, context);
      const raw = predict(model, x, last.v);
      const base = Math.max(0, raw + learned.delta);
      const candidate=model.factors.find(f=>f.mask===mask);
      const trial=candidate ? base+candidate.offset : null;
      const eligible=passed && candidate?.score.passed && trial!=null &&
        Math.min(trial,base)>=Math.max(3.9,model.min) && Math.max(trial,base)<=model.max &&
        pairedScore(db,prior,mask,horizon,tz,now).passed &&
        liveGate(passed,liveScore(prior,tz),Number(db.prepare(`SELECT COUNT(*) n FROM glucose_forecast
          WHERE version=? AND horizon=? AND sampled=1 AND actual IS NULL AND origin>=? AND target<=?`)
          .get(modelVersion,horizon,now-WEEK,now-LAG)?.n));
      const estimate = eligible ? trial : base;
      if (!Number.isFinite(estimate)) continue;
      insert.run(last.t, horizon, modelVersion, now, last.t + horizon * MIN, last.v, raw, estimate,
        Math.max(learned.radius, model.radius), context, Number(sampled), report.end,trial==null?null:mask,trial==null?null:base,trial);
    }
  });
}

export function liveGate(historyOk: boolean, score: ReturnType<typeof summarize>, missing: number) {
  return historyOk && passes(score) && !!score && score.n >= 0.9 * (score.n + missing);
}

export function forecastOverview(db: Db, tz: string, now = Date.now()) {
  const on = enabled(db);
  const input = on ? liveInput(db, tz, now) : { reason: "paused" as const, last: undefined };
  const { results, ...calendar } = reportFor(db, tz, now);
  const future: { horizon: Horizon; target: number; estimate: number; radius: number }[] = [];
  const series = results.map(({ model, ...result }) => {
    const h = result.horizon;
    const trials = sample(db, h, now);
    const score = liveScore(trials,tz);
    const counts = db.prepare(`SELECT COUNT(*) total,COUNT(actual) checked,
      COUNT(*) FILTER(WHERE actual IS NULL AND target>?) waiting,
      COUNT(*) FILTER(WHERE actual IS NULL AND target<=?) missing,
      COUNT(*) FILTER(WHERE sampled=1 AND actual IS NULL AND target<=?) missedSamples
      FROM glucose_forecast WHERE origin>=? AND version=? AND horizon=?`)
      .get(now - LAG, now - LAG, now - LAG, now - WEEK, modelVersion, h) as { total: number; checked: number; waiting: number; missing: number; missedSamples: number };
    const ready = liveGate(result.passed, score, counts.missedSamples);
    const current = input.last && db.prepare(`SELECT * FROM glucose_forecast
      WHERE origin=? AND version=? AND horizon=? AND training_end=? AND issued<=? AND target>? AND actual IS NULL`)
      .get(input.last.t, modelVersion, h, calendar.end, now, now) as Trial | undefined;
    // Do not return any pending values or their corrections in shadow mode.
    if (ready && model && current && current.estimate >= Math.max(3.9, model.min)
      && current.estimate <= model.max && current.value >= 3.9 && current.value >= model.min && current.value <= model.max) {
      future.push({ horizon: h, target: current.target, estimate: current.estimate, radius: current.radius });
    }
    const recent = db.prepare(`SELECT origin,target,measured,estimate,actual,sampled FROM glucose_forecast
      WHERE origin>=? AND version=? AND horizon=? AND actual IS NOT NULL AND scored<=? ORDER BY origin DESC LIMIT 5`)
      .all(now - WEEK, modelVersion, h, now);
    const adjusted = trials.filter(r => Math.abs(r.estimate - r.raw) > 1e-8).length;
    const rawMae = trials.length ? trials.reduce((sum, r) => sum + Math.abs(r.raw - r.actual), 0) / trials.length : null;
    const factors=(model?.factors??[]).map(f=>{
      const live=pairedScore(db,trials,f.mask,h,tz,now);
      return {mask:f.mask,history:f.score,live,enabled:on&&ready&&f.score.passed&&live.passed};
    });
    return { ...result, factors, live: { score, ...counts, ready, recent, adjusted, rawMae } };
  });
  const chart = future.length && input.last ? { expires: input.expires, points: input.rows.filter(r => r.t >= input.last.t - 60 * MIN), future } : null;
  const outside = input.last && results.some(r => r.model && (input.last.v < r.model.min || input.last.v > r.model.max));
  return {
    enabled: on, now, timeZone: tz, calendar, series, chart, learningMinimum: MIN_LEARNING,
    state: input.reason ?? (!results.some(r => r.model) ? "history" : chart ? "ready" : outside || series.some(s => s.live.ready) ? "guard" : "trial")
  };
}

export function startForecastLab(db: Db, tz: string) {
  let previous = "";
  function run() {
    try {
      // One attempt per new sensor poll, settings change or minute (also on restart).
      const now = Date.now();
      const revision = JSON.stringify(db.prepare(`SELECT
        (SELECT updated_at FROM connector_state WHERE name='librelinkup') latest,
        (SELECT updated_at FROM app_setting WHERE key='forecast') setting,
        (SELECT MAX(id) FROM import_job) job`).get()) + Math.floor(now / MIN);
      if (previous === revision) return;
      tickForecast(db, tz, now);
      previous = revision;
      try{freezeExerciseTrial(db,tz,now)}catch{console.error("Exercise evaluation unavailable")}
    } catch { console.error("Forecast check failed"); }
  }
  run();
  const timer = setInterval(run, 5000);
  timer.unref();
  return () => clearInterval(timer);
}
