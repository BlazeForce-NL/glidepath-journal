# Languages, help and device UX (client)

Use the [GlidePath design standard](design.md) for new screens, layout changes and release checks.

Principles: mg/dL is a setting, a clinician gets a report and consult mode (no login). Server side:
[i18n-server.md](i18n-server.md).

## Languages and units

- `public/js/i18n.js`: `t(key, params)`, plurals via `Intl.PluralRules` (`{"one": …, "other": …}` with
  `count`), `locale()` (nl-NL / en-GB), and the glucose helpers (`toMgdl`, `fromMgdl`, `glucoseValue`,
  `glucoseDelta`, `glucoseFromInput`, `deltaFromInput`). Consensus thresholds use fixed pairs
  (3.0↔54, 3.9↔70, 7.8↔140, 10.0↔180, 13.9↔250), the same as the server.
- Catalogs: `public/i18n/<nl|en>/<namespace>.json`, one per screen group plus `common` and `nav`. Dutch is
  the source and the fallback. `test/i18n-client.test.ts` checks that both languages have the same keys and
  placeholders, that every namespace the client loads exists, and that no view hardcodes `nl-NL`.
- Language and unit are server settings (`language`, `glucoseUnit`), cached in localStorage for the first
  paint, changed under Instellingen → Taal en eenheid. Switching re-renders without a reload.
- `public/js/lib.js` formats everything through the chosen locale: `n`, `pct`, `fmtDate`, `fmtStamp`, `ago`,
  and glucose through `gl` (level), `glu` (level + unit), `gdelta`/`gdiff` (differences).
- Adding text: put the Dutch and English string under the screen's namespace and call
  `t("<ns>.<key>")`. Never write "mmol/L" in a string; use `{unit}` with `unitLabel()`.

## Help (two layers)

- `public/js/help.js`: `screenIntro(ns)` ("Wat zie je hier", folds away once read) and `info(key)`, a small
  (i) button that opens a panel (bottom sheet on a phone, side panel from 900 px).
- Content lives in the screen's namespace: `<ns>.help.<item>` with `title`, `what`, `read`, `watch` (for
  everyone, plain language) and `calc`, `limits`, `source` (folded under "Voor zorgverleners"). Only `what`
  is required; without it no button is shown.
- Help centre `#/uitleg` (`views/help-center.js`): search over all help texts, a page per screen that lists
  every explanation of that screen, and guides (getting started, data sources, logging food, the AI
  assistant, glossary, AGP, calculations, consult, safety, privacy, FAQ). Structure and how to add text:
  [help-content.md](help-content.md).
- Help text is descriptive only. The professional parts were checked against the code; they still need the
  review by a healthcare professional that is planned (R1).

## Navigation per device

- `public/js/navigation.js` defines the destinations used by the phone tabs, tablet rail, desktop
  sidebar, search and shortcuts. The primary actions are Vandaag, Logboek, Loggen, Inzichten and Sport.
  Press `/` to search, `n` to log or `?` for help.
- Logboek shows personal entries, confirmed proposals, health measurements and imported events on one
  timeline. The selected date ends the chosen period. Text and type filters stay in the current view.
  The previous `#/dagboek` address and shortcuts resolve to Logboek. See [health entries](journal.md).
- Sport opens Trainingen. Kracht and Coach are alongside it. Meer bij sport opens Lichaam, Sport & herstel
  and Sport & glucose. Inzichten → Tijdlijn offers Nacht, Dag and Training.
- Session cards and the full comparison share sorting and search. Only the comparison table scrolls sideways.

## Interactive glucose charts

- On Vandaag a landscape phone shows the plot below the reading across the available
  width, even outside fullscreen. The tabs share the header with Menu. The time
  range controls follow the plot. Rotation keeps the chosen range and cursor.
- On Vandaag, Trainingen, Vergelijken and Inzichten → Tijdlijn, use **Volledig scherm** beside
  **Tijdvak**. The chart fills the available viewport. Where supported, the browser also hides
  its toolbar. The installed app allows either orientation. On iPhone, turn off Portrait
  Orientation Lock in Control Centre to rotate the screen.
- Select the magnifier to switch between 1×, 2× and 4×. The horizontal slider and arrows pan
  through the enlarged period. The down arrow reveals details and the up arrow returns to the
  chart. Lagen contains the original controls for the selected chart. Closing retains the
  selected time or interval, layer choices and period. Zoom itself is temporary.
- With both endpoints selected, **Inzoomen** (Zoom in) fits the interval in one step, before
  or after naming it. The saved interval chips and **Inzoomen op tijdvak** in Logboek open
  the same view. The heading gives the selected times and duration. Dashed lines bound the
  selection. Tapping the curve inspects a reading without moving the endpoints. **Overzicht**
  (Overview) restores the original chart and editing handles. Closing the viewer returns to
  the card. Opening an interval link leaves the device's preferred Today period unchanged.
- The fitted time axis adds 20% context on either side where possible and shows at least
  ten minutes if available. The window slides at the edges of the available period. The full
  series supplies the plot and the original selection supplies its statistics. Named links
  contain only the journal ID. The app reloads the record and checks that it is available.
- `public/js/views/chart-viewer.js` reuses the active plot and panel. The scale changes only
  the rendering geometry. Keep pointer coordinates relative to the entire SVG. Never insert
  missing samples, smooth the values again or recalculate an interval from just the visible part.
- `npm run test:ui` includes the orientation and zoom tests. Run them separately with
  `node --disable-warning=ExperimentalWarning scripts/design-audit.mjs --charts`.
  The phone tests use simulated viewports with synthetic data. They do not model a physical
  iPhone's orientation lock, notch or Safari toolbar transitions.

## New screens

- **Vandaag** (`views/today.js`): latest sensor value with a descriptive trend (`GET /api/v1/glucose/latest`;
  no arrow when the value is older than 30 min), the last 24 hours with a timeline of logged moments under it (same events as Momenten, `events` in the same response).
  Glucose first. The compact daily briefing links to what matters today, including the relevant workout and night.
  The chart, prompts and
  messages share the screen with shortcuts (on larger screens), a wellbeing check, the figures of the window in one overview, one line per topic
  (GMI, Kracht, Leven, check-ups; only when there is something to say), and folded what was logged. Heart rate and Suunto sync sit behind one button in the glucose
  card; records and chart layers under one fold (2026-12-25: less text and fewer buttons). The chart itself opens calm (2026-12-25: too much going on): glucose line, target range, meals and insulin. Heart rate, sleep, activity, notes, factors and excursion dots are opt-in layers, remembered per device in `glidepath.today.layers`. The heart rate line on Today is a centred mean (`rollingMean`): 5 minutes in a training, three readings of the watch (one per 10 minutes) otherwise; the cursor and the scale keep the readings; what is not drawn stays in the details, the records and a selection. Other charts keep their own layers. The dashed lines can be moved in Settings (`lineLow`, `lineHigh`). They are guides in the glucose curves only: the green band, time in range, GMI and all colours keep `low` and `high`, and the lower line never goes below `low`. The day profile and the report always use the limits. Two thin neutral lines at 6 and 9 mmol/L (`REFERENCES`, 2026-12-27) are reading aids on Today only. A new topic gets one line in `.gp-lines`, never a card above the curve. On phones the section
  menu is hidden here. A failing or stale source is always shown with the value itself.
  What you tap shows directly below the plot and stays pinned above the tab bar on small screens (`.tl-info`).
  The line is a choice (2026-12-25): the 5-minute average, or the sensor's own quarter-hour values as in the Libre app
  (`quarterCurve`, remembered per device). On the quarter-hour line the cursor and
  slider step along its values (`lineAt`); extremes and last dot are always individual readings.
  Recovery and stress of the watch stand beside the plot, never in it (2026-12-26; `views/recovery.js`, `src/analytics/recovery.ts`,
  `recovery=1` in the same request): a tube with the last value on a phone and tablet, with the course in a sheet, and the course itself
  from 1200 px. A value older than 6 hours at the end of the window is left out. Windows under 12 hours show 24 hours of recovery.
  The Suunto value (`balance`, resources) is called "Dagelijkse bronnen" / "Daily resources" everywhere, as in the Suunto app, never
  "herstel" (2026-12-26): the app also shows a recovery status over seven days, which Glidepath does not receive.
  Suunto resources and Garmin Body Battery are never in one answer. Off with a checkbox under the layers (`glidepath.today.recovery`).
  Sport & herstel shows the same per day (`#/sport?focus=recovery`, tab Herstel): lowest to highest, average and hours per state.
- **Snel loggen** (`views/quicklog.js`): meal (day part from the time, search all meals with favourites and
  recent first, compose a new one with the meal assistant, portion, extra grams, carbs total), insulin,
  factor (search, category chips, several at once: one logbook moment per factor, add an own factor inline),
  feeling (journal wellbeing), note. Exercise left out (2026-12-18): it comes from Suunto and Libre; the
  logbook editor still takes it. Dextrose: the user's own number of tablets, 3 g each (RIVM Portie-online) with the carbs of
  NEVO 5558, logged with the food purpose "correct low glucose". Vandaag offers it in one line under the value while a reading of the
  past hour is below 4.5 mmol/L and no dextrose or other correction was logged from 15 minutes before that reading on
  (`src/dextrose.ts`). It is a logging shortcut: no amount is filled in and nothing is advised. Saves through the same APIs and validation as the full editors; no advice.
- **Gevoel** (`views/feeling.js`): "Hoe voel je je nu?" card on Vandaag and Dashboard while no wellbeing entry
  exists today; one tap on 1-5 saves it. "Niet nu" hides it for the day on that device (localStorage). Only
  inside the app the user opened themselves: no notification or pop-up.
- **Factoren** (`#/factoren`): search, category, effect (raises/lowers/other), logged-only, sort by
  category/last logged/most logged/name; per factor times logged and a link to the last logged day
  (`lastLoggedUtc` from `GET /api/v1/ref`), "Log nu" opens quick log with that factor.
- **Rapport** (`views/report.js`, `#/rapport`): 14/30/90 days, consensus metrics next to their general targets,
  Time in Range, glucose profile, per-day chart, observations, largest rises, optional journal notes, a notes
  field kept on the device only. Print or save as PDF. `?consult=1` hides the app chrome for an appointment.

## Not done yet (plan items left open)

- Offline queue and voice input (plan C2). The CSP's `Permissions-Policy` still blocks the microphone.
- Server validation messages and the stored logbook `moment` values are still Dutch (see i18n-server.md).
- The native date input shows the browser's own date format.
- The meal assistant, photo, portion picker, sport nutrition and searchable lists are translated (catalog
  `library.mealUi`, 2026-12-18). Still Dutch: food and product names (NEVO, Portie-online, built-in recipes),
  the NEVO/Portie-online attribution text, and the meal text parser, which only understands Dutch food words
  (the English screen says so).
