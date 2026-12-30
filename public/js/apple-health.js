// Read the unzipped Apple Health export locally. Retain at most one sample of
// each supported type. No DOM parsing of arbitrary XML, URL or entity handling.
const metrics = new Map([
  ["HKQuantityTypeIdentifierBodyMass", ["weight", "kg", 25, 300]],
  ["HKQuantityTypeIdentifierRestingHeartRate", ["rest", "count/min", 1, 300]],
  ["HKQuantityTypeIdentifierHeartRateVariabilitySDNN", ["hrv", "ms", 0, 1000]],
]);
const step = 256 * 1024;
function readRecord(tag, result, now) {
  const values = Object.create(null);
  for (const [, key, value] of tag.matchAll(/\s(\w+)="([^"]*)"/g)) {
    if (Object.hasOwn(values, key)) return;
    values[key] = value;
  }
  const metric = metrics.get(values.type);
  if (!metric || !/^\d+(?:\.\d+)?$/.test(values.value)) return;
  const [name, unit, low, high] = metric;
  const isPound = name === "weight" && values.unit === "lb";
  if (!isPound && values.unit !== unit) return;
  const value = Number(values.value) * (isPound ? 0.45359237 : 1);
  if (!(value >= low && value <= high)) return;
  const date = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/.exec(values.startDate);
  if (!date) return;
  const [, day, time, zone, minute] = date;
  const at = Date.parse(day + "T" + time + zone + ":" + minute);
  if (!(at >= Date.UTC(2000, 0, 1) && at <= now) || result[name]?.at >= at) return;
  result[name] = { at, value: Math.round(value * 10) / 10 };
}

export async function readHealth(file, active = () => true, now = Date.now()) {
  const result = {};
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let carry = "", opened = false, closed = false;
  for (let i = 0; i < file.size; i += step) {
    if (!active()) return null;
    const chunk = await file.slice(i, i + step).arrayBuffer();
    const text = carry + decoder.decode(chunk, { stream: i + step < file.size });
    const end = text.lastIndexOf(">") + 1;
    carry = text.slice(end).trimStart();
    if (carry.length > 65536) throw new Error("Unrecognised XML");
    const complete = text.slice(0, end);
    if (!opened) opened = /<HealthData(?:\s|>)/.test(complete);
    if (opened && !closed) {
      for (const [tag] of complete.matchAll(/<Record\s[^<>]*>/g)) {
        if (tag.length <= 16384 && tag.includes("HKQuantityTypeIdentifier")) readRecord(tag, result, now);
      }
      closed = complete.includes("</HealthData>");
    }
  }
  if (!opened || !closed || carry.trim() || !Object.keys(result).length) throw new Error("No measurements");
  return result;
}

export function asLocal(at, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(at));
  const d = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return { date: [d.year, d.month, d.day].join("-"), time: d.hour + ":" + d.minute };
}
