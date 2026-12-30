// Use the schedule's time zone, independent of the chart window or device zone.
export function eveningClock(timeZone) {
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" });
  return time => Number(hour.format(time)) >= 20;
}
