/**
 * Writes SYNTHETIC demo exports to data/local/demo/ so the app can be tried
 * without real health data. Values are generated, not measured.
 *
 *   node scripts/make-demo-data.ts
 *   GLIDEPATH_DATA_DIR=./data/local/demo-db npm run cli -- import data/local/demo/*
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { libreCsv, suuntoJson, type Row } from "../test/helpers.ts";

const out = join(process.cwd(), "data", "local", "demo");
mkdirSync(out, { recursive: true });

const pad = (n: number): string => String(n).padStart(2, "0");
const dmy = (d: Date): string =>
  `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;

// Local wall clock (CET, UTC+1) represented as a UTC Date for formatting.
const startLocal = Date.UTC(2026, 11, 11, 12, 0);
const workoutStart = Date.UTC(2026, 11, 11, 19, 0); // local
const workoutMin = 95;

function glucoseAt(minutesFromStart: number): number {
  const t = startLocal + minutesFromStart * 60e3;
  const sinceWorkout = (t - workoutStart) / 60e3;
  let g = 7.2 + 1.4 * Math.sin(minutesFromStart / 70) + 0.3 * Math.sin(minutesFromStart / 9);
  if (sinceWorkout > 0) g -= Math.min(sinceWorkout, workoutMin) * 0.028 - Math.max(0, sinceWorkout - workoutMin) * 0.012;
  return Math.max(3.2, Math.round(g * 10) / 10);
}

const rows: Row[] = [];
for (let m = 0; m <= 10 * 60; m += 15) {
  rows.push({ ts: dmy(new Date(startLocal + m * 60e3)), type: 0, historic: String(glucoseAt(m)).replace(".", ",") });
}
for (let m = 6 * 60; m <= 9.5 * 60; m += 1) {
  if (m % 47 === 0) continue; // a few missing scans
  rows.push({ ts: dmy(new Date(startLocal + m * 60e3)), type: 1, scan: String(glucoseAt(m)).replace(".", ",") });
}
rows.push({ ts: dmy(new Date(workoutStart - 10 * 60e3)), type: 6, note: "Demo: training" });

writeFileSync(join(out, "demo-libreview.csv"), libreCsv(rows));
writeFileSync(
  join(out, "demo-suunto-workout.json"),
  suuntoJson({
    start: "2026-12-11T19:00:00.000+01:00",
    durationS: workoutMin * 60,
    hrHz: (i) => {
      const warm = Math.min(1, i / 600);
      const intervals = Math.sin(i / 240) > 0.6 ? 0.35 : 0;
      return (95 + warm * 55) / 60 + intervals + 0.05 * Math.sin(i / 13);
    },
  }),
);
console.log(`Synthetic demo files written to ${out}`);
