import { createHash, randomUUID } from "node:crypto";
import type { Db } from "../db.ts";
import type { Config } from "../config.ts";
import { getSettings } from "../settings.ts";
import { addDays, localStartUtc, toLocal, isDate } from "../analytics/time.ts";
import { libreRecordTime, refreshLibreEvents } from "../analytics/events.ts";
import { daily } from "../analytics/health/series.ts";
import { localQuery, trainingLoad } from "../analytics/health/athlete.ts";
import { baseline, nights, distribution, correlations, recoverySummary } from "../analytics/health/insights.ts";
import { quality } from "../analytics/health/timeline.ts";
import { exerciseProfile, validation } from "../analytics/health/exercise.ts";
import { period } from "../analytics/health/reports.ts";
import { audit, check, validSession, type Viewer } from "./access.ts";
import { type Fields, validate, runSchema, interval } from "./contracts.ts";

export type Context = { db: Db; cfg: Config; viewer: Viewer; now: number };
export const iso = (n: number) => new Date(n).toISOString();
export const hash = (obj: unknown) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");
export const today = ({ cfg, now }: Context) => toLocal(now, cfg.timeZone).date;
const settings = ({ db, cfg }: Context) => getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh });
const engine = "glidepath.research.1";
const definitions = {
  patterns:
    "Exploratory paired Spearman associations. Minimum seven pairs and 50% coverage. Unrecorded context is unknown.",
  load: "Recorded activity only. Estimated zone load, 7 and 42 day exponential averages and prior-day balance, no TSS.",
  recovery:
    "Wearable estimates by waking date and comparison with up to 14 prior nights. Illness is only shown when recorded.",
  quality: "Elapsed 15-minute slots, resolved readings, gaps and Suunto coverage. Missing is unknown.",
  baseline:
    "Daily mean on days with at least 70% measured slots. Distribution of observed nights, wake values and wearable estimates.",
  morning:
    "Per estimated waking day. Change before waking in mmol/L, only available pairs. Median and observed counts, no causal inference.",
  sport:
    "By sport, eligible sessions with measured endpoints. Glucose change mmol/L. Unknown intake is not absence.",
  validation:
    "Retrospective scored glucose forecasts. MAE and persistence MAE in mmol/L by context. No release decision.",
  week: "Registered context and latest 7 complete local days in the chosen period, compared with preceding 7. Missing registrations are unknown.",
};
export function revision(c: Context, start: string, end: string, subject: string) {
  const tz = c.cfg.timeZone,
    s = settings(c);
  const a = localStartUtc(addDays(start, subject === "load" ? -126 : -14), tz),
    b = localStartUtc(addDays(end, subject === "sport" ? 1 : 0), tz);
  const versions = c.db
    .prepare(
      "SELECT source,sum(version) v FROM research_clock WHERE (bucket=-1 OR bucket BETWEEN ? AND ?) AND (source!='glucose_forecast' OR ?='validation') GROUP BY source ORDER BY source",
    )
    .all(Math.floor(a / 3600000), Math.floor((b - 1) / 3600000), subject);
  return hash([
    engine,
    subject,
    start,
    end,
    tz,
    s.low,
    s.high,
    s.veryLow,
    s.veryHigh,
    s.tightHigh,
    s.overlapHours,
    s.windowHours,
    s.includeLibreCarbsInsulin,
    s.prefillMeals,
    s.lunchWalkMinutes,
    c.cfg.llu?.intervalMin,
    versions,
  ]);
}
export interface RunRow {
  seq: number;
  id: string;
  project: string;
  subject: string;
  started: number;
  fingerprint: string;
  inputs: string;
  state: string;
  result: string;
}
export function runView(c: Context, r: RunRow) {
  const inputs = JSON.parse(r.inputs);
  return {
    id: r.id,
    project: r.project,
    subject: r.subject,
    computedAt: iso(r.started),
    state: r.state,
    inputs,
    stale:
      r.state !== "complete" ||
      inputs.algorithm !== engine ||
      inputs.dataRevision !== revision(c, inputs.from, inputs.end, r.subject),
    result: JSON.parse(r.result),
  };
}
function calculate(c: Context, from: string, end: string, subject: string) {
  const ctx = { db: c.db, tz: c.cfg.timeZone, settings: settings(c), liveIntervalMin: c.cfg.llu?.intervalMin };
  const query = (a: string, b: string) => localQuery(ctx, a, b, c.now),
    q = query(from, end);
  refreshLibreEvents(c.db);
  const data = quality(q)[0]!;
  const snapshot = {
    coverage: data.coverage,
    conflicts: data.conflicts,
    duplicates: data.duplicateTimestampAndValue,
    gaps: data.gapCount,
    workouts: data.workouts,
    withoutHR: data.workoutsWithoutSamples,
    missingSleep: data.missingSleepWakeDates,
    missingHRV: data.missingHrvDates,
  };
  switch (subject) {
    case "quality": {
      const perDay = daily(q).map((d) => ({
        date: d.date,
        measured: d.coverage.measured,
        elapsed: d.coverage.elapsed,
      }));
      // No raw source payloads, routes or identifiers for devices.
      const sources = c.db
        .prepare(
          "SELECT i.source_type AS source, i.importer_version AS version, max(i.imported_at) imported, count(*) n FROM glucose_reading g JOIN source_record r ON r.id=g.source_record_id JOIN import_job i ON i.id=r.import_job_id WHERE g.measured_at_utc>=? AND g.measured_at_utc<? GROUP BY 1,2 ORDER BY 1,2",
        )
        .all(q.a, q.b)
        .map((row) => ({
          source: row.source,
          version: row.version,
          lastImport: iso(Number(row.imported)),
          n: row.n,
        }));
      const streams = c.db
        .prepare(
          "SELECT s.stream,count(DISTINCT a.id) sessions FROM activity a JOIN activity_stream s ON a.id=s.activity_id WHERE a.start_utc>=? AND a.start_utc<? GROUP BY s.stream ORDER BY s.stream",
        )
        .all(q.a, q.b);
      return {
        snapshot,
        perDay,
        sources,
        streams,
        firstGaps: data.firstGaps.slice(0, 40),
        moreGaps: data.gapCount > 40,
        minuteGaps: data.minuteGapCount,
      };
    }
    case "patterns":
      return { snapshot, associations: correlations(q) };
    case "load": {
      const rows = trainingLoad(q);
      const days = rows.map(({ date, status, sessionRpeLoad, minutes, zoneLoad, atl7, ctl42, tsbPriorDay }) => ({
        date,
        status,
        minutes,
        zoneLoad,
        sessionRpeLoad,
        atl7,
        ctl42,
        tsbPriorDay,
      }));
      return {
        snapshot,
        days,
        last: days.at(-1) ?? null,
        withoutCoverage: days.filter((d) => d.status === "unknown").length,
      };
    }
    case "recovery": {
      const days = nights(q).map(
        ({ date, status, watch, hr, hrvMs, durationMin, hrVsPrior14, hrvVsPrior14, mean, coverage, illnessStatus }) => ({
          date,
          status,
          watch,
          hr,
          hrvMs,
          durationMin,
          hrVsPrior14,
          hrvVsPrior14,
          mean,
          coverage,
          illnessStatus,
        }),
      );
      return { snapshot, summary: recoverySummary(q)[0], days };
    }
    case "baseline":
      return { snapshot, statistics: baseline(q)[0] };
    case "morning": {
      const days = nights(q).map((n) => ({
        date: n.date,
        wake: n.wake,
        coverage: n.coverage,
        status: n.status,
        preWake: n.preWakeChange,
        atWake: n.wakeGlucose,
        aroundWake: n.aroundWakeChange,
        meal: n.mealAroundWaking,
        firstFood: n.firstFood,
        movement: n.movementAroundWaking,
        illness: n.illnessStatus,
        interruptions: n.interruptions.length,
        alcoholRecorded: n.alcoholRecorded,
      }));
      const changes = days.flatMap((d) => (d.preWake == null ? [] : [d.preWake]));
      return {
        snapshot,
        summary: distribution(changes),
        rises: changes.filter((v) => v > 0).length,
        excluded: days.length - changes.length,
        days,
      };
    }
    case "sport": {
      const groups = new Map();
      const sessions = exerciseProfile(q).map(({ session, ...stats }) => {
        groups.set(stats.sport, stats);
        const {
          ref,
          at,
          eligible,
          exclusions,
          change,
          sourceResolution,
          duringCoverage,
          lower4h,
          complete4h,
          lowestDuring,
        } = session;
        return {
          ref,
          at,
          sport: stats.sport,
          eligible,
          exclusions,
          change,
          sourceResolution,
          duringCoverage,
          lowestDuring,
          lower4h,
          complete4h,
        };
      });
      return { snapshot, groups: [...groups.values()], sessions };
    }
    case "validation":
      return {
        snapshot,
        showForecast: false,
        scores: validation(q).map(
          ({ context, horizonMin, model, n, days, mae, baselineMae, intervalCoverage, gain }) => ({
            context,
            horizonMin,
            model,
            n,
            days,
            mae,
            baselineMae,
            intervalCoverage,
            gain,
          }),
        ),
      };
    case "week": {
      const half = (a: string, b: string) => {
        const {
          glucose,
          recovery,
          registeredWorkouts,
          registeredMinutes,
          registeredMeals,
          carbsPerMeal,
          illnessStatus,
        } = period(query(a, b));
        return {
          start: a,
          end: b,
          glucose,
          recovery,
          registeredWorkouts,
          registeredMinutes,
          registeredMeals,
          carbsPerMeal,
          illnessStatus,
        };
      };
      return { snapshot, previous: half(from, addDays(end, -7)), recent: half(addDays(end, -7), end) };
    }
    default:
      throw Error("subject");
  }
}
// The owner, or an assistant explicitly allowed to persist calculations. A run is a calculation on existing data: it is stored as a
// result to look at, never as a finding, and it writes to no other table.
const ASSISTANT_RUNS_PER_DAY = 40;
export function executeRun(c: Context, args: Fields) {
  validate(args, runSchema);
  const { db, viewer, now, cfg } = c;
  check(viewer.source === "owner" || (/^(calculate|manage):/.test(viewer.session) && validSession(db, viewer, now)), "access", 403);
  const { project, subject, start, end } = args as {
    project: string;
    subject: keyof typeof definitions;
    start: string;
    end: string;
  };
  interval(start, end, subject === "quality" ? 90 : 31);
  check(end <= today(c) && (subject !== "week" || start === addDays(end, -7)), "period");
  check(
    db
      .prepare("SELECT 1 FROM research_current WHERE owner=? AND kind='project' AND id=?")
      .get(viewer.owner, project),
    "unknown",
    404,
  );
  const from = subject === "week" ? addDays(start, -7) : start,
    s = settings(c);
  const inputs = {
    subject,
    start,
    end,
    from,
    endExclusive: true,
    timeZone: cfg.timeZone,
    definition: definitions[subject],
    targets: [s.low, s.high],
    algorithm: engine,
    dataRevision: revision(c, from, end, subject),
  };
  const fingerprint = hash(inputs);
  const before = db
    .prepare("SELECT * FROM research_run WHERE owner=? AND project=? AND fingerprint=? AND state='complete'")
    .get(viewer.owner, project, fingerprint) as RunRow | undefined;
  if (before) return { ...runView(c, before), reused: true, previousId: null };
  if (viewer.source !== "owner") {
    const n = db.prepare("SELECT count(*) n FROM research_audit WHERE owner=? AND operation='run' AND source!='owner' AND at>?").get(viewer.owner, now - 86400000);
    check(Number(n?.n) < ASSISTANT_RUNS_PER_DAY, "busy", 429);
  }
  const previous = db
    .prepare(
      "SELECT id FROM research_run WHERE owner=? AND project=? AND subject=? AND state='complete' AND json_extract(inputs,'$.start')=? AND json_extract(inputs,'$.end')=? ORDER BY seq DESC LIMIT 1",
    )
    .get(viewer.owner, project, subject, start, end);
  const id = randomUUID();
  let state = "complete",
    result: string;
  try {
    result = JSON.stringify(calculate(c, from, end, subject));
    if (Buffer.byteLength(result) > 24000) throw Error("size");
  } catch {
    state = "failed";
    result = JSON.stringify({ error: "calculation_failed" });
  }
  db.prepare(
    "INSERT INTO research_run (owner,id,project,subject,started,fingerprint,inputs,state,result) VALUES (?,?,?,?,?,?,?,?,?)",
  ).run(viewer.owner, id, project, subject, now, fingerprint, JSON.stringify(inputs), state, result);
  audit(db, viewer, now, "run", id, null, state);
  return {
    ...runView(c, {
      seq: 0,
      id,
      project,
      subject,
      started: now,
      fingerprint,
      inputs: JSON.stringify(inputs),
      state,
      result,
    }),
    reused: false,
    previousId: previous ? String(previous.id) : null,
  };
}

// References are verified against this single owner's database. Never return
// raw payloads, notes or authentication material as evidence.
const sources: Record<string, [string, string, string?]> = {
  glucose: ["glucose_reading", "measured_at_utc"],
  journal: ["journal_entry", "occurred_utc"],
  suunto: ["activity_all", "start_utc"],
  garmin: ["activity_all", "start_utc"],
  log: ["log_entry", "occurred_utc"],
  meal: ["meal", "updated_at"],
  sleep: ["sleep_session", "end_utc"],
  goal: ["coach_goal", "start"],
  trial: ["trial", "start"],
  care: ["care_record", "date"],
  strength: ["strength_session", "start_utc"],
  coach: ["coach_record", "date"],
  hour: ["wellness_hour", "start_utc", "start_utc"],
  "watch-hour": ["wellness_hour", "start_utc", "start_utc"],
  source: ["source_record", "id"],
  hr: ["wellness_hr_sample", "start_utc", "start_utc"],
};
export function evidence(c: Context, ref: string) {
  const {
      db,
      cfg,
      viewer: { owner },
    } = c,
    [kind, id] = ref.split(":") as [string, string];
  let at: string | null = null,
    version: string | null = null,
    stale = false;
  if (kind === "day") {
    check(isDate(id), "date");
    at = id;
    const a = localStartUtc(id, cfg.timeZone),
      b = localStartUtc(addDays(id, 1), cfg.timeZone);
    if (db.prepare("SELECT 1 FROM glucose_reading WHERE measured_at_utc>=? AND measured_at_utc<? LIMIT 1").get(a, b))
      version = revision(c, id, addDays(id, 1), kind);
  } else if (kind === "libre") {
    const when = libreRecordTime(db, Number(id), cfg.timeZone);
    if (when != null) {
      at = iso(when);
      version = hash(db.prepare("SELECT payload_json FROM source_record WHERE id=?").get(Number(id)));
    }
  } else if (kind === "workout-hr" || kind === "watch-movement" || kind === "watch-recovery") {
    const row =
      kind === "workout-hr"
        ? db
            .prepare("SELECT t_utc t,bpm FROM hr_sample WHERE activity_id=? AND seq=?")
            .get(Number(id), Number(ref.split(":")[2]))
        : db
            .prepare(
              "SELECT start_utc t,steps,kcal,balance,state_code FROM watch_sample WHERE start_utc=? AND kind=?",
            )
            .get(Number(id), kind.slice(6));
    if (row) {
      at = iso(Number(row.t));
      version = hash(row);
    }
  } else if (kind === "run") {
    const r = db.prepare("SELECT * FROM research_run WHERE owner=? AND id=? AND state='complete'").get(owner, id) as
      | RunRow
      | undefined;
    if (r) {
      at = iso(r.started);
      version = r.fingerprint;
      stale = runView(c, r).stale;
    }
  } else if (kind === "issue") {
    // A finding of the source audit. Only its content counts, not when it was last checked.
    const r = db.prepare("SELECT first_seen t,evidence,state FROM source_issue WHERE id=?").get(Number(id));
    if (r) {
      at = iso(Number(r.t));
      version = hash([r.evidence, r.state === "resolved"]);
    }
  } else if (kind === "project" || kind === "finding") {
    const r = db
      .prepare("SELECT changed,revision,state FROM research_current WHERE owner=? AND id=? AND kind=?")
      .get(owner, id, kind);
    if (r) {
      at = iso(Number(r.changed));
      version = String(r.revision);
      stale = ["retracted", "superseded", "rejected"].includes(String(r.state));
    }
  } else {
    const source = sources[kind];
    check(source, "reference");
    const [table, stamp, key = "id"] = source;
    const r = db
      .prepare(
        "SELECT * FROM " + table + " WHERE " + key + "=?" + (kind === "journal" ? " AND deleted_at IS NULL" : ""),
      )
      .get(Number(id));
    if (r) {
      const t = r[stamp];
      // Which watch counts is not part of the measurement, and rows from before there were brands keep their version.
      if (r.provider === "suunto") delete r.provider;
      for (const k of ["active", "duplicate_of", ...(r.external_id === null ? ["external_id"] : [])]) delete r[k];
      at = kind === "source" || t == null ? null : typeof t === "number" ? iso(t) : String(t);
      version = hash(
        kind === "meal"
          ? [r, db.prepare("SELECT * FROM meal_item WHERE meal_id=? ORDER BY rowid").all(Number(id))]
          : r,
      );
    }
  }
  return { ref, at, version, stale: stale || version === null };
}
