# Sport en leefstijl · Coach

De pagina **Sport → Coach** (`#/coach`) verbindt doelen, afspraken, ervaren inspanning en dagchecks met de al aanwezige trainingen, dagtotalen en slaap. De eigenaar beslist wat hij invult, met wie hij dit deelt en of hij een afspraak aanpast. Er is geen coachaccount, automatische verzending of behandeladvies.

Zie ook [Dagstart, training en terugkoppeling](athlete.md) voor de nieuwe ochtendcheck, persoonlijke analyses, proef en gegevensdeling.

## Zo gebruik je het

1. Kies **Doel toevoegen**. Vul een doel, een weekmaat, een streefwaarde, de concrete afspraak, begin, einde en bespreekdatum in. Gebruik de extra context voor het waarom, een haalbaar alternatief, beschikbare tijd en beperkingen. Een hoofddoel komt bovenaan.
2. Bij een zelf te bevestigen afspraak kies je op elke relevante dag **Gelukt**, **Deels gelukt** of **Overgeslagen**. Zo kan een wandeling zonder horloge meetellen. Alleen **Gelukt** telt voor het doel. Een bevestiging bij een gemeten doel beschrijft de afspraak en voegt geen training toe.
3. Bij **Ochtendcheck** beoordeel je energie, uitgerustheid, stress en motivatie van 1 tot 10. Eerdere dagchecks van 1 tot 5 blijven apart zichtbaar. Eén antwoord volstaat. Tik nogmaals om een antwoord te wissen. Een vergeten dag blijft onbekend.
4. Via **Trainingen → Training evalueren** kies je de ervaren zwaarte van 1 tot 10, de bedoeling en wat anders liep. De gevoelsscore van Suunto loopt van 1 tot 5 en staat hier los van.
5. Bij **Week bespreken** verschijnen de doelen met een vraag per doel. Schrijf op wat hielp of tegenzat, je vraag voor de coach en de volgende afgesproken stap. De terugblik hoort bij de gekozen datum. De week kan meerdere gesprekken bevatten.
6. Ga met de datumkiezer of de weekpijlen terug. Je kunt terugblikken en afspraken bewerken of verwijderen. Archiveren bewaart een doel en zijn bevestigingen. Begin bij een nieuwe afspraak een nieuw doel als je de oude streefwaarde wilt behouden. Een bewerking geldt voor het hele doel.

## Definities en beperkingen

- De week loopt lokaal van maandag tot en met zondag. Het doel omvat de start- en einddatum. De peildatum in een week kiest de week, inclusief later geregistreerde dagen binnen die week. De vorige week is een volledige kalenderweek waar mogelijk. Een lopende week en een deelweek zijn herkenbaar. Vergelijk geen onvolledige week alsof hij afgesloten is.
- `habit` telt dagen met een bevestiging dat het lukte. `sessions` gebruikt dezelfde groepering als Sport en glucose, met hoogstens 30 minuten tussen registraties. De optionele sportkeuze filtert vooraf. `minutes` telt geregistreerde actieve minuten en `distance` kilometers. De lokale startdatum bepaalt welke week een training krijgt. Het overzicht meldt hoeveel afstanden ontbreken.
- `steps` is het gemiddelde per dag met een stappentotaal. `sleep` is het gemiddelde aantal uren slaap per datum van ontwaken met een nachtregistratie, zonder dutjes. Een gemiddelde bij ontbrekende dagen blijft zichtbaar met beperkte dekking. Een horloge kan ook voor een deels gedragen dag een totaal doorgeven.
- `observedDays` telt verstreken kalenderdagen binnen de doelperiode, inclusief vandaag. `daysWithRecords`, `stepDays`, `sleepNights`, `trainingRecords` en `effortReports` geven de aantallen per bron. Geen meting geeft `null`. Een werkelijk geregistreerde nul telt mee.
- `effortMean` gebruikt alleen beoordeelde trainingen. `reportedEffortMinutes` is de som van ervaren zwaarte × actieve minuten voor die registraties. De eenheid is een subjectieve belastingsmaat. Deze waarde is geen TSS, tijdsduur of medische risicoscore. Elke dagcheck heeft per vraag een eigen noemer.
- De gespreksonderwerpen volgen vaste regels voor ontbrekende gegevens, belemmeringen, haalbaarheid of een behaald doel. De app verandert geen doelen en doet geen uitspraak over oorzaken.
- De analyseresultaten komen uit [de gedeelde berekening](../src/coaching.ts). De dag- en weeklogica gebruikt de tijdzone van GlidePath. De app schrijft alleen via de bestaande beveiligde API. Bewerkingen controleren het versienummer. Eén bevestiging per doel per dag, één dagcheck en één terugblik per datum en één beoordeling per activiteit.
- Periode-export en verwijdering gebruiken de begindatum van een doel en de datum van een notitie. Een bevestiging buiten een verwijderde periode blijft bewaard zonder koppeling als het doel is verwijderd. De afzonderlijke knop **Verwijderen** bij een doel verwijdert na bevestiging ook de erbij horende dagbevestigingen.

## Lezen met MCP

Controleer eerst `get_capabilities`. Voor een volledig gekoppelde ChatGPT is de afzonderlijke optie **Sport → Coach → Delen met ChatGPT** standaard uit. De drie coachfuncties leveren dan een lege lijst met uitleg. Na inschakelen kan de gekoppelde assistent ook eerdere vrije tekst opvragen. Uitschakelen stopt nieuwe leesaanvragen onmiddellijk. Een bestaande week- of demokoppeling krijgt geen extra functies. Andere assistenten hebben een afzonderlijke, expliciete categorietoestemming nodig. De schakelaar voor ChatGPT beheert die andere koppelingen niet.

| Functie | Invoer naast paginering | Resultaat |
|---|---|---|
| `get_coaching_goals` | start, end als datums | Overlappende doelen, prioriteit, afspraken, context, alternatief, archief, bespreekdatum |
| `get_coaching_checkins` | start, end als datums | Bevestigingen, dagchecks, ervaren inspanning, terugblik, vraag en volgende stap |
| `get_coaching_review` | date | Eerste rij met week en vorige week, daarna per doel dezelfde weekcontext, voortgang, dekking en gespreksonderwerp |
| `get_suunto_coverage` | start, end als datums | Lokaal ontvangen trainingen, reeksen, losse punten, slaap en dagtotalen. Geen externe synchronisatie |
| `get_movement_samples` | start, end | Stappen en energie in kcal op de eigen tijdstippen, ook zonder gelijktijdige hartslag |
| `get_recovery_samples` | start, end | Geschatte reserves en toestandcode van het horloge |
| `get_workout_streams` | start, end, id uit get_workout_history | Tijdstip, volgnummer, meetsoort, waarde en eenheid. Geen locaties |

De [catalogus](health-mcp-catalog.md) specificeert per functie de vereiste rechten. Coach vereist altijd `coaching:read` en `notes:read`. Terugblikken vereisen ook `workouts:read`. De weekbespreking vraagt aanvullend om slaap en inzichten. De zeven functies zijn alleen-lezen. Coachnotities staan buiten de algemene tijdlijn, het logboek, de oude weekvergelijking en het oude importprofiel.

Begin is inclusief, einde exclusief. Gebruik voor de drie puntreeksen maximaal twee dagen per vraag met een datum of een tijd met tijdzone. Volg `nextCursor` tot deze leeg is. Alle tijdstippen in het antwoord zijn UTC. In de tijdlijn bij `raw` blijven volledige uren zonder losse punten herkenbaar als `hourly_summary`. Tel ze nooit bij dezelfde dagtotalen op. Code 0 van herstel is ongeldig, 1 ontspanning, 2 actief, 3 passief en 4 stress volgens het horloge. Een subjectieve stressscore komt uitsluitend uit de dagcheck.

Een bruikbare vraag na toestemming is “Welke afspraken liepen anders dan ik wilde? Gebruik mijn doelen en terugblikken, noem de ontbrekende gegevens en stel twee vragen voor ons gesprek.” De assistent mag alleen vastgelegde afspraken als afspraken weergeven.

## Onderhoud en controle

De uurtaak vult recent ontvangen reeksen aan en controleert of Suunto de aangekondigde meetpunten al meestuurt. De eerste volledige aanvraag gebruikt maximaal 1000 punten per reeks. Suunto verdeelt die over de duur van de activiteit. De oorspronkelijke frequentie kan hoger zijn. Het ontbreken van een reeks is geen bewijs van een gemiste inspanning.

Na toestemming kan een beheerder op de geïnstalleerde versie één afgebakende historische aanvulling uitvoeren met `node scripts/suunto-details.mjs --through YYYY-MM-DD`. Kies als einddatum een van de zeven afgelopen volledige lokale dagen. De opdracht vraagt 28 dagen inclusief de einddatum op, gebruikt de bestaande koppeling en vergrendeling, en meldt aantallen voor en na. De gewone synchronisatiestatus blijft apart. Grote datasets gebruiken meerdere herhaalbare importbundels. Na een onderbreking kunnen al enkele bundels opgeslagen zijn. Controleer het bronoverzicht en herhaal zo nodig. De opdracht is geen openbare route of MCP-functie.

Test met `npm run health:check`, `npm run typecheck`, `npm run build`, `npm run test:mcp` en `npm test`. Het interne controleprogramma `scripts/validate-health.mjs` vergelijkt een alleen-lezen momentopname met de app en gebruikt een afzonderlijk controlelog in het geheugen. Voor een betekenisvolle proef met meetpunten moeten de betreffende metingen aanwezig zijn.
