import { auditSummary } from "../sources/audit.ts";
import { sharedWithChatGPT } from "../coaching.ts";
import { check } from "./access.ts";
import { compareSchema, validate, type Fields } from "./contracts.ts";
import { list, runById } from "./notebook.ts";
import { today, iso, type Context } from "./runs.ts";

/** What the notebook knows as a whole: where to continue, what contradicts, and how a calculation changed. */

const words = (d: Fields) =>
  new Set(`${d.title} ${d.question}`.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/\p{L}{4,}/gu) ?? []);

/** Existing questions that look like a new one. A hint for the reader, never a block. */
export function related(c: Context, id: string, data: Fields) {
  const mine = words(data);
  const rows = c.db.prepare("SELECT id,state,data FROM research_current WHERE owner=? AND kind='project' AND id!=? ORDER BY seq DESC LIMIT 200").all(c.viewer.owner, id) as
    { id: string; state: string; data: string }[];
  return rows
    .map((r) => {
      const d = JSON.parse(r.data) as Fields, other = words(d);
      const both = [...mine].filter((w) => other.has(w)).length;
      const topic = (d.domains as string[]).some((x) => (data.domains as string[]).includes(x));
      return { id: r.id, state: r.state, title: String(d.title), question: String(d.question), overlap: topic ? both / Math.max(1, Math.min(mine.size, other.size)) : 0 };
    })
    .filter((r) => r.overlap >= 0.4)
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, 3)
    .map(({ overlap: _, ...r }) => r);
}

type Item = { id: string; project: string; kind: string; state: string; source: string; revision: number; changed: string; stale: boolean; due: boolean; data: Fields };
const OPEN = ["observed", "review", "accepted"];

function everything(c: Context): Item[] {
  const items: Item[] = [];
  let cursor: number | null = 0;
  do {
    const page = list(c, "timeline", { limit: 30, ...(cursor ? { cursor } : {}) });
    items.push(...(page.items as unknown as Item[]));
    cursor = page.nextCursor;
  } while (cursor && items.length < 600);
  return items;
}

/** Findings that point the other way for the same measure, or that name each other as opposite. */
function conflicts(findings: Item[]) {
  const live = findings.filter((f) => OPEN.includes(f.state)), pairs: { a: Item; b: Item; reason: "direction" | "stated" }[] = [];
  const metric = (f: Item) => String(f.data.metric).trim().toLowerCase();
  live.forEach((a, i) => {
    for (const b of live.slice(i + 1)) {
      const names = (x: Item, y: Item) => ((x.data.contradicts as string[]) ?? []).includes(y.id);
      if (names(a, b) || names(b, a)) pairs.push({ a, b, reason: "stated" });
      else if (metric(a) === metric(b) && [a.data.direction, b.data.direction].sort().join() === "higher,lower") pairs.push({ a, b, reason: "direction" });
    }
  });
  return pairs;
}

const cut = (v: unknown, n: number) => (typeof v === "string" ? (v.length > n ? v.slice(0, n - 1) + "…" : v) : null);
const brief = ({ id, project, revision, state, stale, source, changed, data: d }: Item) => ({
  id, project, revision, state, stale, source, changed, type: d.type, origin: d.origin ?? null, claim: d.claim, metric: d.metric, direction: d.direction ?? null,
  value: d.value ?? null, unit: d.unit ?? null, start: d.start, end: d.end, sampleSize: d.sampleSize ?? null, confidence: d.confidence,
  limitations: cut(d.limitations, 220), nextStep: cut(d.nextStep, 160),
});

/**
 * The start for any assistant or for the owner, without an earlier chat: what is open, what was found,
 * what is uncertain and how fresh the data is. Lists are short on purpose; `total` says how much there is.
 */
export function overview(c: Context) {
  const all = everything(c), projects = all.filter((x) => x.kind === "project"), findings = all.filter((x) => x.kind === "finding");
  const runs = new Map((c.db.prepare("SELECT project,count(*) n,max(started) t FROM research_run WHERE owner=? AND state='complete' GROUP BY project").all(c.viewer.owner) as
    { project: string; n: number; t: number }[]).map((r) => [r.project, r]));
  const live = findings.filter((f) => OPEN.includes(f.state)), settled = live.filter((f) => f.state === "accepted" && !f.stale);
  const known = settled.filter((f) => ["observation", "association", "validated_result"].includes(String(f.data.type)));
  const rank = { high: 0, normal: 1, low: 2 } as Record<string, number>;
  const open = projects.filter((p) => !["closed", "archived"].includes(p.state))
    .sort((a, b) => Number(b.due) - Number(a.due) || (rank[String(a.data.priority)] ?? 1) - (rank[String(b.data.priority)] ?? 1) || b.changed.localeCompare(a.changed));
  const groups: Record<string, unknown[]> = {
    projects: open.map((p) => ({ id: p.id, revision: p.revision, state: p.state, title: p.data.title, question: p.data.question, domains: p.data.domains, priority: p.data.priority ?? "normal",
      nextStep: cut(p.data.nextStep, 160), reviewDate: p.data.reviewDate ?? null, due: p.due, findings: live.filter((f) => f.project === p.id).length,
      runs: runs.get(p.id)?.n ?? 0, lastRun: runs.has(p.id) ? iso(runs.get(p.id)!.t) : null })),
    known: known.map(brief),
    unreviewed: live.filter((f) => f.state !== "accepted" && !f.stale && f.data.type !== "hypothesis").map(brief),
    hypotheses: live.filter((f) => f.data.type === "hypothesis" && !f.stale).map(brief),
    inconclusive: findings.filter((f) => f.state === "inconclusive" || (OPEN.includes(f.state) && f.data.type === "inconclusive")).map(brief),
    outdated: live.filter((f) => f.stale).map(brief),
    contradictions: conflicts(findings).map(({ a, b, reason }) => ({ reason, a: brief(a), b: brief(b) })),
    decisions: all.filter((x) => x.data.review).sort((a, b) => b.changed.localeCompare(a.changed)).map((x) => {
      const r = x.data.review as Fields;
      return { id: x.id, kind: x.kind, subject: cut(x.data.title ?? x.data.claim, 160), state: x.state, proposedBy: r.by, approvedBy: "owner", at: r.at, reason: r.reason };
    }),
  };
  const total = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length]));
  const limits: Record<string, number> = { projects: 8, decisions: 5, contradictions: 4 };
  for (const k in groups) groups[k] = groups[k]!.slice(0, limits[k] ?? 6);
  // Long texts can still add up. Shorten the longest list until it fits one answer.
  while (Buffer.byteLength(JSON.stringify(groups)) > 36000) Object.values(groups).sort((a, b) => b.length - a.length)[0]!.pop();

  const latest = (sql: string) => { const t = c.db.prepare(sql).get()?.t; return t == null ? null : iso(Number(t)); };
  const day = today(c), shared = c.viewer.source !== "chatgpt" || sharedWithChatGPT(c.db);
  return {
    asOf: iso(c.now), today: day, timeZone: c.cfg.timeZone,
    dataThrough: {
      glucose: latest("SELECT max(measured_at_utc) t FROM glucose_reading"), workout: latest("SELECT max(start_utc) t FROM activity"),
      sleep: latest("SELECT max(end_utc) t FROM sleep_session"), watch: latest("SELECT max(start_utc) t FROM wellness_hour"), logbook: latest("SELECT max(occurred_utc) t FROM log_entry"),
    },
    sourceQuality: auditSummary(c.db),
    goals: shared ? (c.db.prepare("SELECT id,title,until FROM coach_goal WHERE archived=0 AND start<=? AND until>=? ORDER BY priority,id LIMIT 6").all(day, day) as { id: number; title: string; until: string }[])
      .map((g) => ({ ref: "goal:" + g.id, title: g.title, until: g.until })) : null,
    total, ...groups,
  };
}

type Metric = { key: string; value: number | null; n: number | null; unit: string };
/** The few figures that sum up an analysis, the same for the app and for an assistant. */
export function headline(subject: string, result: any): Metric[] {
  if (!result?.snapshot) return [];
  const m = (key: string, value: unknown, unit = "", n: unknown = null): Metric => ({ key, value: typeof value === "number" ? value : null, n: typeof n === "number" ? n : null, unit });
  const stat = (key: string, s: any, unit: string) => m(key, s?.median, unit, s?.n);
  const base = [m("coverage", result.snapshot.coverage?.share, "share"), m("gaps", result.snapshot.gaps), m("workouts", result.snapshot.workouts)];
  switch (subject) {
    case "morning": return [...base, m("median", result.summary.median, "mmol/L", result.summary.n), m("rises", result.rises, "", result.summary.n), m("excluded", result.excluded)];
    case "baseline": return [...base, ...["dayGlucose", "nightGlucose", "wakeGlucose"].map((k) => stat(k, result.statistics[k], "mmol/L"))];
    case "week": return [...base, m("before", result.previous.glucose.mean, "mmol/L"), m("after", result.recent.glucose.mean, "mmol/L")];
    case "load": return [...base, m("load7", result.last?.atl7), m("load42", result.last?.ctl42), m("noCoverage", result.withoutCoverage)];
    case "recovery": return [...base, stat("nightHR", result.summary.hr, "bpm"), stat("hrvMs", result.summary.hrvMs, "ms"), stat("sleepMin", result.summary.sleepMin, "min")];
    case "patterns": return [...base, m("eligiblePairs", result.associations.filter((x: any) => x.value != null).length)];
    case "sport": return [...base, ...result.groups.map((g: any) => m("sport:" + g.sport, g.deltaMmolL.median, "mmol/L", g.deltaMmolL.n))];
    case "validation": return [...base, m("evaluated", result.scores.filter((x: any) => x.n > 0).length)];
    default: return [...base, m("conflicts", result.snapshot.conflicts), m("duplicates", result.snapshot.duplicates)];
  }
}

/** Two saved runs of the same analysis next to each other. Says what changed, not why. */
export function compareRuns(c: Context, args: Fields) {
  validate(args, compareSchema);
  const [now, before] = [args.id, args.with].map((id) => runById(c, { id }));
  check(now!.subject === before!.subject && now!.project === before!.project && now!.state === "complete" && before!.state === "complete", "reference");
  const old = new Map(headline(before!.subject, before!.result).map((m) => [m.key, m])), fresh = headline(now!.subject, now!.result);
  const keys = [...new Set([...fresh.map((m) => m.key), ...old.keys()])];
  const side = (r: NonNullable<typeof now>) => ({ id: r.id, computedAt: r.computedAt, start: r.inputs.start, end: r.inputs.end, algorithm: r.inputs.algorithm, stale: r.stale });
  return {
    subject: now!.subject, before: side(before!), now: side(now!),
    samePeriod: now!.inputs.start === before!.inputs.start && now!.inputs.end === before!.inputs.end,
    sameMethod: now!.inputs.algorithm === before!.inputs.algorithm && JSON.stringify(now!.inputs.targets) === JSON.stringify(before!.inputs.targets),
    metrics: keys.map((key) => {
      const a = old.get(key), b = fresh.find((m) => m.key === key);
      return { key, unit: (b ?? a)!.unit, before: a?.value ?? null, now: b?.value ?? null, difference: a?.value != null && b?.value != null ? b.value - a.value : null, nBefore: a?.n ?? null, nNow: b?.n ?? null };
    }),
  };
}
