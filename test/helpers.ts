/** Builders for small synthetic exports. No real health data. */

export const NL_HEADER = [
  "Apparaat", "Serienummer", "Tijdstempel apparaat", "Gegevenstype",
  "Historische glucose mmol/l", "Scan Glucose mmol/l",
  "Niet-numerieke snelwerkende insuline", "Snelwerkende insuline (eenheden)",
  "Niet-numeriek voedsel", "Koolhydraten (gram)", "Koolhydraten (porties)",
  "Niet-numerieke langwerkende insuline", "Langwerkende insuline (eenheden)",
  "Notities", "Strip-glucose mmol/l", "Keton mmol/l",
  "Maaltijdinsuline (eenheden)", "Correctie-insuline (eenheden)", "Gebruikerswijziging insuline (eenheden)",
  "Historische keton mmol/l", "Scan keton mmol/l",
];

export const SERIAL = "00000000-0000-4000-8000-000000000000";

export interface Row {
  ts: string;
  type: number;
  historic?: string;
  scan?: string;
  longActing?: string;
  rapid?: string;
  carbs?: string;
  note?: string;
}

const q = (s: string): string => `"${s.replace(/"/g, '""')}"`;

export function libreCsv(rows: Row[], header: string[] = NL_HEADER): string {
  const lines = [
    // Line 1: metadata with a (fake) account holder name that must never be stored.
    [q("Glucosegegevens"), q("Gegenereerd op 12-12-2026 14:00 UTC"), q("Door Test Persoon")].join(","),
    header.map(q).join(","),
  ];
  for (const r of rows) {
    const f = new Array<string>(header.length).fill("");
    f[0] = "Libre-app";
    f[1] = SERIAL;
    f[2] = r.ts;
    f[3] = String(r.type);
    f[4] = r.historic ?? "";
    f[5] = r.scan ?? "";
    f[7] = r.rapid ?? "";
    f[9] = r.carbs ?? "";
    f[12] = r.longActing ?? "";
    f[13] = r.note ?? "";
    lines.push(f.map(q).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

export interface SuuntoOpts {
  start: string; // ISO with offset
  durationS: number;
  hrHz: (i: number) => number;
  intervalS?: number;
  nested?: boolean;
  duplicateEvery?: number;
}

export function suuntoJson(o: SuuntoOpts): string {
  const startMs = Date.parse(o.start);
  const offset = o.start.slice(-6);
  const interval = o.intervalS ?? 1;
  const samples: unknown[] = [];
  const iso = (ms: number): string => {
    const local = new Date(ms + offsetMinutes(offset) * 60000).toISOString().replace("Z", "");
    return local + offset;
  };
  let i = 0;
  for (let t = 0; t <= o.durationS; t += interval, i++) {
    const time = iso(startMs + t * 1000);
    const hr = Math.round(o.hrHz(i) * 1000) / 1000;
    samples.push(o.nested ? { Attributes: { "suunto/sml": { Sample: { HR: hr } } }, TimeISO8601: time } : { HR: hr, TimeISO8601: time });
    if (o.duplicateEvery && i % o.duplicateEvery === 0) samples.push({ HR: hr, TimeISO8601: time });
    if (i % 10 === 0) samples.push({ Latitude: 0.9, Longitude: 0.08, GPSAltitude: 10, TimeISO8601: time });
    if (i % 7 === 0) samples.push({ Altitude: 12, Speed: 3.1, TimeISO8601: time });
  }
  return JSON.stringify({
    DeviceLog: {
      Header: { DateTime: o.start.replace(/\.\d{3}/, ""), Duration: o.durationS, ActivityType: 3, Distance: 5000, Ascent: 40, SerialNumber: "XX123" },
      Samples: samples,
      Windows: [],
      Device: { Name: "Suunto Vertical 012345678901", SerialNumber: "012345678901", Info: { SW: "2.50.28", HW: "test" } },
    },
  });
}

function offsetMinutes(o: string): number {
  const sign = o.startsWith("-") ? -1 : 1;
  return sign * (Number(o.slice(1, 3)) * 60 + Number(o.slice(4, 6)));
}
