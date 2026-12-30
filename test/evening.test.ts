import { test } from "node:test";
import assert from "node:assert/strict";

const modulePath = "../public/js/evening.js";
const { eveningClock } = await import(modulePath);

test("Today shows the scheduled insulin prompt only from 20:00 until local midnight in summer and winter", () => {
  const visible = eveningClock("Europe/Amsterdam");
  for (const [month, offset] of [["07", "+02:00"], ["12", "+01:00"]]) {
    const local = (time: string) => Date.parse("2026-" + month + "-20T" + time + offset);
    for (const time of ["00:00:00", "07:00:00", "19:59:59.999"]) assert.equal(visible(local(time)), false);
    for (const time of ["20:00:00", "22:01:00", "23:59:59.999"]) assert.equal(visible(local(time)), true);
  }
  assert.equal(eveningClock("America/New_York")(Date.parse("2026-12-21T01:00Z")), true);
});
