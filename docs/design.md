# Ontwerpstandaard voor GlidePath

Deze standaard geldt voor nieuwe functies en wijzigingen aan bestaande schermen. Ook de sportmodus, het consultverslag, formulieren, verbindingsschermen en nog lege overzichten horen erbij. De [Apple Design-richtlijnen van Emil Kowalski](https://github.com/emilkowalski/skills/blob/main/skills/apple-design/SKILL.md) zijn de inspiratiebron. Hieronder staat hoe GlidePath die toepast op een webapp met persoonlijke meetgegevens.

## Wat de gebruiker moet kunnen doen

| Principe | Keuze voor GlidePath | Toets bij de schermcontrole |
| --- | --- | --- |
| Doel | Begin met de vraag van de gebruiker. Vandaag toont de laatste meting en wat opvalt. Trainingen opent bij de gekozen sessie. | Is de belangrijkste informatie in één oogopslag te herkennen? |
| Regie | Geef naast gebaren altijd een zichtbare actie. Houd bewerken, sluiten en opslaan herkenbaar en gescheiden. | Kun je een formulier verlaten zonder per ongeluk iets op te slaan? |
| Verantwoordelijkheid | Houd bron, ouderdom, eenheid, meetgaten en onzekerheid bij de uitkomst. Toon wat er wordt gedeeld vóór toestemming. | Is een oude waarde herkenbaar als oude waarde? Blijven waarschuwingen zichtbaar als uitleg uit staat? |
| Herkenbaarheid | Gebruik dezelfde namen, pictogrammen en volgorde in het menu, in snelkoppelingen en op de bestemming. | Kun je vanaf een meting of training terug naar de gekozen periode? |
| Flexibiliteit | Pas de indeling aan het beschikbare scherm aan. Laat de gebruiker zelf kiezen tussen automatisch, licht en donker. | Blijft de taak uitvoerbaar bij grotere tekst, met één hand en met een toetsenbord? |
| Eenvoud | Groepeer wat bij elkaar hoort. Toon één hoofdactie per taak en bied uitleg en filters op verzoek aan. | Kun je zonder zoeken een registratie starten of een detail openen? |
| Zorgvuldigheid | Lijn labels, getallen, tijdstippen, pijlen en invoervelden uit. Behandel lange woorden en ontbrekende gegevens als normale invoer. | Past ook een lange sportnaam of bronlink en blijft de eenheid leesbaar? |
| Prettig gebruik | Geef direct een rustige reactie op aanraken en een herkenbare bevestiging na opslaan. | Blijft de bediening beschikbaar tijdens een overgang? Is de uitkomst ook zonder animatie duidelijk? |

## Vorm en bediening

- **Navigatie** komt uit [navigation.js](../public/js/navigation.js). Op een telefoon staan Vandaag, Logboek, Loggen, Inzichten en Sport onderin. Vanaf 760 CSS-pixels is er een navigatiekolom en vanaf 1024 een zijbalk. Hetzelfde scherm heeft op elk apparaat hetzelfde adres. Gebruik een duidelijke actieve staat met `aria-current` of `aria-pressed`. Groepeer lange tabnamen in twee rijen zodra vier kolommen te krap worden.
- **Kleur en diepte** komen uit [style.css](../public/style.css). Gebruik `--bg`, `--card`, `--text`, `--muted`, `--accent`, `--control-line` en voor een actieve keuze `--group` met `--selected` of `--tint` met `--tint-ink`. Gebruik `--radius` voor kaarten. Laat alleen de vaste navigatie doorschijnen. Gebruik bij extra contrast of minder transparantie een effen achtergrond. Combineer kleur met tekst, vorm of een pictogram. Streef naar een tekstcontrast van ten minste 4,5 op 1, voor grote tekst 3 op 1.
- **Typografie** volgt het systeemlettertype met Inter als lokale terugval. Gebruik rem, rustige regelafstand, uitgelijnde cijfers en de bestaande koppen. Geef tekstinvoer op telefoons een berekende grootte van minimaal 16 CSS-pixels. Breek lange woorden en adressen waar nodig af. Voorkom horizontaal scrollen van de pagina en van dialoogvensters. Een brede tabel of een strook oefeningen mag een eigen herkenbaar schuifgebied hebben.
- **Invoer** gebruikt een echt label, een zichtbare focusrand, begrijpelijke foutmeldingen en een gemakkelijk bereikbare hoofdactie. Reserveer minimaal 44 × 44 CSS-pixels voor hoofdknoppen, pictogramknoppen en navigatie. Controleer het scherm met geopend toetsenbord en houd rekening met de veilige ruimte rond schermranden. Een verborgen knop blijft buiten de weergave en de tabvolgorde.
- **Aanraking** geeft bij indrukken meteen feedback. Activeer navigatie en bewaren bij de klik of bevestiging. Gebruik hover alleen als extra aanwijzing bij een geschikte aanwijzer. Hergebruik [panel.js](../public/js/panel.js) voor dialogen. Sluiten en Escape geven de gebruiker een uitweg. Laat de focus na sluiten teruggaan naar de aanroepende bediening waar die nog bestaat.
- **Beweging** volgt de vinger rechtstreeks bij de greep van Menu en Loggen. [sheet-motion.js](../public/js/sheet-motion.js) gebruikt positie en snelheid bij loslaten, kan onderbroken worden en herstelt na annuleren. Laat scrollen, tekstselectie, grafiekbediening en formulieren hun eigen gebaren houden. Respecteer minder beweging, hoog contrast en systeemkleuren. Maak geluid of trilling nooit noodzakelijk.
- **Meetgegevens** blijven leesbaar op een effen vlak. Behoud meettijd, bron, eenheid, bereik en het onderscheid tussen meting, gemiddelde en schatting. Een lege reeks krijgt een uitleg. Wijzig in een visuele aanpassing geen grenswaarden, doseringen, algoritmen, opgeslagen gegevens of toegangsrechten. Gebruik [de taal- en eenheidshulpen](ux-i18n.md).

### Vandaag op een liggende telefoon

Bij maximaal 490 CSS-pixels hoogte en 1023 pixels breedte delen de vijf navigatieknoppen de bovenste rij met Menu en Help. De glucosegrafiek staat direct onder de actuele meting en gebruikt de volle breedte tussen de veilige schermranden. De periodekeuze volgt onder de grafiek. De vier veranderingen passen naast de meting of schuiven bij grote tekst naar een eigen rij. Bij terugdraaien keert de navigatie onderin terug. Een tablet met voldoende hoogte en een breed bureaublad behouden de gewone kolommen.

## Controle vóór oplevering

1. Voeg een route toe aan de navigatie en de router. [De routetest](../test/navigation.test.ts) vergelijkt die lijsten. [De schermcontrole](../scripts/design-audit.mjs) neemt alle routes, bestemmingen en logopties uit de lijsten over. Voeg eigen tabbladen, nieuwe dialoogvensters en bijzondere toestanden toe waar een gewone route ze niet opent.
2. Draai `npm run test:design` en `npm run test:ui`. Gebruik bij wijzigingen aan gedeelde onderdelen ook `npm run test:design -- --full`. Installeer zo nodig eerst de browsers via `npx playwright install chromium webkit`. De tests gebruiken een tijdelijke lokale server met fictieve gegevens. Extern verkeer vanuit de browser is geblokkeerd.
3. Beoordeel naast de cijfers de prioriteit van de tekst, leesbaarheid, uitlijning, plaats van de hoofdactie en begrijpelijkheid van de gekozen toestand. Probeer onder meer lange labels, lege velden, laden, een fout, een verouderde meting en een geldige invoer. Controleer relevante Nederlandse en Engelse tekst, eenheden en een scherm met vergrote tekst. Benoem wat niet op een echt toestel is gecontroleerd.
4. Houd schermafbeeldingen lokaal. Voor een galerij met testbeelden kun je `GP_AUDIT_DIR` instellen op `output/playwright/design`. De controle schrijft dan JPEG's en `results.json` in die map. Publiceer nooit een schermafbeelding met persoonlijke metingen in een pull request.

De automatische controle helpt bij regressies in de geteste toestanden. Een praktijktest met bijvoorbeeld VoiceOver, het iPhone-toetsenbord of een horloge blijft apart nodig om uitspraken te doen over de ervaring op dat apparaat.
