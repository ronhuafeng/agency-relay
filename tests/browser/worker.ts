import { createServer as createHttpServer, type OutgoingHttpHeaders } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, type Socket } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import { createConsoleSession } from "../../src/auth/console-session";
import { commitUserEmail, resolveConsolePrincipal } from "../../src/auth/principal";
import { createTestD1 } from "../support/sqlite-d1";
import { egressProxyTo, type UpstreamDouble } from "../support/upstream";
import {oauthFixture} from "../runtime/oauth-fixture";

export const ORIGIN = "https://console.relay.test";
export const ATTACKER_ORIGIN = "https://attacker.relay.test";
export const NOW = "2026-06-24T12:00:00.000Z";
export type Identity = "member" | "admin" | "other" | "backup";
interface RequestMatch { method?: string; path?: string; view?: string }
interface Deferred { promise: Promise<void>; resolve(): void }
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Reads a spec can make fail: every read of a table, or one statement where a page reads that
 * table more than once and only this read fails. */
const READS = {
  usage: "usage_daily",
  quota: /^WITH admissions\b/,
  defaults: /\bFROM organization_surface_credential_defaults AS d\b/,
  inventory: /\bFROM api_keys AS k JOIN users AS u\b/,
  "organization-quota": /\bFROM organization_surface_credit_defaults\s+ORDER BY surface_grant\b/,
  completion: /\bcompletion_bucket\b/,
  "request-history": "request_audit",
  "request-totals": /\bAS admitted\b[\s\S]*\bFROM request_outcomes_hourly\b/
} satisfies Record<string, string | RegExp>;
export type ReadFailure = keyof typeof READS;

type ConsoleHandler = (typeof import("../../src/router"))["handleRequest"];
let consoleHandler: Promise<ConsoleHandler> | null = null;

/** Reuse immutable code in this process. Unique bundle URLs retain a complete
 * ESM module and Playwright transform in memory even after their files are removed. */
function loadConsoleHandler(): Promise<ConsoleHandler> {
  return consoleHandler ??= (async () => {
    mkdirSync("tmp", { recursive: true });
    const directory = mkdtempSync(join(process.cwd(), "tmp/relay-browser-module-"));
    const entry = join(directory, "worker.mjs");
    try {
      await build({ entryPoints: ["src/router.ts"], outfile: entry, bundle: true, platform: "node", format: "esm", packages: "external", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent" });
      const module = await import(pathToFileURL(entry).href) as typeof import("../../src/router");
      return module.handleRequest;
    } finally { rmSync(directory, { recursive: true, force: true }); }
  })();
}

/** Real Agency Relay routes, SSR, generated assets and SQL. Only external authority is replaced.
 * This is a Node request adapter, not evidence of deployed D1/Feishu/Workers behavior. */
export async function startConsoleWorker(options: { measure?: boolean; runtime?: boolean|"connectors" } = {}) {
  const timings: Array<{ kind: "html" | "script" | "other"; handlerMs: number }> = [];
  mkdirSync("tmp", { recursive: true });
  const handleRequest = await loadConsoleHandler();
  const directory = mkdtempSync(join(process.cwd(), "tmp/relay-browser-"));
  let credentialCleanupFails = false;
  const credentialCleanupCalls: string[] = [];
  // Each switch fails one named read and counts the statements it rejected. A spec
  // asserts that count, so a read whose SQL drifts away from its matcher fails loudly
  // instead of letting the spec pass without the failure it describes.
  const db = createTestD1();
  const failures = new Map<ReadFailure, ReturnType<typeof db.failReads>>();
  db.sqlite.exec("PRAGMA foreign_keys = ON");
  const unexpected: string[] = [];
  const requests: Array<{ method: string; path: string; view: string | null; cookiePresent: boolean; authorizationPresent: boolean; origin: string | null; fetchSite: string | null }> = [];
  const gates: Array<{ match: RequestMatch; entered: Deferred; release: Deferred; status?: number; used: boolean; disconnect?: boolean }> = [];
  const sockets = new Set<Socket>();
  let runtimeCallback:((url:URL,hasReferrer:boolean)=>Promise<void>)|null=null;
  let clock = new Date(NOW);
  let codexRefreshFailure: "reauth_required" | "codex_token_refresh_failed" | "missing_access_token" | null = null;
  let loginIdentity: Identity | null = null;
  /** The ChatGPT upstream a spec stubbed, reached directly or through the egress proxy. */
  let chatgptUpstream: UpstreamDouble | null = null;
  const env: Env = {
    DB: db.binding,
    CONSOLE_HOST: new URL(ORIGIN).hostname,
    CONSOLE_EMAIL_DOMAIN: "example.test",
    RUNTIME_MCP_ORIGIN: "",
    RUNTIME_CREDENTIALS: undefined as unknown as Env["RUNTIME_CREDENTIALS"],
    RUNTIME_OAUTH: undefined as unknown as Env["RUNTIME_OAUTH"],
    API_KEY_HASH_PEPPER: "browser-fixture-pepper-not-for-production",
    TOKEN_ENCRYPTION_KEY_V1: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ADMIN_SECRET: "browser-fixture-operator-not-for-production",
    EGRESS_PROXY_SECRET: "browser-fixture-egress-not-for-production",
    FEISHU_APP_ID: "synthetic-browser-app",
    FEISHU_APP_SECRET: "synthetic-browser-secret",
    REQUEST_AUDIT_RETENTION_DAYS: "7",
    CREDENTIAL_EVENTS: undefined as unknown as Env["CREDENTIAL_EVENTS"],
    TOKEN_AUTHORITY: {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        fresh: async () => {
          const source = (db.sqlite.prepare("SELECT capability_source FROM credentials WHERE id = ?").get(id) as { capability_source: string } | undefined)?.capability_source;
          if (source === "chatgpt") return { ok: true as const, value: { access_token: "synthetic-provider-token-never-sent" } };
          if (id !== "task-old") throw new Error("No synthetic credential for the selected connection");
          return {ok:true as const,value:{access_token:"synthetic-local-provider"}};
        },
        revoke: async () => {
          credentialCleanupCalls.push(String(id));
          if (credentialCleanupFails) throw new Error("Synthetic credential cleanup unavailable");
        },
        refreshNow: async () => {
          if (codexRefreshFailure === "reauth_required") db.sqlite.exec("UPDATE credentials SET status = 'reauth_required' WHERE id = 'fixture-codex'");
          return codexRefreshFailure
            ? { ok: false, error: codexRefreshFailure === "reauth_required"
              ? { status: 401, type: "authentication_error", code: codexRefreshFailure, message: "Synthetic refresh failure" }
              : { status: 502, type: "upstream_error", code: codexRefreshFailure, message: "Synthetic refresh failure" } }
            : { ok: true, value: { refresh_available: true } };
        }
      })
    } as unknown as Env["TOKEN_AUTHORITY"]
  };
  // Opt-in Runtime journeys use the actual Worker, D1 and both DO owners.
  // The existing Node fixture remains unchanged for all Provider console tests.
  const runtimeFixture=options.runtime?await oauthFixture(undefined,{issuer:ORIGIN,unconfigured:options.runtime==="connectors"}):null;
  for (const identity of ["member", "admin", "other", "backup"] as const) {
    db.sqlite.prepare(`INSERT INTO users (id, email, account_kind, role, status, created_at, updated_at)
      VALUES (?, ?, 'human', ?, 'active', ?, ?)`).run(identity, `${identity}@example.test`, ["admin", "backup"].includes(identity) ? "admin" : "user", NOW, NOW);
  }
  for (let index = 0; index < 18; index++) {
    const id = `person-${String(index).padStart(2, "0")}`;
    db.sqlite.prepare(`INSERT INTO users (id, email, account_kind, role, status, created_at, updated_at)
      VALUES (?, ?, 'human', 'user', 'active', ?, ?)`).run(id, `${id}@example.test`, NOW, NOW);
  }
  db.sqlite.prepare(`INSERT INTO credentials (id, kind, label, status, created_at, updated_at, capability_source)
    VALUES ('fixture-codex', 'shared', 'Synthetic Codex', 'active', ?, ?, 'chatgpt')`).run(NOW, NOW);
  db.sqlite.prepare(`INSERT INTO organization_surface_credential_defaults
    (surface_grant, credential_id, created_at, updated_at)
    VALUES ('surface:codex', 'fixture-codex', ?, ?)`).run(NOW, NOW);
  db.sqlite.exec("UPDATE organization_surface_credit_defaults SET monthly_allowance = 100 WHERE surface_grant = 'surface:codex'");
  // Invalid display-only key material: these rows cannot authenticate a client.
  for (const owner of ["member", "other"]) {
    db.sqlite.prepare(`INSERT INTO api_keys (id, user_id, key_prefix, key_hash, name, family_id, expires_at, created_at)
      VALUES (?, ?, ?, 'not-a-key-hash', ?, ?, '2026-09-01T00:00:00.000Z', ?)`)
      .run(`${owner}-key`, owner, `display_${owner}`, `${owner} workstation`, `family:${owner}`, NOW);
    db.sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id, surface_grant, credential_id, created_at, updated_at)
      VALUES (?, 'surface:codex', 'fixture-codex', ?, ?)`).run(`${owner}-key`, NOW, NOW);
  }
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=console.relay.test", "-addext", "subjectAltName=DNS:console.relay.test,DNS:attacker.relay.test",
    "-keyout", join(directory, "localhost.key"), "-out", join(directory, "localhost.crt")], { stdio: "ignore" });
  const server = createHttpsServer({ key: readFileSync(join(directory, "localhost.key")), cert: readFileSync(join(directory, "localhost.crt")) }, async (incoming, outgoing) => {
    try {
      if (incoming.headers.host === new URL(ATTACKER_ORIGIN).host && incoming.method === "GET" && incoming.url === "/") {
        // A controlled same-site but cross-origin attacker uses a real browser form.
        // It receives no console cookie; only the actual target receives its host-only cookie.
        outgoing.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Content-Security-Policy": `default-src 'none'; form-action ${ORIGIN}; base-uri 'none'` });
        outgoing.end(`<form method="post" action="${ORIGIN}/me/keys/member-key/revoke"><button type="submit">Attempt foreign-origin revoke</button></form>`);
        return;
      }
      if (incoming.headers.host !== new URL(ORIGIN).host) { outgoing.writeHead(421).end(); return; }
      const url = new URL(incoming.url ?? "/", ORIGIN);
      const method = incoming.method ?? "GET";
      requests.push({ method, path: url.pathname, view: url.searchParams.get("view"), cookiePresent: Boolean(incoming.headers.cookie), authorizationPresent: Boolean(incoming.headers.authorization), origin: typeof incoming.headers.origin === "string" ? incoming.headers.origin : null, fetchSite: typeof incoming.headers["sec-fetch-site"] === "string" ? incoming.headers["sec-fetch-site"] : null });
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const body = Buffer.concat(chunks);
      const request = new Request(url, { method, headers, ...(body.length ? { body } : {}) });
      const handlerStart = performance.now();
      const response = runtimeFixture?await runtimeFixture.runtime.dispatchFetch(request.url,{method,headers:Object.fromEntries(headers),...(body.length?{body}:{}),redirect:"manual"}):await handleRequest(request, env, { waitUntil: (promise) => { void promise.catch(() => unexpected.push("background failure")); } }, {
        now: () => new Date(clock),
        fetch: async (input, init) => {
          // Explicit synthetic IdP responses for the Agency Relay callback boundary only.
          // No actual Feishu or provider network is contacted.
          if (loginIdentity && String(input) === "https://accounts.feishu.cn/oauth/v3/token") return Response.json({access_token: "fixture-login-token"});
          if (loginIdentity && String(input) === "https://open.feishu.cn/open-apis/authen/v1/user_info") {
            const email = `${loginIdentity}@example.test`; loginIdentity = null;
            return Response.json({code: 0, data: {email, tenant_key: "fixture-tenant"}});
          }
          if (chatgptUpstream && new URL(String(input)).origin === "https://chatgpt.com") return chatgptUpstream(input, init);
          unexpected.push("external provider request"); throw new Error("External provider network disabled in browser fixture");
        }
      });
      if (options.measure) {
        const contentType = response.headers.get("Content-Type") ?? "";
        timings.push({ kind: contentType.includes("text/html") ? "html" : contentType.includes("javascript") ? "script" : "other", handlerMs: performance.now() - handlerStart });
      }
      const responseBody = Buffer.from(await response.arrayBuffer());
      const gate = gates.find((candidate) => !candidate.used
        && (!candidate.match.method || candidate.match.method === method)
        && (!candidate.match.path || candidate.match.path === url.pathname)
        && (!candidate.match.view || candidate.match.view === url.searchParams.get("view")));
      if (gate) { gate.used = true; gate.entered.resolve(); await gate.release.promise; }
      if (gate?.disconnect) { outgoing.destroy(); return; }
      const responseHeaders = new Headers(response.headers);
      const authorization = responseHeaders.get("Location");
      if (loginIdentity && authorization?.startsWith("https://accounts.feishu.cn/open-apis/authen/v1/authorize?")) {
        // Browser routing does not intercept every redirect hop. Keep this
        // synthetic IdP hop inside loopback, using the real opaque Agency Relay state.
        const state = new URL(authorization).searchParams.get("state")!;
        responseHeaders.set("Location", `${ORIGIN}/login/callback?${new URLSearchParams({state, code: "synthetic-login-code"})}`);
      }
      const forwarded: OutgoingHttpHeaders = Object.fromEntries(responseHeaders);
      delete forwarded["set-cookie"];
      const cookies = responseHeaders.getSetCookie();
      if (cookies.length) forwarded["set-cookie"] = cookies;
      outgoing.writeHead(gate?.status ?? response.status, forwarded);
      outgoing.end(responseBody);
    } catch {
      unexpected.push("local Worker adapter failure");
      outgoing.writeHead(500, { "Cache-Control": "no-store" }).end("Local browser fixture failed");
    }
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture listen failed");
  // The transparent tunnel keeps the real canonical HTTPS origin (including cookies,
  // form Origin and redirects), while avoiding privileged port 443 and all DNS/egress.
  const proxy = createHttpServer(async(req, res) => {
    // One opt-in synthetic native client's registered loopback callback. Browser
    // route interception does not own every native form redirect hop. No traffic
    // leaves loopback, and code/state values are never recorded in requests.
    if(runtimeFixture&&runtimeCallback&&req.method==="GET") {
      try {
        const url=new URL(req.url??"");
        if(url.origin==="http://127.0.0.1:1234"&&url.pathname==="/callback") {
          await runtimeCallback(url,Boolean(req.headers.referer));
          res.writeHead(303,{Location:`${ORIGIN}/admin?area=me&view=integrations&installation=google-stitch`,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}).end();return;
        }
      } catch {unexpected.push("synthetic Runtime callback failure");res.writeHead(500).end();return;}
    }
    unexpected.push("non-TLS browser request"); res.writeHead(403).end();
  });
  proxy.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  proxy.on("connect", (req, client, head) => {
    if (![ORIGIN, ATTACKER_ORIGIN].some(origin => req.url === `${new URL(origin).host}:443`)) {
      // Diagnose full-browser background requests with fixed labels only. Every
      // destination remains blocked and still fails the owning fixture check.
      const known: Record<string, string> = {
        'accounts.google.com:443': 'google-account',
        'www.google.com:443': 'google-search',
        'optimizationguide-pa.googleapis.com:443': 'chromium-optimization',
        'content-autofill.googleapis.com:443': 'chromium-autofill',
        'clients2.google.com:443': 'chromium-clients',
        'update.googleapis.com:443': 'chromium-update',
        'safebrowsing.googleapis.com:443': 'chromium-safe-browsing'
      };
      const target = req.url ?? '';
      unexpected.push(`external browser request (${Object.hasOwn(known, target) ? known[target] : 'unclassified'})`);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return;
    }
    const upstream = connect(address.port, "127.0.0.1", () => { client.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head.length) upstream.write(head); client.pipe(upstream); upstream.pipe(client); });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", resolve); });
  const proxyAddress = proxy.address();
  if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Fixture proxy listen failed");
  return {
    origin: ORIGIN,
    proxy: `http://127.0.0.1:${proxyAddress.port}`,
    unexpected,
    requests,
    timings,
    runtimeFixture,
    acceptRuntimeCallback(handler:(url:URL,hasReferrer:boolean)=>Promise<void>){runtimeCallback=handler;return ()=>{runtimeCallback=null;};},
    async session(identity: Identity) {
      if(runtimeFixture) {
        const cookie=runtimeFixture.cookies.get(identity);
        if(!cookie)throw new Error("Runtime fixture identity unavailable");
        return cookie.slice(cookie.indexOf("=")+1);
      }
      const principal = await resolveConsolePrincipal(env, `${identity}@example.test`, clock);
      return createConsoleSession(env, principal, clock);
    },
    async moveMemberMailbox() {
      await commitUserEmail(env, {actorKind:'admin_secret',userId:null,email:null,role:null,requestId:'fixture-mailbox'}, 'member', 'moved@example.test', clock);
    },
    loginAs(identity: Identity) { loginIdentity = identity; },
    setRole(identity: Identity, role: "admin" | "user") { db.sqlite.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, identity); },
    /** Fail every later matching read until restoreRead. */
    failRead(kind: ReadFailure) { failures.get(kind)?.restore(); failures.set(kind, db.failReads(READS[kind])); },
    restoreRead(kind: ReadFailure) { failures.get(kind)?.restore(); },
    /** Statements the named failure has rejected so far. */
    readFailures(kind: ReadFailure) { return failures.get(kind)?.fired ?? 0; },
    failCredentialCleanup(value: boolean) { credentialCleanupFails = value; },
    stubCodexAllowance(usedPercent: number, resetAt: string) {
      chatgptUpstream = async (input) => {
        if (String(input) !== "https://chatgpt.com/backend-api/wham/usage") return new Response(null, { status: 503 });
        return Response.json({ plan_type: "synthetic", rate_limit: { secondary_window: {
          used_percent: usedPercent, limit_window_seconds: 604_800, reset_at: Date.parse(resetAt) / 1000
        } } });
      };
      env.EGRESS_PROXY = egressProxyTo((input, init) => chatgptUpstream!(input, init)).EGRESS_PROXY;
    },
    async probeCodexModels(token: string) {
      let calls = 0;
      const pending: Promise<unknown>[] = [];
      const upstream = async (input: RequestInfo | URL) => {
        const target = new URL(input instanceof Request ? input.url : String(input));
        if (target.origin !== "https://chatgpt.com" || target.pathname !== "/backend-api/codex/models") throw new Error("Unexpected synthetic provider operation");
        calls++;
        return Response.json({models:[]});
      };
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/backend-api/codex/models?client_version=0.149.0", {
        headers:{Authorization:"Bearer " + token, Originator:"codex_cli_rs", "User-Agent":"codex_cli_rs/0.149.0 (Linux 6.6; x86_64) unknown"}
      }), {...env, EGRESS_PROXY:egressProxyTo(upstream).EGRESS_PROXY}, {waitUntil: promise => {pending.push(promise);}}, {
        now:() => new Date(clock), fetch:upstream
      });
      await response.arrayBuffer();
      await Promise.all(pending);
      return {status:response.status,calls};
    },
    async probeXaiBatches(token: string, owner: string) {
      let calls = 0;
      const pending: Promise<unknown>[] = [];
      const response = await handleRequest(new Request("https://xai.trustedtunnel.app/v1/batches", {headers:{Authorization:"Bearer " + token}}),
        env, {waitUntil:promise => {pending.push(promise);}}, {
          now:() => new Date(clock),
          fetch:async input => {
            if (String(input) !== "https://api.x.ai/v1/batches") throw new Error("Unexpected synthetic provider operation");
            calls++;
            return new Response(null,{status:204});
          }
        });
      await response.arrayBuffer();
      await Promise.all(pending);
      const rows = db.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_admissions WHERE user_id=? AND surface_grant='surface:xai'").get(owner);
      return {status:response.status, calls, charges:Number(rows?.count)};
    },
    credentialCleanupCalls,
    credentialStatus(id: string) { return db.sqlite.prepare("SELECT status FROM credentials WHERE id=?").get(id)?.status; },
    credentialBindings() { return db.sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials WHERE api_key_id IN ('task-move','task-keep') ORDER BY api_key_id,surface_grant").all(); },
    credentialDefaults() { return db.sqlite.prepare("SELECT surface_grant,credential_id FROM organization_surface_credential_defaults WHERE surface_grant IN ('surface:grok','surface:xai') ORDER BY surface_grant").all(); },
    seedCredentialTasks() {
      // Metadata-only accounts and non-authenticating keys. No provider OAuth, token or session import.
      for (const id of ['task-old','task-new']) db.sqlite.prepare(`INSERT INTO credentials
        (id,capability_source,label,status,created_at,updated_at)
        VALUES (?,'grok',?,'active',?,?)`).run(id,`Synthetic ${id}`,NOW,NOW);
      for (const id of ['task-old', 'task-new']) db.sqlite.prepare("INSERT INTO xai_connection_access(user_id,credential_id,updated_at) VALUES ('member',?,?)").run(id, NOW);
      for (const surface of ['grok','xai']) db.sqlite.prepare(`INSERT INTO organization_surface_credential_defaults
        (surface_grant,credential_id,created_at,updated_at) VALUES (?,'task-old',?,?)`).run(`surface:${surface}`,NOW,NOW);
      for (const id of ['task-move','task-keep']) {
        db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,name,family_id,created_at,expires_at)
          VALUES (?,'member',?,'not-a-key-hash',?,?,?,'2099-01-01T00:00:00.000Z')`).run(id,`display_${id}`,id,`family:${id}`,NOW);
        for (const surface of ['grok','xai']) db.sqlite.prepare(`INSERT INTO api_key_surface_credentials
          (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES (?,?,'task-old',?,?)`).run(id,`surface:${surface}`,NOW,NOW);
      }
    },
    setBoundCredentialStatus(status: "active" | "reauth_required") { db.sqlite.prepare("UPDATE credentials SET status = ? WHERE id = 'fixture-codex'").run(status); },
    setBoundCredentialAdmission(state: "enabled" | "paused") { db.sqlite.prepare("UPDATE credentials SET admission_state = ? WHERE id = 'fixture-codex'").run(state); },
    credentialAdmissionFacts() {
      return {
        credential: db.sqlite.prepare("SELECT id,status,admission_state FROM credentials WHERE id='fixture-codex'").get(),
        bindings: db.sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials WHERE surface_grant='surface:codex' ORDER BY api_key_id,surface_grant").all(),
        defaults: db.sqlite.prepare("SELECT surface_grant,credential_id FROM organization_surface_credential_defaults WHERE surface_grant='surface:codex' ORDER BY surface_grant").all()
      };
    },
    setBoundCredentialTimes(expiresAt: string | null, lastRefreshAt: string | null) { db.sqlite.prepare("UPDATE credentials SET expires_at = ?, last_refresh_at = ? WHERE id = 'fixture-codex'").run(expiresAt, lastRefreshAt); },
    failCodexRefresh(code: "reauth_required" | "codex_token_refresh_failed" | "missing_access_token") { codexRefreshFailure = code; },
    expireKey(id: string) { db.sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(new Date(clock.getTime()-1).toISOString(),id); },
    expireSessions() { clock = new Date(new Date(NOW).getTime() + 9 * 60 * 60 * 1000); },
    advanceClock(milliseconds: number) { clock = new Date(clock.getTime() + milliseconds); },
    seedPriorXaiTask() {
      db.sqlite.prepare(`INSERT INTO request_audit(id,plan_id,user_id,key_id,credential_id,status,upstream_status,created_at)
        VALUES ('past-xai-task','xai.responses','member','task-keep','task-old','ok',200,'2026-06-23T12:00:00.000Z')`).run();
    },
    recordObservedRequest(owner: string = "member") {
      db.sqlite.prepare("UPDATE usage_daily SET requests = requests + 1, ok_requests = ok_requests + 1 WHERE user_id = ? AND plan_id = 'grok.responses' AND response_model = 'grok-observed-zero'").run(owner);
    },
    countKeys(owner: string = "member") { return Number(db.sqlite.prepare("SELECT count(*) AS count FROM api_keys WHERE user_id = ?").get(owner)?.count); },
    person(email: string) { return db.sqlite.prepare("SELECT id, role, email, status FROM users WHERE email = ?").get(email); },
    totalKeys() { return Number(db.sqlite.prepare("SELECT count(*) AS count FROM api_keys").get()?.count); },
    serviceIdentity(id: string) { return db.sqlite.prepare("SELECT id, account_kind, display_name, email, role, status FROM users WHERE id = ?").get(id); },
    serviceCount() { return Number(db.sqlite.prepare("SELECT count(*) AS count FROM users WHERE account_kind = 'service'").get()?.count); },
    async seedDelegatedService(name = "Nightly build") {
      const actor = {actorKind: "admin_secret" as const, userId: null, email: null, role: null, requestId: "fixture-setup"};
      const service = await commitServiceAccount(env, actor, name, clock);
      await commitServiceOwner(env, actor, service.id, {owner_user_id: "member", expected_revision: 0}, clock);
      db.sqlite.prepare("DELETE FROM user_surface_credit_policies WHERE user_id = ? AND surface_grant = 'surface:codex'").run(service.id);
      db.sqlite.prepare("INSERT INTO user_surface_credit_policies VALUES (?, 'surface:codex','limited', 12, ?, ?)").run(service.id, NOW, NOW);
      return service.id;
    },
    setServiceStatus(id: string, status: "active" | "disabled") { db.sqlite.prepare("UPDATE users SET status = ? WHERE id = ? AND account_kind = 'service'").run(status, id); },
    serviceOwner(id: string) { return db.sqlite.prepare("SELECT owner_user_id, revision FROM service_account_owners WHERE service_user_id = ?").get(id); },
    withdrawServiceOwner(id: string) { db.sqlite.prepare("UPDATE service_account_owners SET owner_user_id = NULL, revision = revision + 1 WHERE service_user_id = ?").run(id); },
    // The account's finite caps; unlimited and disabled surfaces carry none.
    servicePolicy(id: string) { return db.sqlite.prepare("SELECT surface_grant, monthly_allowance FROM user_surface_credit_policies WHERE user_id = ? AND mode = 'limited'").all(id); },
    status(id: string) { return db.sqlite.prepare("SELECT status FROM users WHERE id = ?").get(id)?.status; },
    keyMetadata(owner: string = "member") { return db.sqlite.prepare("SELECT id, name, family_id, status, expires_at FROM api_keys WHERE user_id = ? ORDER BY created_at, id").all(owner); },
    keyGrants(id: string): string[] {
      return (db.sqlite.prepare("SELECT surface_grant FROM api_key_surface_credentials WHERE api_key_id = ? ORDER BY surface_grant").all(id) as Array<{ surface_grant: string }>).map(row => row.surface_grant);
    },
    seedUsageTrends(owner: string = "member") {
      // Usage through the organization's shared connections: Codex through fixture-codex, Grok and xAI through usage-grok.
      db.sqlite.prepare(`INSERT OR IGNORE INTO credentials (id, kind, label, status, created_at, updated_at, capability_source)
        VALUES ('usage-grok', 'shared', 'Synthetic Grok', 'active', ?, ?, 'grok')`).run(NOW, NOW);
      const response = db.sqlite.prepare(`INSERT INTO usage_daily
        (user_id, day, plan_id, response_model, requests, ok_requests, error_requests,
         total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, last_seen_at, credential_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      response.run(owner, "2026-06-24", "grok.responses", "grok-observed-zero", 4, 3, 1, 0, 1, 0, 1, NOW, "usage-grok");
      response.run(owner, "2026-06-23", "codex.responses", "codex-unmeasured", 2, 2, 0, 0, 0, 0, 0, NOW, "fixture-codex");
      db.sqlite.prepare(`INSERT INTO usage_daily (user_id,day,plan_id,response_model,requests,ok_requests,total_tokens,token_measurements,api_equivalent_usd_ticks,api_equivalent_measurements,last_seen_at,credential_id)
        VALUES (?,'2026-06-24','codex.responses','gpt-5.5',2,2,110,1,7100000,1,?,'fixture-codex')`).run(owner,NOW);
      response.run(owner, "2026-05-30", "grok.responses", "older-observation", 8, 8, 0, 80, 8, 100, 8, NOW, "usage-grok");
      response.run("other", "2026-06-24", "codex.responses", "other-private-model", 900, 900, 0, 0, 0, 0, 0, NOW, "fixture-codex");
      db.sqlite.prepare(`INSERT INTO media_usage_daily
        (user_id, day, plan_id, capability, credential_id, started_jobs, completed_jobs, outputs,
         output_measurements, provider_cost_usd_ticks, cost_measurements, last_seen_at)
        VALUES (?, '2026-06-24', 'xai.images_generations', 'image_generation', 'usage-grok', 2, 1, 0, 1, 0, 1, ?)`)
        .run(owner, NOW);
    },
    quotaDefault(surface: string) { return db.sqlite.prepare("SELECT monthly_allowance FROM organization_surface_credit_defaults WHERE surface_grant = ?").get(`surface:${surface}`)?.monthly_allowance; },
    setQuotaDefault(surface: string, allowance: number) { db.sqlite.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance = ? WHERE surface_grant = ?").run(allowance, `surface:${surface}`); },
    seedRemainingLayouts() {
      // Invalid display-only metadata: no credential is generated or usable.
      db.sqlite.prepare(`INSERT INTO users (id,email,account_kind,role,status,created_at,updated_at)
        VALUES ('layout-long',?,'human','user','active',?,?)`).run('long.person.for.console.layout.and.precise.return@example.test',NOW,NOW);
      db.sqlite.prepare("UPDATE api_keys SET name=? WHERE id='member-key'").run('长名称工作密钥 Workstation for scoped configuration and review');
    },
    seedSetupOverlap(owner: string, name = "Workstation") {
      // Same-name overlapping family, with invalid display-only key material.
      for (const suffix of ['old','new']) {
        const id = `${owner}-setup-${suffix}`;
        db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,name,family_id,expires_at,created_at)
          VALUES (?,?,?,?,?,?,'2026-09-01T00:00:00.000Z',?)`)
          .run(id,owner,`display_${owner === "member" ? "member" : "service"}_${suffix}`,`invalid-setup-${id}`,name,`family:${owner}-setup`,NOW);
        db.sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at)
          VALUES (?,'surface:codex','fixture-codex',?,?)`).run(id,NOW,NOW);
      }
    },
    seedAdminLayouts() {
      // Invalid display-only fixtures. No provider token, OAuth callback or key is generated.
      for (let index = 0; index < 16; index++) db.sqlite.prepare(`INSERT INTO credentials
        (id,capability_source,label,status,created_at,updated_at) VALUES (?,'grok',?,?,?,?)`)
        .run(index === 0 ? 'fixture-grok' : `layout-${index}`, index === 0 ? 'Synthetic Grok shared identifier' : `Synthetic operations account ${index} 长名称用于验证窄屏重排与对象可读性`, index === 0 ? 'reauth_required' : 'active', NOW, NOW);
      db.sqlite.prepare(`INSERT INTO users (id,email,account_kind,role,status,created_at,updated_at)
        VALUES ('layout-operator','display-only-long-operator-address@example.test','human','admin','active',?,?)`).run(NOW, NOW);
      for (let index = 0; index < 105; index++) db.sqlite.prepare(`INSERT INTO control_changes
        (id,at,actor_kind,actor_email,actor_user_id,actor_role,action,result,request_id,meta,subjects)
        VALUES (?,?,'console','display-only-long-operator-address@example.test','layout-operator','admin','credential.grok_refresh',?,'display-only','{}','[["credential","fixture-grok"]]')`)
        .run(`layout-${String(index).padStart(3,'0')}`, NOW, index === 104 ? 'denied' : 'ok');
    },
    seedMemberReceipt(recordId: string) {
      db.sqlite.prepare(`INSERT INTO credit_admissions
        (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at)
        VALUES (?,'member','member-key','surface:codex','2026-06-01','codex.responses',1,?)`).run(recordId, NOW);
      db.sqlite.prepare(`INSERT INTO request_audit
        (id,plan_id,user_id,key_id,credential_id,status,upstream_status,created_at)
        VALUES (?,'codex.responses','member','member-key','fixture-codex','error',503,?)`).run(recordId, NOW);
    },
    seedRequestHistory() {
      const statement = db.sqlite.prepare(`INSERT INTO request_audit
        (id, request_id, plan_id, user_id, key_id, credential_id, status,
         upstream_status, error_code, latency_ms, total_tokens, provider_cost_usd_ticks, created_at)
        VALUES (?, 'request-shared', 'codex.responses', 'member',
          'member-key', 'fixture-codex', ?, ?, ?, ?, ?, ?, ?)`);
      for (let index = 0; index < 28; index++) statement.run(`history-${String(index).padStart(2, "0")}`,
        index === 27 ? "error" : "ok", index === 27 ? null : 200,
        index === 27 ? "provider_upstream_transport_error" : null,
        index === 27 ? null : 125, index === 27 ? null : 10, null, NOW);
    },
    hold(match: RequestMatch) {
      const gate = { match, entered: deferred(), release: deferred(), used: false, status: undefined as number | undefined, disconnect: false };
      gates.push(gate);
      return { entered: gate.entered.promise, release: (status?: number) => { gate.status = status; gate.release.resolve(); }, disconnect: () => { gate.disconnect = true; gate.release.resolve(); } };
    },
    async close() {
      gates.forEach((gate) => gate.release.resolve());
      for (const socket of sockets) socket.destroy();
      await Promise.all([new Promise<void>((resolve) => server.close(() => resolve())), new Promise<void>((resolve) => proxy.close(() => resolve()))]);
      await runtimeFixture?.dispose();
      db.close(); rmSync(directory, { recursive: true, force: true });
    }
  };
}
export type ConsoleWorker = Awaited<ReturnType<typeof startConsoleWorker>>;
