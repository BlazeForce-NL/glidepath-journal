# Compass, check-ups and personal experiments

The separate Compass screen became part of the insight overview, see [overview.md](overview.md).

Added December 2026 after the product review. Everything here describes, reminds or measures. Nothing gives treatment advice, and nothing replaces sensor alarms.

## Weekly action and six domains (in the overview, `GET /api/v1/compass`)

Six domains next to each other: glucose, heart and vessels, fitness, strength, weight and waist, sleep. Each shows its own trend (28 days against the 28 days before), freshness and certainty. There is no total score. Every domain says through which day data is available, through which day it counted and which later days were left out (illness, too little coverage, today).

Certainty is about the number of measurements, not about how good a value is. Days with recorded illness are left out, and illness in the past three days pauses the weekly action.

The weekly action is the first rule in `src/analytics/compass.ts` that applies: passed check-up date, no blood pressure in 28 days, usual sleep under 7 hours, strength on fewer than two days a week, fewer than 150 training minutes, more than 30% of time in zones 4 and 5, irregular bedtime, no experiment, no waist measurement. An open injury removes the training suggestions. The user can choose another action, and saving creates an ordinary coaching goal.

The 150 minutes, two strength days and seven hours are general adult guidelines, not personal targets.

## Check-ups (`#/controles`, `/api/v1/care`)

Table `care_record` holds lab results, targets, check-ups and questions. Glidepath never proposes a target or an interval; both exist only when the user enters what was agreed. A correction inserts a new row with `replaces` and closes the old one, so the original stays in the database and the export. HbA1c values entered earlier in the sports profile are shown too.

`#/rapport?brief=1` puts the compass, results, check-ups, medication, finished experiments and questions on one printed page.

## Experiments (`#/proeven`, `/api/v1/trials`)

Tables `trial` and `trial_run`. Three kinds: food, eating order, walking after a meal. Texts that mention insulin or medication are refused. One experiment runs at a time.

- The order is drawn at the start in blocks of two and is never sent to the client; only the next variant is.
- Measure: highest reading within four hours minus the reading just before the meal.
- A run is left out, with its reason, for: other food within four hours, a meal shortly before, rapid-acting insulin from three hours before until four hours after, illness, unexpected activity, another long-acting dose than most runs, too few readings, or a reason the user picks. The variant then comes up again.
- No result before both variants have at least five counted runs. Then: medians, their difference and a 90% bootstrap interval. "Clear" needs an interval that excludes zero and a difference of at least 0.5 mmol/L.
- Closing stores the outcome in `result_json`, so it stays the same when the 90-day window moves on.
- A reading below the lower limit in any run shows a warning to discuss it first.

Meal cards rank saved meals by the same measure, from three usable times. Recipes the owner counts as one meal share a card, and a second order shows how meals went down ([food-mcp.md](food-mcp.md)).

Known limits: five runs is few, the participant is not blinded, and portions are self-reported.

## Quick entries

Medicines recorded in the past 90 days get "taken" and "skipped" buttons on Today. Stopped medicines and anything that looks like insulin are left out. Strength exercises can be repeated from the last recorded set.

## Tell it (`Vertel het`)

First button under Loggen. One spoken or typed sentence becomes separate proposals (`public/js/speak.js`), for example "lunch, salmon bagel, walked twenty minutes". Dictation is the phone keyboard's own microphone. Glidepath records no sound and reads the text on the device. Nothing is saved before the user presses the save button.

- Food that matches one saved meal is filled in. Other food opens the existing carb estimate afterwards.
- Insulin and medication are recognised but never filled in, not even the amount that was heard. Their own form opens afterwards.
- Known limits: fixed word rules in Dutch and English, no free conversation, at most 12 items. A workout from the watch must be unticked by hand.

## Screen use

`screen_use` counts per local day how often each screen is opened (`src/usage.ts`). Fixed screen names only, no time, content or device. It stays on the own server for 180 days, can be switched off and cleared under Instellingen, and is part of the export and of deleting a period.

## For assistants

Four read-only MCP tools: `get_health_compass`, `get_care_plan`, `get_personal_experiments` and `get_meal_ranking`. They need the athlete and coaching permissions and follow the same sharing switches as the sports profile. Experiment medians stay hidden until both variants are complete.

## Not built

No reminders outside the app. Assistants cannot start an experiment or add a lab result.
