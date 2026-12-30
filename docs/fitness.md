# Fitness, recovery and daily health

Tabs Voortgang, Herstel and Dagelijks of Sport & herstel. Server: `src/analytics/fitness.ts`, `GET /api/v1/fitness?from&to` (end exclusive). Client: `public/js/views/fitness.js`. Descriptive only: no training, nutrition or insulin advice.

## Fitness, fatigue and form

The load per day and its 42 and 7-day averages are those of Coach (`loadDays` in `src/analytics/health/athlete.ts`, see [athlete.md](athlete.md)): minutes per heart rate zone times 1 to 5, not TSS. The numbers therefore differ from the Suunto app; the direction is what counts.

- Form = fitness minus fatigue at the end of the previous day, also shown as a share of that fitness.
- Words next to form change at -30, -10, 5 and 20%. Only -30% is a commonly used boundary, the others are indicative.
- Change = fitness minus fitness seven days earlier.
- The averages start at zero. Until 126 known days the screen says that part of a rise comes from the build-up.

## Recovery status

Suunto bases its recovery state on HRV, sleep and training balance, but does not share the number or its weights through the API. Glidepath shows an estimate of its own from the same three parts and says so on the card. Each part is 0 to 100 with 75 as "as usual":

| Part | Calculation | Needs |
|---|---|---|
| HRV | 75 + 50 per standard deviation between the 7-night mean and the 60 nights before it | 4 nights in the week, 14 before it, one watch brand |
| Sleep | 75 at a 7-night mean of 7 hours, 25 per hour | 4 nights |
| Training balance | 75 at a form of 0%, 0 at -45% | a known form |

The status is the plain mean of at least two parts. Scale and weights are a choice and have not been validated. Suunto's daily resources (`balance`) are not part of it.

## Calories

Suunto's energy is movement only, Garmin's day total includes rest. Rest comes from the last weighing with a measured `bmrKcal`, else Mifflin-St Jeor from profile and weight, else it is unknown and so is the total. Eaten is what was logged; a day with a meal without energy value is marked "≥". The screen never shows a balance between the two.

## Display

More than 100 days are shown as means per seven days, without the unfinished day. Voortgang and Herstel show 14 days when one day is chosen. A missing value is a gap, never zero.

Check with synthetic data: `node scripts/synthetic-sport-tabs.mjs` (Playwright, `GP_SCREENSHOTS` for images).
