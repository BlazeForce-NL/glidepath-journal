# Insights hub and overview

All analysis screens share one menu (`public/js/hub.js`, `THEMES` in `navigation.js`): Overview, Glucose, Food, Sleep, Sport, Factors, Report. It sits above `#view`, so a screen that refreshes itself never replaces a control in use.

- One period (7, 28 or 90 days, remembered per device) and one end date travel along through the links. `insightHref` and `readPeriod` translate them to what each screen already understood (`days`+`date`, `period`+`date`, `from`+`to`), so old links keep working. Glucose figures also offer one day; links to a calendar week or month from before open the last 7 or 28 days (`logRoute`). Tables and sport keep "custom period". Sport & herstel also offers one day and six months (`daysOf`). Those two are not remembered as the shared period, so other screens open with the last shared one.
- `#/inzichten` is the overview; Morning is `?tab=morning`. `#/kompas` opens the overview. `#/dashboard?...focus=timeline` opens the Timeline tab.
- The glucose figures screen no longer repeats the timeline, daily question, sport card, sleep and training tiles or the events table. Those have one place each.

## `GET /api/v1/overview?days=7|28|90&date=YYYY-MM-DD`

Read only (`src/analytics/overview.ts`). The period is `days` days up to and including `date`.

- `figures`: pooled over all quarter hours, as on the glucose screen. The previous value is only there with at least 70% sensor coverage in that period, or five days or nights for watch data.
- `grid`: one row per day with 24 hour codes: `l` any reading below the lower limit, otherwise the mean of at least two quarter hours: `i` in range, `h` high, `v` very high; `-` not enough readings.
- `findings`: ranked, with groups, interval and the dates behind them. `checked` lists every comparison, also those without a result or with too few observations.

### Rules for a finding

1. Counts (lows, highs, mornings, fall around sport) say how often something happened on fully measured, finished days.
2. Comparisons use the difference of medians with a percentile bootstrap (2000 repeats, fixed seed). *Indication*: 5 or more per group and a 90% interval without zero. *Clear*: 8 or more and a 99% interval without zero. A difference below the smallest relevant step is not shown.
3. The part of the day with the highest rise is picked afterwards, so it needs the strict test.
4. Factors use the matched control days of `factor-analysis.ts`; the paired differences are tested against zero, and only a repeated pattern can be called clear.
5. "Last week" always compares the last 7 days with the 21 days before.
6. Lows always rank first. Days with logged illness are left out of the day comparisons.

Limits: about twenty comparisons run at once without a correction, so a chance finding remains possible; the screen says so. With 5 to 7 observations the interval is rough. Days follow each other and are not fully independent. Everything is descriptive: no cause, no treatment advice.

## Glucose figures: GMI and the pictures at the top

`GET /api/v1/dashboard` carries `picture` (`src/analytics/glucose-picture.ts`, drawn by `public/js/views/glucose-picture.js`). Sensor values only, for every period.

- **Time in range:** the pooled bar for the whole period, and one stacked column per day from the same readings. Days with less than 70% of the day measured are pale.
- **Average day:** the half-hour profile of the dashboard with the mean as line. The report keeps the median (AGP standard). A row above it shows the pooled mean per three hours; the part of the 10-90% band above the upper limit is orange.
- **Hypos by hour:** consecutive values below the lower limit, at most 20 minutes apart (`excursions`), count once in the hour they start. A single value counts, which is wider than the consensus definition of at least 15 minutes. Compression lows are not filtered out; the help text says so.
- **GMI:** the card above the pictures, see [gmi.md](gmi.md). `stats.gmi*` and the report are unchanged.
- **Around your meals:** `GET /api/v1/dashboard` carries `mealCurves` (`src/analytics/curves.ts`, drawn by `public/js/views/meal-curves.js`). Every counted meal (rules of `analyseEvents`) is a thin line from 30 minutes before to the end of the window. From three meals a part of the day also has a median line and the medians of start and highest value. The median line is only drawn where at least half of the meals have a value. The sentence about the largest rise needs two parts of the day with five meals each. It describes and does not test a difference. This replaced the chart with the mean rise per part of the day, which had two y-axes.

## Per day: the calendar

`GET /api/v1/days` carries `curves`: the mean per quarter hour for at most the last 92 days of the range. `public/js/views/day-calendar.js` draws one small curve per day with weekdays below each other, all on one scale. The table below stays as it was.

- A red dot follows the lowest reading of the day, so a short low cannot disappear in the quarter-hour mean.
- Days measured less than 70% are pale. They do not count in the comparison of weekdays and weekend, which needs four days in each group.
- More than five weeks start folded to the last five.

`scripts/synthetic-curves.mjs` checks these pictures in a browser with synthetic data.
