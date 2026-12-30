import { randomUUID } from "node:crypto";
import { CHATGPT_CALLBACK, CLAUDE_CALLBACK, STANDARD_SCOPE, type Grant } from "../oauth.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";

export class ResearchError extends Error {
  status: number;
  constructor(code = "invalid", status = 400) {
    super("research_" + code);
    this.status = status;
  }
}
export function check(value: unknown, code = "invalid", status = 400): asserts value {
  if (!value) throw new ResearchError(code, status);
}
export type Viewer = { owner: string; source: "chatgpt" | "claude" | "owner"; session: string };
export type ResearchAccess = Viewer & { mode: "read" | "propose" | "calculate" | "manage" };
export const localViewer = (owner: string): Viewer => ({ owner, source: "owner", session: "owner" });

type Connection = {
  id: number;
  client_id: string;
  subject: string;
  scope: string;
  access_expires_at: number;
  provider: "chatgpt" | "claude";
  research_access: string | null;
};
function connections(db: Db, cfg: Config, owner: string, now: number) {
  const emails = cfg.access?.allowedEmails;
  if (!cfg.mcp || emails?.length !== 1 || emails[0] !== owner) return [];
  return db
    .prepare(
      `SELECT t.id, t.client_id, t.subject, t.scope, t.access_expires_at, t.research_access,
    CASE WHEN t.scope='glidepath.health' THEN 'chatgpt' ELSE 'claude' END AS provider
    FROM oauth_token t JOIN oauth_client c USING(client_id)
    WHERE lower(t.subject)=? AND t.revoked_at IS NULL AND t.refresh_expires_at>?
    AND ((c.redirect_uris=? AND t.scope='glidepath.health')
      OR (c.redirect_uris=? AND t.scope=? AND t.claude_health_read=1)) ORDER BY t.id`,
    )
    .all(
      owner,
      now,
      JSON.stringify([CHATGPT_CALLBACK]),
      JSON.stringify([CLAUDE_CALLBACK]),
      STANDARD_SCOPE,
    ) as Connection[];
}
export function researchAccess(db: Db, cfg: Config, g: Grant, now: number): ResearchAccess | null {
  if (!g.tokenId) return null;
  const owner = g.subject.toLowerCase();
  const t = connections(db, cfg, owner, now).find(
    (t) =>
      t.id === g.tokenId &&
      t.client_id === g.clientId &&
      t.subject === g.subject &&
      t.scope === g.scopes.join(" ") &&
      t.access_expires_at > now,
  );
  const session = t?.research_access;
  if (!session || !t || !/^(read|propose|calculate|manage):[a-f0-9-]{36}$/.test(session)) return null;
  return { owner, session, source: t.provider, mode: session.split(":")[0] as ResearchAccess["mode"] };
}
export function connectionsForOwner(db: Db, cfg: Config, owner: string, now: number) {
  const rows = connections(db, cfg, owner, now);
  return (["chatgpt", "claude"] as const).map((provider) => {
    const same = rows.filter((t) => t.provider === provider);
    return {
      provider,
      connection: same.length === 1 ? same[0]!.id : null,
      multiple: same.length > 1,
      mode: same.some(r=>r.research_access?.startsWith("manage:")) ? "manage"
        : same.some(r=>r.research_access?.startsWith("calculate:")) ? "calculate"
        : same.some((r) => r.research_access?.startsWith("propose:"))
        ? "propose"
        : same.some((r) => r.research_access)
          ? "read"
          : "off",
    };
  });
}
export function setResearchAccess(db: Db, cfg: Config, owner: string, now: number, input: Record<string, unknown>) {
  const { provider, connection, mode } = input;
  check(
    Object.keys(input).every((k) => ["provider", "connection", "mode"].includes(k)) &&
      (mode === "read" || mode === "propose" || mode === "calculate" || mode === "manage" || mode === "off") &&
      (provider === "chatgpt" || provider === "claude"),
  );
  const rows = connections(db, cfg, owner, now).filter((c) => c.provider === provider);
  check(mode === "off" || (rows.length === 1 && rows[0]!.id === connection), "changed", 409);
  for (const row of rows) {
    if (mode !== "off" && row.research_access?.startsWith(mode + ":")) continue;
    if (row.research_access)
      db.prepare("DELETE FROM research_proposal WHERE owner=? AND session=? AND state='pending'").run(
        owner,
        row.research_access,
      );
    db.prepare("UPDATE oauth_token SET research_access=? WHERE id=? AND revoked_at IS NULL").run(
      mode === "off" ? null : mode + ":" + randomUUID(),
      row.id,
    );
  }
  audit(db, localViewer(owner), now, "permission", provider, null, mode);
  return connectionsForOwner(db, cfg, owner, now);
}
export function validSession(db: Db, user: Viewer, now: number) {
  return user.source === "owner"
    ? user.session === "owner"
    : !!db
        .prepare(
          `SELECT 1 FROM oauth_token
    WHERE lower(subject)=? AND research_access=? AND revoked_at IS NULL AND refresh_expires_at>?`,
        )
        .get(user.owner, user.session, now);
}
export function audit(
  db: Db,
  v: Viewer,
  now: number,
  operation: string,
  item: string,
  revision: number | null,
  outcome: string,
) {
  db.prepare(
    "INSERT INTO research_audit(owner,at,source,operation,item,revision,outcome) VALUES(?,?,?,?,?,?,?)",
  ).run(v.owner, now, v.source, operation, item, revision, outcome);
}
