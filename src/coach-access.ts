import { randomUUID } from "node:crypto";
import type { Db } from "./db.ts";
import type { Config } from "./config.ts";
import { CHATGPT_CALLBACK, type Grant } from "./oauth.ts";
import { sharedAthlete } from "./athlete.ts";
import { clearChatCoaching, CoachingError } from "./coaching.ts";

// Full read access alone never authorizes a write. Bind the independent owner
// decision to the exact login. Refresh carries the decision, re-linking does not.
function connections(db: Db, cfg: Config, now: number) {
  const owners = cfg.access?.allowedEmails;
  if (owners?.length !== 1 || !sharedAthlete(db)) return [];
  return db
    .prepare(
      `SELECT t.id, t.client_id, t.subject, t.coach_access, t.access_expires_at FROM oauth_token t
    JOIN oauth_client c USING(client_id)
    WHERE t.scope='glidepath.health' AND t.revoked_at IS NULL AND t.refresh_expires_at>?
    AND lower(t.subject)=lower(?) AND c.redirect_uris=?`,
    )
    .all(now, owners[0]!, JSON.stringify([CHATGPT_CALLBACK])) as {
    id: number;
    client_id: string;
    subject: string;
    coach_access: string | null;
    access_expires_at: number;
  }[];
}
// coach_access is an opaque, server-issued session identifier. An untagged
// grant (including all existing grants) can only edit the original coach plan.
const profileGrant = "profile:";
export function canWriteProfile(session: string | null) {
  return session?.startsWith(profileGrant) === true;
}
export function chatAccess(db: Db, cfg: Config, now: number) {
  const eligible = connections(db, cfg, now);
  return {
    enabled: eligible.some((c) => !!c.coach_access),
    profileWriteEnabled: eligible.some((c) => canWriteProfile(c.coach_access)),
    connection: eligible.length === 1 ? eligible[0]!.id : null,
    multiple: eligible.length > 1,
  };
}
export function setChatAccess(db: Db, cfg: Config, body: Record<string, unknown>, now: number) {
  if (
    typeof body.enabled !== "boolean" ||
    Object.keys(body).some((k) => !["action", "connection", "enabled"].includes(k))
  )
    throw new CoachingError("invalid");
  const actual = chatAccess(db, cfg, now);
  if (body.enabled && (!actual.connection || body.connection !== actual.connection)) throw new CoachingError("changed");
  if (!body.enabled) clearChatCoaching(db);
  else if (!actual.enabled)
    db.prepare("UPDATE oauth_token SET coach_access=? WHERE id=? AND revoked_at IS NULL").run(
      randomUUID(),
      actual.connection,
    );
  return chatAccess(db, cfg, now);
}
export function setProfileAccess(db: Db, cfg: Config, body: Record<string, unknown>, now: number) {
  if (body.action !== "shareProfileWrite" || typeof body.enabled !== "boolean" ||
      Object.keys(body).some((key) => !["action", "connection", "enabled"].includes(key)))
    throw new CoachingError("invalid");
  const actual = chatAccess(db, cfg, now);
  if (body.enabled && (!actual.enabled || !actual.connection || actual.connection !== body.connection))
    throw new CoachingError("changed");
  // Rotate on both transitions so a pending offer cannot survive revocation,
  // including when the owner enables the same permission again.
  for (const c of connections(db, cfg, now)) {
    if (!c.coach_access || canWriteProfile(c.coach_access) === body.enabled) continue;
    db.prepare("UPDATE oauth_token SET coach_access=? WHERE id=? AND revoked_at IS NULL AND coach_access=?")
      .run((body.enabled ? profileGrant : "") + randomUUID(), c.id, c.coach_access);
  }
  return chatAccess(db, cfg, now);
}
export function chatSession(db: Db, cfg: Config, grant: Grant, now: number) {
  if (!grant.tokenId || grant.scopes.length !== 1 || grant.scopes[0] !== "glidepath.health") return null;
  const row = connections(db, cfg, now).find(
    (c) =>
      c.id === grant.tokenId &&
      c.client_id === grant.clientId &&
      c.subject === grant.subject &&
      c.access_expires_at > now,
  );
  return row?.coach_access ?? null;
}
