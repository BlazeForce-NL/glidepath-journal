# Broncontrole · Libre en horloges

Garmin krijgt dezelfde controles op zijn eigen rijen, met bronnen die met `garmin_` beginnen. Zie [wearables.md](wearables.md).

Scherm **Gegevens → Broncontrole** (`#/broncontrole`). Code: `src/sources/`, scherm `public/js/views/source-check.js`. Roadmap: GP-INT-02.

De controle leest alleen. Ze past geen meting aan, vult niets aan en verwijdert niets. Een bevinding zegt wat niet past en welke analyses de gegevens gebruiken. Verbeteren gebeurt in de bron, met een nieuwe import.

## Wat wordt gecontroleerd

| Regel | Ernst | Wanneer |
| --- | --- | --- |
| glucose_absent | info | 12 uur of langer geen enkele meting. Niet gedragen, niet gestart of niet geïmporteerd is niet te onderscheiden |
| glucose_gaps | info of warning | Kwartieren zonder meting. Warning als de dag onbruikbaar wordt: minder dan 80% of een gat langer dan 45 minuten, dezelfde grens als de analyses |
| glucose_conflict | warning | Twee bronnen geven op één moment een andere waarde. De bestaande voorrangsregel blijft gelden |
| glucose_duplicate | info | Zelfde reeks, moment en waarde. Dezelfde waarde uit twee bronnen is normaal en telt niet |
| glucose_range | warning | Buiten 2,2 tot 27,8 mmol/L |
| glucose_unit | error | Opgeslagen waarde past niet bij waarde en eenheid uit de bron |
| glucose_time | error | In de toekomst, of een ander moment dan de lokale tijd in de bron |
| workout_overlap | warning | Twee trainingen delen minstens 5 minuten en de helft van de kortste. Een korte duik binnen snorkelen telt dus niet |
| workout_without_hr | warning | Geen hartslag. De belasting is onbekend, niet nul |
| workout_hr_partial | info | Hartslag voor minder dan 80%, of een gat van meer dan 5 minuten |
| workout_hr_count | error | Ander aantal metingen opgeslagen dan de training noemt |
| workout_hr_mismatch | warning | Gemiddelden verschillen meer dan 8 slagen, alleen bij een complete opname |
| workout_time | error of warning | Actieve tijd langer dan totale tijd, of hartslag buiten de training |
| workout_distance | warning | Meer dan 300 meter en 5% verschil |
| sleep_missing | info | Geen nacht na de eerste ontvangen nacht. De laatste 36 uur tellen niet |
| sleep_overlap, sleep_time | warning | Overlappende blokken, onmogelijke duur of verkeerde dag |
| import_problem | info of warning | Geweigerde regels of een mislukte import |
| source_stale | warning | Alleen als de automatische koppeling aanstaat: 2 uur voor LibreLinkUp, 48 uur voor Suunto en Garmin |

Vandaag wordt niet beoordeeld. Dagen volgen de lokale klok en hebben dus 92, 96 of 100 kwartieren. Wat je definitief hebt verwijderd, telt niet als ontbrekend. Verhoog `AUDIT_VERSION` als een regel verandert.

## Bevindingen

Eén probleem is één regel, ook als het vaker wordt gevonden. **Open** is gevonden, **weggelegd** is door jou bekeken en **opgelost** is niet meer gevonden. Weggelegd blijft weg zolang de gegevens gelijk zijn. Verandert het bewijs, dan gaat de bevinding weer open. Alle overgangen staan in het verloop. Mislukt een controle, dan verandert er geen bevinding en meldt het scherm dat.

De eerste controle gaat over alles. Daarna elke dag de laatste twee weken en elke week alles, op het uurwerk van de server. De planning staat standaard aan, omdat ze niets naar buiten stuurt en geen meting wijzigt. Uitzetten kan bij Instellingen → Libre- en Suunto-gegevens automatisch controleren. Er is geen melding buiten het scherm.

## Inventaris

Per bron: periode, aantal, dagen met gegevens, langste stilte en bekend ritme. Zonder vast ritme is er geen percentage. Per dag zijn er vijf toestanden: `recorded`, `nothing_received` (oorzaak onbekend), `not_started`, `open_day` en `future`. Meer metingen in één tijdvak geven nooit meer dan 100%.

## API en MCP

App, alleen voor de eigenaar: `GET /api/v1/sources`, `/sources/issues?state=`, `/sources/issues/:id` (verloop), `/sources/days?from&to` (maximaal 92 dagen), `POST /sources/audit` en `POST /sources/issues/:id` met `state` known of open en een optionele `reason`.

MCP, alleen lezen, voor verbindingen met volledige gezondheidstoegang: `get_source_inventory`, `get_source_days`, `get_source_issues`. Een assistent kan geen controle starten en niets wegleggen. `issue:ID` is bruikbaar als bron in een onderzoeksvraag of bevinding.

## Grenzen

- Vergelijkt met wat in GlidePath staat, niet met LibreView of Suunto zelf. Een training die nooit binnenkwam, is niet te zien.
- Vermogen en tempo worden niet apart gecontroleerd.
- Een bevinding maakt een opgeslagen analyse niet vanzelf verouderd. Dat gebeurt als de meting zelf verandert.

## Testen

`node --test test/sources.test.ts` (fictieve gegevens, ook 2.129 van 2.202 kwartieren met zes gaten) en `node scripts/synthetic-source-check.mjs` voor de schermen. Zet `PLAYWRIGHT_MODULE` en eventueel `GP_SCREENSHOTS`.
