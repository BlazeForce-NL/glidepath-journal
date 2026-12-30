# NEVO in GlidePath

Via **Meer → Ingrediënten → Zoek in NEVO** vind je Nederlandse producten op naam, synoniem of NEVO-code. Bij een eigen ingrediënt opent **Vergelijk met NEVO** de zoekfunctie met dat ingrediënt als uitgangspunt. De eerste 20 treffers verschijnen in de app.

## Vergelijken en bewaren

1. Kies de juiste productvariant. Controleer vooral rauw of bereid, inclusief of zonder schil, en eventuele toevoegingen. Bij merkproducten is het actuele etiket leidend.
2. Vul het eetbare gewicht in gram in. Bij 180 g gekookte witte rijst (658) zie je 57,96 g koolhydraten. Bij de voorbeeldwaarde van 28 g per 100 g is dat 50,40 g. De berekening bij elke bestaande maaltijd gebruikt het eigen receptgewicht en verandert alleen het geselecteerde ingrediënt in de vergelijking.
3. De overige waarden betreffen de gekozen portie van het NEVO-product. Suikers en polyolen zijn al in CHO opgenomen. Een onbekende voedingswaarde blijft leeg of krijgt het label “Onbekend”. Een spoor is geen allergenenwaarschuwing.
4. Bewaar desgewenst een **nieuw** ingrediënt onder een eigen naam. Bevestig product, bereidingswijze en gramgewicht. De portie is optioneel. Je kunt het nieuwe ingrediënt daarna zelf in een maaltijd kiezen. De 53 producten met een basis per 100 ml zijn alleen te bekijken. Een bestaand portielabel met ml geeft geen automatisch gramgewicht.
5. Bij een handmatige aanpassing van de KH-waarde blijft de oorspronkelijke bron beschikbaar. Een gelogde maaltijd bewaart de samenstelling en de bronkeuze van dat moment. Een notitiewijziging laat die gegevens intact.

De proef is bedoeld voor voeding en registratie. De dosishulp geeft voor maaltijden met NEVO-ingrediënten geen uitkomst. Dat geldt ook voor een opgeslagen maaltijd waarvan het recept inmiddels is verwijderd. De bestaande formule is ongewijzigd.

## In de chat

Claude en ChatGPT kunnen het hele bestand doorzoeken met `search_nevo`. NEVO is daar de bron voor voedingswaarden. Alleen bij een verpakt merkproduct gaat het etiket voor. De regels staan in [food-mcp.md](food-mcp.md).

Voorstellen om eigen producten aan NEVO te koppelen, ook veel tegelijk, staan in **Bibliotheek → Voedingsdata**. Zie [nutrition-quality.md](nutrition-quality.md).

## Installatie en controle

Het bestaande Dockerfile neemt de map `seed` mee. De app heeft geen extra pakket, token, extern verzoek of handmatige productie-import nodig. Maak vóór uitrol een herstelbare back-up van de persoonlijke database volgens de bestaande [deployprocedure](deployment-coolify.md).

- `src/nevo.ts` leest bij het eerste gebruik het meegeleverde, ongewijzigde hoofdbestand. De controle omvat SHA-256, versie, schema, unieke codes, eenheden en grenzen van voedingswaarden. Het bestand is UTF-8 met verticale strepen als kolomscheiding en decimale komma’s. De andere vier CSV’s uit het archief zijn niet nodig.
- Een transactie maakt een tijdelijke SQLite-tabel per verbinding. De catalogus verdwijnt bij afsluiten. De versie en hash zijn gekoppeld aan de codeversie. Het openbare bestand komt niet in de persoonlijke export of databaseback-up. Als de controle mislukt, blijven de eigen gegevens onafhankelijk bruikbaar.
- `GET /api/v1/nevo/search?q=658` zoekt lokaal achter de gewone toegangscontrole. De webserver logt het pad zonder zoektekst. Gebruik geen persoonlijke notities als zoekterm. `POST /api/v1/nevo/ingredients` gebruikt de bestaande schrijfbeveiliging. De server controleert bevestiging, versie, code, eenheid en naam. Hij leest zelf de bronwaarden en schrijft het ingrediënt en de gekozen bron in één transactie.
- De migratie voegt alleen `ingredient_source` toe. De tabel koppelt versie, code, bevestigingstijd en brongegevens aan het eigen ingrediënt. Bij verwijderen van een ongebruikt ingrediënt vervalt de koppeling. Historische maaltijden bevatten een eigen kopie in `meal_items_json`. De gegevensexport bevat de gekozen bronnen en licentie.
- Een NEVO-keuze verlaat de vergelijking alleen via een expliciete opslagactie. Voor een maaltijd controleert de server bij het dosisvoorbeeld de gekozen maaltijd of opgeslagen samenstelling. Een onvolledige of afwijkende som geeft geen getal, ook bij nul gram.

### Tests

```sh
npm ci
npm run typecheck
npm run build
npm test
```

`test/nevo.test.ts` controleert onder meer de 23 vooraf geselecteerde zoekvoorbeelden, de drie voorbeeldmaaltijden, importherhaling, de oude database, de gegevensuitvoer en herstel. `test/review-safety.test.ts` dekt de API en de scheiding van de dosishulp. Test na installatie via code 658 en controleer met code 3129 dat er geen opslagknop verschijnt voor ml.

### Volgende versie en terugzetten

Vergelijk bij een nieuwe uitgave de producten per code op toevoegingen, verwijderingen, naam, eenheid en voedingswaarden. Controleer eveneens bronvoorwaarden, gebruikerskeuzes en zoekaliassen. Werk de bestandsnaam, controlesom, versie, aantallen en tests samen bij. Neem de nieuwe uitgave pas op na beoordeling. Rol bij problemen met het bronbestand de laatste werkende NEVO-appversie met de bijbehorende CSV terug. De eigen kopieën blijven leesbaar zonder het oude bronbestand. Een appversie van vóór NEVO kent de bronmarkeringen en de afscherming van de dosishulp niet. Gebruik die niet voor een database waarin al NEVO-producten zijn opgeslagen.

Meet vóór verdere uitbreiding met tien nieuwe ingrediënten of de juiste keuze vaker en sneller lukt. Houd het aantal eenheidsfouten apart bij. Zoektests meten vindbaarheid. Ze meten geen gebruikerssnelheid. Fase 4 voegt huishoudmaten en een beschrijvend overzicht rond trainingen toe. Barcodes, persoonlijk sportvoedingsadvies en uitspraken over oorzaken van glucoseveranderingen vallen buiten deze uitbreiding.

## Bron

Nederlands Voedingsstoffenbestand, NEVO-online versie 2025/9.0, Rijksinstituut voor Volksgezondheid en Milieu (RIVM). Licentie: CC BY 4.0

[Download bij RIVM](https://www.rivm.nl/nederlands-voedingsstoffenbestand/gebruik-nevo-online/download-bestand) · [Copyright en disclaimer](https://www.rivm.nl/nederlands-voedingsstoffenbestand/toegang-nevo-gegevens/nevo-online/copyright-en-disclaimer) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.nl)

GlidePath selecteert voedingsstoffen, indexeert namen en synoniemen, voegt een zoekalias voor droge havermout toe en berekent en rondt porties af. De productkeuzes en gebruiksvoorbeelden zijn van GlidePath.

## Fase 4 · Portiematen

Kies in **Ingrediënten → Zoek in NEVO** bijvoorbeeld code 658. Kies een opscheplepel en vul als aantal `1,5` in. Het eetbare gewicht komt uit op 90 g, met 28,98 g KH. De vergelijking laat twee decimalen zien. De maaltijd rondt het totaal af op één decimaal. Vink desgewenst aan dat dit je standaardportie wordt. Controleer altijd de bereiding en het etiket van je eigen product. Een maat is een schatting. Voor een sportdrank is ook de mengverhouding van belang.

In **Maaltijden** geeft de keuze van een ingrediënt met een eigen standaardgewicht meteen dat gewicht. Je kunt een andere maat of een aantal kiezen. Bij een handmatige aanpassing van de grammen vervalt de gekozen maat. Beschikbare maten verschijnen ook voor eerder uit NEVO opgeslagen ingrediënten met dezelfde bronversie. Losse namen uit Excel krijgen geen automatische NEVO-koppeling. Bestaande recepten openen met het werkelijk opgeslagen gewicht. De rekenbasis blijft gram. De app rekent milliliters niet om naar grammen.

- Bij een RIVM-maat stuurt de browser ook `measure` met `release`, `index` en `count`. De server zoekt de maat op bij het betreffende product en controleert het gewicht op twee decimalen. Voor een opgeslagen standaardportie blijft de oorspronkelijke keuze in de bronkopie staan. Een maaltijdregel bewaart alleen het gramgewicht en de koppeling met het ingrediënt.
- De productieversie bevat `seed/portie-2026-2.1.json`. `src/portions.ts` controleert de SHA-256 bij het eerste gebruik. Een ontbrekend of afwijkend bestand schakelt deze maten uit en geeft een melding in het serverlog. Bestaande recepten, eigen gewichten en handmatige invoer blijven werken. Herstel het bijbehorende bestand en herstart de app. Deze uitbreiding vereist geen nieuwe databasemigratie.
- Voor herbouw download je de CSV-lijsten **Maten** van [Portie-online](https://portie-online.rivm.nl/) per productgroep voor alle producten, zo nodig in delen. Gebruik de volledige set van versie 2026/2.1 met 11.530 regels inclusief overlap tussen groepen. Zet alleen deze puntkomma-CSV's in een aparte map. Draai vanuit de repository `node scripts/import-portions.ts PAD_NAAR_MAP` en controleer met `git diff --stat` en `npm test` dat de uitkomst overeenkomt.
- De generator koppelt op NEVO-code én NEVO-naam. Beide bestanden moeten een gewicht in gram gebruiken. Hij laat onder meer maten met vermelde schil, bot of ander afval, onbereide gewichten en gewichten boven 2.000 g buiten de selectie. Waar mogelijk gebruikt hij het product met de exacte NEVO-naam. Bij varianten toont de interface de productnaam bij de gekozen maat. Dubbele maten met hetzelfde gewicht en dezelfde toelichting vallen weg. Na sortering blijven 6.231 maten voor 1.876 van 2.328 NEVO-producten over. Verander de uitgave, versiecontrole, bestandsnaam, aantallen, hash en tests samen bij een volgende bronupdate.

### Bron van de portiematen

Voedingseenheden en matenbestand, Portie-online versie 2026/2.1 Rijksinstituut voor Volksgezondheid en Milieu.

[Bronbestand](https://doi.org/10.21945/EA81B34B-5472-4DF1-B6E9-7F8A43337DBB) · [Voorwaarden RIVM](https://www.rivm.nl/Voedingseenheden-en-maten/copyright-en-disclaimer) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.nl) · [Bronvermelding en bewerkingen](../seed/PORTIE-LICENSE.txt)

## Fase 4 · Sportvoeding

Bij **Sport & herstel → Voeding rond je training** kun je per training de gelogde voeding en de bijbehorende glucosemetingen bekijken. Gebruik **Vergelijk per sport** voor het aantal trainingen met voeding en de mediaan van de berekende KH per uur. De app laat ook zien voor hoeveel trainingen die waarde bekend is.

- Een moment valt in de twee uur vóór de start, tijdens de training of in de twee uur na afloop. De linkergrens telt mee, de rechtergrens valt in de volgende fase. Een gekozen sportfase beperkt de mogelijke koppelingen. Bij overlap gaat een lopende training voor, dan de dichtstbijzijnde grens en bij gelijke afstand de vroegste start en het laagste ID. Ook trainingen buiten de rapportperiode doen mee aan deze keuze. Een registratie telt hooguit één keer. Een onverenigbare fase wordt apart gemeld.
- De invoer komt uit logboek, dagboek en ingeschakelde Libre-registraties. Een gekoppelde eigen KH-invoer gaat voor. Onbevestigde Libre-waarden en suggesties tellen niet mee. De uurwaarde gebruikt de bekende gelogde KH tijdens de training en de verstreken duur inclusief pauzes, met de geregistreerde duur als terugval. Ontbreekt een registratie tijdens de training of is het KH-totaal onvolledig, dan ontbreekt de uurwaarde.
- Eiwit, vet, vezels en energie komen uit de bij het loggen vastgelegde NEVO-ingrediënten met ongewijzigde KH. De hoeveelheid en portiefactor worden één keer toegepast. Losse extra KH geven geen informatie over de overige voedingswaarden. Het teken ≥ markeert een gedeeltelijke som en een streepje staat voor onbekend. Een ontbrekend eetmoment zegt niets over wat je daadwerkelijk hebt gegeten.
- De glucosegegevens gebruiken de bestaande trainingsanalyse. De verandering vergelijkt de gemiddelden rond de start en het einde. De waarde rond twee uur na afloop gebruikt metingen van 110 tot 130 minuten na afloop. Het overzicht geeft geen voedingsdoel, behandeladvies of insulinedosis.

`test/phase4.test.ts` controleert de bronselectie, portieberekening, historische hoeveelheden, fasegrenzen, overlap, middernacht, pauzes, ontbrekende waarden en gekoppelde Libre-registraties.
