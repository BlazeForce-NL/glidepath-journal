import { createPublicKey, createVerify, type KeyObject } from "node:crypto";

/**
 * Verifies the Cloudflare Access JWT (header `Cf-Access-Jwt-Assertion`).
 *
 * Cloudflare Access only protects traffic that goes through Cloudflare. Anyone
 * who reaches the server's IP directly with a forged Host header would skip
 * it, so the app checks the signed token itself: RS256 signature against the
 * team's public keys, issuer, audience (the Access application's AUD tag) and
 * expiry. See https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 */

export interface AccessConfig {
  /** e.g. "example.cloudflareaccess.com" */
  teamDomain: string;
  /** Application Audience (AUD) tag from the Access application. */
  audience: string;
}

export interface AccessIdentity {
  email: string | null;
  sub: string;
}

type Jwk = { kid: string; kty: string; n: string; e: string; alg?: string };
type FetchKeys = (url: string) => Promise<Jwk[]>;

const KEY_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_S = 60;

const defaultFetchKeys: FetchKeys = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Access certs fetch failed: HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  return body.keys ?? [];
};

function b64urlJson(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
}

export function createAccessVerifier(cfg: AccessConfig, fetchKeys: FetchKeys = defaultFetchKeys, now = () => Date.now()) {
  const issuer = `https://${cfg.teamDomain}`;
  const certsUrl = `${issuer}/cdn-cgi/access/certs`;
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  let inflight: Promise<void> | null = null;

  const refresh = (): Promise<void> => {
    inflight ??= fetchKeys(certsUrl)
      .then((list) => {
        const next = new Map<string, KeyObject>();
        for (const k of list) {
          if (k.kty !== "RSA" || !k.kid) continue;
          next.set(k.kid, createPublicKey({ key: { kty: "RSA", n: k.n, e: k.e }, format: "jwk" }));
        }
        keys = next;
        fetchedAt = now();
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  const keyFor = async (kid: string): Promise<KeyObject | undefined> => {
    if (!keys.has(kid) || now() - fetchedAt > KEY_TTL_MS) {
      // Unknown kid can mean key rotation; refetch, but at most once a minute.
      if (now() - fetchedAt > 60_000 || keys.size === 0) await refresh();
    }
    return keys.get(kid);
  };

  /** Returns the identity, or null when the token is missing or invalid. Never throws on bad input. */
  return async function verify(token: string | undefined): Promise<AccessIdentity | null> {
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [h, p, s] = parts as [string, string, string];
    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = b64urlJson(h);
      payload = b64urlJson(p);
    } catch {
      return null;
    }
    if (header.alg !== "RS256" || typeof header.kid !== "string") return null;

    let key: KeyObject | undefined;
    try {
      key = await keyFor(header.kid);
    } catch (err) {
      console.error(`access: ${(err as Error).message}`);
      return null;
    }
    if (!key) return null;

    const ok = createVerify("RSA-SHA256").update(`${h}.${p}`).verify(key, Buffer.from(s, "base64url"));
    if (!ok) return null;

    const t = Math.floor(now() / 1000);
    if (payload.iss !== issuer) return null;
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(cfg.audience)) return null;
    if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_S < t) return null;
    if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > t) return null;
    if (typeof payload.sub !== "string") return null;

    return { sub: payload.sub, email: typeof payload.email === "string" ? payload.email : null };
  };
}

export type AccessVerifier = ReturnType<typeof createAccessVerifier>;
