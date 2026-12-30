/**
 * Converts a wall-clock time in an IANA time zone to a UTC instant.
 *
 * LibreView exports carry local device time without an offset, so the offset
 * must be derived from an assumed zone. Around DST transitions that is not
 * always possible without guessing, so the result says how it was resolved:
 *
 * - "exact":       the wall time exists exactly once in the zone.
 * - "ambiguous":   the wall time occurs twice (autumn transition). The earlier
 *                  instant (summer offset) is used.
 * - "nonexistent": the wall time is skipped (spring transition). The time is
 *                  interpreted with the offset before the transition, which
 *                  lands it just after the jump.
 */
export type TzResolution = "exact" | "ambiguous" | "nonexistent";

export interface LocalToUtcResult {
  utcMs: number;
  offsetMinutes: number;
  resolution: TzResolution;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

/** Offset of the zone at a given instant, in minutes east of UTC. */
export function zoneOffsetMinutes(utcMs: number, timeZone: string): number {
  const parts = formatter(timeZone).formatToParts(new Date(utcMs));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  const truncated = Math.floor(utcMs / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60000);
}

export interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second?: number;
}

export function localToUtc(wall: WallTime, timeZone: string): LocalToUtcResult {
  const wallAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second ?? 0);

  // Candidate offsets: the zone offsets a few hours either side of the wall time.
  const candidates = new Set<number>([
    zoneOffsetMinutes(wallAsUtc - 12 * 3600_000, timeZone),
    zoneOffsetMinutes(wallAsUtc, timeZone),
    zoneOffsetMinutes(wallAsUtc + 12 * 3600_000, timeZone),
  ]);

  const matches: { utcMs: number; offset: number }[] = [];
  for (const offset of candidates) {
    const utcMs = wallAsUtc - offset * 60000;
    if (zoneOffsetMinutes(utcMs, timeZone) === offset) matches.push({ utcMs, offset });
  }
  matches.sort((a, b) => a.utcMs - b.utcMs);

  const first = matches[0];
  if (matches.length === 1 && first) {
    return { utcMs: first.utcMs, offsetMinutes: first.offset, resolution: "exact" };
  }
  if (matches.length > 1 && first) {
    return { utcMs: first.utcMs, offsetMinutes: first.offset, resolution: "ambiguous" };
  }

  // Nonexistent: use the offset in force before the transition.
  const before = zoneOffsetMinutes(wallAsUtc - 12 * 3600_000, timeZone);
  const utcMs = wallAsUtc - before * 60000;
  return { utcMs, offsetMinutes: zoneOffsetMinutes(utcMs, timeZone), resolution: "nonexistent" };
}

/** Parses an offset suffix like "+01:00", "-0530" or "Z" into minutes. */
export function parseOffsetMinutes(iso: string): number | null {
  const m = /(Z|[+-]\d{2}:?\d{2})$/.exec(iso.trim());
  if (!m || !m[1]) return null;
  if (m[1] === "Z") return 0;
  const sign = m[1].startsWith("-") ? -1 : 1;
  const digits = m[1].slice(1).replace(":", "");
  return sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
}
