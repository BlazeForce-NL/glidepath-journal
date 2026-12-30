# Lichaam (body measurements)

Screen `#/lichaam` (menu Logboek > Lichaam). Weight, body composition, profile and blood pressure.

## Data

- A weighing stays a journal entry of kind `weight`. Optional values live in the same `data_json`
  (`BODY_FIELDS` in `src/body.ts`): fat %, fat mass, subcutaneous and visceral fat, fat-free mass, muscle,
  skeletal muscle (kg and %), bone, protein (% and kg), water (% and kg), ECW/ICW, BMR, metabolic age, phase
  angle, waist and hip, heart rate and cardiac index from the scale, and segmental muscle/fat (arms, legs,
  trunk) from a professional analysis. Plus `device` (free text, max 40), e.g. "Weegschaal thuis".
- Blood pressure is the journal kind `blood_pressure`: `systolic`, `diastolic` (whole mmHg, required,
  diastolic < systolic), `pulse`, `arm`. Migration 20 rebuilds `journal_proposal` for its CHECK constraint.
- Both are states, not moments: they stay out of Momenten and the logbook moment list.
- Corrections, deletes, restore, the export and assistant proposals work as for every journal entry.
  The Dagboek editor for weight only changes the weight and keeps the other values.

## Profile

Setting `profile` (`birthDate`, `heightCm`, `sex`, `targetWeightKg`), all optional. Age is worked out from the
birth date on the day of each measurement. Height gives BMI, FFMI, limb muscle index, waist-to-height and the
healthy weight range (BMI 18.5-24.9). The assistant tool returns age, not the birth date.

## Derived values

Computed in `derive()`, never stored, so a correction cannot leave a stale value: BMI, fat mass / fat %, fat-free
mass, protein and water kg/%, muscle share, FFMI, limb muscle and SMI, ECW/TBW, waist/height, waist/hip. A
measured value always wins over a derived one; the API lists which keys were derived.

## Indicative statuses

Only where a known adult reference exists: BMI (WHO), body fat by sex and age (Gallagher et al. 2000),
visceral fat (Tanita rating, 1-12 healthy; other brands may use their own scale), waist-to-height (< 0.5),
metabolic age vs age, blood pressure per ESC 2024 (< 120/70 not raised, up to 139/89 raised, from 140/90
hypertension range). Not a diagnosis; the screen says so.

## Devices

Bio-impedance differs between devices, hydration and time of day. Composition changes are compared only with
the previous measurement of the same device; the trend chart filters per device. Weight is compared across all.

## Getting values in

1. Form with grouped fields (only weight required).
2. Paste text copied from a screenshot (iPhone Live Text) or report: `public/js/body-parse.js` finds NL/EN labels
   on the device; nothing is sent. The user checks the fields before saving.
3. Quick log type "Gewicht" (weight only, last used device).
4. The assistant: `propose_journal_entry` takes `device`, `body` {...} and `systolic`/`diastolic`/`pulse`;
   the user confirms in the app. `get_body_measurements` reads measurements and blood pressure.

## API

`GET /api/v1/body?from&to` (default last 365 days): profile with age, healthy weight, measurements (values,
derived keys, statuses), latest, previous of the same device, previous weight, devices, blood pressure
readings and average. Writes go through `/api/v1/journal`.
