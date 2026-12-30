# Plannen via ChatGPT

## Eén gesprek

Onder **Plannen via ChatGPT** kun je je profiel en doelen bespreken, de maandcheck doen, trainingen inplannen of je week evalueren. De startvragen bevatten geen profielantwoorden of meetwaarden. Met **Startvraag kopiëren** bepaal je zelf welk gesprek je opent.

Wanneer de [maandcheck](athlete.md) aan de beurt is, staat **Maandelijkse profielcontrole** alvast geselecteerd. ChatGPT kan tijdens de dagstart of een gesprek de gegevens met je doornemen. Bevestig de controle of stel die zeven dagen uit in de app of via een expliciet voorstel in de chat. De intake geeft de actuele status in `context.profileReview` en de link in `context.openProfileReview`. Een akkoord op een training of weekdoel staat los van deze controle.

Open in GlidePath **Sport → Coach → Plannen via ChatGPT**. De volledige koppeling moet actief zijn en beide opties bij **Delen met ChatGPT** moeten aanstaan. Kies **Opslaan via ChatGPT aanzetten** en bevestig de koppeling. Kies desgewenst ook **Profielwijzigingen toestaan**. Je kunt dit apart uitzetten met behoud van plannen via ChatGPT. Vernieuw de tools in ChatGPT. Laat ChatGPT bij wijzigingen altijd om toestemming vragen.

Begin bijvoorbeeld met “Bekijk mijn doelen en plan de komende vier weken elke dinsdag en vrijdag 30 minuten wandelen. Vraag wat je nog moet weten.” De coach leest de bestaande afspraken, stelt één vraag tegelijk en toont het voorstel met de datums, de te volgen maat en de geplande momenten. Je kunt eerst iets wijzigen. Geef pas akkoord op de juiste versie. De knop **Startvraag kopiëren** kopieert een voorbeeld zonder persoonlijke gegevens.

Controleer de uitkomst via **Sport → Coach**. Je kunt daar de planning en de doelen ook zelf blijven bewerken. Medische instellingen, medicatie, glucosegrenzen, losse metingen, experimentele voorspellingen, het verwijderen van gegevens en het registreren van voltooide trainingen vallen buiten deze functie.

## MCP-contract

De intake geeft in `context.profileProgress` dezelfde [vijf onderdelen](athlete.md) als de dagstart en in `context.openProfile` een directe link naar het formulier. De coach vraagt alleen relevante ontbrekende informatie uit, met één voorbeeld per vraag. Lees de huidige waarden in `get_daily_coaching_context.athlete`. Bij aparte toestemming zijn `get_capabilities.profileWriteEnabled` en `context.profileWriteEnabled` waar. `context.writableProfileFields` geeft de toegestane velden. Zonder toestemming ontbreekt de profieloptie ook in het invoerschema.

| Functie | Invoer | Resultaat |
| --- | --- | --- |
| `prepare_coaching_changes` | `{}` voor de intake of lijsten `goals`, `plans` en/of `agreements`, optioneel `profile` en `profileReview` na aparte toestemming | `status`, `context`, `questions`, `unchangedRefs`, `summary`, `previewId` en `expiresAt`. Bij intake, ontbrekende informatie of een ongewijzigd voorstel blijft de sleutel leeg. |
| `save_coaching_changes` | `previewId`, exact dezelfde `summary` en `confirmed` gelijk aan true na akkoord | `status` saved, `savedRefs`, `savedAt` en `openCoach`. Lees de betreffende gegevens terug. |

- De intake toont maximaal 12 lopende of geplande doelen en 24 trainingen in de komende 28 dagen. Gebruik voor andere periodes `get_coaching_goals`, `get_coaching_checkins`, `get_coaching_review` en `get_training_plan`. De einddatum van een leesvenster is exclusief.
- Een doel bevat `agreement`, `metric` en `target`. Mogelijke eenheden zijn dagen per week met nagekomen afspraak (habit), trainingen (sessions), minuten (minutes), kilometer (distance), gemiddeld stappen per dag (steps) of uren slaap per nacht (sleep). Optioneel zijn `title`, `priority`, `sport` uit de activiteitenlijst, `why`, `constraints`, `fallback`, `start`, `until` inclusief en `review`. Een nieuw doel krijgt standaard vier weken vanaf vandaag, evaluatie op de zevende dag of eerder bij een korter doel. Gebruik `goalRef` om specifieke velden te wijzigen.
- Een training bevat lokale `date`, `sport` en `minutes`. Optioneel zijn `time`, `intensity`, `goal` en voor nieuwe trainingen `repeatWeeks` van 1 t/m 8. Gebruik `planRef` voor een wijziging. Standaard zijn er geen herhalingen. Lopende proeven, gekoppelde evaluaties en dubbelzinnige tijden bij een klokwissel worden geweigerd.
- Een gemelde afspraak bevat `goalRef`, `status` (done, partial of skipped), eventueel `date` en `reflection`. Zonder datum geldt vandaag. Gebruik dit alleen voor wat de gebruiker zelf meldt. Het is geen externe agenda-uitnodiging.
- `profile` bevat alleen gewijzigde waarden van het huidige profiel. Weggelaten velden blijven staan. Lege waarden, verwijderingen, datum en verwijzingen zijn uitgesloten. Bij een eerste profiel geldt vandaag. Een bestaand profiel behoudt zijn datum. Tekstvelden zijn `sports`, `equipment`, `availableDays`, `limitations`, `aerobicGoal`, `muscleGoal`, `recoveryGoal`, `otherGoal` en `agreedGlucoseGoal` (uitsluitend een zelf gemelde afspraak, zonder effect op de glucosegrenzen). Maximaal 300 tekens per veld.
- `maxHr`, `thresholdHr` en `zone1` t/m `zone5` zijn gehele aantallen slagen per minuut van 20 tot 260. De vijf ondergrenzen moeten samen oplopen en binnen de opgegeven maximale hartslag blijven. De coach verzint geen ontbrekende waarden.
- Gebruik `profileReview` alleen na het bespreken van het profiel. `confirm` bevestigt de maandcheck van vandaag, `later` stelt een openstaande check zeven dagen uit. Een normale wijziging heeft geen invloed op de bevestiging. Het voorstel toont de beslissing apart. Een gewijzigde profielversie of gewijzigd actief doel maakt een openstaand controlevoorstel ongeldig.
- Per voorstel maximaal 5 doelen, 7 terugmeldingen, 8 planningsregels, 24 trainingen na herhaling en 3600 tekens samenvatting. De formele schema’s staan in [de invoercontrole](../src/coaching-chat.ts) en [de tools](../src/mcp/coach-actions.ts).

## Toestemming en controle

Een nieuw of opnieuw gekoppeld account begint met alleen lezen. Alleen een eigenaar met één volledige ChatGPT-koppeling kan via de afgeschermde app het opslaan aanzetten. Beide keuzes volgen de normale vernieuwing van deze verbinding. Een wijziging van de profieltoestemming maakt openstaande voorstellen ongeldig. Intrekken, opnieuw koppelen en het uitzetten van een van de leesopties beëindigen de schrijftoestemming. Een voorstel hoort bij de specifieke toestemming. Een andere assistent of verbinding kan het niet opslaan.

De analysefuncties blijven ongewijzigd. Het voorbereiden wijzigt geen dossiergegevens. Alleen het laatste voorstel blijft maximaal 15 minuten in het werkgeheugen van het serverproces. Bij herstart moet het opnieuw worden gemaakt. Het opslagverzoek is een schrijfactie met zichtbare samenvatting. De server controleert voorstel, inhoud, toestemming, vervaltijd, bevestigingsveld en versies opnieuw. De server ontvangt geen gesprekstekst als bewijs van een menselijke bevestiging. Daarom zijn de bevestigingsinstellingen van ChatGPT belangrijk.

Alle onderdelen worden in één transactie verwerkt. Bij een conflict wordt niets opgeslagen. Een herhaling met dezelfde sleutel geeft binnen de geldigheidsduur het eerste ontvangstbewijs terug. Het toegangslog bevat de functienaam, uitkomst en aantallen zonder voorsteltekst of invoerwaarden. Het logboek en de trainingstabellen blijven de oorspronkelijke bron voor analyses en export.
