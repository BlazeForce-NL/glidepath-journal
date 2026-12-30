# Project Sport, glucose en een tweede scherm

## Wat kan ik nu doen?

1. Open op je telefoon **Vandaag → Sportmodus → Focus**. De [snelkoppeling naar Focus](https://glidepath.example.com/#/vandaag?mode=focus) opent dit direct. Kies 30 minuten, één uur of drie uur. Een punt is een oorspronkelijke minuutmeting. De persoonlijke grenslijnen zijn dezelfde als op Vandaag.
2. Tik op de verbindingsregel. Kijk zowel naar de meettijd als naar de laatste geslaagde controle. De knop **Opnieuw controleren** vraagt de actuele status aan GlidePath. De server blijft LibreLinkUp op het gewone interval ophalen.
3. Start je sportregistratie op het horloge. De timer op de telefoon houdt de verstreken tijd en de verandering sinds de start bij. De timer maakt geen tweede training aan. Bij een onderbreking vervalt het verschil vanaf de start. Voeding kun je apart opslaan als voor, tijdens of na de training.
4. Bekijk na synchronisatie **Trainingen → Tijdens**. Klap de blokken met glucose, hartslag en voeding open. Bij een korte training kunnen er te weinig meetpunten zijn. De app laat dan een streepje zien.
5. In **Experiment → Nauwkeurigheid per sport en situatie** staan de controles achteraf. Een nauwkeurigheidscijfer beoordeelt het model. Het geeft geen toestemming om de uitkomst als behandeladvies te gebruiken.

De officiële Libre-app blijft leidend voor medische beslissingen en alarmen. GlidePath toont gegevens die via het netwerk zijn ontvangen. Een telefoon die is achtergelaten, een slapende browser of een ontbrekende verbinding kan de weergave onderbreken. De oorzaak van een meetgat is dan onbekend.

## Drie gescheiden routes

| Route | Gedrag | Acceptatie |
| --- | --- | --- |
| LibreLinkUp → GlidePath → Sportmodus | Alleen verse, oorspronkelijke minuutmetingen met dezelfde trendberekening als Vandaag | De meettijd, de laatste controle en de onderbrekingen zijn afzonderlijk zichtbaar. Geen trend over een onderbreking. |
| Horloge → GlidePath → Trainingen | De gekoppelde activiteit bepaalt welk hartslagspoor en welk interval meetellen | Geen vermenging tussen gelijktijdige activiteiten. Ontbrekende hartslag blijft onbekend. |
| GlidePath → tweede eigen browser | Alleen na aanzetten, aanmelding als dezelfde eigenaar en bij een actuele verbinding | Geen openbare link, permanent recht, nieuwe MCP-toestemming of overdracht aan een andere dienst. |

### Metingen en verbinding

`GET /api/v1/sport-signal` geeft de status, controle- en meettijden, geldigheidsgrens, meetpunten en afgeleide trend. De selectie gebruikt dezelfde herkenning van livepunten als de analyse van meetonderbrekingen. Maximaal drie uur, per minuut de laatste bruikbare tijdstempel. Tegenstrijdige waarden op dezelfde laatste tijdstempel blokkeren de weergave. Een later aangevulde historische meting, scan of CSV maakt een waarde nooit actueel.

Bij een fout, een controle of meetpunt van vijf minuten of ouder, een offline toestel of onbruikbare tijd vervalt de actuele waarde. Bij een afstand van meer dan drie minuten tussen punten begint de lijn opnieuw. In Focus verdwijnt ook het getal van de hartslag na vijf minuten. Hartslag uit het horloge kan later binnenkomen.

### Tijdelijk tweede scherm

Ga naar **Instellingen → Tweede glucosescherm**. Na **Vier uur aanzetten** kun je de schermlink openen op een vertrouwd, aangemeld apparaat. Uitzetten blokkeert nieuwe aanvragen meteen. De zichtbare pagina controleert elke 15 seconden en wist bij de eerstvolgende controle of eerder bij offline gaan of verbergen. De link zelf bevat geen sleutel. Aanmelden op een tweede apparaat geeft de gewone toegang tot de app. Gebruik daarom geen gedeeld of openbaar apparaat.

- `GET /api/v1/sport-screen` geeft de actuele toestemming, vervaltijd en laatste aanvraag. `POST` accepteert alleen `{"enabled":true}` of `{"enabled":false}` met dezelfde herkomst, ingelogde eigenaar en de bestaande actiekop. De toestemming leeft alleen in het geheugen van één serverproces en vervalt ook bij herstart.
- `GET /api/v1/entries/sgv.json?count=12` levert standaard twaalf, maximaal 240 beschikbare regels in aflopende volgorde binnen drie uur. Alleen type, tijd in milliseconden en ISO, oorspronkelijke mg/dL en afgeleide richting. Onbekende richting blijft onbekend. `GET /api/v1/status.json` levert de gekozen eenheid. Dit is een leesbare deelverzameling van het Nightscout-formaat. URL-tokens, behandelingen en schrijfacties op deze gegevensroutes worden geweigerd.
- Geen geldige toestemming geeft 403, een achterhaalde of onbruikbare bron 503 en meer dan twaalf geldige leesaanvragen per minuut 429. De bestaande aanmelding en servertoegangsregels blijven gelden. Geen openbare Nightscout-server of nieuwe afhankelijkheid van een externe relay.

### Analyse achteraf

De blokken duren tien minuten, bij lange sessies afgerond naar boven in stappen van vijf minuten tot maximaal 24 blokken. Begin is inclusief, einde exclusief. Een maaltijd precies op een grens telt één keer. De samenvatting onderscheidt twee uur vooraf en de training zelf, bekende grammen, schattingen, ondergrenzen en ontbrekende registraties. De geschatte intensiteit geldt voor de gehele sessie en gebruikt de bestaande indeling op trainingseffect of aandeel van hartslagzones 4 en 5.

Een glucoseverschil vereist minimaal drie minuten met data, 80% dekking, maximaal drie minuten tussen metingen en een meting binnen twee minuten van beide randen. Hartslag is het gemiddelde van de minuutgemiddelden van die activiteit bij minimaal 80% dekking. Er vindt geen interpolatie plaats. De combinatie van lijnen, eten en activiteit toont samenloop. Zij bewijst geen oorzaak.

`GET /api/v1/sport-validation?days=90` accepteert 28, 90 of 180 kalenderdagen. De reguliere proeven van 15, 30 en 60 minuten blijven 42 dagen bewaard. De persoonlijke vergelijking van trainingen kan langer terugkijken. Alle groepen gebruiken de bestaande analysemodule van MCP. Naast hardlopen, kracht, fietsen, MTB, zwemmen, wandelen en CrossFit kun je rust, na eten en ziekte bekijken. Rust vereist een geregistreerde rustdag. Een prognose telt alleen bij sport als begin en einde in dezelfde sessie liggen. Groepen kunnen overlappen.

Toon de absolute fout, de fout bij aanhouden van de laatste waarde, dekking van de onzekerheidsband, missende controles en toetsbare dagen. De bestaande algemene toets stelt hoge eisen aan het aantal metingen per dag. Voor korte trainingen is die vaak onhaalbaar. Daarom staat de persoonlijke sessieproef er apart bij. Deze gebruikt minimaal acht vergelijkbare starts op eerdere dagen en vereist voor beoordeling minstens twintig testdagen. De terugblik gebruikt de gerealiseerde duur als benadering. Een vooraf vastgelegde proef blijft apart. Ook een geslaagde controle zet geen voorspellingen of dosering aan.

## Volgende fase en grenzen

- **Vertical van de eerste generatie.** De [SuuntoPlus-documentatie](https://apizone.suunto.com/suuntoplus-sports-apps) en [ervaring van de maker](https://forum.suunto.com/topic/16016/suuntoplus-blood-glucose-sports-app/12) geven geen bevestiging voor deze combinatie. [Glucose Trace](https://github.com/UnadulteredIdol/GlucoseTrace) en de [iPhone-bridge](https://github.com/UnadulteredIdol/GlucoseTrace-bridge) zijn als referentie onderzocht. Geen externe code geïnstalleerd of sleutels gedeeld.
- **Praktijkproef op hardware.** In dezelfde forumdiscussie meldt een gebruiker succes na een aanpassing aan het schermprofiel met een eigen Android-bridge. Controleer eerst het schermprofiel van 280 × 280 pixels en ondersteuning voor de exacte firmware met de iPhone. Vervolgens met testdata controleren op verlies van Bluetooth, telefoon op slot, herverbinding, tijdzone, eenheden en verwijdering van oude waarden. Voor een eigen bridge is een afzonderlijk intrekbaar leesrecht nodig. Geef nooit een volledige browsersessie aan een horloge-app. Tot die proef blijft de telefoon het glucosescherm.
- **Onderzoek.** Verzamel waar mogelijk voldoende goed gemeten starts en kijk naar dekking, afwijkingen en fout per sport. Splits toekomstige beoordelingen vooraf af van de trainingsset. Er is geen aansturing van pomp of behandeling.
- **Controle bij release.** Draai de server- en contracttests en de Chromium- en WebKit-tests met fictieve data, inclusief aanzetten, weigeren, intrekken en een onderbroken sensor. Controleer op de server de release, continuïteit van recente metingen, inhoudelijke overeenkomst met de bron en dat het tweede scherm uit staat. Geen echte toestemming openen voor een test.

Inspiratie en verdere achtergrond staan bij [We Are Not Waiting](https://wearenotwaiting.net/) en [Abbott LibreLinkUp](https://www.freestyle.abbott/nl-nl/producten/apps/librelinkup.html).
