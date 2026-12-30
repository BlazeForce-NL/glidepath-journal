import { openServerDb, logRoute, releaseInfo } from "./operations.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, statSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { importFile, MAX_IMPORT_BYTES } from "./importers/index.ts";
import { timingSafeEqual, createHash } from "node:crypto";
import { loadConfig, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import { startLluFileCleanup } from "./importers/librelinkup.ts";
import { getTimeline, listActivities, listImports } from "./timeline.ts";
import { createAccessVerifier, type AccessIdentity, type AccessVerifier } from "./cfaccess.ts";
import { ALL_SCOPES, CHATGPT_CALLBACK, createOAuth, OAuthError, readBody, SCOPES } from "./oauth.ts";

const MCP_MAX_BODY = 4 * 1024 * 1024;
import { isPermission, permissions } from "./analytics/health/access.ts";
import { createMcp, SUPPORTED_VERSIONS } from "./mcp/server.ts";
import { claudeAccess, setClaudeAccess } from "./claude-access.ts";
import { callbackPath, createSuuntoSync } from "./suunto-service.ts";
import { decideProposal, listProposals } from "./journal.ts";
import { liveFeed } from "./live.ts";
import { startDailyReview } from "./sensor-review.ts";
import { createLluService, type LluService } from "./llu-service.ts";
import { reconcileBasal } from "./basal-schedule.ts";
import { startForecastLab } from "./forecast-lab.ts";
import { createApi } from "./api.ts";
import { seedReference } from "./reference.ts";
import { getSettings } from "./settings.ts";
import { createGarminSync } from "./wearables/garmin/service.ts";
import { createWearableRoutes } from "./wearables/routes.ts";
import { sourceAuditTick } from "./sources/audit.ts";
import { auditTick } from "./nutrition-batch.ts";

/**
 * Web server for the timeline. Imports go through POST /api/import (behind the
 * same auth as everything else) or through the CLI on the server.
 *
 * Two supported front doors:
 * - VPN (Tailscale/WireGuard): bind to the VPN address or 127.0.0.1.
 * - Public domain behind Cloudflare Access (Coolify): every request except
 *   /healthz must carry a valid Access JWT, so bypassing Cloudflare by hitting
 *   the server IP directly gets a 403.
 * Optional HTTP Basic auth adds a further layer in both cases. Responses are never cached and request logs contain no
 * query strings or health values.
 */
const PUBLIC_DIR = join(import.meta.dirname, "..", "public");
const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/vision/clip-583fd111.onnx": { file: "vision/clip-583fd111.onnx", type: "application/octet-stream" },
  "/vision/ort.wasm.min.mjs": { file: "vision/ort.wasm.min.mjs", type: "text/javascript" },
  "/vision/ort-wasm-simd-threaded.mjs": { file: "vision/ort-wasm-simd-threaded.mjs", type: "text/javascript" },
  "/vision/ort-wasm-simd-threaded.wasm": { file: "vision/ort-wasm-simd-threaded.wasm", type: "application/wasm" },
  "/vision-notices.txt": { file: "vision-notices.txt", type: "text/plain; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml" },
  // iOS ignores SVG for the home screen icon.
  "/apple-touch-icon.png": { file: "apple-touch-icon.png", type: "image/png" },
  // The old standalone training page is now a screen of the app (#/trainingen); old links still work.
  "/trainingen": { file: "index.html", type: "text/html; charset=utf-8" },
};

/** Module scripts, fonts and UI translations: a strict name pattern per folder, so no path can escape public/. */
const STATIC_DIRS: { prefix: string; dir: string; pattern: RegExp; types: Record<string, string> }[] = [
  { prefix: "/js/", dir: "js", pattern: /^(views\/)?[a-z][a-z0-9-]*\.js$/, types: { js: "text/javascript; charset=utf-8" } },
  { prefix: "/fonts/", dir: "fonts", pattern: /^[a-z][a-z0-9-]*\.(woff2|txt)$/i, types: { woff2: "font/woff2", txt: "text/plain; charset=utf-8" } },
  // Client catalogs per language (public/i18n/<lang>/<name>.json); only the two supported languages.
  { prefix: "/i18n/", dir: "i18n", pattern: /^(nl|en)\/[a-z][a-z0-9-]*\.json$/, types: { json: "application/json; charset=utf-8" } },
];

/** Maps a request path to a file under public/ and its type, or undefined. Exported for tests. */
export function staticAsset(pathname: string): { file: string; type: string } | undefined {
  const fixed = STATIC[pathname];
  if (fixed) return fixed;
  for (const d of STATIC_DIRS) {
    if (!pathname.startsWith(d.prefix)) continue;
    const rest = pathname.slice(d.prefix.length);
    if (!d.pattern.test(rest)) return undefined;
    const type = d.types[rest.slice(rest.lastIndexOf(".") + 1).toLowerCase()];
    return type ? { file: join(d.dir, rest), type } : undefined;
  }
  return undefined;
}

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

export function createApp(db: Db, cfg: Config, verifyAccess?: AccessVerifier, llu?: LluService, shutdown?: AbortSignal,
  suunto = createSuuntoSync(db,cfg), garmin = createGarminSync(db, cfg)) {
  const wearables = createWearableRoutes(db, cfg, garmin);
  const expected = cfg.authUser && cfg.authPassword ? digest(`${cfg.authUser}:${cfg.authPassword}`) : null;
  const verify = cfg.access ? (verifyAccess ?? createAccessVerifier(cfg.access)) : null;
  const allowedEmails = cfg.access?.allowedEmails ?? [];

  const oauth = cfg.mcp ? createOAuth(db, cfg.mcp.publicUrl) : null;
  const mcp = cfg.mcp ? createMcp(db, cfg, Date.now, () => {
    const s = llu?.status().state;
    return { lastSuccessAt: s?.lastSuccessAt ?? null, failed: s ? !!s.lastError : null };
  }) : null;
  seedReference(db);
  const api = createApi(db, cfg, llu);
  const subscribe = liveFeed(db, shutdown);

  /** The Access identity, "none" when Access is not configured, or null when the request must be refused. */
  const accessIdentity = async (req: IncomingMessage): Promise<AccessIdentity | "none" | null> => {
    if (!verify) return "none";
    const h = req.headers["cf-access-jwt-assertion"];
    const id = await verify(Array.isArray(h) ? h[0] : h);
    if (!id) return null;
    if (allowedEmails.length === 0) return id;
    return id.email !== null && allowedEmails.includes(id.email.toLowerCase()) ? id : null;
  };

  const authorized = (req: IncomingMessage): boolean => {
    if (!expected) return true;
    const h = req.headers.authorization ?? "";
    if (!h.startsWith("Basic ")) return false;
    const decoded = Buffer.from(h.slice(6), "base64").toString("utf8");
    return timingSafeEqual(digest(decoded), expected);
  };

  const send = (res: ServerResponse, status: number, body: string | Buffer, type: string): void => {
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };
  const sameOrigin = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  };

  /**
   * Upload of one export file as the raw request body. CSRF: a cross-site page
   * cannot send the custom header without a CORS preflight, which this server
   * never grants; an Origin header, when present, must match the Host.
   */
  const handleImport = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    if (req.headers["x-glidepath-import"] !== "1") return json(res, 400, { error: "missing X-Glidepath-Import header" });
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return json(res, 403, { error: "cross-origin upload" });
    const declared = Number(req.headers["content-length"] ?? NaN);
    if (Number.isFinite(declared) && declared > MAX_IMPORT_BYTES) return json(res, 413, { error: "file too large" });

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_IMPORT_BYTES) return json(res, 413, { error: "file too large" });
      chunks.push(chunk as Buffer);
    }
    if (size === 0) return json(res, 400, { error: "empty file" });

    // Keep only a safe base name; the extension decides the raw file's suffix.
    const name = basename(url.searchParams.get("name") ?? "upload").replace(/[^\w.\- ]/g, "_").slice(0, 120) || "upload";
    const dir = mkdtempSync(join(tmpdir(), "glidepath-upload-"));
    try {
      const file = join(dir, name);
      writeFileSync(file, Buffer.concat(chunks), { mode: 0o600 });
      const s = importFile(db, file, { rawDir: cfg.rawDir, timeZone: cfg.timeZone });
      // A Libre export may bring the evening's long-acting dose: drop an unconfirmed scheduled one.
      reconcileBasal(db, getSettings(db), cfg.timeZone);
      const r = s.report as { rejected?: unknown[]; warnings?: unknown[] };
      // Counts and line numbers only; no health values in the response or logs.
      return json(res, 200, {
        fileName: s.fileName, sourceType: s.sourceType, status: s.status, jobId: s.jobId,
        rowsTotal: s.rowsTotal, rowsNew: s.rowsNew, rowsDuplicate: s.rowsDuplicate, rowsRejected: s.rowsRejected,
        rejected: (r.rejected ?? []).slice(0, 20), warnings: (r.warnings ?? []).slice(0, 20),
      });
    } catch (err) {
      return json(res, 422, { error: (err as Error).message });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  /**
   * Endpoints that machines (MCP clients) call without a browser, so without a
   * Cloudflare Access session. Cloudflare must bypass Access for exactly these
   * paths (docs/mcp.md); the app protects them itself with OAuth.
   */
  const handleMachine = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (!oauth || !mcp) return false;
    const p = url.pathname;
    const m = req.method;
    if (m === "GET" && (p === "/.well-known/oauth-protected-resource" || p === "/.well-known/oauth-protected-resource/mcp")) {
      json(res, 200, oauth.metadata.protectedResource());
      return true;
    }
    if (m === "GET" && p === "/.well-known/oauth-authorization-server") {
      json(res, 200, oauth.metadata.authorizationServer());
      return true;
    }
    if (m === "POST" && p === "/oauth/register") {
      try {
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (err) {
          if (err instanceof OAuthError) throw err;
          throw new OAuthError(400, "invalid_client_metadata", "body must be JSON");
        }
        json(res, 201, oauth.register(body));
      } catch (err) {
        if (!(err instanceof OAuthError)) throw err;
        json(res, err.status, err.body());
      }
      return true;
    }
    if (m === "POST" && p === "/oauth/token") {
      try {
        if (!String(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
          throw new OAuthError(400, "invalid_request", "use application/x-www-form-urlencoded");
        }
        json(res, 200, oauth.exchange(new URLSearchParams(await readBody(req))), { Pragma: "no-cache" });
      } catch (err) {
        if (!(err instanceof OAuthError)) throw err;
        json(res, err.status, err.body());
      }
      return true;
    }
    if (p === "/mcp") {
      if (!sameOrigin(req)) {
        json(res, 403, { error: "origin not allowed" });
        return true;
      }
      const grant = oauth.authenticate(req.headers.authorization);
      // Re-check the approving identity, so removing an e-mail from the allowlist cuts off its tokens too.
      if (!grant || (allowedEmails.length > 0 && !allowedEmails.includes(grant.subject.toLowerCase()))) {
        json(res, 401, { error: "invalid_token" }, {
          "WWW-Authenticate": `Bearer resource_metadata="${oauth.metadata.resourceMetadataUrl}", scope="${ALL_SCOPES.join(" ")}"`,
        });
        return true;
      }
      if (m !== "POST") {
        json(res, 405, { error: "only POST; this server has no SSE stream or sessions" }, { Allow: "POST" });
        return true;
      }
      const version = req.headers["mcp-protocol-version"];
      if (typeof version === "string" && !SUPPORTED_VERSIONS.includes(version)) {
        json(res, 400, { error: "unsupported MCP-Protocol-Version" });
        return true;
      }
      let msg: unknown;
      let receivedBytes: number;
      try {
        // Imports (import_suunto_data) carry workout series, so /mcp accepts more than the OAuth endpoints.
        const raw = await readBody(req, grant.scopes.includes("glidepath.health") || grant.scopes.some(isPermission) ? 16384 : MCP_MAX_BODY);
        receivedBytes = Buffer.byteLength(raw);
        msg = JSON.parse(raw);
      } catch (err) {
        if (err instanceof OAuthError) json(res, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "request too large" } });
        else json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
        return true;
      }
      // A login may have expired, rotated or been revoked while the body arrived.
      if (!oauth.authenticate(req.headers.authorization)) {
        json(res, 401, { error: "invalid_token" });
        return true;
      }
      const out = mcp.handle(msg, grant, receivedBytes);
      if (out.body) json(res, out.status, out.body);
      else {
        res.writeHead(out.status, SECURITY_HEADERS);
        res.end();
      }
      return true;
    }
    return false;
  };

  /** Consent page for an MCP client. Runs behind Access: the approver is the Access identity. */
  const handleAuthorize = async (req: IncomingMessage, res: ServerResponse, url: URL, who: string): Promise<void> => {
    if (!oauth) return json(res, 404, { error: "not found" });
    try {
      if (req.method === "GET") {
        const a = oauth.startAuthorization(url.searchParams);
        return sendConsent(res, a, who);
      }
      if (!sameOrigin(req)) return json(res, 403, { error: "cross-origin" });
      const form = new URLSearchParams(await readBody(req));
      if (allowedEmails.length !== 1 && (form.get("decision") === "glidepath.health" || form.get("decision") === "health"))
        throw new OAuthError(403, "access_denied", "Deze toegang vereist één dossiereigenaar.");
      const target = oauth.decide(form.get("pending") ?? "", form.get("decision") ?? "", who, form.getAll("category"));
      res.writeHead(302, { ...SECURITY_HEADERS, Location: target });
      return void res.end();
    } catch (err) {
      if (!(err instanceof OAuthError)) throw err;
      return sendPage(res, err.status, "Koppelen lukt niet", `<p>${esc(err.message)}</p>`);
    }
  };

  const sendPage = (res: ServerResponse, status: number, title: string, body: string, formAction = "'none'"): void => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"]!.replace("form-action 'none'", `form-action ${formAction}`);
    // A page with a form needs "same-origin": under "no-referrer" browsers send `Origin: null` with a form POST,
    // and the same-origin check on the consent POST then refuses the owner's own click (MCP connect, 2026-12-18).
    const referrer = formAction === "'none'" ? SECURITY_HEADERS["Referrer-Policy"]! : "same-origin";
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Security-Policy": csp, "Referrer-Policy": referrer, "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · Glidepath</title><script src="/js/theme.js"></script><link rel="stylesheet" href="/style.css"></head>
<body><main class="consent"><h1>${esc(title)}</h1>${body}</main></body></html>`);
  };

  const sendConsent = (
    res: ServerResponse,
    a: { pendingId: string; clientName: string; redirectHost: string; scopes: (keyof typeof SCOPES)[]; offerSeparateProfile:boolean },
    who: string,
  ): void => {
    if (a.redirectHost === new URL(CHATGPT_CALLBACK).host) {
      // Distinct submit actions. Approving one choice never combines different profiles.
      const action = (choice: string, label: string) =>
        `<button type="submit" name="decision" value="${choice}">${label}</button>`;
      return sendPage(res, 200, "ChatGPT koppelen aan GlidePath",
        `<p>Je bent ingelogd als ${esc(who)}. Na je keuze ga je terug naar <strong>chatgpt.com</strong>.</p>
<p>Kies welke gegevens ChatGPT (OpenAI) mag lezen. De koppeling kan niets wijzigen of importeren.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="pending" value="${esc(a.pendingId)}">
${a.scopes.includes("glidepath.demo") ? `<h2>Eerst uitproberen</h2>
<p>ChatGPT krijgt alleen fictieve cijfers. Je eigen gezondheidsgegevens blijven in GlidePath.</p>
${action("glidepath.demo", "Testen met voorbeeldgegevens")}` : ""}
${a.scopes.includes("glidepath.weekly") ? `<details><summary>Eigen weekcijfers delen met ChatGPT</summary>
<p>Met deze keuze mag ChatGPT (OpenAI) bij elke aanroep de laatste zeven volledige dagen vergelijken met de zeven dagen daarvoor. Je deelt per week je glucosegemiddelde, doelbereik, tijd in bereik, meetdekking, aantal trainingen, sportminuten, slaapduur, nachtelijke hartslag en HRV.</p>
<p>Losse metingen, logboekteksten, medicatie en routes blijven in GlidePath. De privacyinstellingen van je ChatGPT-account gelden voor alles wat je deelt.</p>
${action("glidepath.weekly", "Mijn weekcijfers delen met OpenAI")}</details>` : ""}
${a.scopes.includes("glidepath.health") && allowedEmails.length === 1 ? `<details><summary>Alle gezondheidsgegevens en analyses delen</summary>
<p>ChatGPT mag vanaf nu je volledige beschikbare geschiedenis en nieuwe gegevens opvragen. Dit omvat sensormetingen, logboek en vrije tekst, voeding, medicatie en insuline, klachten, gewicht, sport, slaap, hartslag, HRV, herstel, bronstatus en rapportages.</p>
<p>Coachdoelen, afspraken en terugblikken zijn alleen leesbaar als je dit apart aanzet bij Sport → Coach. Voor je uitgebreide sportprofiel, blessures, trainingen, lichaams- en labwaarden is er een tweede schakelaar. Je kunt beide daar weer uitzetten. Deze aanmelding geeft alleen leestoegang. Opslaan van doelen, afspraken en geplande trainingen vereist een aparte toestemming voor deze koppeling in GlidePath.</p>
<p>Je deelt ook persoonlijke informatie in notities. Foto’s, gps-routes, inloggegevens en sleutels blijven buiten deze koppeling. De privacyinstellingen van je ChatGPT-account gelden voor de gedeelde gegevens.</p>
${action("glidepath.health", "Volledige leestoegang geven aan ChatGPT")}</details>` : ""}
<p class="warn">Je keuze vervangt de eerdere toestemming voor deze koppeling. Intrekken kan bij Gegevens → Koppeling met je AI-assistent.</p>
<button type="submit" name="decision" value="deny" class="secondary">Weigeren</button>
</form>`, `'self' ${new URL(CHATGPT_CALLBACK).origin}`);
    }
    const scopes = a.scopes.map((s) => `<li>${esc(SCOPES[s])}</li>`).join("");
    const loopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(a.redirectHost);
    const target = loopback ? "http://localhost:* http://127.0.0.1:*" : `https://${a.redirectHost}`;
    const categoryForm = (categories: (keyof typeof SCOPES)[]) => `<form method="post" action="/oauth/authorize">
<input type="hidden" name="pending" value="${esc(a.pendingId)}">
${categories.map(s => `<p><label><input type="checkbox" name="category" value="${s}"> ${esc(SCOPES[s])}</label></p>`).join("")}
<button type="submit" name="decision" value="deny" class="secondary">Weigeren</button>
<button type="submit" name="decision" value="health">Alleen mijn selectie delen</button></form>`;
    const categories = a.scopes.filter(isPermission);
    if (categories.length) {
      if (allowedEmails.length !== 1) return sendPage(res, 403, "Geen toegang", "Deze functie vereist één dossiereigenaar.");
      return sendPage(res, 200, "Welke gegevens wil je delen?",
        `<p>Je bent ingelogd als ${esc(who)}. <strong>${esc(a.clientName)}</strong> via ${esc(a.redirectHost)} vraagt leestoegang. Bevestig alleen als je dit zelf hebt gestart.</p>
<p>De aanbieder van de client kan de gekozen gezondheidsgegevens herhaaldelijk lezen en verwerken. Deze keuze vervangt de eerdere toestemming voor deze client. Je kunt toegang intrekken bij Gegevens.</p>
${categoryForm(categories)}`, `'self' ${target}`);
    }
    sendPage(
      res,
      200,
      "Toegang geven aan een AI-client?",
      `<p><strong>${esc(a.clientName)}</strong> vraagt toegang tot jouw Glidepath. Na akkoord stuur je terug naar <strong>${esc(a.redirectHost)}</strong>.</p>
${loopback ? "<p class=\"warn\">Dit is een lokaal adres op je eigen computer. Geef alleen akkoord als je dit zelf net vanuit een programma als Claude Code hebt gestart.</p>" : ""}
<p>De aanbieder van de client kan gedeelde gezondheidsgegevens herhaaldelijk lezen en verwerken. Je kunt toegang intrekken bij Gegevens.</p>
${a.offerSeparateProfile && allowedEmails.length===1 ? `<details><summary>Analyses koppelen met alleen leestoegang</summary>
<p>Gebruik voor analyses een aparte koppeling als je ook wilt blijven importeren of voorstellen wilt doen. Kies Gecombineerde analyses en de gegevens die je wilt delen. Voor persoonlijke tijdvakken zijn ook Logboek en Vrije tekst nodig.</p>
${categoryForm(permissions)}</details><h2>Standaardkoppeling</h2>` : ""}
<p>Met de standaardkoppeling geef je toestemming voor de volgende functies.</p><ul>${scopes}</ul>
<p class="warn">Wat de client leest, gaat naar de aanbieder van die AI (bij Claude: Anthropic) en valt onder hun voorwaarden. Glidepath logt per aanroep welke tool en hoeveel gegevens, niet de waarden zelf. Je kunt de koppeling intrekken in de app onder "Koppelingen".</p>
<p>Ingelogd als ${esc(who)}.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="pending" value="${esc(a.pendingId)}">
<button type="submit" name="decision" value="approve">Toestaan</button>
<button type="submit" name="decision" value="deny" class="secondary">Weigeren</button>
</form>`,
      `'self' ${target}`,
    );
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const started = Date.now();
    res.on("finish", () => {
      const path = logRoute(req.url ?? "");
      console.log(`${req.method} ${path} ${res.statusCode} ${Date.now() - started}ms`);
    });

    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/healthz" && (req.method === "GET" || req.method === "HEAD")) return json(res, 200, { ok: true });

    // MCP and OAuth machine endpoints authenticate themselves (bearer token / PKCE), not with Access.
    if (await handleMachine(req, res, url)) return;

    const isImport = url.pathname === "/api/import" && req.method === "POST";
    const isAuthorizePost = url.pathname === "/oauth/authorize" && req.method === "POST";
    const action = req.method === "POST" ? /^\/api\/(proposals\/(\d{1,12})\/(accept|reject)|mcp\/(?:revoke|claude-read))$/.exec(url.pathname) : null;
    const isApiWrite = url.pathname.startsWith("/api/v1/") && ["POST", "PUT", "DELETE"].includes(req.method ?? "");
    if (req.method !== "GET" && req.method !== "HEAD" && !isImport && !isAuthorizePost && !action && !isApiWrite) {
      return json(res, 405, { error: "method not allowed" });
    }

    const identity = await accessIdentity(req);
    if (!identity) return json(res, 403, { error: "forbidden" });
    // The health store is single-owner, never a shared tenant database.
    if (cfg.access && allowedEmails.length !== 1 && url.pathname.startsWith("/api/v1/"))
      return json(res,403,{error:"single owner required"});
    const who = identity === "none" ? "local" : (identity.email ?? identity.sub);

    if (!authorized(req)) {
      res.writeHead(401, { ...SECURITY_HEADERS, "WWW-Authenticate": 'Basic realm="Glidepath", charset="UTF-8"' });
      return void res.end();
    }

    if(url.pathname===callbackPath&&req.method==="GET"&&cfg.mcp){
      const cookie=(req.headers.cookie??"").split(";").map(s=>s.trim()).find(s=>s.startsWith("__Host-gp-suunto="))?.split("=")[1];
      const ok=cookie&&await suunto.finish(who,url.searchParams,cookie);
      res.writeHead(303,{...SECURITY_HEADERS,
        "Set-Cookie":"__Host-gp-suunto=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
        Location:cfg.mcp.publicUrl+"/#/instellingen?suunto="+(ok?"connected":"failed")});
      return void res.end();
    }

    if (url.pathname === "/api/v1/live") {
      if (req.method !== "GET" || url.search || !sameOrigin(req) || !req.headers.accept?.includes("text/event-stream"))
        return json(res, 400, { error: "expected a same-origin event stream" });
      return subscribe(res, SECURITY_HEADERS);
    }

    const asset = staticAsset(url.pathname);
    if (asset) {
      try {
        const path = join(PUBLIC_DIR, asset.file);
        if (url.pathname.startsWith("/vision/")) {
          // Only public model assets may be cached privately. Stream the 89 MB weights.
          const size = statSync(path).size;
          res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": asset.type, "Content-Length": size,
            "Cache-Control": "private, max-age=604800, immutable" });
          if (req.method === "HEAD") return void res.end();
          const stream = createReadStream(path);
          res.on("close", () => stream.destroy());
          stream.on("error", () => res.destroy()).pipe(res);
          return;
        }
        if (url.pathname === "/js/food-worker.js") {
          const worker = readFileSync(path);
          res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": asset.type,
            "Content-Security-Policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'" });
          return void res.end(worker);
        }
        return send(res, 200, readFileSync(path), asset.type);
      } catch {
        return json(res, 404, { error: "not found" });
      }
    }

    if (isImport) return handleImport(req, res, url);
    if (url.pathname === "/oauth/authorize") {
      if (identity === "none") return json(res, 404, { error: "not found" });
      return handleAuthorize(req, res, url, who);
    }

    if (action) {
      // Same CSRF guard as uploads: custom header (forces a CORS preflight we never grant) plus Origin check.
      if (req.headers["x-glidepath-action"] !== "1" || !sameOrigin(req)) return json(res, 403, { error: "forbidden" });
      if (action[1] === "mcp/claude-read") {
        if (!oauth || !cfg.mcp || req.headers.origin !== cfg.mcp.publicUrl || identity === "none" ||
            allowedEmails.length !== 1 || identity.email?.toLowerCase() !== allowedEmails[0])
          return json(res, 403, { error: "forbidden" });
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req, 1024));
        } catch {
          return json(res, 400, { error: "invalid request" });
        }
        const status = setClaudeAccess(db, cfg, body, Date.now());
        return status ? json(res, 200, status) : json(res, 409, { error: "invalid or changed connection" });
      }
      if (action[1] === "mcp/revoke") {
        if (!oauth) return json(res, 404, { error: "not found" });
        const clientId = url.searchParams.get("client") ?? "";
        return json(res, 200, { revoked: oauth.revoke(clientId) });
      }
      const ok = decideProposal(db, Number(action[2]), action[3] === "accept", who);
      return ok ? json(res, 200, { ok: true }) : json(res, 409, { error: "proposal is not pending" });
    }

    if (url.pathname.startsWith("/api/v1/")) {
      if (["/api/v1/sport-screen","/api/v1/status.json","/api/v1/entries/sgv.json"].includes(url.pathname) &&
          (!sameOrigin(req) || req.headers["sec-fetch-site"]==="cross-site" ||
           (isApiWrite && (!req.headers.origin || (cfg.mcp && req.headers.origin!==cfg.mcp.publicUrl)))))
        return json(res,403,{error:"forbidden"});
      // Writes need the same CSRF guard as the other actions: custom header plus Origin check.
      if (isApiWrite && (req.headers["x-glidepath-action"] !== "1" || !sameOrigin(req))) return json(res, 403, { error: "forbidden" });
      if (isApiWrite && (url.pathname === "/api/v1/librelinkup" || url.pathname.startsWith("/api/v1/research/")) && cfg.mcp && req.headers.origin !== cfg.mcp.publicUrl)
        return json(res, 403, { error: "forbidden" });
      if (url.pathname.startsWith("/api/v1/suunto-sync")) {
        const path=url.pathname;
        if(path==="/api/v1/suunto-sync"&&req.method==="GET")return json(res,200,suunto.status());
        if(!isApiWrite||!cfg.mcp||req.headers.origin!==cfg.mcp.publicUrl||!suunto.status().available)
          return json(res,403,{error:"forbidden"});
        try {
          if(path==="/api/v1/suunto-sync/connect"&&req.method==="POST"){
            const start=await suunto.begin(who);
            return json(res,200,{url:start.url},{"Set-Cookie":"__Host-gp-suunto="+start.cookie+"; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax"});
          }
          if(path==="/api/v1/suunto-sync/run"&&req.method==="POST"){
            void suunto.tick(true).catch(()=>console.error("Suunto sync unavailable"));
            return json(res,202,suunto.status());
          }
          if(path==="/api/v1/suunto-sync"&&req.method==="DELETE"){
            const revoked=await suunto.disconnect();
            return json(res,200,{...suunto.status(),revoked});
          }
        }catch{return json(res,503,{error:"Suunto unavailable"});}
        return json(res,404,{error:"not found"});
      }
      if (/^\/api\/v1\/(garmin-sync|wearables)(\/|$)/.test(url.pathname)) {
        // A key passes here, so a change needs an Origin header that matches, not only the absence of a wrong one.
        if (isApiWrite && (!req.headers.origin || (cfg.mcp && req.headers.origin !== cfg.mcp.publicUrl))) return json(res, 403, { error: "forbidden" });
        try {
          const r = await wearables(req.method ?? "", url, () => readBody(req, 16 * 1024));
          return r ? json(res, r.status, r.body) : json(res, 404, { error: "not found" });
        } catch (err) {
          if (err instanceof SyntaxError) return json(res, 400, { error: "invalid request" });
          console.error(`watch request failed: ${(err as Error).name}`);
          return json(res, 500, { error: "internal error" });
        }
      }
      try {
        const cancel = url.pathname === "/api/v1/meal-ai" && isApiWrite ? new AbortController() : null;
        if (cancel) res.once("close", () => { if (!res.writableEnded) cancel.abort(); });
        const owner = identity === "none" ? (expected ? cfg.authUser : null) : identity.email;
        const r = await api(req, url, cancel?.signal, owner?.toLowerCase());
        if (r?.type) return send(res, r.status, String(r.body), r.type);
        if (r) return json(res, r.status, r.body);
      } catch (err) {
        console.error(`api request failed: ${(err as Error).name}`);
        return json(res, 500, { error: "internal error" });
      }
      return json(res, 404, { error: "not found" });
    }

    try {
      if (url.pathname === "/api/activities") return json(res, 200, listActivities(db, getSettings(db).language));
      if (url.pathname === "/api/imports") return json(res, 200, listImports(db, cfg.timeZone));
      if (url.pathname === "/api/proposals") return json(res, 200, listProposals(db, "pending"));
      if (url.pathname === "/api/connectors") {
        if (llu) return json(res, 200, { librelinkup: llu.status() });
        const row = db.prepare("SELECT state_json FROM connector_state WHERE name = 'librelinkup'").get() as { state_json: string } | undefined;
        return json(res, 200, { librelinkup: { enabled: cfg.llu !== null, state: row ? JSON.parse(row.state_json) : null } });
      }
      if (url.pathname === "/api/mcp") {
        if (!oauth) return json(res, 200, { enabled: false });
        const audit = db
          .prepare("SELECT at, client_id AS clientId, tool, args_json AS args, outcome, result_items AS items, result_bytes AS bytes FROM mcp_audit ORDER BY id DESC LIMIT 50")
          .all();
        return json(res, 200, { enabled: true, url: oauth.resource, connections: oauth.connections(),
          claude: claudeAccess(db, cfg, Date.now()), audit });
      }
      if (url.pathname === "/api/release" && req.method==="GET") return json(res,200,releaseInfo(db));
      if (url.pathname === "/api/config") {
        // Personal range from Instellingen, as on the dashboard (review GP-012).
        const st = getSettings(db, { low: cfg.targetLow, high: cfg.targetHigh });
        return json(res, 200, { targetLow: st.low, targetHigh: st.high, timeZone: cfg.timeZone });
      }
      const m = /^\/api\/activities\/(\d{1,12})\/timeline$/.exec(url.pathname);
      if (m) {
        const data = getTimeline(
          db,
          Number(m[1]),
          Number(url.searchParams.get("before") ?? 60),
          Number(url.searchParams.get("after") ?? 120),
          getSettings(db).language,
        );
        return data ? json(res, 200, data) : json(res, 404, { error: "activity not found" });
      }
    } catch (err) {
      console.error(`request failed: ${(err as Error).name}`);
      return json(res, 500, { error: "internal error" });
    }
    return json(res, 404, { error: "not found" });
  };
}

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

if (import.meta.url === `file://${process.argv[1]}`) {
  const cfg = loadConfig();
  const privateVolume=process.platform==="linux" && cfg.dbPath==="/data/glidepath.db" && process.env.GLIDEPATH_PRIVATE_VOLUME==="1";
  const db = openServerDb(cfg.dbPath,privateVolume);
  const llu = createLluService(db, cfg);
  const stopReview = startDailyReview(db, cfg);
  const stopForecast = startForecastLab(db, cfg.timeZone);
  const shutdown = new AbortController();
  const suunto=createSuuntoSync(db,cfg);
  const garmin = createGarminSync(db, cfg);
  const app = createApp(db, cfg, undefined, llu, shutdown.signal, suunto, garmin);
  suunto.start();
  garmin.start();
  const stopFileCleanup = startLluFileCleanup(db, cfg.rawDir);
  // Insulin schedule (docs/basal-schedule.md): log the planned dose once its time has passed, and drop an
  // unconfirmed one when a Libre import brings the real dose. Every 5 minutes; idempotent.
  const basalTick = (): void => {
    try {
      reconcileBasal(db, getSettings(db), cfg.timeZone);
    } catch (err) {
      console.error(`insulin schedule failed: ${(err as Error).name}`);
    }
  };
  basalTick();
  const basalTimer = setInterval(basalTick, 5 * 60_000);
  basalTimer.unref();
  // Check of the nutritional data (docs/nutrition-quality.md): looks every hour whether the daily or weekly one is due.
  const auditRun = (): void => {
    try {
      const s = getSettings(db);
      auditTick(db, cfg.timeZone, s.language, s.nutritionCheck);
    } catch (err) {
      console.error(`nutrition check failed: ${(err as Error).name}`);
    }
    // The Libre and Suunto data (docs/source-audit.md): the past two weeks daily, everything weekly.
    try {
      sourceAuditTick(db, cfg, getSettings(db).sourceCheck);
    } catch (err) {
      console.error(`source audit failed: ${(err as Error).name}`);
    }
  };
  // Not during start-up: the first one reads the whole library.
  const auditStart = setTimeout(auditRun, 60_000), auditTimer = setInterval(auditRun, 60 * 60_000);
  auditStart.unref();
  auditTimer.unref();
  const server = createServer((req, res) => {
    app(req, res).catch((err: unknown) => {
      console.error(`request failed: ${(err as Error).name}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Glidepath listening on http://${cfg.host}:${cfg.port} (basic auth ${cfg.authUser ? "on" : "off"}, Cloudflare Access ${cfg.access ? "on" : "off"}, MCP ${cfg.mcp ? "on" : "off"}, LibreLinkUp ${cfg.llu ? `every ${cfg.llu.intervalMin} min` : "off"}, Garmin ${cfg.garmin ? "on" : "off"})`);
  });
  const stop = (): void => {
    suunto.stop();
    garmin.stop();
    stopFileCleanup();
    llu.stop();
    stopForecast();
    stopReview();
    shutdown.abort();
    clearInterval(basalTimer);
    clearTimeout(auditStart);
    clearInterval(auditTimer);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
