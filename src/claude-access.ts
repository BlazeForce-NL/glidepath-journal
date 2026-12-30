import { inTransaction, type Db } from "./db.ts";
import type { Config } from "./config.ts";
import { CLAUDE_CALLBACK, STANDARD_SCOPE, type Grant } from "./oauth.ts";

// Keep the existing journal/import grant. The owner separately chooses which
// login may also read the health catalogue. Client names and RPC arguments are
// untrusted. Never match mixed callbacks, another subject or a partial grant.
function connections(db: Db, cfg: Config, now: number) {
  const owners = cfg.access?.allowedEmails;
  if (!cfg.mcp || owners?.length !== 1) return [];
  return db.prepare(`SELECT t.id, t.client_id, t.subject, t.claude_health_read, t.access_expires_at
    FROM oauth_token t JOIN oauth_client c USING(client_id)
    WHERE c.redirect_uris=? AND lower(t.subject)=lower(?) AND t.scope=?
      AND t.revoked_at IS NULL AND t.refresh_expires_at>?`)
    .all(JSON.stringify([CLAUDE_CALLBACK]), owners[0]!, STANDARD_SCOPE, now) as {
      id: number; client_id: string; subject: string; claude_health_read: number; access_expires_at: number;
    }[];
}

export function claudeAccess(db: Db, cfg: Config, now: number) {
  const eligible = connections(db, cfg, now);
  return {
    connection: eligible.length === 1 ? eligible[0]!.id : null,
    multiple: eligible.length > 1,
    enabled: eligible.some(c => c.claude_health_read === 1),
  };
}

// Only called by the authenticated owner, never exposed as an MCP operation.
export function setClaudeAccess(db: Db, cfg: Config, input: unknown, now: number) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { connection, enabled } = input as Record<string, unknown>;
  if (typeof enabled !== "boolean" || Object.keys(input).some(k => k !== "connection" && k !== "enabled")) return null;
  return inTransaction(db, () => {
    const current = claudeAccess(db, cfg, now);
    if (enabled) {
      if (!current.connection || connection !== current.connection) return null;
      db.prepare("UPDATE oauth_token SET claude_health_read=1 WHERE id=? AND revoked_at IS NULL").run(current.connection);
    } else {
      // Disabling also works after rotation or if more than one login exists.
      for (const c of connections(db, cfg, now))
        db.prepare("UPDATE oauth_token SET claude_health_read=0 WHERE id=?").run(c.id);
    }
    return claudeAccess(db, cfg, now);
  });
}

export function canReadClaudeHealth(db: Db, cfg: Config, grant: Grant, now: number): boolean {
  if (!grant.tokenId || grant.scopes.join(" ") !== STANDARD_SCOPE) return false;
  return connections(db, cfg, now).some(c =>
    c.id === grant.tokenId && c.client_id === grant.clientId && c.subject === grant.subject &&
    c.claude_health_read === 1 && c.access_expires_at > now);
}
