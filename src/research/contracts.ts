import { check } from "./access.ts";
import { isDate, daysBetween } from "../analytics/time.ts";

export type Fields = Record<string, unknown>;
export const domains = [
  "glucose",
  "nutrition",
  "sport",
  "sleep",
  "recovery",
  "medication",
  "illness",
  "wellbeing",
  "quality",
  "strength",
];
export const projectStates = ["draft", "active", "collecting", "analyzing", "review", "closed", "archived"];
export const findingStates = [
  "observed",
  "review",
  "accepted",
  "inconclusive",
  "rejected",
  "superseded",
  "retracted",
];
export const findingTypes = ["observation", "association", "hypothesis", "validated_result", "inconclusive", "quality_issue"];
// Where the claim itself comes from. The author (source) is recorded separately.
export const bases = ["calculation", "ai_analysis", "user_report", "clinician"];
export const origins = ["chatgpt", "claude", "owner", "glidepath"];
export const confidence = ["unknown", "limited", "moderate", "strong"];
export const actions = ["project", "finding", "review"];
export const plans = [
  "baseline",
  "morning",
  "quality",
  "sport",
  "validation",
  "week",
  "patterns",
  "load",
  "recovery",
];
export const UUID = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$";
export const REF =
  "^(?:workout-hr:[1-9][0-9]{0,14}:[0-9]{1,14}|(?:glucose|journal|suunto|garmin|log|meal|sleep|goal|trial|care|strength|coach|source|hr|libre|issue|hour|watch-hour|watch-movement|watch-recovery):[1-9][0-9]{0,14}|day:[0-9]{4}-[0-9]{2}-[0-9]{2}|(?:finding|project|run):" +
  UUID.slice(1, -1) +
  ")$";
const txt = (n: number, pattern?: string) => ({
  type: "string",
  minLength: 1,
  maxLength: n,
  ...(pattern ? { pattern } : {}),
});
const one = (options: string[]) => ({ type: "string", enum: options });
export const int = (min = 0, max = Number.MAX_SAFE_INTEGER) => ({ type: "integer", minimum: min, maximum: max });
const list = (items: Fields, max: number, min = 0) => ({
  type: "array",
  items,
  minItems: min,
  maxItems: max,
  uniqueItems: true,
});
export const object = (properties: Fields, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const date = txt(10, "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
  id = txt(36, UUID),
  ref = txt(50, REF);
const textId = txt(96, "^[A-Za-z0-9._:-]{8,96}$");
const properties = {
  action: one(actions),
  id,
  expectedRevision: int(1),
  title: txt(100),
  question: txt(400),
  purpose: txt(300),
  domains: list(one(domains), 6, 1),
  tags: list(txt(30), 6),
  priority: one(["low", "normal", "high"]),
  reviewDate: date,
  state: one([...projectStates, ...findingStates]),
  links: list(ref, 10),
  project: id,
  type: one(findingTypes),
  claim: txt(550),
  metric: txt(90),
  direction: one(["higher", "lower", "mixed", "similar", "unknown"]),
  value: { type: "number", minimum: -1000000000, maximum: 1000000000 },
  unit: txt(36),
  start: date,
  end: date,
  sampleSize: int(0, 100000000),
  eligible: int(0, 100000000),
  excluded: int(0, 100000000),
  coverage: { type: "number", minimum: 0, maximum: 1 },
  comparison: txt(250),
  confidence: one(confidence),
  rationale: txt(350),
  limitations: txt(450),
  confounders: list(txt(96), 8),
  evidence: list(ref, 16, 1),
  method: txt(300),
  algorithm: txt(80),
  model: txt(80),
  reason: txt(300),
  nextStep: txt(260),
  supersedes: id,
  origin: one(bases),
  contradicts: list(id, 4),
};
export const changeSchema = object(properties, ["action"]);
export const prepareSchema = object({ key: textId, changes: list(changeSchema, 6, 1) }, ["key", "changes"]);
export const pageFields = { cursor: int(), limit: int(1, 30) };
export const searchSchema = object({
  ...pageFields,
  project: id,
  state: properties.state,
  source: one(origins),
  type: properties.type,
  confidence: properties.confidence,
  domain: one(domains),
  link: ref,
  search: txt(80),
  start: date,
  end: date,
});
export const getSchema = object({ id, ...pageFields }, ["id"]);
export const receiptSchema = object({ id }, ["id"]);
export const runSchema = object({ project: id, subject: one(plans), start: date, end: date }, [
  "project",
  "subject",
  "start",
  "end",
]);
export const compareSchema = object({ id, with: id }, ["id", "with"]);
export const decideSchema = object(
  { id, digest: txt(64, "^[0-9a-f]{64}$"), accept: { type: "boolean" }, reason: txt(300) },
  ["id", "digest", "accept"],
);
export const purgeSchema = object({ project: id, confirmation: txt(36, UUID), expectedRevision: int(1) }, [
  "project",
  "confirmation",
  "expectedRevision",
]);
export const states = (kind: string) => (kind === "project" ? projectStates : findingStates);

export function plain(s: string) {
  check(
    s.trim().length > 0 &&
      !/[\p{Cc}\p{Cf}<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.|(?:bearer|password|wachtwoord|token|key|secret)\s*[:= ]\s*\S{4}|sk-[a-zA-Z0-9_-]{10}|[a-zA-Z0-9_=-]{64,}|(?:ignore|negeer).{0,30}(?:instruct|previous|vorige)|(?:system|assistant|developer|user|systeem)\s*:|(?:system|systeem)[ -]?prompt/iu.test(
        s,
      ),
    "unsafe",
  );
  // No automated clinical conclusions or treatment actions. This guard is
  // supplementary to the typed contract and the mandatory human review.
  check(
    !/\b(?:diagnos(?:e|is|ed)|veroorzaakt|bewijst|causes?|caused by|proves?|doseer|injecteer|spuit|neem|dien toe|dose|inject|withhold|weglaten|stoppen met|verhoog|verlaag|increase your|decrease your|skip your|medisch goedgekeurd|clinically validated)\b|\d[.,\d]*\s*(?:eh|ie|units?|eenheden)\b/iu.test(
      s,
    ),
    "unsafe",
  );
}
// The same closed JSON schema is used at the API boundary and for MCP discovery.
export function validate(value: unknown, s: Fields): void {
  if (s.type === "object") {
    check(value && typeof value === "object" && !Array.isArray(value));
    const obj = value as Fields,
      fields = s.properties as Record<string, Fields>;
    for (const k of s.required as string[]) check(Object.hasOwn(obj, k), "missing");
    for (const [k, v] of Object.entries(obj)) {
      check(Object.hasOwn(fields, k), "field");
      validate(v, fields[k]!);
      if (["start", "end", "reviewDate"].includes(k)) check(isDate(String(v)), "date");
    }
  } else if (s.type === "array") {
    check(Array.isArray(value) && value.length >= Number(s.minItems) && value.length <= Number(s.maxItems));
    for (const item of value) validate(item, s.items as Fields);
    check(new Set(value.map((x) => JSON.stringify(x))).size === value.length, "duplicate");
  } else if (s.type === "string") {
    check(typeof value === "string" && value === value.trim());
    if (s.enum) check((s.enum as string[]).includes(value));
    else {
      check(value.length >= Number(s.minLength) && value.length <= Number(s.maxLength));
      if (s.pattern) check(new RegExp(String(s.pattern)).test(value));
      else plain(value);
    }
  } else if (s.type === "boolean") check(typeof value === "boolean");
  else
    check(
      typeof value === "number" &&
        Number.isFinite(value) &&
        (s.type === "number" || Number.isSafeInteger(value)) &&
        value >= Number(s.minimum) &&
        value <= Number(s.maximum),
    );
}
export function interval(start: string, end: string, limit = 3660) {
  check(isDate(start) && isDate(end) && daysBetween(start, end) > 0 && daysBetween(start, end) <= limit, "period");
}
export function checkChange(c: Fields, ai: boolean) {
  const descriptor = {
    project: ["title question purpose domains", "tags priority links reviewDate nextStep"],
    finding: [
      "project type claim metric start end evidence method algorithm confidence rationale limitations",
      "direction value unit sampleSize eligible excluded coverage comparison confounders links supersedes reviewDate nextStep origin contradicts",
    ],
    review: ["id expectedRevision state reason", "reviewDate nextStep"],
  }[String(c.action)]!;
  const need = descriptor[0]!.split(" "),
    allow = [
      ...need,
      ...descriptor[1]!.split(" "),
      "id",
      "expectedRevision",
      "action",
      "reason",
      ...(ai ? ["model"] : []),
    ];
  check(
    Object.keys(c).every((k) => allow.includes(k)),
    "field",
  );
  check(
    need.every((k) => Object.hasOwn(c, k)) &&
      (!ai || c.model) &&
      !c.id === !c.expectedRevision &&
      (!c.id || c.reason),
    "missing",
  );
  if (c.action === "finding") {
    interval(String(c.start), String(c.end));
    check(c.value == null || c.unit, "missing");
    check(c.sampleSize == null || c.eligible == null || Number(c.sampleSize) <= Number(c.eligible), "counts");
    if (["strong", "moderate"].includes(String(c.confidence)))
      check(Number(c.sampleSize) >= 3 && Number(c.coverage) > 0, "sparse");
    if (c.type === "hypothesis" || c.type === "inconclusive") check(c.confidence !== "strong", "sparse");
    // Seen again in a second period. That is repetition within one person, not clinical validation.
    if (c.type === "validated_result")
      check(c.comparison && c.confounders && Number(c.sampleSize) >= 5 && Number(c.coverage) > 0 && c.confidence !== "unknown", "missing");
    if (c.type === "association") check(c.comparison && c.confounders && Number(c.sampleSize) > 0, "missing");
  }
}
