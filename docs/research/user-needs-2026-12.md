# What people with diabetes miss in their data insights

Date: 2026-12-12 | Desk research, three studies | Purpose: pick features that make Glidepath more useful for personal learning

## Findings

| # | Need | Source | Glidepath status |
|---|---|---|---|
| 1 | **Context next to glucose** (food, insulin, activity), combined automatically. Manual entry is "too tedious", so people stop doing it. | Reflection needs study (20 patients, caregivers, clinicians) | Partly: workouts done; daily activities, meals and weather planned. Keep entry as light as possible. |
| 2 | **Standard summaries**: time in range, highs and lows patterns, average, time below range, by time of day and day of week. | Same | Backlog US-030 (reproduce LibreView metrics), add time-of-day view |
| 3 | **Less thinking effort**: the tool should find trends and flag changes itself. | Same | Later, deterministic statistics only, never treatment advice |
| 4 | **Written takeaway next to the chart**: graphs alone did not communicate the point. | Same | New: short text summary per workout, meal and day |
| 5 | **Overview first, then drill down** (e.g. pick one week). | Same | Partly: per workout; add day and week views |
| 6 | **More detail on lows** (hypoglycemia). | Same | New: mark readings below range and how long they lasted |
| 7 | **Exercise is trial and error**: people repeat sessions with close glucose monitoring to learn their own response, and spontaneous exercise is hard because the response is unpredictable. | Qualitative study, adults with type 1 diabetes and exercise | Core of Glidepath: compare similar workouts and repeated experiments |
| 8 | **Planning ahead** matters: many need hours of warning before exercise. | Same | Planned activities plus weather forecast (S2-01, S2-02) |
| 9 | **Trend information** is among the most wanted app features (50%). | CGM usability survey, 281 insulin users, Italy | Trend and rate of change around workouts and meals |

## Out of scope for Glidepath

- Insulin dose suggestions (finding 3 includes this wish). Not built, see the safety rules.
- Alarms and real-time features: the Libre app stays leading.

## Sources

- Understanding Reflection Needs for Personal Health Data in Diabetes: https://arxiv.org/pdf/2007.12761
- "How we do it": strategies for adopting an exercise routine while living with type 1 diabetes: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9849595/
- Manzoni et al. 2025, usability metrics in CGM systems, voice of people with diabetes in Italy: https://www.frontiersin.org/articles/10.3389/fcdhc.2025.1472471/full

Limits: three studies, mostly type 1 and insulin users, partly US and Italian samples. Not a systematic review.
