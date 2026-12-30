# Vandaag, sport en persoonlijke vergelijkingen

Zie [Sport, glucose en een tweede scherm](sport-watch.md) voor Focus, de verbindingscontrole en de terugblik per trainingsblok.

## Bediening

- In **Vandaag** kies je één tot 48 uur of een kalenderdag. Met de pijlen schuif je een heel tijdvak op. **Naar nu** herstelt het actuele venster. De bovenste kaart blijft altijd bij de laatste sensorontvangst.
- Met **Lagen → Meetonderbrekingen** zet je de markeringen in de grafiek aan. Ze staan standaard uit. Je browser onthoudt deze keuze voor de glucosegrafieken. De lijn blijft onderbroken waar metingen ontbreken. De waarschuwing bij een verouderde waarde blijft zichtbaar.
- Het hartje met het horloge in de bovenste kaart toont de laatste hartslag. Na een half uur staat de meettijd erbij, na drie uur verdwijnt het getal. Een tik opent de bron, de laatste synchronisatie en **Nu synchroniseren**; de tik zelf start niets.
- Onder de kaart staan de laatst gelogde insuline (zonder langwerkend) en maaltijd van de afgelopen 8 uur. Dat zijn feiten uit het logboek, zonder werkzame insuline of advies. Zonder registratie staat er niets.
- **Registraties en lagen** onder de grafiek bevat de registraties, bewaarde tijdvakken en alle lagen, ook de lijn per 15 minuten.
- Zijn er onderbrekingen in het gekozen tijdvak? Op **Vandaag** vind je onder **Gelogd in dit tijdvak** een ingeklapte lijst met het aantal onderbrekingen. In de andere weergaven staat die onderaan de grafiek. Open de lijst voor de duur en de later ontvangen metingen. In een interactieve grafiek kun je zo meteen een tijdvak selecteren.
- **Lagen → Beweging** toont een turquoise vlak voor de duur van een activiteit. Paars staat voor slaap. Suunto levert de verstreken tijd inclusief pauzes. Voor een eigen registratie geldt de ingevulde duur. Een geschatte lunchwandeling heeft een stippelrand. Zonder duur blijft alleen de markering staan. Een training die eerder begon kan doorlopen in het gekozen tijdvak. De laag verandert je logboek en totalen niet.
- Beweeg de muis of schuif met je vinger over de grafiek. Boven de lijn staat de oorspronkelijke sensorwaarde en onderaan de tijd van diezelfde meting. Bij een meetgat zonder nabij meetpunt zie je een streepje. Tik om een punt vast te houden of gebruik de pijltjestoetsen op de schuifregelaar. De hartslag behoudt zijn eigen meettijd.
- Kies **Tijdvak** in Vandaag of in de gecombineerde grafiek. Tik op twee tijdstippen, sleep of kies een van de sport- en slaapblokken onder de grafiek. Verplaats de blauwe grenzen met je vinger of gebruik de min- en plusknoppen voor één minuut per stap. **Sluiten** herstelt de gewone aanwijzer. Een losse selectie verdwijnt als je naar een andere periode navigeert.
- Kies direct onder de grafiek **Tijdvak benoemen**, vul bijvoorbeeld **Douchen** in en voeg eventueel een notitie toe. Pas met **Opslaan** komt er één notitie in je logboek op de begindatum. Tik onder de grafiek op de naam om het tijdvak opnieuw te bekijken. Onder **Lagen → Notitie** kun je deze markeringen verbergen.
- Filter in **Logboek** op **Tijdvak** of zoek op de naam of de notitietekst. Kies **Bekijk tijdvak** voor de volledige selectie. Via **Bewerken** kun je ook de grenzen per minuut aanpassen. Verwijderen en herstellen werken zoals bij andere notities.
- GlidePath bewaart de begin- en eindtijd en jouw omschrijving. De cijfers worden steeds opnieuw berekend met de beschikbare metingen, ook na een latere synchronisatie. De naam geeft context en bewijst geen oorzaak. De originele sensorwaarden blijven behouden.
- De duur is de verstreken tijd, ook bij middernacht of een klokwissel. De eerste en laatste glucosemeting binnen de grenzen bepalen het verschil. Beide grenzen tellen mee. De kaart laat ook de laagste en hoogste meting zien. Onderbrekingen langer dan 20 minuten worden gemeld. Bij minder dan twee meetpunten ontbreekt het verschil. Het hartslagbereik gebruikt de zichtbare horlogemetingen en trainingsminuten. Uurgemiddelden blijven buiten dit bereik. Een sport- of slaapblok telt alleen mee voor het overlappende deel.
- Kies een maaltijd of training in de grafiek of lijst en tik op **Bekijk en vergelijk**. De blauwe lijn toont je eigen meetpunten, ook als er geen eerdere match is. Bij één of twee eerdere dagen zie je de lijnen per datum. Vanaf drie vergelijkbare dagen is de stippellijn de historische mediaan. Het vlak loopt dan van de laagste tot de hoogste eerdere waarneming. Onder **Waarom deze vergelijking?** zie je de selectie en uitsluitingen.
- **Sportmodus** toont een grote actuele waarde, trend, tijd, verandering sinds de start en laatste voeding. Houd de training zelf bij met Suunto. De timer bestaat alleen in dit venster en schrijft geen training. Sportmodus probeert het scherm zolang het zichtbaar is wakker te houden. Het besturingssysteem kan dit weigeren of onderbreken. Na synchronisatie vind je de geregistreerde training en beschikbare hartslaggegevens via Trainingen.
- Via **+ Eten** kun je ook geregistreerde insuline en een notitie in één logboekregel opslaan. De soort en hoeveelheid moeten samen zijn ingevuld. Er is geen vooraf gekozen insulinesoort. Dit formulier doet geen doseervoorstel.

## Hele dag

- Kies **Loggen → Meer registraties → Ziekte**. **Hele dag** staat aan. Kies de datum en eventueel de ernst of een toelichting. Laat de einddatum leeg voor één dag. Zet **Hele dag** uit om een tijdstip in te vullen.
- Bij **Klacht**, **Mogelijke bijwerking**, **Stress** en **Notitie** kun je **Hele dag** zelf aanzetten. **Tot en met** telt de einddatum mee. **Nog bezig** loopt door tot de huidige dag. Sluit een periode af via **Bewerken**, vink **Nog bezig** uit en kies de laatste dag.
- In de grafiek staat de dagcontext boven de lijn. Dezelfde registratie staat in elk overlappend tijdvak en één keer in een meerdaags logboekoverzicht. Een correctie geldt voor de hele registratie. Bestaande tijdstippen blijven behouden.
- Voor een dagregistratie gebruikt GlidePath de lokale kalenderdag, inclusief zomer- en wintertijd. Het veld `at` is bij `allDay: true` de technische daggrens. Gebruik `localDate`, `until` en `ongoing` voor de periode. Dagregistraties blijven buiten de berekening van een reactie op een tijdstip.

## Herkenning van tijdvakken

- Geef een tijdvak zelf een naam. Bij een volgende vergelijkbare selectie in Vandaag of Inzichten kun je **Naam gebruiken** kiezen. Alleen de naam komt in het formulier. Je kunt die wijzigen en pas bij **Opslaan** komt er een nieuwe registratie.
- Vanaf twee eerdere dagen met een overeenkomst kan onder de livegrafiek een vraag verschijnen. **Bekijk tijdvak** selecteert de voorgestelde periode. Met **Een uur overslaan** pauzeer je de vragen op dit apparaat. Onder **Registraties en lagen → Automatische tijdvaksuggesties** zet je ze uit. Handmatig vergelijken blijft beschikbaar. Bij een verborgen notitielaag verdwijnen ook de suggesties uit Vandaag.
- Bij een bewaard tijdvak zie je hoe de gemeten verandering zich verhoudt tot eerdere tijdvakken met dezelfde naam. De mediaan omvat ook tegengestelde veranderingen. **Bekijk de vergelijking** geeft toegang tot maximaal drie eerdere selecties.
- **Gelogd in dit tijdvak** volgt de grafiek of je handmatige selectie. Een sportactiviteit die al bezig was telt één keer mee. De tijden horen bij de volledige activiteit. De extra duurregel geldt alleen voor de overlap. Via **Bekijk training** open je de oorspronkelijke registratie. De lijst gebruikt de activiteit en de tijden onafhankelijk van het merk horloge. Een andere gegevensbron vereist nog wel een eigen koppeling.

### Hoe de suggestie tot stand komt

De app vraagt via `POST /api/v1/glucose/interval-match` een vergelijking op bij de eigen server. Die leest maximaal 60 eerdere handmatig benoemde tijdvakken uit de voorgaande 90 dagen. Verwijderde registraties en overlappende voorbeelden met dezelfde naam tellen niet dubbel. Per aanvraag worden maximaal zeven dagen aan voorbeeldduur onderzocht. Namen worden vergeleken zonder verschil in hoofdletters of extra spaties. Vrije notities worden niet gebruikt. De suggesties worden opnieuw berekend en blijven buiten het logboek tot je ze opslaat.

Een selectie duurt minimaal vijf minuten en bevat minimaal vijf meetminuten. De vergelijking gebruikt de gemeten waarde per minuut, de totale verandering, de uitersten en de dichtstbijzijnde meting op een kwart, de helft en driekwart van de duur. De beginwaarde wordt afgetrokken om de vorm te vergelijken. Bij grote gaten, ontbrekende randen, te weinig verandering of twee bijna even goede namen verschijnt geen naamvoorstel. Er worden geen meetwaarden bijgemaakt.

De automatische vraag kijkt naar een afgelopen tijdvak van 5 tot 60 minuten dat eindigde in de laatste 15 minuten aan metingen. De laatste meting mag maximaal vijf minuten oud zijn. De duur mag hoogstens een factor 1,25 verschillen. Bij een handmatige selectie is dit 1,5. De minimale spreiding is respectievelijk 0,8 en 0,5 mmol/L. Automatisch moet een meerderheid van de bruikbare voorbeelden met die naam overeenkomen op minstens twee eerdere lokale datums. De controle slaat overlap met geregistreerde momenten, slaap, sport en recent benoemde blokken over.

Deze grenzen zijn keuzes voor patroonherkenning. Een vergelijkbare curve bewijst geen activiteit, oorzaak of sensorfout. Er worden geen alarmen, voorspellingen of behandeladviezen aan gekoppeld.

## iPhone

Gebruik de volgende adressen als bladwijzer of open ze via een opdracht die een URL opent. Plaats de opdracht eventueel in de Opdrachten-widget.

- [In één oogopslag](https://glidepath.example.com/#/vandaag?mode=compact)
- [Sportmodus](https://glidepath.example.com/#/vandaag?mode=sport)
- [Notitie inspreken](https://glidepath.example.com/#/vandaag?mode=note)

De koppeling bevat alleen de gekozen weergave. De bestaande aanmelding blijft vereist. De widget is een snelkoppeling. GlidePath toont de metingen in de geopende app. De webapp geeft geen alarmen. Gebruik hiervoor de sensor-app.

Dicteer via het toetsenbord van de iPhone. GlidePath krijgt tekst. Bij een unieke exacte receptnaam met een optioneel aantal porties verschijnt een knop voor een maaltijdconcept. Controleer het concept en sla het zelf op. Insuline wordt nooit uit spraak afgeleid.

Ga bij **Lichaam** naar **Apple Gezondheid bekijken**. Kies het uitgepakte XML-bestand uit een gezondheidsexport. De webapp leest dit in kleine stukken op je toestel. Alleen de recentste ondersteunde meting van gewicht, rusthartslag en HRV (SDNN) wordt getoond. Alleen als je een gewichtsmeting overneemt en het formulier opslaat, gaat die meting naar het logboek. Het overzicht herkent hetzelfde gewicht in dezelfde minuut binnen de gekozen periode. Het bronbestand, de hartslag en HRV verlaten deze weergave niet. Bewaar het exportbestand privé. Dit is een handmatige import. Er is geen achtergrondtoegang tot HealthKit of tot de microfoon.

## Berekeningen

De grafiek en de uitersten gebruiken de beschikbare detailmetingen. Een latere LibreView-import krijgt voorrang in dezelfde minuut. Overige minuten blijven zichtbaar. Conflicten tussen historische metingen blijven uitgesloten. Gemiddelden, dekking en tijd binnen bereik behouden de bestaande kwartierbasis. Er worden geen ontbrekende meetwaarden ingevuld. Voor de veranderingen over 5, 15, 30 en 60 minuten geldt een tolerantie van respectievelijk 1, 2, 2 en 2 minuten en geen gat groter dan 20 minuten.

De terugblik gebruikt voor 12 uur de vorige dag en vanaf 12 uur het verstreken deel van vandaag. Slaap hoort bij de datum van ontwaken. Een nachtelijk minimum vereist voldoende dekking in elk slaapinterval. De HRV-mediaan wordt pas getoond vanaf vijf eerdere nachten met HRV in de voorafgaande veertien dagen.

De vergelijking zoekt op de eigen server naar maximaal twaalf overeenkomende dagen binnen de voorafgaande negentig kalenderdagen. Er is geen externe AI-aanroep. De registratie moet bestaan met hetzelfde tijdstip en dezelfde sleutel. Per kandidaat telt één echte meting per kwartier op negen vaste punten in de eerste twee uur, met maximaal acht minuten afwijking. Kandidaten met overlap tussen maaltijden, onvoldoende dekking, een startverschil boven 2 mmol/L of een tijdverschil boven drie uur vallen af. Verschillen in beweging en geregistreerde snelle of overige insuline tellen mee in de rangschikking.

Maaltijden vereisen hetzelfde opgeslagen recept, dezelfde vastgelegde samenstelling en hetzelfde dagdeel. Voor de hoofdvergelijking telt een portie van 80 tot 125 procent van de gekozen portie. Sportsoort en geregistreerde duur moeten passen. Indien beschikbaar tellen afstand en gemiddelde hartslag mee. Geschatte duur valt af. Vanaf drie afzonderlijke vergelijkbare dagen verschijnt de spreiding. Terug rond de startwaarde betekent de eerste meting binnen 0,5 mmol/L van de startwaarde na een hogere piek, alleen bij voldoende aaneengesloten metingen. De uitkomsten zijn beschrijvend.

## Factoren & context

Via Inzichten → Meer → Factoren & context kies je een gebeurtenis, dagfactor of combinatie. De bibliotheek blijft bereikbaar via Factoren beheren. Een tijdstip, een tijdvak van maximaal 48 uur en een hele dag of lopende periode hebben elk hun eigen duur. Eerdere logboekregels blijven intact. Alleen expliciete velden, gekoppelde factoren en benoemde tijdvakken tellen mee. De grafieklaag met tijdstippen en gekleurde periodes is per apparaat uit te zetten.

Rond een tijdstip staat de dichtstbijzijnde meting binnen vijf minuten. Voor en na gebruiken één uur of, bij hele dagen, de aangrenzende kalenderdag. Kortere tijdvakken gebruiken het gemiddelde van de losse metingen met aantal. Langere vensters en daggemiddelden gebruiken kwartierwaarden met minimaal 80% dekking en maximaal 45 minuten onderbreking. Een onvolledig venster blijft herkenbaar. We vullen geen metingen aan.

De vergelijking kijkt 7, 28 of 90 dagen terug vanaf de gekozen datum en toont ook de gekozen dag. Elke volledige dag met de factor krijgt zo mogelijk één unieke referentiedag binnen 28 dagen, met dezelfde dagsoort, geregistreerde beweging en bekende werkplek, afgezien van de onderzochte factor. Bij een combinatie moeten alle factoren op dezelfde dag voorkomen. Geen daarvan mag op de referentiedag geregistreerd zijn. Opeenvolgende dagen tellen als één periode. Nachten horen bij de datum van ontwaken. De vergelijkingen gebruiken uitsluitend paren met twee waarden per uitkomst en geven geen oorzakelijk oordeel. De voorspellingsproef staat beschreven in [forecast-lab.md](forecast-lab.md).

## Maaltijdsuggesties

Vandaag controleert de persoonlijke tijdzone bij openen, terugkeren en elke minuut. Standaardtijden zijn 06.00 tot 10.30, 11.30 tot 14.30 en 17.00 tot 20.30. De eindtijd telt niet mee. Bij Instellingen kun je per dagdeel de maaltijd, tijden en zichtbaarheid kiezen. Zonder gekozen maaltijd verschijnt er niets. Een eerdere registratie met hetzelfde dagdeel of een eetmoment in het venster, ook uit Libre, onderdrukt de kaart. Een expliciet tussendoortje laat de kaart staan.

Vandaag overslaan verbergt de kaart voor dit dagdeel op dit apparaat. Bekijk en log opent het bestaande formulier met één portie. Opslaan controleert de standaardkeuze en eerdere registraties opnieuw. Het insulineschema blijft ongewijzigd.

## Controle

Gebruik `npm run typecheck`, `npm run build` en `npm test`. De tests in `test/live-insights.test.ts` en `test/today.test.ts` gebruiken synthetische gegevens. Controleer op een testinstantie ook een netwerkonderbreking tijdens sport, schermrotatie, de geselecteerde meting bij een nieuwe update, een dubbele tik bij opslaan en het lokaal lezen van een export zonder upload. Productiecontrole is alleen-lezen.
