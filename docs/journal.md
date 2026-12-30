# Health entries in Logboek

The single `#/logboek` timeline joins personal health entries and events by the journal id.
Date, time and text are never a substitute for that id. Separate entries in the same minute stay
separate. The logbook and journal APIs retain their own identifiers and write semantics.

Use the date and period controls to review one day, 7, 30, 90 or 365 days. Under a multi-day period,
**Gezondheid over deze periode** contains the weight chart and health summary. Open **Meer opties**
and **Toon verwijderde regels** to restore health records. Other logbook entries have a short undo window.
Legacy `#/dagboek?edit=…` links use `journalEdit` so they cannot open a different logbook entry.

Backlog: US-015 (symptoms and wellbeing), US-016/US-034 (weight), US-017 (correct past entries).

## What it holds

| Kind | Values | Text |
|---|---|---|
| `weight` | `weightKg` 25-300, required | optional |
| `wellbeing` | `score` 1-5 required (1 = slecht, 5 = heel goed), `energy` 1-5 optional | optional |
| `symptom`, `stress` | `severity` 1-5 optional | required |
| `note` | none, or for a named period `intervalEndUtc` and optional `intervalNote` | required; at most 80 characters for a period |
| `meal`, `insulin` | `carbsG`; `insulinUnits`, `insulinType` | required (only via the assistant; in the app these go through the Logboek) |

One rule set (`validateData` in `src/journal.ts`) serves both the app and the MCP tool `propose_journal_entry`.
Values that do not belong to the kind are refused, text in a number field is refused (never silently dropped).

The assistant can propose a named period, such as a shower, with `kind: "note"`, `occurred_at` as the start, `ended_at` as
the end and optionally `remark`. The rules are those of **Tijdvak benoemen** in the app (`parseInterval`): the end has passed, at most
48 hours. After confirmation it is the same kind of entry. `list_journal` shows the end as `end` in local time.

### Sleep the watch missed

A named period called exactly `Slaap`, `Slapen`, `Geslapen`, `Sleep`, `Sleeping` or `Slept` counts as sleep; `Dutje`, `Middagdutje`, `Powernap` and
`Nap` count as a nap (`src/manual-sleep.ts`). Other names, such as "Slecht geslapen", stay a note.

- The view `sleep_session` adds these periods to the watch blocks when it is read. Nothing is copied: an edit, delete or restore counts at once,
  and `sleep_session_all` keeps only what a watch delivered. The Suunto sync status and a question for one brand leave them out.
- Only time the watch has no sleep for is added, so nothing counts twice. If the watch delivers that block later, the watch replaces it.
- The provider is `manual` and the reference is that of the journal entry. Heart rate, HRV, stages and the sleep score stay those of the watch blocks.
  Results carry the added part (`manualMin`, `manualHours`) and the screens show it.
- The period belongs to the date of waking up. A gap of at most two minutes next to a typed time is rounding, not an interruption.
- These periods are no longer also a circumstance (factor) of the night.

The view uses the SQL function `gp_local_date`. A connection made outside `openDb` must call `registerSleepFunctions` before reading it.

Proposals are confirmed one by one on Vandaag or in Gegevens (`public/js/views/proposal-inbox.js`, together with [food](food-mcp.md)).
There is no "confirm all". Browser check with synthetic data: `scripts/synthetic-proposal-inbox.mjs`.

## Sources and provenance

- `source = 'app'`: recorded in the app and visible in `#/logboek`.
- `source = 'mcp_proposal'`: proposed by the assistant and confirmed in the app. The proposal row stays unchanged,
  also after a correction of the entry.

## Corrections never lose the original

- Every edit, delete and restore writes the version before it to `journal_revision` (`before_json`).
- Delete hides the entry (`deleted_at`) everywhere: screens, totals, Momenten, the dose helper's recent insulin
  and the assistant's `list_journal`. It can be restored. Removing data for good is the privacy route (GP-031),
  not this.
- The export includes `journal_revision`.

## What counts where

- Weight, blood pressure and wellbeing appear in Logboek without a glucose reaction. They stay out of Momenten.
- Weight per day = the last weighing of that local day. Changes compare the last value with a weighing about
  7 or 30 days earlier (up to 7 days older); without one the change is shown as unknown, never estimated.

## API

`GET /api/v1/journal?from&to[&kind=a,b][&deleted=1]` (entries + weight summary), `GET /api/v1/journal/:id`
(entry + history), `POST /api/v1/journal`, `PUT /api/v1/journal/:id`, `DELETE /api/v1/journal/:id`,
`POST /api/v1/journal/:id/restore` (the app passes `{undo: deletedAt}` to detect stale restores). Writes need the usual action header and same origin.

## Not built (yet)

- Trends of wellbeing or symptoms against glucose, sleep or training (E07); only counts and averages for now.
- Weight goals (E08): target weight and body composition are on the Lichaam screen (docs/body.md).
- Revision history for Logboek rows (`log_entry`); those keep their meal and insulin snapshots (GP-004) but an
  edit overwrites the other fields.
