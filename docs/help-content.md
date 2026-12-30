# In-app help: structure and how to add text

Status: 2026-12-18. The app explains itself in three places. All text lives in the client catalogs
(`public/i18n/<nl|en>/<ns>.json`); there is one text per item, shown wherever it is needed.

## Where help appears

| Place | Code | Text keys |
|---|---|---|
| "Wat zie je hier" on top of a screen | `screenIntro(ns)` in `public/js/help.js` | `<ns>.help.intro` |
| (i) button next to a tile, chart, column or field | `info("<ns>.<item>")` in `public/js/help.js` | `<ns>.help.<item>.*` |
| Help centre `#/uitleg` | `public/js/views/help-center.js` | `help.*` plus every `<ns>.help.<item>` |

An explanation (`<ns>.help.<item>`) has these fields. Only `what` is required; without it no (i) button is
shown and the help centre skips the item.

- For everyone, plain language: `title`, `what` (what it is), `read` (how to read it), `watch` (what to look out for).
- Folded under "Voor zorgverleners": `calc` (exact rule), `limits`, `source`.

Glucose numbers in help texts use placeholders (`{low}`, `{high}`, `{veryLow}`, `{veryHigh}`, `{tight}`,
`{unit}`) so they follow the chosen unit. Never write "mmol/L" in a string.

## Help centre

- **Overview**: search, a "getting started" card, the screens grouped like the menu, the guides grouped by
  purpose (beginnen, cijfers begrijpen, zorg/veiligheid/privacy, vragen).
- **Search** runs in the browser over screen texts, guides, glossary terms and every field explanation.
  Accents and case are ignored; all typed words must match. No request leaves the page.
- **Screen page** `#/uitleg?topic=<screen>`: the screen text (`help.screens.<screen>`), links to the screen,
  and every explanation of its namespaces (found with `keysWith()` in `i18n.js`, so a new item appears
  automatically). `&item=<ns>.<item>` opens one and scrolls to it; the "Meer uitleg" link in each (i) panel
  uses this.
- **Guide page** `#/uitleg?topic=<guide>`: one renderer per guide in `GUIDE_PAGES`.

Screens and their namespaces (`SCREENS` in `help-center.js`):

| Topic | Routes | Namespaces |
|---|---|---|
| today | vandaag | today |
| logbook | logboek | logbook |
| journal | dagboek | journal |
| dashboard | dashboard, rapport | dashboard, report |
| events | momenten | events |
| days | dagen | days |
| sport | sport | sport |
| sportglucose | sport-glucose | sportglucose |
| training | trainingen | training |
| library | maaltijden, ingredienten, insuline, factoren | library |
| nevo | ingredienten | nevo |
| data | gegevens | data |
| settings | instellingen | settings |

Guides (`help.guides.<id>`): `start`, `sources`, `meals`, `assistant`, `glossary`, `agp`, `calc`, `consult`,
`safety`, `privacy`, `faq`.

## Adding or changing text

1. New (i) button: add `<ns>.help.<item>` with at least `what` to both `nl` and `en`, then call
   `info("<ns>.<item>")` next to the element. The help centre lists it on the screen's page by itself.
2. New screen: add it to `SCREENS` and `GROUPS` in `help-center.js`, add `help.screens.<topic>` and
   `help.links.<route>`.
3. New guide: add `help.guides.<id>` (with `title` and `summary`), a renderer in `GUIDE_PAGES` and the id in
   `GUIDE_GROUPS`. Search picks up every string under `help.guides.<id>`.
4. Run `npm test`: `test/i18n-client.test.ts` fails when a key or placeholder exists in one language only.

## Rules for the text

- Descriptive only. No insulin, correction or treatment advice; the dose calculator is explained, not
  recommended. Point to the diabetes team for personal targets.
- Say what is an estimate (photo portions, AI proposals, watch values) and that the sensor app leads for
  alarms and decisions right now.
- Write for the user, not about the code. File paths and API routes belong only in `calc` or `source`.
- The app no longer refers to the old Excel logbook. Reference rows imported from it are called the
  "startlijst" / "starter list"; their stored origin value stays `excel`.
- Still open (plan R1): a healthcare professional reviews the medical help text.
