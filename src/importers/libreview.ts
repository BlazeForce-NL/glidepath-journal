import { createHash } from "node:crypto";
import { parseCsv } from "../lib/csv.ts";
import { localToUtc, type TzResolution } from "../lib/time.ts";

/**
 * LibreView CSV export parser.
 *
 * - Line 1 is metadata (title, generation time, account holder name): skipped
 *   and never stored outside the raw file.
 * - Line 2 is a localized header. Columns are mapped by position; the header is
 *   only used to detect the locale (date order) and the glucose unit.
 * - Device timestamps are local time without offset. UTC is derived from an
 *   assumed time zone, and that assumption is recorded per reading.
 * - Record types 0 (historic) and 1 (scan) become glucose readings in separate
 *   series. Every row, including other types, is kept as a source record.
 */
export const LIBREVIEW_IMPORTER_VERSION = "libreview-csv/1";

const COL = { device: 0, serial: 1, timestamp: 2, type: 3, historic: 4, scan: 5 } as const;
const MIN_COLUMNS = 6;

/** Known labels of the timestamp column, per locale. Date order must be known per locale. */
const LOCALES: Record<string, { timestampLabels: string[]; dateOrder: "DMY" }> = {
  nl: { timestampLabels: ["tijdstempel apparaat"], dateOrder: "DMY" },
};

/** English exports exist, but their date order (US vs EU) is not verified yet, so they are refused. */
const UNVERIFIED_LOCALE_LABELS = ["device timestamp"];

/** Same factor and precision as LibreLinkUp, so one source value always lands in the same range (GP-008). */
export const MGDL_PER_MMOL = 18.0182;
const PLAUSIBLE_MMOL = { min: 1.0, max: 35.0 };

export type GlucoseUnit = "mmol/L" | "mg/dL";

export interface LibreRawRecord {
  sourceKey: string;
  line: number;
  recordType: string;
  recordKind: string;
  fields: string[];
  /** Device time as UTC (Europe/Amsterdam assumption), used to skip deleted periods. */
  utc: number;
}

export interface LibreGlucose {
  sourceKey: string;
  series: "historic" | "scan";
  measuredAtUtc: number;
  localTimestamp: string;
  timeZone: string;
  tzResolution: TzResolution;
  valueMmolL: number;
  sourceValue: string;
  sourceUnit: GlucoseUnit;
  deviceApp: string;
}

export interface LibreIssue {
  line: number;
  reason: string;
}

export interface LibreParseResult {
  locale: string;
  units: { historic: GlucoseUnit; scan: GlucoseUnit };
  records: LibreRawRecord[];
  readings: LibreGlucose[];
  rejected: LibreIssue[];
  /** Rows kept as raw records but with no reading (e.g. non-numeric value). */
  warnings: LibreIssue[];
}

export class LibreViewFormatError extends Error {}

const RECORD_KINDS: Record<string, string> = {
  "0": "historic_glucose",
  "1": "scan_glucose",
  "2": "strip_glucose",
  "3": "insulin_or_carbs",
  "4": "long_acting_insulin",
  "5": "food",
  "6": "note",
};

function unitFromLabel(label: string): GlucoseUnit | null {
  const l = label.toLowerCase();
  if (!l.includes("glucose")) return null;
  if (/mmol\s*\/\s*l\b/.test(l)) return "mmol/L";
  if (/mg\s*\/\s*dl\b/.test(l)) return "mg/dL";
  return null;
}

export function looksLikeLibreView(text: string): boolean {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/, 3);
  const header = (lines[1] ?? "").toLowerCase();
  return header.includes("glucose") && (header.includes("tijdstempel") || header.includes("timestamp"));
}

export function parseLibreView(text: string, timeZone: string): LibreParseResult {
  const rows = parseCsv(text);
  const header = rows[1];
  if (rows.length < 2 || !header) throw new LibreViewFormatError("File has no header row on line 2");
  if (header.fields.length < MIN_COLUMNS) {
    throw new LibreViewFormatError(`Header has ${header.fields.length} columns, expected at least ${MIN_COLUMNS}`);
  }

  const tsLabel = (header.fields[COL.timestamp] ?? "").trim().toLowerCase();
  if (UNVERIFIED_LOCALE_LABELS.includes(tsLabel)) {
    throw new LibreViewFormatError(
      "English LibreView export detected. Its date order is not verified yet; export in Dutch or add a verified locale.",
    );
  }
  const locale = Object.entries(LOCALES).find(([, l]) => l.timestampLabels.includes(tsLabel))?.[0];
  if (!locale) throw new LibreViewFormatError(`Unknown timestamp column label: "${header.fields[COL.timestamp]}"`);

  const historicUnit = unitFromLabel(header.fields[COL.historic] ?? "");
  const scanUnit = unitFromLabel(header.fields[COL.scan] ?? "");
  if (!historicUnit || !scanUnit) {
    throw new LibreViewFormatError("Glucose unit not recognised in header; refusing to guess");
  }

  const result: LibreParseResult = {
    locale,
    units: { historic: historicUnit, scan: scanUnit },
    records: [],
    readings: [],
    rejected: [],
    warnings: [],
  };

  for (const row of rows.slice(2)) {
    const f = row.fields.map((x) => x.trim());
    if (f.length !== header.fields.length) {
      result.rejected.push({ line: row.line, reason: `expected ${header.fields.length} fields, got ${f.length}` });
      continue;
    }
    const recordType = f[COL.type] ?? "";
    if (!/^\d+$/.test(recordType)) {
      result.rejected.push({ line: row.line, reason: "record type is not a number" });
      continue;
    }
    const wall = parseDmyTimestamp(f[COL.timestamp] ?? "");
    if (!wall) {
      result.rejected.push({ line: row.line, reason: "timestamp not in DD-MM-YYYY HH:MM format" });
      continue;
    }

    const sourceKey = createHash("sha256").update(f.join("\u001f")).digest("hex");
    const tz = localToUtc(wall, timeZone);
    result.records.push({
      sourceKey,
      line: row.line,
      recordType,
      recordKind: RECORD_KINDS[recordType] ?? `type_${recordType}`,
      fields: f,
      utc: tz.utcMs,
    });

    if (recordType !== "0" && recordType !== "1") continue;
    const series = recordType === "0" ? "historic" : "scan";
    const unit = series === "historic" ? historicUnit : scanUnit;
    const raw = f[series === "historic" ? COL.historic : COL.scan] ?? "";
    const value = parseDecimal(raw);
    if (value === null) {
      result.warnings.push({ line: row.line, reason: `non-numeric ${series} glucose value kept as raw record only` });
      continue;
    }
    const mmol = unit === "mmol/L" ? value : mgdlToMmol(value);
    if (mmol < PLAUSIBLE_MMOL.min || mmol > PLAUSIBLE_MMOL.max) {
      result.warnings.push({ line: row.line, reason: `${series} glucose outside plausible range kept as raw record only` });
      continue;
    }
    result.readings.push({
      sourceKey,
      series,
      measuredAtUtc: tz.utcMs,
      localTimestamp: f[COL.timestamp] ?? "",
      timeZone,
      tzResolution: tz.resolution,
      valueMmolL: unit === "mmol/L" ? Math.round(mmol * 100) / 100 : mmol,
      sourceValue: raw,
      sourceUnit: unit,
      deviceApp: f[COL.device] ?? "",
    });
  }
  return result;
}

function parseDmyTimestamp(s: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } | null {
  const m = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m) return null;
  const [day, month, year, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(Number) as [
    number, number, number, number, number, number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCDate() !== day) return null;
  return { year, month, day, hour, minute, second };
}

/** Accepts "7,4" and "7.4". Thousands separators are not expected in glucose values. */
export function parseDecimal(s: string): number | null {
  if (!/^-?\d+([.,]\d+)?$/.test(s)) return null;
  return Number(s.replace(",", "."));
}

/**
 * mg/dL to mmol/L with one decimal, the precision mmol/L devices show. With this rule the consensus
 * limits 54/70/180/250 mg/dL become exactly 3.0/3.9/10.0/13.9 mmol/L, so 70 mg/dL counts in range.
 */
export function mgdlToMmol(mgdl: number): number {
  return Math.round((mgdl / MGDL_PER_MMOL) * 10) / 10;
}
