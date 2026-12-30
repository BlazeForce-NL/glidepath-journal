# ADR 0002: MCP server so Claude can read the timeline and propose journal items

- Status: **proposed** (2026-12-13), code ready on a branch; goes live only after the user approves the Cloudflare change in [mcp.md](../mcp.md)
- Date: 2026-12-13
- Decision owner: the maintainer

## Context

Glidepath is meant to be voice-first. The user may already talk to Claude on a phone. If Claude can read the Glidepath timeline and write journal items, the voice part needs no own speech pipeline for now: "how did my glucose behave during yesterday's run?" or "I just ate pasta, about 80 grams of carbs" can go through Claude.

The Model Context Protocol (MCP) is the standard way to give Claude (claude.ai web, Desktop, mobile, Claude Code) tools on a remote server. Remote MCP servers are called from Anthropic's cloud, not from the phone.

Constraints:

1. The app sits behind Cloudflare Access. Access redirects anything without a browser session to a login page, so an MCP client cannot get through as is.
2. Health data is special-category data (GDPR art. 9). Every tool call sends data to the AI provider.
3. Safety rules: no autonomous insulin or treatment advice, no replacing sensor alarms, originals intact with provenance.
4. Architecture rule: the AI proposes, the backend validates, the person confirms.

**What MCP does not solve.** Claude on the phone has no access to LibreView, LibreLink or the Suunto app. MCP moves data between Claude and Glidepath; it does not fetch measurements from Abbott or Suunto. Measurements still come from exports or from a separate connector (the user chose a LibreLinkUp connector on 2026-12-13, separate work). Feeding whole export files through a chat is possible in theory but slow, expensive in tokens and the model may alter values on the way, which breaks "originals intact"; it is not offered.

## Decision

### 1. Transport

Streamable HTTP at `https://glidepath.example.com/mcp`, stateless subset: one JSON-RPC message per POST, JSON response, no sessions, no SSE stream (`GET /mcp` returns 405, which the spec allows). Protocol versions 2025-11-25, 2025-06-18 and 2025-03-26.

Hand-written (about 150 lines) instead of the official TypeScript SDK, to keep zero runtime dependencies. Interoperability was checked with `@modelcontextprotocol/sdk` 1.32.2 as client: discovery, dynamic registration, PKCE, initialize, tools/list and tools/call all work. Trade-off: new protocol features need manual work. Switch to the SDK if we need resources, prompts, streaming or sampling.

### 2. Authorization: own OAuth server, consent behind Cloudflare Access

| Path | Behind Access? | Protection |
|---|---|---|
| `/mcp` | No (bypass) | Bearer token issued by Glidepath, scope check per tool, `Origin` check |
| `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server` | No (bypass) | Public metadata only |
| `/oauth/register` | No (bypass) | Open dynamic registration (RFC 7591), but exact hosted redirects for Claude and ChatGPT or HTTP loopback; max 200 clients |
| `/oauth/token` | No (bypass) | PKCE S256, codes 60 s single-use, code replay revokes tokens |
| `/oauth/authorize` | **Yes** | Access login + e-mail on `GLIDEPATH_ALLOWED_EMAILS`; consent page; POST checks `Origin` |
| everything else | Yes | unchanged |

Open registration does not open the data: a client can only get a code through the consent page, which only the user can reach. Access tokens live 1 hour, refresh tokens 30 days and rotate on every use. Codes and tokens are stored as SHA-256 hashes. Tokens carry the approving e-mail and stop working when that e-mail leaves the allowlist. The app has a "Koppelingen" section to see and revoke connections.

**Alternative considered: Cloudflare Access Managed OAuth.** Access can act as the OAuth server itself (with dynamic registration) and still send `Cf-Access-Jwt-Assertion` to the origin, so the app would need almost no code. Rejected for now: there is an open report that claude.ai custom connectors fail against Access Managed OAuth before the login appears (missing `resource` parameter / `WWW-Authenticate`, [anthropics/claude-ai-mcp#410](https://github.com/anthropics/claude-ai-mcp/issues/410)), while Claude Code works. Revisit when that is fixed; it would remove the bypass paths.

### 3. Tools and data minimisation

| Tool | Scope | What it returns |
|---|---|---|
| `list_activities` | read | Workouts in a period (max 50): start, duration, distance, sample counts |
| `get_activity_context` | read | Glucose before/during/after a workout as first/last/min/max/change, HR mean/max. Points only with `include_series=true`, capped |
| `get_glucose_summary` | read | Time in range, mean, SD, CV, per-day figures; max 31 days |
| `get_glucose_readings` | read | Individual readings, max 24 h window |
| `list_journal` | read | Confirmed entries and open proposals |
| `list_imports` | read | Import counts and glucose date range, no file names |
| `propose_journal_entry` | propose | Stores a **proposal** (meal, symptom, stress, note, or a named period with start and end) |

- Summaries by default; raw points only on request and within short windows.
- Never sent: names, device serial numbers, GPS, file names, raw files.
- All calculations are deterministic code in Glidepath; the model only phrases them.
- Server instructions and tool descriptions tell the model: no dosing or treatment advice, sensor lag, record only what the user said.

### 4. Writing: proposals only

`propose_journal_entry` writes to `journal_proposal`. Nothing appears in the journal until the user taps "Klopt, opslaan" in the app; then a `journal_entry` is created with `source = mcp_proposal` and a link to the proposal. Imported measurements are never changed through MCP. Max 50 open proposals. Insulin entries record what the user says was taken; the tool rejects fields that do not fit the kind.

### 5. Audit

Table `mcp_audit`: time, client, approving identity, tool, safe arguments (dates, ids, window sizes; never free text or values), outcome, number of items and bytes returned. The app shows the last 50 calls. Request logs still contain no query strings or values.

## Consequences

**Data leaves the server.** Everything a tool returns goes to Anthropic as part of the conversation and is processed under Anthropic's terms and the user's Claude privacy settings (training opt-out, retention). Glidepath cannot control that. This is a conscious choice by the user for convenience, in the same way as asking Claude about personal health today. Mitigations: minimisation above, scopes (a read-only connection is possible), revocation, audit.

**Attack surface.** Four new public paths bypass Access. They are small, validated and covered by tests (`test/mcp.test.ts`), and the consent step stays behind Access. A bug in token handling would expose data without Access in between; that is the main residual risk.

**Operations.** Requires a Cloudflare change (Access bypass app for the machine paths) and two env vars in Coolify. Off by default (`GLIDEPATH_MCP` unset).

**Medical device line.** Read tools return descriptive statistics of the user's own data; no tool returns advice, predictions or dose calculations. This keeps Glidepath on the "personal journal" side, as in the product plan.

## Open

- Re-evaluate Access Managed OAuth when claude.ai works with it.
- Whether to add `get_daily_activity` and weather tools once W51 tables exist.
- Retention for `mcp_audit` (now unlimited; small rows).
