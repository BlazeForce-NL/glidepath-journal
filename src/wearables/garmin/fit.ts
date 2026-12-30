import { Decoder, Stream as FitStream } from "@garmin/fitsdk";
import { unzipOne } from "./zip.ts";

/**
 * Time series and laps from an original FIT file, read with Garmin's own FIT SDK. Positions, device numbers
 * and personal settings in the file are left behind here. Raise FIT_READER when the result changes.
 */
export const FIT_READER = 1;
export const MAX_ZIP = 32 * 1024 * 1024, MAX_FIT = 64 * 1024 * 1024;
const FIT_EPOCH_S = 631_065_600, MAX_RECORDS = 400_000;
/** Kept as measured. A longer recording keeps every n-th measurement; nothing is averaged or filled in. */
const MAX_HR = 7200, MAX_STREAM = 1000;

export interface Point { t: number; v: number }
export type Stream = "altitude" | "speed" | "cadence" | "power" | "temperature" | "pace" | "distance";
export interface Lap { startUtc: number; durationS: number | null; elapsedS: number | null; distanceM: number | null; avgHr: number | null; maxHr: number | null; avgSpeedKmh: number | null; avgPowerW: number | null; ascentM: number | null }
export interface FitActivity { hr: Point[]; hrMaxGapS: number | null; streams: Partial<Record<Stream, Point[]>>; laps: Lap[]; recorded: number }
export class FitError extends Error {}

const num = (x: unknown, min: number, max: number): number | null => (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max ? x : null);
const utc = (x: unknown): number | null => { const s = num(x, 1, 4e9); return s === null ? null : (s + FIT_EPOCH_S) * 1000; };
const thin = (list: Point[], max: number): Point[] => { const n = Math.ceil(list.length / max); return n <= 1 ? list : list.filter((_, i) => i % n === 0 || i === list.length - 1); };

export function fitFromZip(zip: Buffer): Buffer {
  if (zip.length > MAX_ZIP) throw new FitError("file too large");
  // Older downloads can hold the FIT file itself.
  if (zip.length > 12 && zip.toString("latin1", 8, 12) === ".FIT") return zip;
  const fit = unzipOne(zip, (n) => /\.fit$/i.test(n), MAX_FIT);
  if (!fit) throw new FitError("no FIT file");
  return fit;
}

/** Times are UTC. `onFoot`: a watch counts steps of one foot, so cadence is doubled to steps per minute. */
export function readFit(fit: Buffer, onFoot: boolean, startUtc: number, endUtc: number): FitActivity {
  const decoder = new Decoder(FitStream.fromBuffer(fit));
  if (!decoder.isFIT() || !decoder.checkIntegrity()) throw new FitError("not a complete FIT file");
  let records = 0;
  const { messages, errors } = decoder.read({
    convertDateTimesToDates: false, convertTypesToStrings: true, includeUnknownData: false, mergeHeartRates: true,
    mesgListener: () => { if (++records > MAX_RECORDS) throw new FitError("too many records"); },
  });
  if (errors.length) throw new FitError("damaged FIT file");
  type Raw = Record<string, unknown>;
  const rows = (messages.recordMesgs ?? []) as unknown as Raw[];
  const hr: Point[] = [], streams: Record<Stream, Point[]> = { altitude: [], speed: [], cadence: [], power: [], temperature: [], pace: [], distance: [] };
  // A clock that was set during the training can leave records far outside it.
  const from = startUtc - 5 * 60_000, to = endUtc + 5 * 60_000;
  let last = -Infinity;
  for (const r of rows) {
    const t = utc(r.timestamp);
    if (t === null || t < from || t > to || t <= last) continue;
    last = t;
    const add = (s: Stream, v: number | null) => { if (v !== null) streams[s].push({ t, v: Math.round(v * 1000) / 1000 }); };
    const bpm = num(r.heartRate, 20, 250);
    if (bpm !== null) hr.push({ t, v: bpm });
    add("altitude", num(r.enhancedAltitude ?? r.altitude, -500, 9000));
    const speed = num(r.enhancedSpeed ?? r.speed, 0, 55);
    add("speed", speed === null ? null : speed * 3.6);
    // Standing still has no pace.
    add("pace", speed !== null && speed >= 0.5 ? 1000 / 60 / speed : null);
    const cad = num(r.cadence, 0, 250);
    add("cadence", cad === null ? null : (cad + (num(r.fractionalCadence, 0, 1) ?? 0)) * (onFoot ? 2 : 1));
    add("power", num(r.power, 0, 3000));
    add("temperature", num(r.temperature, -40, 70));
    const m = num(r.distance, 0, 2_000_000);
    add("distance", m === null ? null : m / 1000);
  }
  let gap = 0;
  for (let i = 1; i < hr.length; i++) gap = Math.max(gap, (hr[i]!.t - hr[i - 1]!.t) / 1000);
  const laps = ((messages.lapMesgs ?? []) as unknown as Raw[]).slice(0, 500).flatMap((l): Lap[] => {
    const start = utc(l.startTime);
    if (start === null || start < from || start > to) return [];
    const speed = num(l.enhancedAvgSpeed ?? l.avgSpeed, 0, 55);
    return [{ startUtc: start, durationS: num(l.totalTimerTime, 0, 604_800), elapsedS: num(l.totalElapsedTime, 0, 604_800), distanceM: num(l.totalDistance, 0, 2_000_000),
      avgHr: num(l.avgHeartRate, 20, 250), maxHr: num(l.maxHeartRate, 20, 260), avgSpeedKmh: speed === null ? null : Math.round(speed * 36) / 10, avgPowerW: num(l.avgPower, 0, 3000), ascentM: num(l.totalAscent, 0, 20_000) }];
  });
  const kept: FitActivity["streams"] = {};
  for (const [k, v] of Object.entries(streams) as [Stream, Point[]][]) if (v.length) kept[k] = thin(v, MAX_STREAM);
  return { hr: thin(hr, MAX_HR), hrMaxGapS: hr.length > 1 ? gap : null, streams: kept, laps, recorded: rows.length };
}
