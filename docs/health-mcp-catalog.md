# GlidePath MCP-toolcatalogus

De 86 functies in dit profiel zijn alleen-lezen. De [handleiding](health-mcp.md) beschrijft de velden, eenheden en grenzen.
De bestaande functie `get_glidepath_weekly_summary` staat apart in de [handleiding voor ChatGPT](mcp.md).

De tabellen zijn gegenereerd met `node scripts/health-catalog.mjs`. Voeg `--json` toe voor de volledige invoer- en uitvoerschema’s met geneste typen.
De bron van de uitvoerschema’s is [Rows](../src/analytics/health/operations.ts). De gegenereerde [veldschema’s](../src/mcp/health-shapes.ts) worden ook via `tools/list` aangeboden.

## Rechten

| Recht | Betekenis |
|---|---|
| `glucose:read` | Sensorglucose en doelbereik |
| `nutrition:read` | Maaltijden, voedingsmiddelen en alcohol |
| `medication:read` | Medicatie en geregistreerde wijzigingen |
| `insulin:read` | Insuline en eigen planning |
| `workouts:read` | Trainingen en dagelijkse beweging |
| `heart_rate:read` | Hartslag en zones |
| `sleep:read` | Slaap en onderbrekingen |
| `recovery:read` | HRV en herstelschattingen |
| `symptoms:read` | Klachten, bijwerkingen en welzijn |
| `logbook:read` | Dagcontext, werkplek en logboek |
| `notes:read` | Vrije tekst binnen gekozen categorieën, kan ook andere gevoelige informatie bevatten |
| `weight:read` | Gewicht |
| `insights:read` | Gecombineerde analyses van toegestane gegevens |
| `reports:read` | Gezondheidsoverzichten voor persoonlijk gebruik en gesprekken met je behandelaar |
| `athlete:read` | Uitgebreid sportprofiel, beperkingen, training en metingen binnen toegestane categorieën |
| `coaching:read` | Coachdoelen, afspraken, ervaren inspanning en terugblikken (ook vrije tekst vereist) |
| `quality:read` | Bronnen, importmomenten en datakwaliteit |

## Aanroepen

Iedere aanroep accepteert ook `limit` en `cursor`. Vierkante haken geven optionele parameters aan. Alle genoemde rechten zijn vereist. Bij de tijdlijn gelden daarbovenop de gekozen bronrechten.

| Naam | Doel | Parameters | Rechten |
|---|---|---|---|
| `get_health_timeline` | Synchronised observations and overlapping intervals. Include notes for named selections, symptoms for illness and signal_gaps for missing minutes. | start, end, [resolution], [include] | insights:read |
| `get_current_glucose` | Latest resolved sensor reading, age, status and changes. Check live and issues before interpreting. | — | glucose:read |
| `get_glucose_history` | Original glucose including scans or nonempty means of resolved sensor data. | start, end, [resolution] | glucose:read |
| `get_glucose_statistics` | Dashboard quarter-hour statistics, coverage and local day/night breakdown. | start, end | glucose:read |
| `get_glucose_events` | Measured excursions and sustained rises or falls. Descriptive only. | start, end | glucose:read |
| `get_daily_glucose_profiles` | One glucose profile per local calendar date. | start, end | glucose:read |
| `get_ambulatory_glucose_profile` | Local half-hour percentiles across selected dates. | start, end | glucose:read |
| `get_meal_history` | Meal snapshots and estimates. Optional productId adds product evidence with insulin permission. | start, end, [productId] | nutrition:read |
| `get_meal_details` | Meal by ref in the same interval. Optional productId with insulin permission keeps generic links separate. | start, end, id, [productId] | nutrition:read |
| `get_meal_glucose_response` | Response from first food until next meal. Optional productId adds separate exposure and bounds hourly readings and lows to hours. | start, end, [id], [hours], [productId] | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, logbook:read |
| `compare_meal_responses` | Compare dashboard, exact or context groups. For product mode provide productId, baselineStart and baselineEnd separately from start/end. Returns summary, comparable groups and meal rows. No causal inference. | start, end, [hours], [mode], [minQuality], [productId], [baselineStart], [baselineEnd] | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, logbook:read |
| `get_food_response_patterns` | Personal recipe observations with sample sizes and exclusions. | start, end, [hours] | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, logbook:read |
| `get_medication_history` | Self-reported medication states. Medication names in unstructured notes require notes access. | start, end | medication:read |
| `get_insulin_types` | Current insulin catalog. Set enabledOnly to list available products. Historical records retain snapshots. | [enabledOnly] | insulin:read |
| `get_meal_insulin_agreements` | Optional, user-reported agreement versions overlapping local dates. Only currentVersion can be current. Never count them as administrations or missed doses. | start, end | insulin:read, medication:read, nutrition:read |
| `get_insulin_use_history` | One product. First confirmed record ever and within this window, possession, overlapping latest declarations and conflicts. A first record never implies historical non-use. | start, end, productId | insulin:read, nutrition:read |
| `get_insulin_history` | Recorded insulin, pending confirmations, possible duplicates and linked timing with nutrition permission. No advice or active insulin. | start, end | insulin:read |
| `get_medication_schedule` | Basal plan. Optional references via get_meal_insulin_agreements. No verified prescription. | start, end | medication:read, insulin:read |
| `get_medication_adherence` | Registration versus basal plan. Separate period_insulin_totals rows count confirmed records only. Missing is not missed. | start, end | medication:read, insulin:read |
| `compare_medication_periods` | Two periods around reported changes with glucose and context. No causal inference. | start, end, comparisonStart, comparisonEnd | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_workout_history` | Overlapping training sessions, one row per training also when two watches recorded it. source and the ref prefix (suunto: or garmin:) name the watch. Heart rate and recovery require additional permissions. | [provider], [include_sources], start, end | workouts:read |
| `get_workout_details` | One workout by reference. With insulin access, recent confirmed boluses through workout start. | [include_sources], start, end, id | workouts:read |
| `get_activity_history` | Daily movement estimates of the watch chosen for that day. Missing days are unknown. | [provider], start, end | workouts:read |
| `get_workout_glucose_response` | Quarter-hour overview only. For detail coverage and the exact series used, check get_exercise_glucose_profile when permitted. Glucose before, during, after and next night, plus recorded intake. | start, end, [id] | insights:read, glucose:read, nutrition:read, workouts:read, heart_rate:read, logbook:read |
| `compare_workouts` | Default dashboard groups workouts into sessions. Use exact for single workouts by sport, intensity and explicitly recorded fasted state. | start, end, [mode] | insights:read, glucose:read, nutrition:read, workouts:read, heart_rate:read, logbook:read |
| `get_fitness_trends` | Monthly fitness estimates by activity type with sample sizes. | [provider], start, end | insights:read, workouts:read, heart_rate:read |
| `get_sleep_history` | Overlapping sleep and nap estimates. HR and HRV require additional permissions. | [provider], start, end | sleep:read |
| `get_heart_rate_history` | Recorded heart rate samples or source-separated means. | [provider], start, end, [resolution] | heart_rate:read |
| `get_hrv_history` | Day, sleep and hourly HRV estimates. Keep interval summaries separate. | [provider], start, end | recovery:read |
| `get_recovery_statistics` | Distributions of recovery indicators and sleep duration. | [provider], start, end | sleep:read, heart_rate:read, recovery:read |
| `get_night_analysis` | Sleep blocks, overnight glucose, prior evening, interruptions and personal references by wake date. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_recovery_trends` | Daily HRV, sleep, stress, heart rate and recovery estimates. | [provider], start, end | insights:read, sleep:read, recovery:read, heart_rate:read |
| `get_logbook_entries` | Logbook and journal restricted to approved categories. Text requires notes access. | start, end | logbook:read |
| `get_symptom_history` | Self-reported symptoms, side effects, stress and wellbeing. | start, end | symptoms:read |
| `get_daily_context` | Journal context in approved categories for a local date. | date | logbook:read |
| `get_weight_history` | Recorded weight in kilograms. | start, end | weight:read |
| `get_daily_health_summary` | Integrated report for a local date. | date | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, reports:read, notes:read |
| `get_morning_glucose_analysis` | Pre-wake and waking changes using intact sleep blocks. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_personal_baselines` | Observed personal references over selected dates. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `compare_periods` | Compare two local date intervals in the supplied order. | start, end, comparisonStart, comparisonEnd | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_correlation_analysis` | Paired observational rank associations, withheld on sparse or constant inputs. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_recurring_patterns` | Pre-wake, meal and exercise patterns with evidence. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_anomalies` | Deviations from prior within-period personal medians. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_personal_insights` | Consolidated observations and associations with limitations. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read |
| `get_weekly_health_summary` | Calendar week containing date, starting Monday. | date | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, reports:read, notes:read |
| `get_monthly_health_summary` | Calendar month containing date. | date | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, reports:read, notes:read |
| `get_healthcare_summary` | Discussion report including treatment burden and evidence. Optional productId adds period cohort counts. No treatment advice. | start, end, [productId] | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, reports:read, notes:read |
| `get_health_trends` | Daily glucose, recovery and registered training references. | start, end | insights:read, reports:read, glucose:read, recovery:read, heart_rate:read, sleep:read, workouts:read |
| `get_data_sources` | Available source capabilities. | — | quality:read, glucose:read, workouts:read, heart_rate:read, sleep:read, logbook:read |
| `get_data_availability` | Recorded bounds and freshness per source. | [provider] | quality:read, glucose:read, workouts:read, heart_rate:read, sleep:read, logbook:read |
| `get_data_quality` | Quarter-hour coverage and gaps, separate minute-feed interruptions, conflicts, duplicates and recording completeness. | start, end | quality:read, glucose:read, workouts:read, heart_rate:read, sleep:read, logbook:read, recovery:read |
| `get_sync_status` | Successful imports, separate partial and failed imports, and glucose polling status. | — | quality:read |
| `get_source_inventory` | Whole history per source: first and last record, days with records, longest silence and known rhythm. expectedEveryMin null means there is no denominator. Start here before judging coverage. | — | quality:read, glucose:read, workouts:read, heart_rate:read, sleep:read, logbook:read, recovery:read |
| `get_source_days` | One row per source and local day with records, filled slots and expected slots. nothing_received has an unknown cause: not worn, no connection or not imported. open_day is unfinished. Shares of different sources cannot be compared. | start, end | quality:read, glucose:read, workouts:read, heart_rate:read, sleep:read, logbook:read, recovery:read |
| `get_source_issues` | Findings of the last source audit on Libre and watch data, errors first, with evidence refs and the saved analyses that use this data. First row is the audit itself. Findings describe, they never correct a measurement. ref can be used as research evidence. | — | quality:read, glucose:read, workouts:read, heart_rate:read, sleep:read, logbook:read, recovery:read |
| `get_capabilities` | Approved tools, coaching permission, active catalog version, timeline layers, limits and source freshness when granted. | — | insights:read |
| `get_factor_analysis` | GlidePath factors, combinations, matched days and before/during/after observations. Named intervals require notes. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, notes:read |
| `get_signal_gaps` | Minute feed breaks with at least five missing slots, later restored minutes and separate historical points. Cause unknown. | start, end | glucose:read, quality:read |
| `get_time_window_summary` | Observed changes before, during and after a selected time window (up to two days). Choose the relevant permitted layers. | start, end, [include], [pointBounds], [hours] | insights:read |
| `get_similar_moments` | Earlier comparable meals, workouts, named intervals or structured factors. Supply a record id and a lookback period containing that record. | start, end, id | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, notes:read |
| `get_forecast_validation` | Retrospective forecast errors versus the last observation by horizon, sample counts and validation gates. Never future values. | — | insights:read, glucose:read |
| `get_pattern_explanations` | Investigate possible explanations with matched reference days, contrary examples and other recorded factors. No causality. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, notes:read |
| `get_daily_coaching_context` | trainingReview uses a recent completed workout and the actual watch sleep blocks, separate from the fixed 00-06 window. Use usable, sourceResolution, quarterN and detailN. Daily briefing. Goals, availability, pain, sleep, readiness, references, glucose, food, load and gaps. profileProgress counts five profile topics. Separately, only if profileReview.prompt is true, offer a monthly check of goals, availability and constraints. Check profileWriteEnabled in get_capabilities before proposing a change or review decision. Otherwise use reviewPath. Ask only about relevant gaps. Current height and target weight are settings. recentMeasurements includes dated weight, fat and muscle plus labs. Use bodyProfile.latestRefs for each metric with its date and origin. Check athleteEnabled in get_capabilities. | date | athlete:read, coaching:read, notes:read, insights:read, workouts:read, glucose:read, nutrition:read, medication:read, insulin:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, weight:read, quality:read |
| `get_training_load` | Calendar days. Estimated zone load, 7/42-day smoothed load, prior-day balance, RPE and intensity by sport. No TSS inferred. | start, end | athlete:read, coaching:read, notes:read, insights:read, workouts:read, heart_rate:read |
| `get_athlete_profile` | Profile, availability, injuries, pain, limitations and body/lab measurements. First row includes profileProgress and monthly profileReview at the end of the range. Only prompt if profileReview.prompt is true. Check profileWriteEnabled in get_capabilities before proposing a change or review decision. Otherwise use reviewPath. Each answered topic counts once. One personal aim suffices for focus. Missing means unknown. This is not a health score. bodyProfile has current settings, latestRefs and dated priorMeasurements when relevant. Count by ref only. logbookKg is a legacy alias. Compare composition only on the same known scale. | start, end | athlete:read, coaching:read, notes:read, insights:read, workouts:read, symptoms:read, weight:read |
| `get_training_plan` | Dated plans, linked attendance, deviations, pain, perceived exertion and next morning recovery. Original watch labels preserved. | start, end | athlete:read, coaching:read, notes:read, insights:read, workouts:read, symptoms:read, heart_rate:read |
| `get_strength_training_history` | Reported sets, external kg × reps, muscle load, progression and personal records within selected dates. | start, end | athlete:read, coaching:read, notes:read, insights:read, workouts:read |
| `get_exercise_glucose_profile` | Comparable sessions, matched reactions, pre-training food groups, delayed changes through 24h and explicitly logged rest nights. Historical associations only. | start, end, [sport], [durationMin], [intensity], [startGlucose], [trend], [part], [mealAgoMin], [snack], [sleepMin], [stress], [insulinAgoMin], [priorSessions], [illness], [carbsBeforeG], [carbsDuringG], [balance] | athlete:read, coaching:read, notes:read, insights:read, workouts:read, glucose:read, sleep:read, recovery:read, nutrition:read, insulin:read, heart_rate:read, logbook:read, symptoms:read |
| `get_exercise_forecast_validation` | Held-out session estimates and separate 15/30/60-minute scorecards by sport, explicit rest, meals and illness. No future glucose values. | start, end | athlete:read, coaching:read, notes:read, insights:read, workouts:read, glucose:read, sleep:read, recovery:read, nutrition:read, insulin:read, heart_rate:read, logbook:read, symptoms:read |
| `get_coaching_goals` | Personal weekly targets, purpose, agreed actions, fallback and constraints overlapping the requested dates. Check coachingEnabled in get_capabilities. | start, end | coaching:read, notes:read |
| `get_coaching_checkins` | Recorded agreement outcomes, daily 1-5 scores, workout effort 1-10, reflection, question and next step. Missing entries mean unknown. | start, end | coaching:read, notes:read, workouts:read |
| `get_coaching_review` | Goal progress and data coverage for the local Monday-Sunday week containing date and the previous week. For discussion only. | date | coaching:read, notes:read, insights:read, workouts:read, sleep:read |
| `get_health_compass` | Six domains with 28-day value, previous 28 days, freshness and certainty, plus the one weekly habit GlidePath shows. No total score. Certainty counts measurements, it does not rate health. Days with recorded illness are excluded. lastDate is the last day that counted, not the last sync: compare freshness.latestAvailable with includedThrough and check the excluded dates. | — | athlete:read, coaching:read, notes:read, insights:read, workouts:read, glucose:read, nutrition:read, medication:read, insulin:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, weight:read, quality:read |
| `get_care_plan` | Lab results, targets the owner agreed with the care team, check-up dates and open questions. Never supply a target or interval that is missing here. | — | athlete:read, coaching:read, notes:read, insights:read, workouts:read, reports:read |
| `get_personal_experiments` | Randomised comparisons of food, eating order or walking after a meal, four hours each. verdict collecting means no conclusion is allowed yet. Never propose insulin or medication as a variant. | — | athlete:read, coaching:read, notes:read, insights:read, workouts:read, glucose:read, nutrition:read, medication:read, insulin:read, logbook:read |
| `get_meal_ranking` | Own saved meals of the past 90 days by median four-hour rise. usable below 3 has no position. Other food, rapid-acting insulin, illness and activity are left out. rated* count the user's own verdicts on how it went down, separate from glucose; toleranceScore -1..1 shrinks with few ratings. countedTogether lists recipes the user counts as one meal. complaints need symptoms access. Never name a cause or diagnosis. | — | athlete:read, coaching:read, notes:read, insights:read, workouts:read, glucose:read, nutrition:read, medication:read, insulin:read, logbook:read |
| `get_suunto_coverage` | Suunto only. Local training stream counts, watch observations and sleep by wake date. Zero records does not establish inactivity. | start, end | quality:read, workouts:read, heart_rate:read, sleep:read, recovery:read |
| `get_movement_samples` | Watch-reported steps and energy per original timestamp, including moments without heart rate. Do not add to daily totals. | [provider], start, end | workouts:read |
| `get_recovery_samples` | Individual Suunto resource estimates and original stress state codes (0 invalid, 1 relaxing, 2 active, 3 passive, 4 stressful). No inference of psychological stress. Garmin Body Battery is another scale: get_wearable_metric_samples. | [provider], start, end | recovery:read |
| `get_workout_streams` | Non-location samples of pace, cumulative distance, speed, power, altitude, cadence and watch temperature. Supply a suunto: or garmin: ref from workout history and a time window. | start, end, id | workouts:read |
| `get_wearable_capabilities` | What GlidePath can read per watch brand: call, units, history, device needs and evidence. documented was tested with made-up data only, call_only has no described answer, not_offered is missing from the official interface even if the brand's app shows it. observed is what this account returned so far. | [provider] | quality:read |
| `get_wearable_source_status` | Per watch brand: in use, main watch from which date, how many trainings, days and nights were left out in favour of the other watch, and the state of each kind of data. Local records only, it does not start a sync. | [provider] | quality:read |
| `get_wearable_daily_metrics` | Values that one brand measures in its own way, one row per metric and local date with unit and brand: Body Battery, stress, HRV status and baseline, sleep score, VO2max, resting heart rate, zones and more. Never average or compare brands, and never read Body Battery as Suunto resources. A metric needs its own permission. | [provider], start_date, end_date, [metrics] | recovery:read |
| `get_wearable_metric_samples` | Readings during the day or night of one metric: body_battery, hrv or spo2. Original values or means of filled UTC blocks, n counts the readings. No gap filling. | [provider], start_date, end_date, metric, [resolution] | recovery:read |
| `get_wearable_activity_sources` | Which watches recorded one training, how much they overlap, which recording counts and whether the owner decided that. Two trainings after each other stay two. | workout_ref | workouts:read |
| `get_treatment_burden` | Explicitly reported restrictions, extra activity, monitoring, preventive intake and interventions. Effort cannot be inferred from time in range. | start, end | insights:read, glucose:read, nutrition:read, medication:read, insulin:read, workouts:read, sleep:read, heart_rate:read, recovery:read, symptoms:read, logbook:read, reports:read, notes:read |

## Velden per resultaatrij

Varianten staan op afzonderlijke regels. Een leeg resultaat heeft een lege lijst in `data`.

### `get_health_timeline`

- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `factorId`, `label`, `intervalNote`, `topic`, `note`, `state`, `quantity`, `unit`, `place`, `condition`, `allDay`, `localDate`, `severity`, `ongoing`, `until`, `energy`, `wellbeing`, `kg`, `tags`, `end`, `durationMin`, `overlapMin`, `at`, `ref`, `kind`, `layer`, `source`
- `at`, `ref`, `kind`, `state`, `quantity`, `unit`, `reportedText`, `explicitlyMissed`, `explicitlyDelayed`, `scheduledAt`, `registeredAt`, `prescriptionVerified`
- `at`, `kind`, `productId`, `timing`, `possibleDuplicate`, `reviewRefs`, `confirmed`, `ref`, `source`, `name`, `unit`, `basal`, `bolus`, `other`, `plannedUnits`, `status`, `note`
- `alsoRecordedBy`, `kind`, `ref`, `at`, `end`, `source`, `sport`, `classificationReview`, `label`, `durationMin`, `distanceKm`, `ascentM`, `descentM`, `avgCadence`, `avgAmbientC`, `maxSpeedKmh`, `elapsedSeconds`, `speedKmh`, `paceMinKm`, `avgPowerW`, `maxPowerW`, `maxCadenceRpm`, `swimSwolf`, `swimStrokeRate`, `poolLengthM`, `feeling1to5`, `fitnessAgeEstimate`, `kcal`, `steps`, `avgHr`, `maxHr`, `zonesSeconds`, `hrSamples`, `pte`, `peakEpoc`, `intensity`, `tss`, `vo2maxEstimate`, `recoveryHoursEstimate`
- `kind`, `ref`, `at`, `end`, `method`, `source`, `estimated`, `hrvMs`, `balance`
- `at`, `localDate`, `ref`, `source`, `kind`, `layer`, `factorCode`, `factorLabel`, `condition`, `allDay`, `ongoing`, `until`, `end`, `durationMin`, `note`, `severity`, `topic`
- `kind`, `ref`, `at`, `end`, `estimated`, `source`, `nap`, `seconds`, `deepS`, `lightS`, `remS`, `awakeS`, `sleepOnsetLatencyS`, `maxSpo2Pct`, `avgHr`, `minHr`, `hrvMs`, `quality`
- `at`, `end`, `kind`, `ref`, `durationMin`, `estimated`
- `at`, `end`, `kind`, `ref`, `durationMin`, `estimated`
- `ingredientsCount`, `kind`, `linkedInsulin`, `at`, `ref`, `source`, `name`, `recipeId`, `category`, `portion`, `carbsG`, `confidence`, `sportPhase`, `nutritionPurpose`, `note`, `sugarsG`, `proteinG`, `fatG`, `fibreG`, `kcal`, `dataQuality`
- `at`, `ref`, `kind`, `factorCode`, `factorLabel`, `source`, `note`, `glucose`, `durationMin`, `estimatedDuration`
- `kind`, `ref`, `at`, `end`, `durationMin`, `open`, `status`, `expectedMinutes`, `restoredMinutes`, `missingMinutes`, `historicalPoints`
- `kind`, `ref`, `at`, `estimated`, `nightHrvMs`, `date`
- `kind`, `steps`, `kcal`, `ref`, `at`, `source`, `estimated`, `method`
- `kind`, `ref`, `at`, `end`, `method`, `source`, `estimated`, `steps`, `kcal`
- `kind`, `balancePct`, `stateCode`, `ref`, `at`, `source`, `estimated`, `method`

### `get_current_glucose`

- `changes`, `lastHour`, `syncFailed`, `lastSync`, `issues`, `ratePerMin`, `trend`, `measurement`, `ref`, `source`, `sensorId`, `ageMin`, `staleAfterMin`, `fresh`, `live`, `status`
- `changes`, `lastHour`, `syncFailed`, `lastSync`, `issues`, `ratePerMin`, `trend`, `measurement`, `ref`, `source`, `sensorId`, `ageMin`, `staleAfterMin`, `fresh`, `live`, `status`

### `get_glucose_history`

- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`

### `get_glucose_statistics`

- `gmiPercent`, `gmiMmolMol`, `coverage`, `excursions`, `observedExcursionMin`, `day`, `night`, `n`, `min`, `max`, `mean`, `median`, `sd`, `cv`, `inRange`, `above`, `below`, `veryLow`, `low`, `high`, `veryHigh`

### `get_glucose_events`

- `kind`, `start`, `end`, `durationMin`, `extreme`, `n`, `ratePerMin`
- `kind`, `start`, `end`, `durationMin`, `extreme`, `n`, `ratePerMin`

### `get_daily_glucose_profiles`

- `gmiPercent`, `gmiMmolMol`, `coverage`, `excursions`, `observedExcursionMin`, `day`, `night`, `n`, `min`, `max`, `mean`, `median`, `sd`, `cv`, `inRange`, `above`, `below`, `veryLow`, `low`, `high`, `veryHigh`, `date`

### `get_ambulatory_glucose_profile`

- `block`, `time`, `n`, `low`, `lowDays`, `mean`, `p10`, `p25`, `p50`, `p75`, `p90`

### `get_meal_history`

- `productExposure`, `kind`, `linkedInsulin`, `at`, `ref`, `source`, `name`, `recipeId`, `category`, `portion`, `carbsG`, `confidence`, `sportPhase`, `nutritionPurpose`, `note`, `sugarsG`, `proteinG`, `fatG`, `fibreG`, `kcal`, `dataQuality`, `ingredients`

### `get_meal_details`

- `productExposure`, `kind`, `linkedInsulin`, `at`, `ref`, `source`, `name`, `recipeId`, `category`, `portion`, `carbsG`, `confidence`, `sportPhase`, `nutritionPurpose`, `note`, `sugarsG`, `proteinG`, `fatG`, `fibreG`, `kcal`, `dataQuality`, `ingredients`

### `get_meal_glucose_response`

- `productExposure`, `delayedPeak`, `secondPeak`, `exercise`, `otherMeals`, `overlap`, `medication`, `insulin`, `workplace`, `recordedWalk`, `n`, `coverage`, `complete`, `eligible`, `dashboard2hRise`, `positiveIAUC`, `aboveMin`, `observedMin`, `ref`, `at`, `followingNightCandidate`, `linkedInsulin`, `hourly`, `lowThreshold`, `fourHourComplete`, `lowEpisodes`, `laterFood`, `activity4h`, `carbRecorded`, `name`, `recipe`, `portion`, `carbs`, `dataQuality`, `category`, `windowHours`, `observedUntil`, `baseline`, `peak`, `rise`, `peakMin`, `returnedAt`, `returnMin`, `tolerance`

### `compare_meal_responses`

- `pairs`, `unmatched`, `state`, `matching`, `observationalOnly`, `registered`, `eligible`, `excluded`, `baseline`, `eligibleBaseline`, `exposed`, `eligibleExposed`, `explicitNone`, `unknown`, `review`, `missingGlucose`, `excludedByReason`, `provenance`, `kind`, `mode`, `productId`, `windowHours`, `baselinePeriod`, `comparisonPeriod`, `lowThreshold`
- `kind`, `name`, `recipe`, `context`, `place`, `category`, `firstRef`, `baseline`, `exposed`, `pairs`, `pairedRiseDifference`
- `flags`, `matchRef`, `matchStatus`, `ref`, `at`, `date`, `minute`, `name`, `recipe`, `category`, `portion`, `carbsG`, `context`, `place`, `productExposure`, `eligible`, `exclusionReasons`, `missing`, `sensorCoverage`, `startMmolL`, `riseMmolL`, `peakMinutes`, `hourly`, `lowEpisodes`, `basalRef`, `exerciseRefs`, `medicationRefs`, `laterMealRefs`, `kind`
- `mode`, `name`, `recipe`, `portion`, `context`, `bolusStatus`, `registered`, `n`, `dataQuality`, `windowHours`, `carbRecords`, `review`, `medianCoverage`, `medianBaseline`, `medianRise`, `medianPeakMin`, `hourly`, `lowThreshold`, `observedLowEpisodes`, `complete4h`, `exercise`, `laterFood`, `examples`
- `mode`, `linkedExamples`, `exclusions`, `recipe`, `portion`, `name`, `dayPart`, `registered`, `n`, `dataQuality`, `medianRise`, `excluded`, `byContext`
- `dataQuality`, `linkedInsulin`, `mode`, `kind`, `at`, `ref`, `recipe`, `portion`, `dayPart`, `windowHours`, `baseline`, `rise`, `eligible`, `coverage`, `comparisonExclusions`, `excluded`, `context`, `exclusion`, `metric`, `n`, `confidence`, `medianRise`, `refs`, `criteria`

### `get_food_response_patterns`

- `mode`, `linkedExamples`, `exclusions`, `recipe`, `portion`, `name`, `dayPart`, `registered`, `n`, `dataQuality`, `medianRise`, `excluded`, `byContext`, `insightId`, `observation`, `period`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`

### `get_medication_history`

- `at`, `ref`, `kind`, `state`, `quantity`, `unit`, `reportedText`, `explicitlyMissed`, `explicitlyDelayed`, `scheduledAt`, `registeredAt`, `prescriptionVerified`

### `get_insulin_types`

- `id`, `name`, `useKind`, `enabledForEntry`

### `get_meal_insulin_agreements`

- `currentVersion`, `unit`, `prescriptionVerified`, `optional`, `id`, `version`, `label`, `context`, `typeId`, `product`, `minimum`, `maximum`, `anchor`, `minutesBefore`, `effectiveFrom`, `effectiveUntil`, `source`, `status`

### `get_insulin_use_history`

- `needsReview`, `suspended`, `conflictCount`, `declarationRef`, `productId`, `revision`, `state`, `source`, `possessionDate`, `start`, `endExclusive`, `through`, `timeZone`, `startUtc`, `endUtc`, `confirmedAt`, `createdAt`, `changedAt`, `kind`
- `ref`, `at`, `mealRef`, `confirmed`, `reason`, `kind`, `declarationRef`
- `kind`, `productId`, `firstRecorded`, `firstInWindow`

### `get_insulin_history`

- `at`, `kind`, `productId`, `timing`, `possibleDuplicate`, `reviewRefs`, `confirmed`, `ref`, `source`, `name`, `unit`, `basal`, `bolus`, `other`, `plannedUnits`, `status`, `note`

### `get_medication_schedule`

- `kind`, `name`, `source`, `enabled`, `localTime`, `since`, `units`, `typeId`, `prescriptionVerified`
- `at`, `ref`, `kind`, `state`, `quantity`, `unit`, `reportedText`, `explicitlyMissed`, `explicitlyDelayed`, `scheduledAt`, `registeredAt`, `prescriptionVerified`

### `get_medication_adherence`

- `at`, `ref`, `kind`, `state`, `quantity`, `unit`, `reportedText`, `explicitlyMissed`, `explicitlyDelayed`, `scheduledAt`, `registeredAt`, `prescriptionVerified`
- `date`, `status`, `ref`, `configuredTime`, `recordedTime`, `registeredOffsetMin`, `actualAdministrationTime`
- `kind`, `totals`

### `compare_medication_periods`

- `reportedMedication`, `basalRecords`, `sideEffects`, `fullHistoryVia`, `causalityEstablished`, `period`, `glucose`, `recovery`, `registeredWorkouts`, `registeredMinutes`, `registeredMeals`, `carbsPerMeal`, `symptoms`, `reportedIllness`, `illnessStatus`, `illnessDenialRefs`, `illnessRefs`, `factorCounts`, `medicationRecords`, `reportedChanges`, `insulinTotals`, `registeredBasal`

### `get_workout_history`

- `alsoRecordedBy`, `kind`, `ref`, `at`, `end`, `source`, `sport`, `classificationReview`, `label`, `durationMin`, `distanceKm`, `ascentM`, `descentM`, `avgCadence`, `avgAmbientC`, `maxSpeedKmh`, `elapsedSeconds`, `speedKmh`, `paceMinKm`, `avgPowerW`, `maxPowerW`, `maxCadenceRpm`, `swimSwolf`, `swimStrokeRate`, `poolLengthM`, `feeling1to5`, `fitnessAgeEstimate`, `kcal`, `steps`, `avgHr`, `maxHr`, `zonesSeconds`, `hrSamples`, `pte`, `peakEpoc`, `intensity`, `tss`, `vo2maxEstimate`, `recoveryHoursEstimate`

### `get_workout_details`

- `recentBolus`, `alsoRecordedBy`, `kind`, `ref`, `at`, `end`, `source`, `sport`, `classificationReview`, `label`, `durationMin`, `distanceKm`, `ascentM`, `descentM`, `avgCadence`, `avgAmbientC`, `maxSpeedKmh`, `elapsedSeconds`, `speedKmh`, `paceMinKm`, `avgPowerW`, `maxPowerW`, `maxCadenceRpm`, `swimSwolf`, `swimStrokeRate`, `poolLengthM`, `feeling1to5`, `fitnessAgeEstimate`, `kcal`, `steps`, `avgHr`, `maxHr`, `zonesSeconds`, `hrSamples`, `pte`, `peakEpoc`, `intensity`, `tss`, `vo2maxEstimate`, `recoveryHoursEstimate`

### `get_activity_history`

- `date`, `steps`, `kcal`, `source`

### `get_workout_glucose_response`

- `ref`, `at`, `end`, `sport`, `label`, `intensity`, `fasting`, `glucose`, `minDuring`, `maxDuring`, `change`, `ratePerMin`, `overallQuality`, `classificationReview`, `sourceResolution`, `duringQuality`, `duringN`, `duringCoverage`, `after4hLow`, `recoveryComplete`, `nightChange`, `intake`, `otherSessions`

### `compare_workouts`

- `mode`, `group`, `exclusions`, `registered`, `n`, `medianRate`, `medianChange`, `excluded`, `refs`
- `mode`, `group`, `registered`, `sourceWorkouts`, `n`, `excluded`, `confidence`, `metric`, `medianDrop`, `medianChange`, `refs`, `sessions`

### `get_fitness_trends`

- `monthAndSport`, `registered`, `durationMin`, `vo2maxEstimate`, `speed`, `hr`, `power`, `pte`, `refs`

### `get_sleep_history`

- `kind`, `ref`, `at`, `end`, `estimated`, `source`, `nap`, `seconds`, `deepS`, `lightS`, `remS`, `awakeS`, `sleepOnsetLatencyS`, `maxSpo2Pct`, `avgHr`, `minHr`, `hrvMs`, `quality`

### `get_heart_rate_history`

- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`
- `kind`, `unit`, `at`, `end`, `source`, `ref`, `timing`, `method`, `value`, `n`, `min`, `max`

### `get_hrv_history`

- `date`, `kind`, `estimated`, `source`, `daySource`, `dailyHrvMs`, `nightHrvMs`, `balance`, `balanceDefinition`, `stress`, `sleepMin`, `nightHr`
- `kind`, `ref`, `at`, `end`, `method`, `source`, `estimated`, `hrvMs`, `balance`

### `get_recovery_statistics`

- `period`, `n`, `estimated`, `hrvMs`, `sleepMin`, `hr`, `balance`, `nightWatch`, `nightsOfOtherWatch`

### `get_night_analysis`

- `date`, `estimated`, `status`, `sleep`, `wake`, `durationMin`, `manualMin`, `intervals`, `interruptions`, `reportedWake`, `watch`, `hr`, `minHr`, `hrvMs`, `hrVsPrior14`, `hrvVsPrior14`, `quality`, `bedtimeGlucose`, `wakeGlucose`, `change`, `min`, `max`, `mean`, `belowEpisodes`, `belowObservedMin`, `n`, `coverage`, `longestGapMin`, `preWakeChange`, `aroundWakeChange`, `morningHigh`, `morningComplete`, `firstFood`, `mealAroundWaking`, `movementAroundWaking`, `alcoholRecorded`, `illnessRecorded`, `illnessStatus`, `dayIllnessRecorded`, `overnightFactors`, `eveningFactorRefs`, `contextRefs`, `symptoms`, `medication`, `meals`, `activity`, `insulin`, `moves`

### `get_recovery_trends`

- `date`, `kind`, `estimated`, `source`, `daySource`, `dailyHrvMs`, `nightHrvMs`, `balance`, `balanceDefinition`, `stress`, `sleepMin`, `nightHr`

### `get_logbook_entries`

- `factorId`, `label`, `intervalNote`, `topic`, `note`, `state`, `quantity`, `unit`, `place`, `condition`, `allDay`, `localDate`, `severity`, `ongoing`, `until`, `energy`, `wellbeing`, `kg`, `tags`, `end`, `durationMin`, `overlapMin`, `at`, `ref`, `kind`, `layer`, `source`
- `at`, `localDate`, `ref`, `source`, `kind`, `layer`, `factorCode`, `factorLabel`, `condition`, `allDay`, `ongoing`, `until`, `end`, `durationMin`, `note`, `severity`, `topic`
- `at`, `ref`, `kind`, `factorCode`, `factorLabel`, `source`, `note`, `glucose`, `durationMin`, `estimatedDuration`

### `get_symptom_history`

- `factorId`, `label`, `intervalNote`, `topic`, `note`, `state`, `quantity`, `unit`, `place`, `condition`, `allDay`, `localDate`, `severity`, `ongoing`, `until`, `energy`, `wellbeing`, `kg`, `tags`, `end`, `durationMin`, `overlapMin`, `at`, `ref`, `kind`, `layer`, `source`
- `at`, `localDate`, `ref`, `source`, `kind`, `layer`, `factorCode`, `factorLabel`, `condition`, `allDay`, `ongoing`, `until`, `end`, `durationMin`, `note`, `severity`, `topic`

### `get_daily_context`

- `factorId`, `label`, `intervalNote`, `topic`, `note`, `state`, `quantity`, `unit`, `place`, `condition`, `allDay`, `localDate`, `severity`, `ongoing`, `until`, `energy`, `wellbeing`, `kg`, `tags`, `end`, `durationMin`, `overlapMin`, `at`, `ref`, `kind`, `layer`, `source`
- `at`, `localDate`, `ref`, `source`, `kind`, `layer`, `factorCode`, `factorLabel`, `condition`, `allDay`, `ongoing`, `until`, `end`, `durationMin`, `note`, `severity`, `topic`

### `get_weight_history`

- `factorId`, `label`, `intervalNote`, `topic`, `note`, `state`, `quantity`, `unit`, `place`, `condition`, `allDay`, `localDate`, `severity`, `ongoing`, `until`, `energy`, `wellbeing`, `kg`, `tags`, `end`, `durationMin`, `overlapMin`, `at`, `ref`, `kind`, `layer`, `source`

### `get_daily_health_summary`

- `excursions`, `overnight`, `medications`, `symptomCount`, `symptomExamples`, `sideEffectRefs`, `meals`, `workouts`, `treatmentBurden`, `discussionTopics`, `detailsVia`, `period`, `glucose`, `recovery`, `registeredWorkouts`, `registeredMinutes`, `registeredMeals`, `carbsPerMeal`, `symptoms`, `reportedIllness`, `illnessStatus`, `illnessDenialRefs`, `illnessRefs`, `factorCounts`, `medicationRecords`, `reportedChanges`, `insulinTotals`, `registeredBasal`

### `get_morning_glucose_analysis`

- `date`, `wake`, `wakeGlucose`, `beforeWake`, `aroundWake`, `morningHigh`, `complete`, `firstFood`, `exercise`, `coverage`, `status`, `estimated`

### `get_personal_baselines`

- `days`, `dayGlucose`, `nightGlucose`, `wakeGlucose`, `beforeWake`, `aroundWake`, `period`, `n`, `estimated`, `hrvMs`, `sleepMin`, `hr`, `balance`, `nightWatch`, `nightsOfOtherWatch`

### `compare_periods`

- `first`, `second`, `secondMinusFirst`, `causalityEstablished`

### `get_correlation_analysis`

- `confidence`, `justification`, `dailyExamples`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confounders`, `limitations`, `analysis`
- `confidence`, `justification`, `interval90`, `pairedExamples`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confounders`, `limitations`, `analysis`

### `get_recurring_patterns`

- `mode`, `linkedExamples`, `exclusions`, `recipe`, `portion`, `name`, `dayPart`, `registered`, `n`, `dataQuality`, `medianRise`, `excluded`, `byContext`, `insightId`, `observation`, `period`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`
- `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`
- `positive`, `excluded`, `examples`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`

### `get_anomalies`

- `date`, `mad`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`

### `get_personal_insights`

- `mode`, `linkedExamples`, `exclusions`, `recipe`, `portion`, `name`, `dayPart`, `registered`, `n`, `dataQuality`, `medianRise`, `excluded`, `byContext`, `insightId`, `observation`, `period`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`
- `confidence`, `justification`, `dailyExamples`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confounders`, `limitations`, `analysis`
- `confidence`, `justification`, `interval90`, `pairedExamples`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confounders`, `limitations`, `analysis`
- `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`
- `positive`, `excluded`, `examples`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`
- `date`, `mad`, `insightId`, `observation`, `period`, `n`, `eligible`, `baseline`, `value`, `exceptions`, `references`, `referencesTruncated`, `causalityEstablished`, `confidence`, `justification`, `confounders`, `limitations`, `analysis`
- `analysis`, `insightId`, `period`, `codes`, `labels`, `observation`, `eligible`, `usable`, `n`, `episodes`, `unmatched`, `baseline`, `value`, `comparisons`, `pairs`, `exceptions`, `coverage`, `references`, `referencesTruncated`, `confounders`, `confidence`, `justification`, `limitations`, `causalityEstablished`

### `get_weekly_health_summary`

- `excursions`, `overnight`, `medications`, `symptomCount`, `symptomExamples`, `sideEffectRefs`, `meals`, `workouts`, `treatmentBurden`, `discussionTopics`, `detailsVia`, `period`, `glucose`, `recovery`, `registeredWorkouts`, `registeredMinutes`, `registeredMeals`, `carbsPerMeal`, `symptoms`, `reportedIllness`, `illnessStatus`, `illnessDenialRefs`, `illnessRefs`, `factorCounts`, `medicationRecords`, `reportedChanges`, `insulinTotals`, `registeredBasal`

### `get_monthly_health_summary`

- `excursions`, `overnight`, `medications`, `symptomCount`, `symptomExamples`, `sideEffectRefs`, `meals`, `workouts`, `treatmentBurden`, `discussionTopics`, `detailsVia`, `period`, `glucose`, `recovery`, `registeredWorkouts`, `registeredMinutes`, `registeredMeals`, `carbsPerMeal`, `symptoms`, `reportedIllness`, `illnessStatus`, `illnessDenialRefs`, `illnessRefs`, `factorCounts`, `medicationRecords`, `reportedChanges`, `insulinTotals`, `registeredBasal`

### `get_healthcare_summary`

- `excursions`, `overnight`, `medications`, `symptomCount`, `symptomExamples`, `sideEffectRefs`, `meals`, `workouts`, `treatmentBurden`, `discussionTopics`, `detailsVia`, `period`, `glucose`, `recovery`, `registeredWorkouts`, `registeredMinutes`, `registeredMeals`, `carbsPerMeal`, `symptoms`, `reportedIllness`, `illnessStatus`, `illnessDenialRefs`, `illnessRefs`, `factorCounts`, `medicationRecords`, `reportedChanges`, `insulinTotals`, `registeredBasal`

### `get_health_trends`

- `date`, `mean`, `tir`, `cv`, `coverage`, `recovery`, `workouts`

### `get_data_sources`

- `source`, `kind`, `available`

### `get_data_availability`

- `source`, `kind`, `first`, `latest`, `records`, `ageMin`

### `get_data_quality`

- `coverage`, `conflicts`, `duplicateTimestampAndValue`, `sensorChanges`, `reportedSensorChanges`, `gapCount`, `gapResolution`, `minuteGapCount`, `minuteGaps`, `minuteGapsTruncated`, `feedIntervalMin`, `firstGaps`, `gapsTruncated`, `workouts`, `workoutsWithoutSamples`, `missingActivityDays`, `missingSleepWakeDates`, `missingHrvDates`

### `get_sync_status`

- `source`, `lastImport`, `lastFullImport`, `lastPartial`, `lastFailure`, `lastSuccessfulPoll`, `pollFailed`, `ageSinceFullImportMin`

### `get_source_inventory`

- `source`, `kind`, `records`, `first`, `last`, `expectedEveryMin`, `daysWithRecords`, `calendarDays`, `longestSilenceDays`, `limitation`

### `get_source_days`

- `date`, `source`, `kind`, `state`, `records`, `slots`, `expectedSlots`, `share`, `first`, `last`

### `get_source_issues`

- `kind`, `ref`, `rule`, `source`, `severity`, `state`, `date`, `evidence`, `details`, `affectedAnalyses`, `firstSeen`, `changedAt`
- `kind`, `lastRunAt`, `checkedFrom`, `checkedUntil`, `version`, `lastAttemptFailed`, `openErrors`, `openWarnings`, `openNotes`, `setAside`

### `get_capabilities`

- `version`, `readOnly`, `researchRead`, `researchPropose`, `researchRun`, `coachWriteEnabled`, `profileWriteEnabled`, `athleteEnabled`, `coachingEnabled`, `tools`, `permissions`, `layers`, `rawMaxDays`, `aggregatedMaxDays`, `calendarMaxDays`, `windowMaxDays`, `pageRows`, `maxResponseBytes`, `comparisons`, `mealComparisonModes`, `productHistory`, `insulinReadOnly`, `mealAgreements`, `period`, `freshnessVia`, `sources`

### `get_factor_analysis`

- `analysis`, `insightId`, `period`, `codes`, `labels`, `observation`, `eligible`, `usable`, `n`, `episodes`, `unmatched`, `baseline`, `value`, `comparisons`, `pairs`, `exceptions`, `coverage`, `references`, `referencesTruncated`, `confounders`, `confidence`, `justification`, `limitations`, `causalityEstablished`
- `analysis`, `ref`, `code`, `label`, `date`, `at`, `end`, `allDay`, `ongoing`, `source`, `before`, `during`, `after`, `nearest`, `cooccurring`, `eventsInPeriod`, `detailLimited`, `causalityEstablished`

### `get_signal_gaps`

- `kind`, `ref`, `at`, `end`, `durationMin`, `open`, `status`, `expectedMinutes`, `restoredMinutes`, `missingMinutes`, `historicalPoints`

### `get_time_window_summary`

- `phase`, `pointBounds`, `durationMin`, `completePeriod`, `glucose`, `heartRate`, `minuteGapCount`, `eventCount`, `eventsTruncated`, `events`, `detailsVia`, `causalityEstablished`, `start`, `end`

### `get_similar_moments`

- `mode`, `kind`, `at`, `ref`, `recipe`, `portion`, `dayPart`, `windowHours`, `baseline`, `rise`, `eligible`, `coverage`, `comparisonExclusions`, `excluded`, `context`, `exclusion`, `metric`, `n`, `confidence`, `medianRise`, `refs`, `criteria`
- `kind`, `ref`, `parts`, `at`, `end`, `sport`, `durationMin`, `intensity`, `eligible`, `metric`, `drop`, `n`, `refs`, `confidence`, `criteria`
- `kind`, `at`, `end`, `label`, `ref`, `n`, `days`, `change`, `medianChange`, `excluded`, `confidence`, `refs`, `criteria`
- `kind`, `ref`, `at`, `end`, `code`, `label`, `n`, `refs`, `referencesTruncated`, `criteria`

### `get_forecast_validation`

- `horizonMin`, `modelVersion`, `enabled`, `benchmark`, `unit`, `criteria`, `historical`, `retrospective`, `status`, `limitations`

### `get_pattern_explanations`

- `analysis`, `findings`, `possibleExplanations`, `interpretation`, `insightId`, `period`, `codes`, `labels`, `observation`, `eligible`, `usable`, `n`, `episodes`, `unmatched`, `baseline`, `value`, `comparisons`, `pairs`, `exceptions`, `coverage`, `references`, `referencesTruncated`, `confounders`, `confidence`, `justification`, `limitations`, `causalityEstablished`

### `get_daily_coaching_context`

- `date`, `asOf`, `trainingReview`, `recentBolus`, `readiness1to10`, `legacyCheck1to5`, `athlete`, `profileProgress`, `profileReview`, `activeInjuries`, `activeInjuryCount`, `personal28d`, `recovery`, `priorDayLoad`, `priorWeek`, `todaySessions`, `latestGlucose`, `glucose`, `meals`, `insulin`, `medication`, `reportedSymptoms`, `bodyProfile`, `recentMeasurements`, `goals`, `planned`, `review`, `missing`, `counts`, `limits`

### `get_training_load`

- `date`, `source`, `method`, `estimated`, `status`, `partial`, `trackedDaysInARow`, `watchOnlyDays42`, `zoneLoad`, `sessionRpeLoad`, `atl7`, `ctl42`, `tsbPriorDay`, `minutes`, `minutes7d`, `previous7d`, `changeMin`, `consecutiveHardDays`, `bySport`, `sessions`

### `get_athlete_profile`

- `date`, `source`, `contextOnly`, `profileProgress`, `profileReview`, `bodyProfile`, `scoreScale`, `profile`, `injuries`, `painByWorkout`, `readiness`, `measurements`, `logbookKg`

### `get_training_plan`

- `date`, `planRef`, `plan`, `feedback`, `performedDate`, `workoutRef`, `session`, `reported`

### `get_strength_training_history`

- `workoutRef`, `volumeKg`, `muscleSetsLast7d`, `muscleVolumeLast7dKg`, `hardDaysLast7d`, `maxKgWithinSelection`, `maxRepsAtKg`, `changeFromPriorDayKg`, `limitedHistory`, `exercise`, `muscle`, `sets`, `reps`, `kg`, `rpe`, `ref`, `date`

### `get_exercise_glucose_profile`

- `sport`, `session`, `selectedCriteria`, `periodSessions`, `matched`, `excluded`, `deltaMmolL`, `byIntensity`, `withSnack`, `withoutSnack`, `unknownSnack`, `medianDifference`, `delayedToLow24h`, `confidence`, `limitations`

### `get_exercise_forecast_validation`

- `context`, `horizonMin`, `model`, `n`, `days`, `mae`, `baselineMae`, `intervalCoverage`, `gain`, `passed`, `criteria`, `personalSessionModel`, `prospectiveStudy`, `showForecast`, `limitations`

### `get_coaching_goals`

- `archived`, `ref`, `untilInclusive`, `source`, `id`, `title`, `metric`, `target`, `sport`, `priority`, `start`, `until`, `review`, `why`, `agreement`, `fallback`, `constraints`

### `get_coaching_checkins`

- `ref`, `workoutRef`, `source`, `id`, `date`, `kind`, `goalId`, `status`, `energy`, `motivation`, `fatigue`, `stress`, `soreness`, `rpe`, `intention`, `reflection`, `question`, `nextStep`

### `get_coaching_review`

- `goal`, `monday`, `endExclusive`, `previousMonday`, `basis`, `current`, `previous`, `checkInsVia`, `causalityEstablished`
- `goal`, `monday`, `endExclusive`, `previousMonday`, `basis`, `current`, `previous`, `checkInsVia`, `causalityEstablished`

### `get_health_compass`

- `calculatedAt`, `timeZone`, `from`, `today`, `days`, `illnessDays`, `pausedByIllness`, `openInjury`, `domains`, `action`, `otherActions`, `activeGoals`, `overdueChecks`, `soonChecks`

### `get_care_plan`

- `today`, `labs`, `checks`, `questions`

### `get_personal_experiments`

- `ref`, `kind`, `title`, `variantA`, `variantB`, `perVariant`, `start`, `closedAt`, `decision`, `decisionNote`, `countedA`, `countedB`, `ready`, `verdict`, `runsWithLowReading`, `medianRiseA`, `medianRiseB`, `difference`, `differenceLow`, `differenceHigh`, `runs`

### `get_meal_ranking`

- `mealId`, `name`, `countedTogether`, `times`, `usable`, `medianRise`, `minRise`, `maxRise`, `medianStart`, `medianMinutesAboveTarget`, `medianPeakMin`, `medianCarbs`, `lowestCarbs`, `highestCarbs`, `certainty`, `rated`, `ratedGood`, `ratedOk`, `ratedBad`, `toleranceScore`, `complaints`

### `get_suunto_coverage`

- `start`, `end`, `source`, `estimated`, `workouts`, `workoutsWithHr`, `streams`, `sleepBlocksByWakeDate`, `nights`, `stepDays`, `watchHr`, `movement`, `recovery`, `measurementPolicy`

### `get_movement_samples`

- `kind`, `steps`, `kcal`, `ref`, `at`, `source`, `estimated`, `method`

### `get_recovery_samples`

- `kind`, `balancePct`, `stateCode`, `ref`, `at`, `source`, `estimated`, `method`

### `get_workout_streams`

- `ref`, `at`, `sequence`, `metric`, `value`, `unit`, `source`, `method`

### `get_wearable_capabilities`

- `observed`, `provider`, `dataset`, `evidence`, `endpoint`, `dates`, `paging`, `units`, `history`, `needs`, `note`, `dayMetrics`, `sampleMetrics`, `version`

### `get_wearable_source_status`

- `lastReceivedAt`, `datasets`, `provider`, `source`, `inUse`, `mainFrom`, `isDefault`, `workouts`, `workoutsSameAsOther`, `days`, `daysNotUsed`, `nights`, `nightsNotUsed`

### `get_wearable_daily_metrics`

- `estimated`, `dataQuality`, `receivedAt`, `date`, `provider`, `source`, `metric`, `value`, `text`, `unit`

### `get_wearable_metric_samples`

- `provider`, `source`, `metric`, `unit`, `value`, `min`, `max`, `n`, `at`, `end`, `method`, `estimated`, `dataQuality`

### `get_wearable_activity_sources`

- `requested`, `sharedPart`, `sameTraining`, `decidedBy`, `ref`, `provider`, `at`, `end`, `sport`, `durationMin`, `distanceKm`, `avgHr`, `hrSamples`, `counts`

### `get_treatment_burden`

- `period`, `selfReports`, `recordedScans`, `reportedDays`, `reportedSideEffects`, `explicitSkippedBasal`, `interpretation`, `causalityEstablished`
