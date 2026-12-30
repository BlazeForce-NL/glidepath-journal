# Deleting data for good (US-003, review GP-031)

Screen Gegevens → "Wat zou er weg moeten voor een periode?" → Overzicht tonen → Definitief verwijderen.

## Safety

- First a read-only preview (what, how many rows, which original files, what stays, copies outside Glidepath).
- The user types the period as shown (`2026-12-11 t/m 2026-12-11`); the server checks the same phrase. A request
  without it, or with the phrase of another period, is refused. Writes need the action header and same origin.
- At most 400 days per request.
- Database changes happen in one transaction; original files are removed only after the commit.

## What is deleted for [from, to)

Glucose readings, workouts with heart rate and other streams, sleep that started in the period, Suunto day
and hour values, Logboek rows (also rows attached to a Libre row of the period), Dagboek entries with their
earlier versions, assistant proposals, and every original source row of the period (also LibreView rows
without a table of their own, such as strip glucose).

## What is not deleted

- Reference data, settings, access (apps and tokens), the assistant audit log (no values).
- An original import file that also holds other days. The deleted days remain in that file; the result
  says which files. A file with only data of the period is removed and marked (`import_job.raw_deleted_at`),
  so `verify-backup` does not report it as missing.
- Backups, LibreView, Suunto and conversations with the assistant: outside Glidepath's reach.

## Tombstone

The period is stored in `deleted_period` (dates, time, counts; no values). From then on the LibreView and
Suunto file importers, LibreLinkUp and the Suunto sync skip everything inside it and report the number as
`skippedDeleted`. To allow data back in a period, that row must be removed by hand (no screen for it).
