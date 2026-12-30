# The GMI card

GMI estimates HbA1c from mean sensor glucose. It is an estimate, not a lab value. The card is on Inzichten and Glucosecijfers (with its course). Vandaag has one line with the value, the verdict, time in range and lows, linking to Inzichten. Code: `src/analytics/gmi.ts`, `public/js/views/gmi.js`, `GET /api/v1/gmi`.

## When the card is positive

A mean also drops through low values, so a low GMI alone is never presented as a success. The card is positive only when three checks pass together:

| Check | Limit |
| --- | --- |
| GMI | at or below the agreed HbA1c target, otherwise the general limit of 53 mmol/mol (7.0%) |
| Time in range (3.9-10.0 mmol/L) | above 70% |
| Low values | below 3.9 mmol/L under 4%, and below 3.0 mmol/L under 1% |

The states are `lows` (too many low values, always named first), `above` (GMI over the limit), `swings` (GMI fine, time in range is not), `all` and `wait` (not enough measured). The range checks use the consensus limits, also when someone sets another range for the charts. There is no "lowest GMI ever", because that would reward going low.

## Periods

- Vandaag uses the last 14 finished days.
- Inzichten and Glucosecijfers use the chosen period. If it is too short or too little is measured, the card falls back to the last 28 or 14 finished days and says so.
- A GMI needs at least 14 days with 70% measured.
- Each point of the course is the GMI over the 14 days up to that day. A difference below 1.5 mmol/mol is called about the same.

## Target

Glidepath does not propose a personal target. 53 is labelled as the general limit until the user enters what was agreed with the care team. That target is the HbA1c target on the Controles screen; there is one record for both.
