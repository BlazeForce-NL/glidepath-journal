# Inzichten

Open Vandaag → Inzichten. De tijdlijn heeft een gecombineerde en een gesplitste weergave. Kies een nacht, kalenderdag of training. De wijzer toont de echte meettijd per bron. Trainingshartslag per minuut krijgt voorrang op losse horlogemetingen. Een blok van een uur geeft een gemiddelde aan. Tussen slaapblokken blijft ruimte. Diepe slaap is alleen een duur.

## Herkomst en berekening

De beveiligde route GET /api/v1/insights berekent de gekozen dag en 7, 28 of 90 voorafgaande lokale kalenderdagen opnieuw uit de brongegevens. De rapportage bevat de versie van de berekening, het tijdstip, de tijdzone, de grenzen en de laatste ontvangst per bron. De oorspronkelijke meettijd en import blijven gekoppeld. De versie geldt voor alle afleidingen in die respons. Er is geen extra kopie van het medisch dossier. Nieuwe import en correcties werken bij een nieuwe berekening door.

- Alle tijdvensters beginnen inclusief en eindigen exclusief. Lokale middernachten worden afzonderlijk naar UTC omgerekend. Een dag kan 23 of 25 uur duren.
- Vijfminutenmiddeling geldt alleen voor het beeld. Uitersten komen uit de beschikbare metingen. Bij dichte metingen onderbreekt een gat van meer dan zes minuten de eventdetectie. Bij kwartiermetingen is dit twintig minuten. Een gemeten verandering vraagt minstens 1 mmol/L en 10 minuten tussen uitersten. Een omkering van minstens 1 mmol/L start de volgende beweging.
- Voor trends telt ieder kwartier maximaal één keer. Elk slaapblok moet minstens 80% dekking hebben en geen gat boven 45 minuten. Overlap, dutjes en onderbrekingen leveren geen extra slaaptijd op. De eerste en laatste slaapgrens volgen de niet als dutje gemarkeerde Suunto-blokken op de ontwaakdatum. Het klokvenster van 00.00 tot 06.00 blijft apart. Voor de vergelijking rond het einde van het laatste blok zijn vier bezette kwartieren aan beide kanten vereist.
- Persoonlijke uitgangswaarden vragen vijf waarnemingen binnen de voorgaande veertien nachten of de kortere gekozen periode. Het voortschrijdend gemiddelde vraagt minstens vijf van zeven dagen. Dagen met ontbrekende waarden hebben geen punt. Herhaalde maaltijd- en sportgroepen tonen vanaf drie vergelijkbare dagen een mediaan. Alle grenzen zijn beschrijvende analysekeuzes.
- Bij maaltijden komt de startmeting uit de laatste twintig minuten tot en met het eetmoment. Een volgende maaltijd begrenst de observatie tot maximaal vier uur. De primaire piek ligt binnen twee uur. Een tweede piek vraagt een tussendaling en nieuwe stijging van minstens 0,8 mmol/L, elk over minstens een kwartier en minstens dertig minuten tussen pieken. Boven en onder bereik telt alleen de tijd tussen twee opeenvolgende gemeten punten aan dezelfde kant van de grens. Terugkeer vraagt een gemeten waarde binnen 0,5 mmol/L van de start.
- Vergelijk eerdere dagen met hetzelfde recept, dezelfde vastgelegde ingrediënten, dezelfde extra koolhydraten, 80–125% van de portie, dezelfde dagperiode, maximaal drie uur tijdverschil en maximaal 2 mmol/L verschil bij de start. Trainingen gebruiken de bestaande sessiegroepering, één bruikbare sessie per dag, dezelfde sport, een duurverschil van maximaal 35% of tien minuten als dat meer is, vergelijkbare startglucose en dezelfde intensiteitsklasse als die bekend is.
- Geplande, overgeslagen en bevestigde medicatie blijven apart zichtbaar. Bij een schemawijziging vergelijken we evenveel dagen voor en na, met maximaal zeven aan elke kant. Een verschil tussen twee geregistreerde hoeveelheden op opeenvolgende dagen is op zich geen bevestigde schemawijziging. De app leidt geen ziekte of inname af uit vrije tekst.

Deze metingen en vergelijkingen dienen als terugblik. Ze leveren geen oorzakelijk bewijs, alarm, persoonlijk risicopercentage of doseeradvies. De bestaande experimentele voorspellingen en hun vrijgavevoorwaarden blijven afzonderlijk geregeld.

## Accuracy rules added in December 2026

- Sleep blocks more than three hours apart are separate sleeps. The longest cluster is the night, the rest counts as a nap (`splitNight` in `src/wellness.ts`).
- The morning view shows bedtime, lowest point, start of the rise and waking. A rise starts at the last reading within 0.3 mmol/L of the lowest point and only counts when waking is at least 1.0 mmol/L higher.
- Factor pairs prefer a control day with the same recorded long-acting insulin. Pairs that differ are counted (`basalChanged`), shown, and keep the confidence at "limited" when they are more than a third.
- The factor overview lists factors seen on at least three days.
