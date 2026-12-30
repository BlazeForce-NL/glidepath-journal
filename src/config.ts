import { join } from "node:path";

export interface Config {
  dataDir: string;
  dbPath: string;
  rawDir: string;
  host: string;
  port: number;
  timeZone: string;
  authUser: string | null;
  authPassword: string | null;
  /** Cloudflare Access; null when the app is not behind Access (e.g. VPN-only setup). */
  access: { teamDomain: string; audience: string; allowedEmails: string[] } | null;
  targetLow: number;
  targetHigh: number;
  /**
   * MCP endpoint for AI clients (ADR 0002); null when off. Needs Cloudflare Access,
   * because the OAuth consent page relies on the Access identity.
   */
  mcp: { publicUrl: string; maxDays?: number } | null;
  /** LibreLinkUp poller (ADR 0003); null when off. */
  llu: { email: string; password: string; region: string; intervalMin: number } | null;
  /** Garmin Connect Personal API (docs/garmin.md); null when off. The key itself is entered in the app, or given by the deployment. */
  garmin?: { key: string | null; intervalMin: number } | null;
  /** Separate persistent key volume for opt-in setup in the authenticated app. */
  lluKeyDir?: string;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

export function loadConfig(): Config {
  const dataDir = process.env.GLIDEPATH_DATA_DIR ?? join(process.cwd(), "data", "local");
  const timeZone = process.env.GLIDEPATH_TIME_ZONE ?? "Europe/Amsterdam";
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    throw new Error(`GLIDEPATH_TIME_ZONE is not a valid IANA zone: ${timeZone}`);
  }
  const authUser = process.env.GLIDEPATH_AUTH_USER || null;
  const authPassword = process.env.GLIDEPATH_AUTH_PASSWORD || null;
  if ((authUser === null) !== (authPassword === null)) {
    throw new Error("Set both GLIDEPATH_AUTH_USER and GLIDEPATH_AUTH_PASSWORD, or neither");
  }
  if (authPassword !== null && authPassword.length < 16) {
    throw new Error("GLIDEPATH_AUTH_PASSWORD must be at least 16 characters");
  }
  const teamDomain = process.env.GLIDEPATH_CF_ACCESS_TEAM_DOMAIN || null;
  const audience = process.env.GLIDEPATH_CF_ACCESS_AUD || null;
  if ((teamDomain === null) !== (audience === null)) {
    throw new Error("Set both GLIDEPATH_CF_ACCESS_TEAM_DOMAIN and GLIDEPATH_CF_ACCESS_AUD, or neither");
  }
  if (teamDomain !== null && !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(teamDomain)) {
    throw new Error("GLIDEPATH_CF_ACCESS_TEAM_DOMAIN must look like <team>.cloudflareaccess.com");
  }
  const allowedEmails = (process.env.GLIDEPATH_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const access = teamDomain && audience ? { teamDomain, audience, allowedEmails } : null;
  // Publicly reachable deployments (Coolify) set this so a missing Access config fails closed.
  if (process.env.GLIDEPATH_REQUIRE_ACCESS === "true" && access === null) {
    throw new Error("GLIDEPATH_REQUIRE_ACCESS=true but Cloudflare Access is not configured");
  }
  let mcp: Config["mcp"] = null;
  if (process.env.GLIDEPATH_MCP === "on") {
    const raw = process.env.GLIDEPATH_PUBLIC_URL ?? "";
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new Error("GLIDEPATH_MCP=on needs GLIDEPATH_PUBLIC_URL, e.g. https://glidepath.example.com");
    }
    if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash || u.username) {
      throw new Error("GLIDEPATH_PUBLIC_URL must be a bare https origin without path");
    }
    if (access === null) throw new Error("GLIDEPATH_MCP=on needs Cloudflare Access (the consent page uses its identity)");
    if (access.allowedEmails.length === 0) throw new Error("GLIDEPATH_MCP=on needs GLIDEPATH_ALLOWED_EMAILS");
    const maxDays = Number(process.env.GLIDEPATH_MCP_MAX_DAYS ?? 90);
    if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 366) throw new Error("GLIDEPATH_MCP_MAX_DAYS must be 1..366");
    mcp = { publicUrl: u.origin, maxDays };
  }
  let llu: Config["llu"] = null;
  const lluEmail = process.env.GLIDEPATH_LLU_EMAIL || null;
  const lluPassword = process.env.GLIDEPATH_LLU_PASSWORD || null;
  if ((lluEmail === null) !== (lluPassword === null)) throw new Error("Set both GLIDEPATH_LLU_EMAIL and GLIDEPATH_LLU_PASSWORD, or neither");
  if (lluEmail && lluPassword) {
    const region = (process.env.GLIDEPATH_LLU_REGION || "eu").toLowerCase();
    if (!/^[a-z]{2}[0-9]?$/.test(region)) throw new Error("GLIDEPATH_LLU_REGION must look like eu, eu2, us");
    const intervalMin = num("GLIDEPATH_LLU_INTERVAL_MIN", 1);
    if (!Number.isInteger(intervalMin) || intervalMin < 1 || intervalMin > 360) throw new Error("GLIDEPATH_LLU_INTERVAL_MIN must be between 1 and 360");
    llu = { email: lluEmail, password: lluPassword, region, intervalMin };
  }
  const garminMode = process.env.GLIDEPATH_GARMIN || "off";
  if (garminMode !== "on" && garminMode !== "off") throw new Error("GLIDEPATH_GARMIN must be on or off");
  const garminInterval = num("GLIDEPATH_GARMIN_INTERVAL_MIN", 60);
  if (!Number.isInteger(garminInterval) || garminInterval < 30 || garminInterval > 1440) throw new Error("GLIDEPATH_GARMIN_INTERVAL_MIN must be between 30 and 1440");
  return {
    dataDir,
    dbPath: join(dataDir, "glidepath.db"),
    rawDir: join(dataDir, "raw"),
    host: process.env.GLIDEPATH_HOST ?? "127.0.0.1",
    port: num("GLIDEPATH_PORT", 3000),
    timeZone,
    authUser,
    authPassword,
    access,
    targetLow: num("GLIDEPATH_TARGET_LOW", 3.9),
    targetHigh: num("GLIDEPATH_TARGET_HIGH", 10.0),
    mcp,
    llu,
    garmin: garminMode === "on" ? { key: process.env.GLIDEPATH_GARMIN_KEY || null, intervalMin: garminInterval } : null,
    ...(process.env.GLIDEPATH_LLU_KEY_DIR ? { lluKeyDir: process.env.GLIDEPATH_LLU_KEY_DIR } : {}),
  };
}
