# Twee horloges naast elkaar

Elke meting houdt haar eigen merk en bron. De keuze welke meting telt, staat daar los van en is altijd terug te draaien. Besluit: [ADR 0004](adr/0004-wearable-providers.md). Per merk: [Garmin](garmin.md) en [Suunto](suunto.md).

## Welke meting telt

| Wat | Regel |
| --- | --- |
| Dag | Eén horloge per lokale dag. Het hoofdhorloge gaat voor, tenzij het minder dan de helft zag van de uren met hartslag van het andere |
| Nacht | Eén horloge per datum van wakker worden, met dezelfde regel op slaapduur |
| Training | Twee opnames van verschillende merken zijn één training als minstens de helft van de kortste samenvalt. Trainingen na elkaar blijven twee |
| Twijfel | Minder overlap: het blijven twee trainingen tot jij kiest. Je keuze blijft gelden na een volgende import |

Bij één training op twee horloges telt de opname waar jij iets aan koppelde, dan die met hartslag, dan die van het hoofdhorloge. Een kort stuk vervangt nooit een training die meer dan twee keer zo lang is. De andere opname blijft bewaard.

Het hoofdhorloge is Suunto tot je iets anders kiest, vanaf een datum of voor alles. Zonder tweede merk verandert er niets.

## Wat nooit wordt gemengd

- Dagtotalen van twee horloges worden nooit opgeteld.
- HRV, hartslag in de nacht, slaapkwaliteit en VO2max worden alleen gemiddeld en vergeleken binnen het nieuwste merk in de periode. Er staat bij hoeveel nachten van het andere merk niet meetellen. Slaapduur en stappen lopen wel door.
- Waarden van één merk, zoals Body Battery of Suunto-resources, staan met hun merk in `wearable_metric` en `wearable_sample`, of in hun eigen kolommen.

## Opslag

| Tabel | Inhoud |
| --- | --- |
| `activity_all`, `sleep_session_all`, `daily_wellness_all`, `wellness_hour_all`, `wellness_hr_sample_all`, `watch_sample_all` | Alle rijen van alle merken, met `provider` en `active` of `duplicate_of` |
| `activity`, `sleep_session`, enzovoort | Views met alleen wat telt. Alle analyses lezen deze. `sleep_session` bevat ook slaap die je zelf invulde, zie [journal.md](journal.md) |
| `wearable_metric`, `wearable_sample` | Eigen waarden per merk, per dag of moment |
| `wearable_dataset` | Voortgang en status per soort |
| `watch_choice`, `watch_day`, `activity_pair` | Hoofdhorloge, uitkomst per dag of nacht, en beslissingen over trainingen |
| `activity_file` | Gelezen of bewaarde trainingsbestanden |
| `wearable_event` | Koppelen, vervangen, ontkoppelen en verwijderen, zonder sleutel |

De keuze wordt opnieuw berekend na elke import, elke keuze en elke verwijdering (`src/wearables/resolve.ts`). Een view legt zijn kolommen vast: maak hem opnieuw na een `ALTER TABLE`.

## Voor een assistent

Verwijzingen naar trainingen zijn `suunto:<nummer>` of `garmin:<nummer>`. Het nummer beslist, dus oude verwijzingen en bewaarde onderzoeken blijven werken. `end_date` telt niet mee. Voorbeelden met verzonnen gegevens:

```json
{ "name": "get_wearable_daily_metrics", "arguments": { "start_date": "2026-12-11", "end_date": "2026-12-12", "metrics": ["body_battery_max"] } }
{ "date": "2026-12-11", "provider": "garmin", "metric": "body_battery_max", "value": 90, "unit": "0-100", "estimated": true }

{ "name": "get_wearable_activity_sources", "arguments": { "workout_ref": "suunto:1" } }
[ { "ref": "suunto:1", "provider": "suunto", "counts": true, "decidedBy": null },
  { "ref": "garmin:2", "provider": "garmin", "counts": false, "sharedPart": 0.95, "decidedBy": "overlap" } ]
```

Nieuw zijn `get_wearable_capabilities`, `get_wearable_source_status`, `get_wearable_daily_metrics`, `get_wearable_metric_samples` en `get_wearable_activity_sources`. Bestaande functies voor training, slaap, herstel, HRV en hartslag hebben een filter `provider`; `get_workout_history` en `get_workout_details` ook `include_sources`. De toestemming per soort gegevens blijft gelden: wie alleen herstel deelt, deelt geen hartslag of voeding van Garmin.

## Een merk toevoegen

Voeg het toe in `src/wearables/providers.ts`, schrijf een mapper naar de vorm in `garmin/map.ts` en sla op in de `_all`-tabellen. Daarna `resolveWatches` aanroepen. Analyses, schermen en MCP lezen de views en hoeven niet te veranderen, behalve voor nieuwe eigen waarden in `metrics.ts`.
