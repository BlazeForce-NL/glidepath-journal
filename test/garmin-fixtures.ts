import { crc32, deflateRawSync } from "node:zlib";
import { Encoder, Profile } from "@garmin/fitsdk";
import { GARMIN_API, type RemoteFetch } from "../src/wearables/garmin/cloud.ts";

/** Made-up answers in the shape of Garmin's published description. No real account, person or place. */
export const KEY = "synthetic-personal-key-0123456789";
export const jwt = (exp: number, n = 1) => ["e30", Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000), n })).toString("base64url"), "signature"].join(".");
const gmtText = (t: number) => new Date(t).toISOString().slice(0, 19).replace("T", " ");

export function training(id: number, start: number, minutes = 40, more: Record<string, unknown> = {}) {
  return { activityId: id, activityName: "Ochtendloop", activityType: { typeKey: "running" }, startTimeGMT: gmtText(start), startTimeLocal: gmtText(start + 3_600_000), duration: minutes * 60, elapsedDuration: minutes * 60 + 30,
    distance: 7000, averageSpeed: 2.9, maxSpeed: 4, calories: 480, averageHR: 145, maxHR: 171, steps: 6400, averageRunningCadenceInStepsPerMinute: 168, aerobicTrainingEffect: 3.2, vO2MaxValue: 47,
    elevationGain: 22, elevationLoss: 21, hrTimeInZone_1: 200, hrTimeInZone_2: 600, hrTimeInZone_3: 1000, hrTimeInZone_4: 500, hrTimeInZone_5: 100,
    startLatitude: 12.345678, startLongitude: 98.765432, locationName: "Verzonnen plaats", ownerFullName: "Verzonnen Persoon", deviceId: 1234567890, ...more };
}
export const daily = (date: string, more: Record<string, unknown> = {}) => ({ calendarDate: date, includesWellnessData: true, movement: { steps: { value: 9000, distanceInMeters: 6800 }, floorsAscended: { value: 8 } },
  calories: { burnedTotal: 2500, burnedActive: 600 }, heartRate: { minValue: 44, maxValue: 160, restingValue: 48 }, stress: { avgLevel: 31, maxLevel: 88, restDurationInMillis: 25_000_000, lowStressDurationInMillis: 9_000_000 },
  bodyBattery: { minValue: 22, maxValue: 91, chargedValue: 69, drainedValue: 60 }, intensityMinutes: { moderate: 20, vigorous: 30 }, pulseOx: { avgValue: 96, minValue: 91 }, respiration: { avgValue: 14.2 }, hydration: { consumedInFractionalMl: 0 }, ...more });

export function zip(name: string, data: Buffer, lie?: number): Buffer {
  const body = deflateRawSync(data), n = Buffer.from(name), head = Buffer.alloc(30), dir = Buffer.alloc(46), end = Buffer.alloc(22), size = lie ?? data.length;
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(n.length, 26);
  dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(crc32(data), 16); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(size, 24); dir.writeUInt16LE(n.length, 28);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([head, n, body, dir, n, end]);
}
/** A small training file: one measurement every ten seconds, with positions that must not come through. */
export function fit(start: number, minutes = 40, heart = true): Buffer {
  // The types of the package leave out the fields of a message.
  const e = new Encoder() as unknown as { onMesg(n: number, m: Record<string, unknown>): void; close(): Uint8Array }, m = Profile.MesgNum as Record<"FILE_ID" | "RECORD" | "LAP" | "SESSION" | "ACTIVITY", number>;
  e.onMesg(m.FILE_ID, { type: "activity", manufacturer: "development", product: 1, timeCreated: new Date(start), serialNumber: 987654 });
  for (let s = 0; s <= minutes * 60; s += 10)
    e.onMesg(m.RECORD, { timestamp: new Date(start + s * 1000), ...(heart ? { heartRate: 130 + (s / 10) % 20 } : {}), enhancedSpeed: 3, enhancedAltitude: 10, cadence: 84, distance: s * 3, positionLat: 123456789, positionLong: 987654321 });
  e.onMesg(m.LAP, { timestamp: new Date(start + minutes * 60_000), startTime: new Date(start), totalTimerTime: minutes * 60, totalElapsedTime: minutes * 60, totalDistance: 7000, avgHeartRate: 145 });
  e.onMesg(m.SESSION, { timestamp: new Date(start + minutes * 60_000), startTime: new Date(start), totalTimerTime: minutes * 60, totalElapsedTime: minutes * 60, sport: "running" });
  e.onMesg(m.ACTIVITY, { timestamp: new Date(start + minutes * 60_000), totalTimerTime: minutes * 60, numSessions: 1 });
  return Buffer.from(e.close());
}

export interface Fake { http: RemoteFetch; calls: string[]; answers: Record<string, unknown>; status: Record<string, number | ((n: number) => number)>; tokens: number; key: string; retryAfter: string | null; hold?: Promise<void>; expiresIn: number }
/** Answers by the first part of the path that matches. A function gets the full address. */
export function fakeGarmin(now: () => number, answers: Record<string, unknown> = {}): Fake {
  const seen = new Map<string, number>();
  let valid = "";
  const f: Fake = { calls: [], answers, status: {}, tokens: 0, key: KEY, retryAfter: null, expiresIn: 86_400_000, http: async (addr, o) => {
    const url = new URL(addr), auth = new Headers(o.headers).get("Authorization"), path = url.pathname + url.search;
    if (url.origin !== GARMIN_API || o.redirect !== "error") throw new Error("unexpected call");
    f.calls.push(path);
    await f.hold;
    if (o.signal?.aborted) throw new Error("aborted");
    if (path.endsWith("/personal-api-key/token")) {
      if (o.method !== "POST" || auth !== "ApiKey " + f.key) return new Response("no", { status: 401 });
      valid = jwt(now() + f.expiresIn, ++f.tokens);
      return new Response(valid);
    }
    if (auth !== "Bearer " + valid) return new Response("private text", { status: 401 });
    const part = Object.keys(f.status).find((k) => path.startsWith(k));
    if (part) {
      const n = (seen.get(part) ?? 0) + 1, s = f.status[part]!, status = typeof s === "function" ? s(n) : s;
      seen.set(part, n);
      if (status === 401) valid = "";
      if (status !== 200) return new Response(status === 204 ? null : "private text", { status, headers: f.retryAfter && status === 429 ? { "Retry-After": f.retryAfter } : {} });
    }
    const k = Object.keys(f.answers).find((x) => path.startsWith(x));
    if (!k) return new Response("[]".slice(0, 0), { status: 200 });
    const a = f.answers[k], v = typeof a === "function" ? (a as (u: URL) => unknown)(url) : a;
    return Buffer.isBuffer(v) ? new Response(new Uint8Array(v)) : Response.json(v ?? null);
  } };
  return f;
}
