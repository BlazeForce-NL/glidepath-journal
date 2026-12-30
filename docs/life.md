# Leven: plans, supplies, emergency card and highlights

The rest of Glidepath explains glucose. This section is about the day itself: going out, sport, travel, not
running out of supplies, and seeing what goes well. Code: `src/life.ts`, `public/js/views/life*.js`,
tests: `test/life.test.ts`.

## Plans (`#/leven`)

A plan has a kind (dinner, party, active, trip, busy, other), a title, a time or whole days, and a checklist.

- **Lessons**: the notes from earlier plans of the same kind are shown with the next one. The checklist of the
  last plan of that kind is the starting list.
- **Usual days around this time**: the same clock hours on the 28 days before. Medians of the lowest reading,
  highest reading and share in range, from 5 days with adequate sensor data. Days with another plan or logged
  illness are left out. Only for timed plans of at most 24 hours. It describes the past and predicts nothing.
- **Trip supplies**: days away divided by the days one item lasts, rounded up, next to what is expected to be
  left on departure. Doubling follows the CDC travel page.
- **Looking back** is possible once the plan is over. Range and time in range during the plan and in the 12
  hours after are shown only with adequate sensor data. Today asks for one tap, up to 14 days after; the tap is saved at
  once, notes are optional and the question can be skipped.

## Supplies (`#/voorraad`)

The last count minus the days since, divided by how long one lasts. "Received" adds to the estimate. The order
date is the day it runs out minus the chosen number of days. It is an estimate: expiry dates and extra use are
not known.

## Emergency card (`#/noodkaart`)

A card for bystanders in Dutch, English, German, French, Spanish and Italian. Personal fields are optional and are
shown as written; they are not translated. The app needs a connection, so it can be
saved as an image (made in the browser, nothing is sent) or printed. The translations have not been checked by native speakers or a clinician.

Agreements with the care team are free text. They are not on the card. They appear unchanged with a matching
plan, and on Today while illness is logged. Glidepath never fills them in or suggests one.

## Highlights (`#/terugblik`)

Shows only what went well and says so, with a link to the full picture. Every count has its denominator.

- Good day: more than 70% in range, no low reading, adequate data. The 70% is a general target.
- Longest stretch in range: ends at any reading outside the range or a gap over 45 minutes; shown from 12 hours.
- The line on Today: last night fully in range, else yesterday at 90% or more without a low, else at least 20
  minutes of workouts yesterday, else nothing. Hidden while illness is logged.

## Calendar

Plans, order dates and check-ups have a link that downloads an `.ics` file, so the phone does the reminding. The
file holds the title and time only. A downloaded copy does not follow later changes in Glidepath.

## Limits

- No advice on insulin or treatment. General facts on the plan cards link to their source.
- Not available through MCP: assistants cannot read or change plans, supplies or the card.
- `life_plan` and `supply` are in the export; deleting a period removes plans that start in it.
- Not checked on a physical phone, including how iOS opens the `.ics` file.

## Sources (read December 2026)

- Alcohol: HSE, https://www2.hse.ie/living-well/alcohol/health/physical-health/diabetes
- Exercise: Mayo Clinic, https://www.mayoclinic.org/diseases-conditions/diabetes/in-depth/diabetes-and-exercise/ART-20045697
- Travel: CDC, https://www.cdc.gov/diabetes/library/features/traveling-with-diabetes.html
- First aid on the card: gezondheidenwetenschap.be, British Red Cross, Jeroen Bosch Ziekenhuis.
