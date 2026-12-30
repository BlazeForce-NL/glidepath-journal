# LibreLinkUp in GlidePath

De koppeling leest sensormetingen voor één persoon via de onofficiële volginterface van Abbott. De synchronisatie kan vertragen of stoppen. Blijf de sensor-app gebruiken voor waarschuwingen. GlidePath geeft geen alarmen. LibreView-exports blijven bruikbaar.

## Eenmalig koppelen

1. Nodig vanuit de Libre-app een apart volgaccount uit. Gebruik een eigen wachtwoord voor dit account. Rond de aanmelding af in LibreLinkUp en accepteer de uitnodiging.
2. Controleer in LibreLinkUp dat dit account alleen jouw eigen metingen ziet. De koppeling weigert meerdere personen. Controleer de identiteit zelf bij de eerste koppeling.
3. Open GlidePath via HTTPS. Kies **Gegevens → LibreLinkUp koppelen**. Vul daar de gegevens van het volgaccount in en kies **Controleren en koppelen**. Deel ze nooit in een chat of ticket.
4. Controleer **Laatste meting** en **laatst opgehaald**. De eerste tijd komt van de sensor, de tweede van de server. Open **Vandaag** en vergelijk de tijd en waarde met de app. Een succesvolle controle kan oude waarden opleveren.
5. Bij **Gegevens → Ontkoppelen** stopt het ophalen en verdwijnt de opgeslagen aanmelding. Eerder ontvangen metingen blijven staan. Je kunt daarnaast de uitnodiging intrekken in de Libre-app.

## Werking en herstel

- De server haalt normaal elke minuut de grafiek op, ook met de browser dicht. Een zichtbaar scherm ververst na ontvangst en bij terugkeer naar de app. De telefoon, internetverbinding en Abbott bepalen wanneer er iets nieuws beschikbaar is.
- De actuele meting en de historie in het antwoord worden gecombineerd op UTC-meettijd. Alleen nieuwe geldige metingen worden bewaard. Een CSV houdt voorrang in de overlap. Voor de statistieken telt maximaal één aanvullende LibreLinkUp-meting per kwartier. Vandaag kan fijnere stappen tonen na de laatste CSV-meting.
- Na vijf minuten zonder nieuwe meting geeft de synchronisatiebewaking een melding bij de standaardinstelling. Bij fouten verlengt de server de wachttijd en respecteert hij de door Abbott gevraagde pauze. Controleer bij problemen de telefoon, de verbinding en eventuele openstaande stappen in de LibreLinkUp-app. Koppel opnieuw bij een gewijzigd wachtwoord of een andere persoon.
- Nieuwe meetpunten worden per import vastgelegd. De originele meting staat in `source_record`; er komt geen apart bestand per ophaalronde meer. Bestanden van eerdere rondes ruimt de server kort na het starten op, alleen als hij het bestand uit `source_record` kan nabouwen met dezelfde SHA-256 als bij de import. Andere bestanden blijven staan. De database groeit bij ophalen per minuut met ongeveer 0,6 GB per jaar. Bewaak bij langdurig gebruik de schijfruimte en de duur van de externe hersteltest.

## Controle van sensormetingen

Onder **Gegevens** staan de laatste dagelijkse controle en de perioden waarvoor nog metingen ontbreken. De server controleert op de eerste minuut van een nieuwe lokale dag en haalt een gemiste controle na een herstart in. Hij kijkt naar de vorige veertien kalenderdagen en vandaag, vanaf de beschikbare LibreLinkUp-historie. De controle gebruikt sensorhistorie uit LibreLinkUp en LibreView, slaat bewust gewiste perioden over en rekent losse scans niet mee. De app berekent de actuele stand ook bij iedere verversing.

- Een onderbreking langer dan 20 minuten blijft in de grafiek open. Bij terugkeer van de verbinding kan de volgende grafiek uit LibreLinkUp de ontbrekende historie aanvullen. De app wacht hiervoor tot 30 minuten na de eerste meting na de onderbreking. Daarna verschijnt er bij onvolledig herstel een melding in de app. Deze verdwijnt zodra de periode is aangevuld.
- Vanaf 12 uur na het begin van de onderbreking kan het oudste deel buiten de opgevraagde historie vallen. Controleer dan of je LibreView-export extra metingen bevat en kies de CSV bij **Gegevens**. GlidePath maakt zelf geen ontbrekende waarden aan.
- Bij ophalen per minuut worden in de afgelopen 24 uur ook tussenpozen van meer dan 5 tot en met 20 minuten als minder detail vermeld. Opeenvolgende kwartiermetingen kunnen de tijdlijn dus herstellen zonder alle oorspronkelijke minuutmetingen terug te brengen.
- De lijn volgt de meetpunten zonder extra pieken of dalen. Voor **Vandaag** staat van twee metingen binnen vijf seconden de laatste op de lijn en de eerdere als losse stip. De opslag en berekeningen blijven gelijk.

Zichtbare schermen luisteren via `/api/v1/live` naar een signaal na een wijziging. Dit signaal bevat geen meetwaarden. De app haalt gegevens opnieuw op via de bestaande beveiligde routes. Bij wegvallen van de verbinding probeert de app opnieuw te verbinden en controleert ze ongeveer elke 15 seconden op wijzigingen. Dit heeft geen invloed op hoe vaak de server LibreLinkUp benadert. Een verborgen scherm sluit de verbinding en haalt de actuele stand op zodra het weer zichtbaar is.

## Beheer

De ingebouwde aanmelding vereist één toegestane gebruiker en een afzonderlijke, blijvende sleutelmap in `GLIDEPATH_LLU_KEY_DIR`. De Coolify-configuratie koppelt hiervoor een apart volume aan `/var/lib/glidepath-keys`. De server bewaart het volgaccount en een vingerafdruk van de gevolgde persoon versleuteld in `follower.enc` onder de gegevensmap. Het sleutelmateriaal, het accountbestand en het inlogtoken horen niet bij de database-export of de externe back-up. Na herstel op een nieuwe server opnieuw koppelen. Gebruik één serverproces per database.

Een vooraf ingestelde aanmelding via `GLIDEPATH_LLU_EMAIL` en `GLIDEPATH_LLU_PASSWORD` heeft voorrang. Beheer die als geheimen. `GLIDEPATH_LLU_REGION` is standaard `eu`. `GLIDEPATH_LLU_INTERVAL_MIN` geldt voor die serverconfiguratie en accepteert hele minuten van 1 t/m 360. Voor de via de app ingestelde koppeling geldt één minuut. Gebruik één methode tegelijk, ontkoppel in de app voordat je overstapt. De opdracht `llu-poll` werkt uitsluitend met de servervariabelen.

Het interne statusoverzicht staat achter de gewone gebruikerscontrole op `GET /api/v1/librelinkup`. Log uitsluitend controles, tijden en aantallen. De service doet geen verzending naar Nightscout. Zie [ADR 0003](adr/0003-librelinkup-polling.md) voor de ontwerpkeuzes.
