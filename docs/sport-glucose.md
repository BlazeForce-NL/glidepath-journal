# Sport & glucose

Screen `#/sport-glucose` (menu Sport), API `GET /api/v1/sport-glucose?from&to`, MCP tool `get_sport_glucose_insights`,
code `src/analytics/sport-glucose.ts`, view `public/js/views/sport-glucose.js`. The training detail (`#/trainingen`)
shows the same session figures under its chart.

Sport opens **Trainingen**. The sport-specific timeline shows a selected workout and links to the
following night in **Dashboard**. Dashboard limits the chart to **Nacht** and **Dag**. Its summary
continues to cover the selected period. **Inzichten → Tijdlijn** keeps the three windows together.
**Overzicht** shows six sessions initially. Expand a session for secondary fields or use **Alle kolommen**
for the scrollable comparison with fixed dates. Refresh preserves the selected session and the chart cursor.

Goal (2026-12-18): per training and over time, understand what exercise does to glucose and which factors make
that stronger or weaker. Hard rules: no insulin, correction or carbs advice and no prediction that reads as treatment
advice; every pattern with its n and an uncertainty; no real health data in git; originals untouched; NL/EN and
mmol/L / mg/dL through the existing translation layer.

## What the data allows

Time alignment: Suunto has an explicit UTC offset; Libre times are local device times with an assumed zone (existing
importer). Sensor lag (5-15 min, more during exercise) is not corrected; instead the lowest point is searched until
4 h after the end and the text and help say that the blood drop starts earlier.

### Candidate insights, data needed and statistic

| Insight | Statistic | Needed for "pattern" | Pitfalls |
|---|---|---|---|
| Course −60..+240 min, lowest point, time to recover | Median + IQR per 15-min point | 3 sessions for a band | Lag; gaps |
| Per sport | Median per group | 6 per sport | Sport confounded with time of day and start value |
| Intensity (TE / zones 4-5), duration | Difference of medians, 90% bootstrap | 6 per group | Intensity and duration correlate |
| Start value, carbs and bolus in 3 h before | Same | 6 per group + logging | Not logged ≠ zero; carbs and bolus go together |
| Night after (00-06 lowest), next-day TIR | Same, versus synced days without logged activity | 6 per group | Next day can be a training day too |
| Sleep duration vs night lowest, HRV vs morning value | Spearman with Fisher-z interval | 10 nights | Association only |

A session with readings no more than 20 minutes apart also counts when it is too short to fill 80% of its quarter-hours, so a run of about 30 minutes with two readings is kept. An estimated carbohydrate amount is good enough for the split at 20 g; a missing amount is not.

Comparisons use the earliest complete session per local start date. Quality requires start and end readings, coverage of at least 80% of the window and no gap longer than 45 minutes. A clock night runs from midnight to 06.00. Actual sleep intervals are evaluated separately. These are exploratory product rules.

A single group only provides a descriptive indication. Two groups require at least three observations each for an interval. An exploratory pattern requires at least six per group and an interval excluding zero. The labels make no additional reliability claim at ten. There is no adjustment for confounders or multiple testing.

## Choices made while building

- Sessions: workouts within 30 min of each other are one session (label "Hardlopen + Crossfit").
- Curve: nearest sensor value within 8 min of each 15-min point, minus the start value; no interpolation.
- Start value = mean 20 min before to 5 min after the start (same as Sport & herstel).
- Recovery time only for drops of at least 1 mmol/L.
- Bootstrap: 2000 resamples, fixed seed, so the same data always gives the same text.
- Insights that cannot be said yet are folded away; the catalogue shows per question how far the data is.
- First build step: the descriptive layer (sessions, curves, labelled comparisons). Next steps once there are
  ~20 sessions with glucose: per-sport curves become meaningful; then consider a simple regression (drop ~ start
  value + intensity + duration) shown only with its interval.

## Shared timeline

`GET /api/v1/sport-glucose/timeline` accepts `mode=night` or `mode=day` with a local `date=YYYY-MM-DD`, or `mode=training` with a positive workout `id`. These are bounded, read-only views. The main comparison and prediction inputs stay unchanged.

- The night defaults to 21:00 through 09:00 and expands around the watch sleep records. The date is the morning. Day boundaries use the configured time zone, including clock changes. The training view uses the same session grouping as the report, with one hour before and two after.
- Glucose reuses the Today display curve, its original measurement overlay and sampled extrema. The cursor selects a real glucose observation within 7½ minutes. Times are shown explicitly.
- Heart rate is averaged per training minute. A watch sample in the same minute is suppressed and a nearby watch sample is labelled with its own time (maximum distance five minutes). Hourly fallback is a dashed block only for hours without finer samples. No daily or sleep mean is plotted as a measured value.
- Training and sleep appear as recorded intervals. Only summary values accompany each sleep, including HRV when available. The watch source can lag behind live Libre imports.
