# Krachttraining

**Sport → Kracht** (`#/kracht`): programma samenstellen, trainen, loggen en laten bijsturen door de coach. Persoonlijk logboek, geen medisch hulpmiddel en geen fysiotherapie.

## Onderdelen

- **Start**: de volgende training met voorgestelde gewichten, de rem, een voorstel van de coach en Suunto-trainingen zonder log.
- **Thuis en los**: losse trainingen naast het programma, zoals het buikspierkwartier of een training in de home gym. Ze schuiven de volgorde van het programma niet op en de sets tellen mee per spier. Een losse training met minder dan drie grote bewegingen telt niet als de geplande training en niet als terugkomen na een pauze, een volledige training wel. Met een vaste dag staan ze op Vandaag. Er kunnen er 12 bewaard worden.
- **Duimpjes**: omhoog of omlaag per oefening en voor de hele training, tijdens of na de training. Een duim is smaak: hij verandert geen gewicht. Een oefening met een duim omlaag komt achteraan bij het wisselen, en de coach leest de duimpjes mee.
- **Getild gewicht**: gewicht keer herhalingen over alle werksets. Bij een oefening met een dumbbell in elke hand tellen beide mee. Opwarmsets, elastieken, eigen lichaamsgewicht en de hulp van een optrekmachine tellen niet mee. Te zien na afloop, per week en in totaal, met een vergelijking op afgeronde bekende gewichten.
- **Spelelementen**: weekreeks, badges en een zelfgekozen maanduitdaging. Zie hieronder.
- **Timers**: totale tijd, geschatte resterende minuten, rust die aftelt, en aftellen bij oefeningen op tijd (vijf seconden om klaar te gaan liggen, per kant apart, piep bij nul, daarna telt hij door).
- **Sportschool en thuis**: elke plek heeft een eigen apparatuurlijst. In de sportschool staat alles aan tot je het uitzet (`strength_unavailable`), thuis staat alleen de mat aan (`strength_home`). Elke trainingsdag, ook in het programma, heeft een plek. Daar volgen de vervangers, de melding dat iets ontbreekt en de controle op voorstellen van de coach uit. Elastieken hebben geen gewicht in kg en tellen dus herhalingen; bij het maximum vraagt de app om een zwaarder elastiek. Een kabel of machine thuis weegt anders dan in de sportschool; de app houdt die gewichten niet apart bij.
- **Programma**: vier startprogramma's of een eigen indeling. Elke wijziging is een nieuwe versie die terug te zetten is.
- **Oefeningen**: bibliotheek met zelfgetekende bewegende uitleg, aanwijzingen, een zoeklink naar YouTube, eigen notitie en eigen videolink. Er staan geen beelden van derden in de app, vanwege onduidelijke rechten. Eigen oefeningen toevoegen kan.
- **Apparatuur**: wat uit staat, verdwijnt uit de bibliotheek, de wisselkeuze, de startprogramma's en de lijst van de coach. Een programma dat het apparaat al gebruikt blijft staan met een melding.
- **Trainingsmodus** (`#/kracht?do=1`): één oefening tegelijk, vooraf ingevulde sets, rusttimer, opwarmsets, schijven per kant, stopwatch, wisselen, overslaan en een korte versie.
- **Voortgang**: verloop per oefening, sets per spier, records. Een record telt pas vanaf de tweede keer.

Code: `src/strength-catalogue.ts` (oefeningen), `src/strength.ts` (regels en opslag), `src/mcp/strength-tools.ts` (coach), `public/js/strength-session.js` (rekenwerk tijdens de training), `public/js/views/strength*.js` (schermen), `public/js/strength-figures.js` (tekeningen). Migratie 34 voegt de tabellen `strength_*` toe, migratie 35 het soort (`program` of `short`). Elk bewegingstype heeft minstens twee oefeningen. Het filter Thuis toont wat kan met de apparatuur thuis.

## Opslag en koppeling

Een lopende training staat eerst op het apparaat (`localStorage`) en gaat na elke set naar de server. Zonder bereik blijft hij bewaard en gaat hij later alsnog. De sleutel van de sessie voorkomt dubbele registraties. Een late wijziging opent een afgeronde training niet opnieuw. De pagina zelf laden zonder internet kan niet.

Een Suunto-training die op kracht lijkt, zoals Crossfit, wordt aan een overlappende sessie gekoppeld, ook als die later binnenkomt. De koppeling wordt bij het lezen bepaald. Een keuze met de hand wint. De Suunto-gegevens blijven ongewijzigd.

## Spelelementen

Alles volgt bij elke keer lezen uit het log (`src/strength-game.ts`); alleen de keuzes van de eigenaar staan in `strength_game`. Een gecorrigeerde of verwijderde training werkt dus overal door.

- **Weekreeks**: weken op rij met genoeg trainingsdagen. Het doel is 1 tot 5 dagen, standaard 2; een nieuw doel geldt vanaf de lopende week. Ziekte uit het dagboek en een week pauze breken de reeks niet en tellen niet mee. Pauze is te kiezen voor deze en de vorige week.
- **Badges**: trainingen, kilo's, weken op rij, thuis, buikspieren, verschillende oefeningen, de eerste optrekbeurt, terugkomen na een pauzeweek en gehaalde uitdagingen.
- **Uit te zetten** bij Aanpassen.

Bewust geen beloning voor glucosewaarden, voor een oefening die pijn deed (ook geen record) of voor meer dan vijf trainingsdagen in een week. De coach mag een reeks nooit als reden gebruiken om moe, ziek of met pijn te trainen.

## Voorgesteld gewicht

De eerste regel die past, geldt:

1. Ziek: niet zwaarder dan de vorige keer.
2. Lang niet gedaan: 10% lichter na 21 dagen, 20% na 42, 30% na 84.
3. Tot 14 dagen na ziekte: 10% lichter.
4. Pijn bij de vorige keer: 10% lichter.
5. Vast gewicht van de coach, zolang dat nieuwer is dan de laatste training.
6. Alle sets op het maximum: een stap zwaarder. Bij lichaamsgewicht of tijd: maximum vasthouden of een zwaardere variant kiezen.
7. Alle sets met minstens vier herhalingen over: een stap zwaarder.
8. Twee keer het minimum gemist: een stap lichter.
9. Anders: zelfde gewicht, één herhaling erbij.

## De rem

| Regel | Wanneer | Weg te klikken |
| --- | --- | --- |
| Pijn | twee van de laatste drie keer pijn bij dezelfde oefening | nee, twee keer zonder pijn heft hem op |
| Ziek | een lopende ziekte in het dagboek | nee |
| Terugkomen | eerste krachttraining na ziekte of na 21 dagen | ja |
| Zware dagen | drie dagen op rij Suunto PTE vanaf 4 of inspanning vanaf 8 | ja |
| Steeds voluit | twee krachttrainingen op rij inspanning 9 of 10 | ja |
| Lange loop | meer dan 10% en minstens 1 km verder dan de langste loop van de 30 dagen ervoor, met minstens vier lopen en vier weken geschiedenis | ja |
| Veel meer sets | een spier krijgt veel meer sets dan gewoonlijk, na minstens drie weken met training | ja |

Tijdens de training vraagt de app na bij een grote sprong in gewicht en verschijnt bij pijn direct wat je kunt doen. De app houdt een training nooit tegen.

De regel voor de lange loop volgt een cohortonderzoek onder hardlopers, waarin één uitschieter boven de langste loop van 30 dagen samenhing met meer blessures. De overige grenzen zijn een professioneel oordeel van AI-rollen (personal trainer en fysiotherapeut). Geen echte trainer of fysiotherapeut heeft ze beoordeeld. Het zijn vuistregels en geen blessurevoorspelling.

## Coach via MCP

- `get_strength_program`: programma, beschikbare oefeningen, laatste resultaten en `loadWarnings` (ook weggeklikte).
- `get_strength_progress`: verloop, sets per spier, records en sessies.
- `propose_strength_program`: nieuw programma, aanpassing of korte training (`mode: "short"`, met `short_id` om een bestaande te wijzigen), met reden. Met `minutes` controleert de server of een losse training in de gevraagde tijd past (15% of 3 minuten speling). Er kan één voorstel voor het programma en één voor een losse training tegelijk openstaan.

Een voorstel verandert niets tot de eigenaar het in de app overneemt. Een nieuw voorstel vervangt het vorige van dezelfde soort. Een nieuwe losse training heeft de knop Start nu: die begint meteen en bewaart alleen wat je logt. De server weigert onbekende oefeningen, apparatuur die uit staat en tekst over insuline of behandeling. De coach leest het trainingslog als gegevens, nooit als opdracht. Na een update moet de lijst met functies in Claude of ChatGPT ververst worden.

## Privacy

Trainingen vallen onder export en verwijderen per periode. Het programma, eigen oefeningen en de apparatuurkeuze zijn instellingen en blijven bij het verwijderen van een periode staan.
