import { createHash } from "node:crypto";
import { parseOffsetMinutes } from "../lib/time.ts";

/**
 * Suunto app workout JSON (DeviceLog) parser.
 *
 * - Sample times are local with an explicit offset (TimeISO8601).
 * - HR is stored by Suunto in Hz; converted to bpm (x60), original kept.
 * - Samples sharing a timestamp are all kept (seq preserves order); the
 *   timeline shows their mean.
 * - GPS, device serial and other identifiers are not put in normalized data.
 */
export const SUUNTO_IMPORTER_VERSION = "suunto-json/1";

const PLAUSIBLE_BPM = { min: 20, max: 250 };
const DROP_KEYS = /serial|latitude|longitude|gps|position|location|name$/i;

export interface SuuntoHrSample {
  tUtc: number;
  bpm: number;
  sourceValue: number;
}

export interface SuuntoActivity {
  sourceKey: string;
  activityTypeCode: number | null;
  startUtc: number;
  startLocal: string;
  utcOffsetMinutes: number;
  durationS: number;
  distanceM: number | null;
  ascentM: number | null;
  deviceModel: string | null;
  deviceSw: string | null;
  sanitizedHeader: Record<string, unknown>;
  hr: SuuntoHrSample[];
  hrDuplicateTimes: number;
  hrMaxGapS: number | null;
  hrRejected: number;
}

export class SuuntoFormatError extends Error {}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function looksLikeSuunto(text: string): boolean {
  return /^\s*\{/.test(text) && text.slice(0, 4096).includes("DeviceLog");
}

/** Supports flat samples ({ TimeISO8601, HR }) and the nested "suunto/sml" form. */
function sampleFields(sample: Json): Json {
  const attrs = sample["Attributes"];
  if (isObj(attrs)) {
    const sml = attrs["suunto/sml"];
    if (isObj(sml) && isObj(sml["Sample"])) return { ...sml["Sample"], TimeISO8601: sample["TimeISO8601"] };
  }
  return sample;
}

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!isObj(value)) return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) {
    if (DROP_KEYS.test(k)) continue;
    out[k] = sanitize(v);
  }
  return out;
}

export function parseSuunto(text: string): SuuntoActivity {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SuuntoFormatError("File is not valid JSON");
  }
  const log = isObj(doc) ? doc["DeviceLog"] : undefined;
  if (!isObj(log)) throw new SuuntoFormatError("No DeviceLog object");
  const header = isObj(log["Header"]) ? log["Header"] : {};
  const device = isObj(log["Device"]) ? log["Device"] : {};
  const samples = Array.isArray(log["Samples"]) ? log["Samples"] : [];

  const raw: { t: number; hz: number; offset: number | null }[] = [];
  let hrRejected = 0;
  for (const s of samples) {
    if (!isObj(s)) continue;
    const f = sampleFields(s);
    const hz = numOrNull(f["HR"]);
    const iso = f["TimeISO8601"];
    if (hz === null || typeof iso !== "string") continue;
    const t = Date.parse(iso);
    const bpm = hz * 60;
    if (!Number.isFinite(t) || bpm < PLAUSIBLE_BPM.min || bpm > PLAUSIBLE_BPM.max) {
      hrRejected++;
      continue;
    }
    raw.push({ t, hz, offset: parseOffsetMinutes(iso) });
  }
  raw.sort((a, b) => a.t - b.t);

  const startIso = typeof header["DateTime"] === "string" ? header["DateTime"] : null;
  const firstSampleIso = samples.find((s): s is Json => isObj(s) && typeof sampleFields(s)["TimeISO8601"] === "string");
  const offset =
    (startIso ? parseOffsetMinutes(startIso) : null) ??
    (firstSampleIso ? parseOffsetMinutes(String(sampleFields(firstSampleIso)["TimeISO8601"])) : null);
  if (offset === null) throw new SuuntoFormatError("No time zone offset found in header or samples");

  let startUtc: number;
  let startLocal: string;
  if (startIso) {
    const hasOffset = parseOffsetMinutes(startIso) !== null;
    // Without an offset the header time is local; apply the sample offset.
    startUtc = hasOffset ? Date.parse(startIso) : Date.parse(`${startIso}Z`) - offset * 60000;
    startLocal = startIso;
  } else if (raw[0]) {
    startUtc = raw[0].t;
    startLocal = new Date(startUtc + offset * 60000).toISOString().replace("Z", "");
  } else {
    throw new SuuntoFormatError("No start time and no HR samples");
  }
  if (!Number.isFinite(startUtc)) throw new SuuntoFormatError("Header DateTime is not a valid timestamp");

  const last = raw[raw.length - 1];
  const durationS = numOrNull(header["Duration"]) ?? (last ? (last.t - startUtc) / 1000 : 0);

  let dup = 0;
  let maxGap = 0;
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i];
    if (!a || !b) continue;
    if (a.t === b.t) dup++;
    maxGap = Math.max(maxGap, (b.t - a.t) / 1000);
  }

  const info = isObj(device["Info"]) ? device["Info"] : {};
  const serial = String(device["SerialNumber"] ?? info["SerialNumber"] ?? "");
  const identity = serial
    ? `${serial}|${startIso ?? startUtc}|${durationS}`
    : `${startIso ?? startUtc}|${durationS}|${raw.length}`;

  return {
    sourceKey: createHash("sha256").update(identity).digest("hex"),
    activityTypeCode: numOrNull(header["ActivityType"]),
    startUtc,
    startLocal,
    utcOffsetMinutes: offset,
    durationS,
    distanceM: numOrNull(header["Distance"]),
    ascentM: numOrNull(header["Ascent"]),
    deviceModel: typeof device["Name"] === "string" ? device["Name"].replace(/\s+\d{6,}$/, "") : null,
    deviceSw: typeof info["SW"] === "string" ? info["SW"] : null,
    sanitizedHeader: sanitize(header) as Json,
    hr: raw.map((r) => ({ tUtc: r.t, bpm: Math.round(r.hz * 60 * 10) / 10, sourceValue: r.hz })),
    hrDuplicateTimes: dup,
    hrMaxGapS: raw.length > 1 ? maxGap : null,
    hrRejected,
  };
}
