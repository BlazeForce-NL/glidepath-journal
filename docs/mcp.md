# GlidePath MCP connections

See the [separate, opt-in read-only analysis profile](health-mcp.md) and its [tool catalogue](health-mcp-catalog.md). Existing connections retain their previous permissions. The ChatGPT callback supports three mutually exclusive, read-only profiles. Existing demo and weekly credentials cannot gain health permissions through refresh.

## ChatGPT

On ChatGPT web, open Plugins → Add → Add custom MCP server. Use the existing HTTPS address
`https://glidepath.example.com/mcp`. Select OAuth and dynamic client registration with a
public client. No API key, manual secret or new Cloudflare rule is needed.
GlidePath provides an issuer on success and denial, PKCE S256 and one exact hosted callback
`https://chatgpt.com/connector_platform_oauth_redirect`. If the interface shows a different
callback, check issuer discovery and the exact callback with the owner before changing anything.
Never allow a domain wildcard.

Check the consent page and choose **Testen met voorbeeldgegevens**. Ask for the GlidePath
weekly comparison. Check for `demo: true` and the fixed fictional change from 76% to 82%.
Only `get_glidepath_weekly_summary` appears. It takes no parameters and never returns notes,
routes, raw readings, medication or personal identifiers.

To switch modes, reconnect in ChatGPT and refresh the tool catalogue. Only choose **Mijn weekcijfers delen met
OpenAI** when you want ongoing access to weekly totals and means for glucose, training, sleep,
heart rate and HRV. This always compares the last seven complete local dates with the seven
before them. Missing data stays null and the result includes coverage and counts.
For full read access select **Alle gezondheidsgegevens en analyses delen** and **Volledige leestoegang geven aan ChatGPT**. This grants `glidepath.health` to the exact ChatGPT callback. It provides the weekly comparison plus [all 78 health tools](health-mcp-catalog.md), including historical readings, insulin, medication and unstructured notes. Use date ranges and pagination for the full history. Existing limits apply per request. No routes, photos, secrets, proposals or import tools are included. Access is ongoing until revoked in Gegevens or expired. Coach content needs a separate opt-in in Sport → Coach. Read `get_capabilities.coachingEnabled` before using the three [coaching tools](coaching.md). Extended coaching additionally requires a second opt-in and `get_capabilities.athleteEnabled`. See [athlete data and personal validation](athlete.md).

The server selects a single scope from the pending consent. Refresh cannot widen it.

Optional [coaching changes in ChatGPT](coach-chat.md) require a separate owner decision in the authenticated app, specific to one full connection. Only this connection can see these two additional tools, the [strength](strength.md) tools and the [food](food-mcp.md) tools. The prepare tool produces an expiring preview. Only the save tool can change goals, agreements, reported agreement results and workout plans. A separate opt-in for this login permits sports profile updates and monthly review decisions through the same preview and approval process. No treatment or deletion commands are available. Refresh the ChatGPT tools after turning the option on or off.
Approving again for the same ChatGPT client revokes its previous tokens and pending codes.
Claude and native clients, including Codex, retain their existing rights and tool list.
The following setup and example permissions refer to those clients.


Design and trade-offs: [ADR 0002](adr/0002-mcp-server.md). Off by default.

## 1. Cloudflare: bypass Access for the machine paths only

Claude calls the MCP server from Anthropic's cloud (`160.79.104.0/21`) without a browser session, so these paths must skip Access. The consent page `/oauth/authorize` and everything else stay behind Access.

Zero Trust, Access controls, Applications, Add an application, Self-hosted:

- Name: `glidepath-mcp`
- Destinations (public hostname `glidepath.example.com`), one per path:
  - `/mcp`
  - `/oauth/token`
  - `/oauth/register`
  - `/.well-known/oauth-protected-resource`
  - `/.well-known/oauth-protected-resource/mcp`
  - `/.well-known/oauth-authorization-server`
- Policy: action **Bypass**, include **Everyone**.

Cloudflare picks the most specific application per path, so these paths use `glidepath-mcp` and the rest keeps using `glidepath`. Do **not** add `/oauth/authorize` or a wildcard such as `/oauth/*`.

Check that no WAF rule, Bot Fight Mode or Managed Challenge blocks POSTs to `/mcp` from Anthropic's range.

## 2. Coolify: turn it on

Add to the resource's environment variables:

| Variable | Value |
|---|---|
| `GLIDEPATH_MCP` | `on` |
| `GLIDEPATH_PUBLIC_URL` | `https://glidepath.example.com` |

The container refuses to start when MCP is on but Access or `GLIDEPATH_ALLOWED_EMAILS` is missing. Deploy. Migration 2 adds the OAuth, audit and journal tables (take a backup first).

Quick check from any machine:

```bash
curl -s https://glidepath.example.com/.well-known/oauth-protected-resource/mcp   # JSON with "resource"
curl -si -X POST https://glidepath.example.com/mcp | head -5                       # 401 with WWW-Authenticate: Bearer resource_metadata=...
curl -si https://glidepath.example.com/api/activities | head -3                    # still a Cloudflare Access redirect
```

## 3. Claude: add the connector

claude.ai, Settings, Connectors, Add custom connector:

- Name: `Glidepath`
- URL: `https://glidepath.example.com/mcp`
- Leave OAuth client ID and secret empty (Claude registers itself).

Connect: the browser shows the Cloudflare login (if not signed in), then the Glidepath consent page. Check that it says it returns to `claude.ai`, then "Toestaan". The connector syncs to the Claude iPhone app.

Claude Code: `claude mcp add --transport http glidepath https://glidepath.example.com/mcp`, then `/mcp` to sign in. The consent page warns for loopback addresses; only approve when you just started it yourself.

### Optional full health reads for an existing Claude.ai connection

The owner can expand one standard Claude.ai login in **Gegevens → Koppeling met je AI-assistent → Wat mag Claude lezen?**. Review the disclosure and select **Claude volledige leestoegang geven, inclusief notities**. This shares all 17 read categories, including free text, coaching and athlete data. Claude can then discover and call the same 79 health reads as ChatGPT alongside its 28 standard tools. The only non-read tools are Suunto import, journal proposals, [food proposals](food-mcp.md) and [strength programme proposals](strength.md). Proposals still require confirmation in GlidePath. ChatGPT's sharing controls and optional coaching commands remain independent.

Use **Extra leestoegang voor Claude uitzetten** to remove those 79 reads immediately. The original journal access can still include text. Use **Intrekken** to stop the entire connection. A new login starts with the standard choice again. A normal token refresh carries the decision within one login without changing OAuth scopes. A client with a local callback, a mixed callback registration, a restricted category grant or an ambiguous choice of logins cannot enable this option.

Verify with `tools/list` and `get_capabilities`. Check for `notes:read`, the two insulin tools and both coach write flags set to false. The global `readOnly` flag is false for this combined connection because the original import and journal proposal tools remain available. Client-side tool lists may need refreshing.

## 4. Use

- "Hoe was mijn glucose rond de training van gisteren?" uses `list_activities` and `get_activity_context`.
- "Wat doet hardlopen met mijn glucose?" uses `get_sport_glucose_insights`: sessions, patterns with n, a 90% interval and a confidence label. Descriptive only.
- "Hoeveel tijd zat ik deze week in range?" uses `get_glucose_summary`.
- "Noteer: net pasta gegeten, ongeveer 80 gram koolhydraten." creates a proposal. Open Glidepath, "Voorstellen om te bevestigen", tap "Klopt, opslaan" or "Weggooien".

- "Controleer mijn hele productlijst en zet verbeteringen klaar." prepares a correction batch for Voedingsdata. See [nutrition-quality.md](nutrition-quality.md).
- "Ik at vanavond chili, maar met 150 gram rijst." or "Maak een gezondere variant van mijn chili." creates a food proposal. See [food-mcp.md](food-mcp.md).
- Suunto: see [suunto.md](suunto.md). `import_suunto_data` needs the scope `glidepath.import` (added 2026-12-17); a connection made before that date must be reconnected once.

## 5. Revoke and inspect

In the app: "Koppelingen (AI-assistent)" lists connections with the last call and a button to revoke. "Laatste aanroepen" shows tool, arguments (dates and ids only), outcome and size. Also remove the connector in Claude.

Emergency stop: set `GLIDEPATH_MCP` to empty and redeploy, or remove the `glidepath-mcp` Access application (then `/mcp` is behind Access again and every MCP call fails).

## 6. Privacy reminder

For Claude, tool results go to Anthropic. ChatGPT sends its selected comparison to OpenAI. Check Claude's privacy settings (model training, retention). Prefer summaries; ask for raw readings only when needed.
