// Merge by identity only. Two entries for the same minute (or two stores
// with identical numeric ids) can describe completely different things.
export const logPeriods = [1, 7, 30, 90, 365];

export function logTimeline(rows, entries, includeDeleted = false) {
  const extra = new Map(entries.map(entry => [entry.id, entry]));
  const result = [];
  for (const row of rows) {
    const id = row.source === "journal" && row.editable?.store === "journal" ? row.editable.id : null;
    const entry = extra.get(id);
    if (entry) {
      extra.delete(id);
      // A concurrent correction/deletion must never get the old reaction.
      if (entry.deletedAt != null && !includeDeleted) continue;
      const same = entry.deletedAt == null && row.t === entry.occurredUtc &&
        row.editable.version === (entry.updatedAt ?? entry.createdAt);
      result.push({ date:entry.date, at:entry.occurredUtc, entry, row:same ? row : null });
    } else result.push({ date:row.localDate, at:row.t, row });
  }
  for (const entry of extra.values()) {
    if (includeDeleted || entry.deletedAt == null) result.push({ date:entry.date, at:entry.occurredUtc, entry });
  }
  // Newest day first, then time order within each day (including repeated DST hours).
  return result.sort((a,b) => b.date.localeCompare(a.date) || a.at - b.at);
}


// The health API returns the newest 1,000 per request. Keep the weight
// aggregate for the full period, and only split if we actually hit that cap.
export async function healthRange(load, start, days, addDays) {
  const full = await load(start, addDays(start, days));
  if (full.entries.length < 1000) return full;
  if (days === 1) return { ...full, limited:true };
  const half = Math.floor(days / 2);
  const recent = await healthRange(load, addDays(start, half), days - half, addDays);
  const earlier = await healthRange(load, start, half, addDays);
  // One ongoing day record may span both halves.
  const ids = new Set(recent.entries.map(e => e.id));
  const entries = recent.entries.concat(earlier.entries.filter(e => e.id == null || !ids.has(e.id)));
  return { ...full, entries, limited:recent.limited || earlier.limited };
}
