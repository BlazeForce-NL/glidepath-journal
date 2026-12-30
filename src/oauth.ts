import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { inTransaction, type Db } from "./db.ts";

/**
 * Minimal OAuth 2.1 authorization server for the MCP endpoint (ADR 0002).
 *
 * - Clients register themselves (RFC 7591) but only with redirect URIs on a
 *   fixed allowlist: hosted callbacks (Claude, ChatGPT) and local clients.
 * - The authorize endpoint stays behind Cloudflare Access. Only someone who
 *   passes Access (and is on GLIDEPATH_ALLOWED_EMAILS) can approve a client,
 *   so open registration does not open the data.
 * - Public clients only, PKCE S256 required, codes live 60 s and work once,
 *   access tokens 1 h, refresh tokens 30 days and rotate on every use.
 * - Codes and tokens are stored as SHA-256 hashes.
 */

import { HEALTH, isPermission, permissions } from "./analytics/health/access.ts";
export const SCOPES = {
  ...HEALTH,
  "glidepath.demo": "Alleen vaste voorbeeldcijfers lezen",
  "glidepath.health": "Alle gezondheidsgegevens en analyses lezen, inclusief notities en historische metingen",
  "glidepath.weekly": "Twee weekoverzichten van glucose, sport, slaap en herstel lezen",
  "glidepath.read": "Je tijdlijn lezen: trainingen, glucose-samenvattingen en metingen, krachttraining, journal en imports",
  "glidepath.propose": "Journal-items en wijzigingen van je krachtprogramma voorstellen. Er verandert pas iets als je het in Glidepath bevestigt",
  "glidepath.import": "Meetdata uit je Suunto (trainingen, slaap, herstel, stappen) importeren. Originelen blijven bewaard met herkomst",
} as const;
export type Scope = keyof typeof SCOPES;
// Internal pending choice for a new client that did not request specific
// scopes. Never advertised, accepted as a scope, or issued on a token.
const PROFILE_CHOICE = "@choose-readonly-or-standard";
const STANDARD: Scope[] = ["glidepath.read", "glidepath.propose", "glidepath.import"];
export const STANDARD_SCOPE = STANDARD.join(" ");
const CHATGPT: Scope[] = ["glidepath.demo", "glidepath.weekly", "glidepath.health"];
export const ALL_SCOPES = [...STANDARD, ...CHATGPT, ...permissions];

// This issuer supplies RFC 9207 iss on success and denial. Match the stable
// production callback byte-for-byte, never a hostname or arbitrary path.
export const CHATGPT_CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";

export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CODE_TTL_MS = 60_000;
const PENDING_TTL_MS = 10 * 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
const MAX_CLIENTS = 200;
const MAX_BODY = 16 * 1024;

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const token = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export class OAuthError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, description: string) {
    super(description);
    this.status = status;
    this.code = code;
  }
  body(): Record<string, string> {
    return { error: this.code, error_description: this.message };
  }
}

/** Hosted redirects are exact. Native clients such as Codex use loopback (RFC 8252). */
export function redirectAllowed(uri: string): boolean {
  if (uri === CLAUDE_CALLBACK || uri === CHATGPT_CALLBACK) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1") && !u.username && !u.password && !u.hash;
}

/** A registered redirect matches a requested one exactly, except that loopback ports are ignored. */
function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  try {
    const a = new URL(registered);
    const b = new URL(requested);
    const loop = (u: URL): boolean => u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
    return loop(a) && loop(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

export async function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new OAuthError(413, "invalid_request", "request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export interface Grant {
  clientId: string;
  subject: string;
  scopes: Scope[];
  /** Internal row identifier, never returned as part of the token response. */
  tokenId?: number;
}

export function createOAuth(db: Db, publicUrl: string, now = () => Date.now()) {
  const resource = `${publicUrl}/mcp`;

  const metadata = {
    protectedResource: () => ({
      resource,
      authorization_servers: [publicUrl],
      scopes_supported: ALL_SCOPES,
      bearer_methods_supported: ["header"],
      resource_name: "Glidepath",
    }),
    authorizationServer: () => ({
      issuer: publicUrl,
      authorization_endpoint: `${publicUrl}/oauth/authorize`,
      token_endpoint: `${publicUrl}/oauth/token`,
      registration_endpoint: `${publicUrl}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ALL_SCOPES,
      authorization_response_iss_parameter_supported: true,
    }),
    resourceMetadataUrl: `${publicUrl}/.well-known/oauth-protected-resource/mcp`,
  };

  function register(body: unknown): Record<string, unknown> {
    const b = (body ?? {}) as Record<string, unknown>;
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === "string")) {
      throw new OAuthError(400, "invalid_redirect_uri", "redirect_uris must be a non-empty array of strings");
    }
    const chatgpt = uris.includes(CHATGPT_CALLBACK);
    if (!uris.every(redirectAllowed) || (chatgpt && uris.length !== 1)) {
      throw new OAuthError(400, "invalid_redirect_uri", "redirect URI not allowed by this server");
    }
    const method = b.token_endpoint_auth_method ?? "none";
    if (method !== "none") throw new OAuthError(400, "invalid_client_metadata", "only public clients (token_endpoint_auth_method=none)");
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM oauth_client").get() as { n: number };
    if (n >= MAX_CLIENTS) {
      // Drop clients that never got a token before refusing.
      db.prepare(
        "DELETE FROM oauth_client WHERE client_id NOT IN (SELECT client_id FROM oauth_token) AND created_at < ?",
      ).run(now() - PENDING_TTL_MS);
      const again = db.prepare("SELECT COUNT(*) AS n FROM oauth_client").get() as { n: number };
      if (again.n >= MAX_CLIENTS) throw new OAuthError(400, "invalid_client_metadata", "too many registered clients");
    }
    const name = chatgpt ? "ChatGPT" : typeof b.client_name === "string" ? b.client_name.replace(/[\u0000-\u001f]/g, "").slice(0, 80) : "";
    const clientId = `gp_${token(18)}`;
    const createdAt = now();
    db.prepare("INSERT INTO oauth_client (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)").run(
      clientId,
      name || "Onbekende client",
      JSON.stringify(uris),
      createdAt,
    );
    return {
      client_id: clientId,
      ...(chatgpt ? { scope: CHATGPT.join(" ") } : {}),
      client_id_issued_at: Math.floor(createdAt / 1000),
      client_name: name || undefined,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  function client(clientId: string): { client_id: string; client_name: string; redirect_uris: string[] } | null {
    const row = db.prepare("SELECT client_id, client_name, redirect_uris FROM oauth_client WHERE client_id = ?").get(clientId) as
      | { client_id: string; client_name: string; redirect_uris: string }
      | undefined;
    return row ? { ...row, redirect_uris: JSON.parse(row.redirect_uris) as string[] } : null;
  }

  /**
   * Validates an authorization request. Errors about the client or redirect URI
   * must be shown to the user, not redirected (RFC 6749 4.1.2.1), so they throw;
   * the caller renders them.
   */
  function startAuthorization(q: URLSearchParams): {
    pendingId: string;
    clientName: string;
    redirectHost: string;
    scopes: Scope[];
    offerSeparateProfile: boolean;
  } {
    const c = client(q.get("client_id") ?? "");
    if (!c) throw new OAuthError(400, "invalid_client", "Onbekende client.");
    const redirectUri = q.get("redirect_uri") ?? "";
    if (!redirectAllowed(redirectUri) || !c.redirect_uris.some((r) => redirectMatches(r, redirectUri))) {
      throw new OAuthError(400, "invalid_request", "Deze redirect-URI hoort niet bij de client.");
    }
    if (q.get("response_type") !== "code") throw new OAuthError(400, "unsupported_response_type", "Alleen response_type=code.");
    const challenge = q.get("code_challenge") ?? "";
    if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      throw new OAuthError(400, "invalid_request", "PKCE met S256 is verplicht.");
    }
    if (q.getAll("resource").some(r => r !== resource)) throw new OAuthError(400, "invalid_target", "Onbekende resource.");
    // Registration names are untrusted. Only the exact registered callback
    // determines the ceiling. The consent step narrows this further.
    const chatgpt = redirectUri === CHATGPT_CALLBACK;
    if (chatgpt && !q.get("state")) throw new OAuthError(400, "invalid_request", "Ontbrekende OAuth-state.");
    const allowed = chatgpt ? CHATGPT : [...STANDARD,...permissions];
    const existing = !chatgpt && !q.has("scope") ? db.prepare(
      "SELECT scope FROM oauth_token WHERE client_id=? AND revoked_at IS NULL AND refresh_expires_at>? ORDER BY id DESC LIMIT 1"
    ).get(c.client_id,now()) : undefined;
    const offerSeparateProfile = !chatgpt && !q.has("scope") && !existing;
    const previous = typeof existing?.scope === "string" ? existing.scope : null;
    const requested = (q.get("scope") ?? previous ?? (chatgpt ? CHATGPT : STANDARD).join(" ")).split(" ").filter(Boolean);
    const scopes = allowed.filter((s) => requested.includes(s));
    if (scopes.length === 0) throw new OAuthError(400, "invalid_scope", "Geen geldige scope gevraagd.");

    db.prepare("DELETE FROM oauth_pending WHERE created_at < ?").run(now() - PENDING_TTL_MS);
    const pendingId = token(24);
    db.prepare(
      `INSERT INTO oauth_pending (id, client_id, redirect_uri, state, code_challenge, scope, resource, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(pendingId, c.client_id, redirectUri, q.get("state"), challenge, offerSeparateProfile ? PROFILE_CHOICE : scopes.join(" "), resource, now());
    return { pendingId, clientName: c.client_name, redirectHost: new URL(redirectUri).host, scopes, offerSeparateProfile };
  }

  /** Finishes the consent form. Returns the URL to redirect the browser to. */
  function decide(pendingId: string, decision: string, subject: string, categories: string[] = []): string {
    const p = db.prepare("SELECT * FROM oauth_pending WHERE id = ?").get(pendingId) as
      | { client_id: string; redirect_uri: string; state: string | null; code_challenge: string; scope: string; created_at: number }
      | undefined;
    if (!p || p.created_at < now() - PENDING_TTL_MS) throw new OAuthError(400, "invalid_request", "Dit verzoek is verlopen. Start opnieuw vanuit je client.");
    db.prepare("DELETE FROM oauth_pending WHERE id = ?").run(pendingId);
    const target = new URL(p.redirect_uri);
    if (p.state !== null) target.searchParams.set("state", p.state);
    target.searchParams.set("iss", publicUrl);
    if (decision === "deny") {
      target.searchParams.set("error", "access_denied");
      return target.toString();
    }
    let scope = p.scope;
    if (p.redirect_uri === CHATGPT_CALLBACK) {
      const chosen = CHATGPT.find(s => s === decision && p.scope.split(" ").includes(s));
      if (!chosen || categories.length) throw new OAuthError(400, "invalid_scope", "Kies één van de aangeboden toegangen.");
      scope = chosen;
      // Switching back to demo must also stop previously approved real access.
      // Pending codes cannot be exchanged to undo this decision.
      revoke(p.client_id);
    } else if (p.scope === PROFILE_CHOICE) {
      if (decision === "approve" && !categories.length) {
        scope = STANDARD.join(" ");
      } else if (decision === "health" && categories.length && categories.every(isPermission)) {
        scope = permissions.filter(s => categories.includes(s)).join(" ");
      } else {
        throw new OAuthError(400,"invalid_scope","Kies één profiel en alleen de aangeboden categorieën.");
      }
      // A parallel authorisation must not silently supersede this selection.
      revoke(p.client_id);
    } else if (p.scope.split(" ").some(isPermission)) {
      if (decision !== "health" || !categories.length || categories.some(s => !isPermission(s) || !p.scope.split(" ").includes(s)))
        throw new OAuthError(400, "invalid_scope", "Kies minimaal één aangeboden gegevenscategorie.");
      scope = permissions.filter(s => categories.includes(s)).join(" ");
      revoke(p.client_id);
    } else if (decision !== "approve" || categories.length) {
      throw new OAuthError(400, "invalid_request", "Onbekende keuze.");
    } else if (p.redirect_uri === CLAUDE_CALLBACK &&
      db.prepare("SELECT 1 FROM oauth_token WHERE client_id=? AND claude_health_read=1 AND revoked_at IS NULL").get(p.client_id)) {
      // Reauthorizing this client replaces the expanded login. The new
      // consent screen promises standard access only.
      revoke(p.client_id);
    }
    const code = token(32);
    db.prepare(
      `INSERT INTO oauth_code (code_hash, client_id, redirect_uri, code_challenge, scope, subject, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(sha(code), p.client_id, p.redirect_uri, p.code_challenge, scope, subject, now() + CODE_TTL_MS);
    target.searchParams.set("code", code);
    return target.toString();
  }

  function issue(clientId: string, subject: string, scope: string, coachAccess: string | null = null, claudeHealthRead = 0, researchAccess:string|null = null): Record<string, unknown> {
    const access = token(32);
    const refresh = token(32);
    const t = now();
    db.prepare(
      `INSERT INTO oauth_token (client_id, subject, scope, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at, coach_access, claude_health_read,research_access)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(clientId, subject, scope, sha(access), t + ACCESS_TTL_MS, sha(refresh), t + REFRESH_TTL_MS, t, coachAccess, claudeHealthRead, researchAccess);
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refresh,
      scope,
    };
  }

  function exchange(form: URLSearchParams): Record<string, unknown> {
    const grantType = form.get("grant_type");
    const clientId = form.get("client_id") ?? "";
    if (!client(clientId)) throw new OAuthError(401, "invalid_client", "unknown client");
    if (form.getAll("resource").some(r => r !== resource)) throw new OAuthError(400, "invalid_target", "unknown resource");

    if (grantType === "authorization_code") {
      const code = form.get("code") ?? "";
      const row = db.prepare("SELECT * FROM oauth_code WHERE code_hash = ?").get(sha(code)) as
        | { client_id: string; redirect_uri: string; code_challenge: string; scope: string; subject: string; expires_at: number; used_at: number | null }
        | undefined;
      if (!row || row.client_id !== clientId) throw new OAuthError(400, "invalid_grant", "invalid code");
      if (row.used_at !== null) {
        // Replay of a code: revoke what it produced (OAuth 2.1 4.1.3).
        db.prepare("UPDATE oauth_token SET revoked_at = ?, coach_access=NULL, claude_health_read=0 WHERE client_id = ? AND revoked_at IS NULL").run(now(), clientId);
        throw new OAuthError(400, "invalid_grant", "code already used");
      }
      if (row.expires_at < now()) throw new OAuthError(400, "invalid_grant", "code expired");
      if (form.get("redirect_uri") !== row.redirect_uri) throw new OAuthError(400, "invalid_grant", "redirect_uri mismatch");
      const verifier = form.get("code_verifier") ?? "";
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError(400, "invalid_grant", "invalid code_verifier");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (challenge !== row.code_challenge) throw new OAuthError(400, "invalid_grant", "PKCE verification failed");
      db.prepare("UPDATE oauth_code SET used_at = ? WHERE code_hash = ?").run(now(), sha(code));
      db.prepare("DELETE FROM oauth_code WHERE expires_at < ?").run(now() - 24 * 3600_000);
      return issue(clientId, row.subject, row.scope);
    }

    if (grantType === "refresh_token") {
      const refresh = form.get("refresh_token") ?? "";
      const row = db.prepare("SELECT * FROM oauth_token WHERE refresh_hash = ?").get(sha(refresh)) as
        | { id: number; client_id: string; subject: string; scope: string; refresh_expires_at: number; revoked_at: number | null; coach_access:string|null; claude_health_read:number; research_access:string|null }
        | undefined;
      if (!row || row.client_id !== clientId || row.revoked_at !== null || row.refresh_expires_at < now()) {
        throw new OAuthError(400, "invalid_grant", "invalid refresh token");
      }
      return inTransaction(db, () => {
        const rotated = db.prepare(`UPDATE oauth_token SET revoked_at=?, coach_access=NULL, claude_health_read=0
          WHERE id=? AND revoked_at IS NULL AND coach_access IS ? AND claude_health_read=? AND research_access IS ?`)
          .run(now(), row.id, row.coach_access, row.claude_health_read, row.research_access);
        if (!rotated.changes) throw new OAuthError(400,"invalid_grant","refresh no longer valid");
        return issue(clientId, row.subject, row.scope, row.coach_access, row.claude_health_read, row.research_access);
      });
    }

    throw new OAuthError(400, "unsupported_grant_type", "unsupported grant_type");
  }

  /** Returns the grant behind a bearer token, or null. */
  function authenticate(authorization: string | undefined): Grant | null {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(authorization ?? "");
    if (!m || !m[1]) return null;
    const row = db.prepare("SELECT id, client_id, subject, scope, access_expires_at, revoked_at FROM oauth_token WHERE access_hash = ?").get(sha(m[1])) as
      | { id:number; client_id: string; subject: string; scope: string; access_expires_at: number; revoked_at: number | null }
      | undefined;
    if (!row || row.revoked_at !== null || row.access_expires_at < now()) return null;
    return { clientId: row.client_id, subject: row.subject, scopes: row.scope.split(" ") as Scope[], tokenId:row.id };
  }

  /** Active connections for the settings screen. */
  function connections(): unknown[] {
    return db
      .prepare(
        `SELECT c.client_id AS clientId, c.client_name AS clientName, t.scope, MIN(t.created_at) AS firstAt,
                MAX(t.created_at) AS lastRefreshAt,
                MAX(t.coach_access IS NOT NULL) AS coachWrite, MAX(t.coach_access LIKE 'profile:%') AS profileWrite,
                MAX(t.claude_health_read) AS claudeHealth,
                MAX(t.research_access IS NOT NULL) AS researchRead,
                MAX(t.research_access LIKE 'propose:%' OR t.research_access LIKE 'manage:%') AS researchPropose,
                MAX(t.research_access LIKE 'calculate:%' OR t.research_access LIKE 'manage:%') AS researchRun,
                (SELECT MAX(at) FROM mcp_audit a WHERE a.client_id=c.client_id AND a.outcome='ok'
                  AND a.tool IN ('save_coaching_changes','run_research_analysis')) AS lastSaveAt,
                (SELECT MAX(at) FROM mcp_audit a WHERE a.client_id = c.client_id) AS lastCallAt
           FROM oauth_client c JOIN oauth_token t ON t.client_id = c.client_id
          WHERE t.revoked_at IS NULL AND t.refresh_expires_at > ?
          GROUP BY c.client_id ORDER BY lastRefreshAt DESC`,
      )
      .all(now());
  }

  function revoke(clientId: string): number {
    db.prepare("DELETE FROM oauth_pending WHERE client_id = ?").run(clientId);
    db.prepare("DELETE FROM oauth_code WHERE client_id = ? AND used_at IS NULL").run(clientId);
    const r = db.prepare("UPDATE oauth_token SET revoked_at = ?, coach_access=NULL, claude_health_read=0 WHERE client_id = ? AND revoked_at IS NULL").run(now(), clientId);
    return Number(r.changes);
  }

  return { resource, metadata, register, startAuthorization, decide, exchange, authenticate, connections, revoke };
}

export type OAuth = ReturnType<typeof createOAuth>;
