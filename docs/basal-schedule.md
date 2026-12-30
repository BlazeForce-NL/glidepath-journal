# Langwerkende insuline: vast schema

Voor wie elke dag op een vast tijdstip dezelfde dosis langwerkende insuline neemt, kan Glidepath die automatisch loggen.
Code: `src/basal-schedule.ts`, scherm: een rij in de kaart "Klopt dit?" op Vandaag (`public/js/views/basal.js`, `proposal-inbox.js`), instelling in Instellingen.

## Keuze (2026-12-19)

Automatisch loggen, maar zichtbaar als "automatisch, nog bevestigen" tot de gebruiker antwoordt. Reden: een vergeten
prik moet zichtbaar blijven; het logboek mag niet "gezet" zeggen als dat niet zo is.

From MCP 1.7 onwards, only explicitly confirmed scheduled injections count towards confirmed totals.
See [personal insulin and mealtime logging](personal-insulin.md).

## Gedrag

- Instelling `basalSchedule`: aan/uit, insulinesoort (alleen `use_kind = basal`), eenheden, tijdstip.
  Aanzetten bewaart `sinceUtc`: alleen doses die daarna gepland staan worden gelogd, nooit geschiedenis.
- Na het tijdstip maakt `reconcileBasal` een `log_entry` (moment "Voor slapen") en een rij in `basal_day`
  met status `auto`. Dat gebeurt elke 5 minuten in de server, na een upload en bij het ophalen van de avondkaart.
  Maximaal de laatste 7 dagen; idempotent.
- De rij staat altijd bovenaan die kaart, nooit in "Nog …", en verschijnt vanaf 20.00 uur tot middernacht in de tijdzone van het schema.
  Bij een open scherm werkt de rij zichzelf bij. De planning, het logboek en de tegel Insuline blijven actief.
- Use “Ja, gezet” to confirm or “Aanpassen” to open the logbook. Confirm explicitly in the editor.
  Saving a note alone leaves the day pending. The cross and then “Niet gezet” skips the day. “Nu gezet” records early administration.
- Verwijderen in het logboek = niet gezet; de dag wordt niet opnieuw gevuld.
- Dosis wijzigen in Instellingen geldt alleen voor nieuwe dagen.

## Libre-app (geen dubbeltelling)

De dosis kan ook in de Libre-app staan. Een Libre-regel met langwerkende insuline binnen 4 uur rond het
tijdstip gaat voor, zolang "KH en insuline uit de Libre-app meetellen" aan staat:
- nog niets gelogd: Glidepath voegt niets toe (status `libre`);
- automatische dosis nog niet bevestigd: die wordt verwijderd (status `libre`);
- Already confirmed records keep their own time, amount and identity. Competing observations within four hours are flagged for review and excluded from confirmed totals. Existing explicit links remain intact.

When Libre is excluded, an automatic record remains pending until confirmed.

## Grenzen

Geen meldingen of herinneringen (de app begint geen gesprekken) en geen doseeradvies: Glidepath logt alleen
wat de gebruiker instelt. Een periode die definitief is verwijderd wordt niet opnieuw gevuld; `basal_day` gaat mee
in export en verwijderen.

## Controle samen met de tijdlijn

The insulin tile shows pending amounts separately from the confirmed total.
Dit bedrag volgt het gekozen venster. Een open registratie van gisteren kan nog in de kaart staan
terwijl de cijfers voor Alleen vandaag die registratie uitsluiten.

Een handmatige registratie van dezelfde langwerkende soort binnen vier uur van het geplande tijdstip
voorkomt dat er ook een automatische regel wordt aangemaakt. De handmatige regel houdt zijn eigen tijd
en inhoud. Een eerdere Libre-registratie die meetelt, vervangt de knop Nu gezet al vóór het vaste tijdstip.
Een verouderd scherm kan geen bevestigde registratie meer overslaan. Bij gewijzigde gegevens eerst vernieuwen.
