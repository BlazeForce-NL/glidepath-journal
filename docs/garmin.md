# Garmin Connect Personal API

GlidePath haalt Garmin-gegevens op via de officiële [Garmin Connect Personal API](https://connect.garmin.com/app/settings/personalApiToken), naast Suunto. Alleen lezen, alleen voor persoonlijk en niet-commercieel gebruik. Er is geen aparte Garmin MCP-server: een assistent leest alleen de database van GlidePath. Hoe twee horloges samengaan, staat in [wearables.md](wearables.md).

De koppeling is getest met verzonnen antwoorden in de vorm die Garmin beschrijft. Er is nog geen echte sleutel gebruikt.

## Aanzetten

1. Maak een back-up. De eerste start van deze versie zet de tabellen om, ook als Garmin uit blijft. Zie *Terugdraaien*.
2. Zet in de serverinstellingen `GLIDEPATH_GARMIN=on`. Standaard staat het uit en gebeurt er niets.
3. Open **Instellingen > Garmin**. Maak via de link een sleutel aan bij Garmin en kies de geldigheid (30, 90, 180 of 365 dagen).
4. Plak de sleutel in GlidePath, kies hoe ver terug je wilt (standaard 90 dagen) en bevestig dat een assistent met toegang deze gegevens ook kan lezen.

Vul de sleutel nooit in bij een chat of assistent.

| Instelling | Standaard | Betekenis |
| --- | --- | --- |
| `GLIDEPATH_GARMIN` | `off` | `on` zet de koppeling en het scherm aan |
| `GLIDEPATH_GARMIN_INTERVAL_MIN` | `60` | Minuten tussen twee rondes, 30 tot 1440 |
| `GLIDEPATH_GARMIN_KEY` | leeg | Sleutel als serversecret. Gaat voor op het scherm en wordt nooit gekopieerd. Zelf invullen in Instellingen is de gewone weg |
| `GLIDEPATH_LLU_KEY_DIR` | – | Bestaande map buiten de gegevens, waarin ook `garmin.key` komt |

Nodig: een publiek https-adres, precies één toegestane eigenaar achter Cloudflare Access en de sleutelmap op een ander volume dan de gegevens. Ontbreekt iets, dan weigert het scherm de koppeling.

## De sleutel

- De sleutel gaat één keer naar de server, wordt bij Garmin gecontroleerd en versleuteld bewaard in `garmin.enc` (AES-256-GCM). De sleutel daarvan staat op het andere volume.
- Het token van Garmin geldt 24 uur en wordt op tijd vernieuwd. Bij een weigering volgt één nieuwe poging, daarna pauzeert de koppeling met uitleg.
- Sleutel en token staan niet in de database, logs, export, foutmeldingen, het scherm of MCP. Het scherm toont alleen puntjes.
- **Vervangen:** maak bij Garmin een nieuwe, kies *Nieuwe sleutel* in GlidePath en verwijder daarna de oude bij Garmin. Hoort de sleutel bij een ander account, dan vraagt GlidePath eerst om bevestiging.
- **Ontkoppelen** stopt een lopende ronde en verwijdert de sleutel van de server. Je geschiedenis blijft. Verwijder de sleutel ook bij Garmin: GlidePath kan dat niet voor je doen.
- **Gegevens verwijderen** kan daarna apart, door `Garmin` te typen. Suunto, logboek en glucose blijven staan. Oude back-ups bevatten de gegevens nog tot ze verlopen.

## Ophalen

- Eén ronde per uur, één aanvraag tegelijk, hooguit ongeveer 90 aanvragen en 4 minuten per ronde. Garmin publiceert geen vaste limiet; dit is een eigen, voorzichtige keuze.
- Elke ronde haalt eerst de laatste dagen op en eens per dag de laatste 7 dagen opnieuw, zodat late synchronisaties en correcties binnenkomen. Daarna volgt een stuk geschiedenis. Zolang er geschiedenis over is, volgt de volgende ronde sneller.
- Na elk opgeslagen stuk staat vast hoe ver een soort is. Na een herstart gaat het daar verder. Twee processen halen nooit tegelijk op.
- Bij 429 stopt de hele ronde tot het moment dat Garmin noemt. Serverfouten worden twee keer herhaald. Een geweigerde soort houdt de rest niet tegen.
- Een lege of mislukte ronde verwijdert nooit iets. Hetzelfde antwoord twee keer verandert niets, een correctie in Garmin vervangt de oude waarde.
- Een periode die je in GlidePath definitief verwijderde, komt niet terug.
- Verwijder je iets in Garmin zelf, dan blijft het in GlidePath staan.

## Wat er wel en niet is

Versie van deze lijst: `src/wearables/capabilities.ts`. *Bij jou* vult zich na het koppelen, in Instellingen en in `get_wearable_capabilities`.

| Soort | Onderbouwing | Aanvraag | Eenheden | Met echt account |
| --- | --- | --- | --- | --- |
| daily | beschreven, getest met verzonnen gegevens | `GET /usersummary-service/v2/dailysummaries` | steps, kcal, m, ms to s, bpm, ml | nog niet getest |
| activities | beschreven, getest met verzonnen gegevens | `GET /activitylist-service/activities/search/activities` | m, s, m/s to km/h, kcal, bpm | nog niet getest |
| files | beschreven, getest met verzonnen gegevens | `GET /download-service/files/activity/{id}` | FIT SDK units | nog niet getest |
| sleep | beschreven, getest met verzonnen gegevens | `GET /sleep-service/sleep/dailySleepSummariesByDate` | s, bpm, 0-100 | nog niet getest |
| heart_rate | beschreven, getest met verzonnen gegevens | `GET /wellness-service/wellness/dailyHeartRate` | bpm, about every 2 minutes | nog niet getest |
| hrv | beschreven, getest met verzonnen gegevens | `GET /hrv-service/hrv/{date}` | ms | nog niet getest |
| body_battery | beschreven, getest met verzonnen gegevens | `GET /wellness-service/wellness/bodyBattery/reports/daily` | 0-100 | nog niet getest |
| vo2max | alleen de aanvraag beschreven | `GET /metrics-service/metrics/maxmet/daily/{from}/{to}` | ml/kg/min | nog niet getest |
| zones | beschreven, getest met verzonnen gegevens | `GET /biometric-service/heartRateZones/v2` | bpm floors per sport | nog niet getest |
| weight | beschreven, getest met verzonnen gegevens | `GET /weight-service/weight/range/{from}/{to}` | kg or g, recognised by size; % | nog niet getest |
| fitness_age | beschreven, getest met verzonnen gegevens | `GET /fitnessage-service/fitnessage/v2/{date}` | years | nog niet getest |
| spo2 | beschreven, getest met verzonnen gegevens | `GET /wellness-service/wellness/daily/spo2acclimation/{date}` | % | nog niet getest |
| food | beschreven, getest met verzonnen gegevens | `GET /nutrition-service/food/logs/{date}` | kcal, g | nog niet getest |
| weight_goal | beschreven, getest met verzonnen gegevens | `GET /goal-service/goal/user/effective/weightgoal/{from}/{to}` | g to kg | nog niet getest |
| training readiness | niet beschikbaar in de API | – | – | – |
| training status | niet beschikbaar in de API | – | – | – |
| recovery time | niet beschikbaar in de API | – | – | – |
| endurance score | niet beschikbaar in de API | – | – | – |
| race predictor | niet beschikbaar in de API | – | – | – |
| lactate threshold | niet beschikbaar in de API | – | – | – |
| menstrual cycle and pregnancy | bewust niet opgevraagd | – | – | – |
| positions of trainings | bewust niet opgevraagd | – | – | – |

Dat iets in de Garmin-app staat, betekent niet dat de API het geeft.

## Betekenis van waarden

- **Leeg is niet nul.** Geen contact, niet gedragen, niet ondersteund en niet ontvangen blijven leeg. Nul stappen blijft nul. Nul drinken betekent bij Garmin dat er niets is ingevuld, dus onbekend.
- **Body Battery, stress, HRV-status, slaapscore, VO2max en fitnessleeftijd** zijn schattingen van Garmin. Ze staan apart en worden nooit met Suunto gemiddeld. Body Battery is iets anders dan Suunto-resources.
- **Voeding en drinken** uit Garmin zijn dagtotalen en tellen nooit op bij je maaltijden in GlidePath. Drinken zegt niets over uitdroging.
- **Gewicht** wordt een gewone meting in het logboek, tenzij hetzelfde gewicht er die dag al staat. Je eigen correctie gaat voor.
- **Hartslagzones** van Garmin staan ernaast ter informatie. Je zones in GlidePath veranderen alleen als je dat zelf doet.

## Bestanden en privacy

- Van een training leest GlidePath het originele FIT-bestand voor hartslag, rondes en reeksen (hooguit 32 MB verpakt, 64 MB uitgepakt en 400.000 metingen). Een beschadigd bestand laat de samenvatting van de training staan.
- Bewaren van het originele bestand is een aparte keuze en gebeurt versleuteld. Daar zitten posities en apparaatnummers in. Zonder die keuze wordt het bestand na het lezen weggegooid.
- Posities, plaatsnamen, accountnaam en serienummers komen niet in de database en niet bij een assistent. Cyclus- en zwangerschapsgegevens worden nooit opgevraagd.
- De FIT-lezer is de officiële `@garmin/fitsdk` onder Garmins eigen [FIT-licentie](https://developer.garmin.com/fit/). Dat is geen open source-licentie: lees die eerst als GlidePath ooit wordt verspreid.

## Problemen

| Melding | Oorzaak en oplossing |
| --- | --- |
| Garmin accepteert deze sleutel niet | Verlopen, verkeerd geplakt of verwijderd. Maak een nieuwe en vul die in |
| Garmin vraagt om te wachten | Limiet bereikt. Gaat vanzelf verder |
| Garmin biedt dit niet aan | Je horloge of account kent deze soort niet. De rest werkt door |
| Garmin stuurde een onbekend antwoord | De vorm wijkt af van de beschrijving. Er is niets opgeslagen. De mapper in `src/wearables/garmin/map.ts` moet worden aangepast |
| Beveiligde opslag niet beschikbaar | Controleer de sleutelmap, het https-adres en of er één eigenaar is |
| Koppeling weg na terugzetten | De sleutelmap zit bewust niet in de back-up. Koppel opnieuw |

## Proef met de echte dienst

Alleen door de eigenaar, op de eigen computer. Het script vraagt elke soort één keer op, bewaart niets en toont alleen aantallen:

```sh
read -rs GLIDEPATH_GARMIN_KEY && export GLIDEPATH_GARMIN_KEY
GLIDEPATH_GARMIN_SMOKE=yes node scripts/garmin-smoke.ts 2026-12-25
unset GLIDEPATH_GARMIN_KEY
```

De schermen met een nagemaakte Garmin: `node scripts/synthetic-garmin.mjs [map voor schermafbeeldingen]`.

## Uitzetten en terugdraaien

- **Pauze:** ontkoppel in Instellingen, of zet `GLIDEPATH_GARMIN=off`. De geschiedenis blijft leesbaar.
- **Alles van Garmin weg:** ontkoppelen, daarna *Garmin-gegevens verwijderen*.
- **Vorige versie van GlidePath:** de database is omgezet naar tabellen per merk. Een oudere versie kan daar niet op schrijven. Zet dan de back-up van vlak voor de update terug. Wat daarna binnenkwam, moet opnieuw worden opgehaald of ingevuld.
