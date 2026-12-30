# Glucose prediction experiment

Open **Analyse → Voorspellingen** or `#/experiment`. Starting or pausing is an authenticated owner action. New installations start paused. This is a research view, separate from the sensor screen, alarms, notifications, dosing and MCP. Do not use the estimates for treatment decisions.

## Retrospective test

The server refits a separate regularised linear model of glucose change at 15, 30 and 60 minutes. The inputs are level, changes over four past quarters, changes in magnitude, a nonlinear slope term and local time of day. The daily replay takes up to 42 complete local days. It prefers LibreView historic samples on dates with CSV data and otherwise takes one LibreLinkUp value per time slot. It excludes scans and unavailable pairs. It requires real readings within two minutes of every required quarter, including intermediate steps. Time is sensor time, not the later CSV import time. This test assumes past samples would have been available. An actual live trial is required separately.

The final seven calendar days are reserved for testing. The three days before them set the empirical 90% absolute-error band. Earlier days fit the coefficients. Issue and target must both lie in the same partition. A fit requires 400 training pairs and 100 calibration pairs. History is rechecked when recent data changes or a local day ends.

### Factors and context

The optional experiment separately compares the existing forecast with an additional correction for each observed combination of structured illness, stress and alcohol. Events must already have been entered or last edited by the origin. A point is a record in the preceding hour. An explicit period applies during its recorded interval. Later edits cannot make a new event available to an earlier prediction. Free text and catalogue expectations never set the correction.

Training requires 24 quarter-hour examples on at least three dates. The residual is shrunk by 48 and capped at ±0.5 mmol/L. Each horizon and combination is checked on held-out history, then against the actual live baseline including the existing residual learner. Both require 24 evaluated samples, three days with at least four comparisons and a lower daily mean absolute error, at least 10% lower overall mean absolute error, no worse 90th percentile and no worse absolute errors on pairs below 3.9 mmol/L. The live trial also requires 90% outcome coverage. Existing history and live checks and range limits still apply. The experiment panel shows paired errors and eligibility. No pending alternative estimate is returned.

The schema adds three nullable columns to glucose_forecast for paired observations. Existing rows remain unchanged. Pausing the experiment stops new issues.

## Prospective trial

A background worker takes a fresh LibreLinkUp reading after a successful poll and checks for gaps, age and training range. It records the sensor time, issue time, target, original and adjusted estimates, spread, model version, training cutoff and compact context flags before a target can be observed. There is no simulated catch-up issuance. At target plus two minutes, the nearest actual sensor sample within one minute is eligible. A missing outcome stays open for backfill. The original prediction is never replaced.

The dashboard lists recent resolved pairs and counts all checks. To limit dependence between observations, its score and learning use at most one issue per 15 minutes per horizon over the past seven days. The checks are correlated, especially for longer horizons. Percentages describe observed performance, not clinical sensitivity or a guarantee.

After 24 sampled outcomes, the server applies a residual correction shrunk by 48 zero-residual observations and capped at ±0.5 mmol/L. It prefers at least 24 matching context snapshots, otherwise using the overall sample. It uses at most the latest 192. Context records presence of a meal in two hours, recorded insulin or activity in three hours and available sleep context. These flags describe entries, not physiological effects. Missing records are not proof of absence. After 96 outcomes the empirical spread can widen the historical band.

Both historical and prospective scores must meet all of the following per horizon.

- At least 300 checks and a 10% or greater reduction in mean absolute error against persisting the last observation.
- Lower mean absolute error on at least five days with 40 or more checks each.
- No worse 90th percentile error and at least 80% empirical band coverage.
- For the prospective trial, at least 90% of due sampled predictions matched.

Failed, expired, offline or out-of-range estimates stay hidden. No projection is shown for an origin or estimated level below 3.9 mmol/L. Thresholds for releasing the experimental UI are engineering criteria. They do not establish clinical validity or suitability for detecting low glucose.

## Storage and operations

All calculations run in the existing single-user process. No API key, external model or new network destination is involved. Forecast rows expire after 42 days, including while paused. Period deletion includes overlapping forecast windows. Data export includes resolved predictions only. Live notifications carry invalidations, never values. The protected GET endpoint `/api/v1/forecast` returns aggregate results, completed examples and only eligible future values. The POST endpoint accepts only `{"enabled":true}` or `{"enabled":false}` with the normal CSRF checks. Pause to stop issuance and evaluation. On resume, retained outstanding rows can still match real readings.

For verification run `npm run typecheck`, `npm run build` and `node --test test/forecast.test.ts test/today.test.ts`. With an active sensor the first 15-minute outcome normally becomes checkable about 17 minutes after the origin. A pause, gap or missing sample may extend the wait.
