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
import { seedCredential, seedKey, seedPersonalConnection, seedRow, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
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
  let codexRefreshFailure: "reauth_required" | "codex_token_refresh_failed" | null = null;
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
    CREDENTIAL_EVENTS: undefined as unknown as Env["CREDENTIAL_EVENTS"],
    TOKEN_AUTHORITY: {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        getOwnerAccessToken: async () => ({ ok: true as const, value: { access_token: "synthetic-personal-token-never-sent" } }),
        discardPersonalGrant: async () => {},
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
    seedUser(db, { id: identity, email: `${identity}@example.test`, role: ["admin", "backup"].includes(identity) ? "admin" : "user", at: NOW });
  }
  for (let index = 0; index < 18; index++) {
    const id = `person-${String(index).padStart(2, "0")}`;
    seedUser(db, { id, email: `${id}@example.test`, role: "user", at: NOW });
  }
  seedCredential(db, { id: "fixture-codex", kind: "shared", label: "Synthetic Codex", at: NOW });
  setDefaultCredential(db, "surface:codex", "fixture-codex", NOW);
  setAllowance(db, 100, { surface_grant: "surface:codex" });
  // Invalid display-only key material: these rows cannot authenticate a client.
  for (const owner of ["member", "other"]) {
    seedKey(db, { id: `${owner}-key`, user_id: owner, key_prefix: `display_${owner}`, key_hash: "not-a-key-hash",
      name: `${owner} workstation`, family_id: `family:${owner}`, expires_at: "2026-09-01T00:00:00.000Z", at: NOW,
      bindings: { "surface:codex": "fixture-codex" } });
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
    /** One personal ChatGPT connection the member has authorized. */
    connectPersonal(id: string, label = "ChatGPT · fixture") {
      seedCredential(db, { id, kind: "personal", label, at: NOW });
      seedPersonalConnection(db, { credential_id: id, owner_user_id: "member" });
    },
    bindPersonal(id: string) {
      seedKey(db, {id:"key-"+id,user_id:"member",at:NOW,bindings:{"surface:codex":id}});
    },
    /** The member authorizes the same personal connection again. */
    reconnectPersonal(id: string) {
      db.sqlite.prepare("UPDATE personal_codex_connections SET credential_generation = credential_generation + 1 WHERE credential_id = ?").run(id);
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
      for (const id of ['task-old','task-new']) seedCredential(db, { id, capability_source: 'grok', label: `Synthetic ${id}`, at: NOW });
      for (const id of ['task-old', 'task-new']) seedRow(db, 'xai_connection_access', { user_id: 'member', credential_id: id, updated_at: NOW });
      for (const surface of ['grok','xai']) setDefaultCredential(db, `surface:${surface}`, 'task-old', NOW);
      for (const id of ['task-move','task-keep']) {
        seedKey(db, { id, user_id: 'member', key_prefix: `display_${id}`, key_hash: 'not-a-key-hash', name: id, at: NOW,
          bindings: { 'surface:grok': 'task-old', 'surface:xai': 'task-old' } });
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
    failCodexRefresh(code: "reauth_required" | "codex_token_refresh_failed") { codexRefreshFailure = code; },
    expireKey(id: string) { db.sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").run(new Date(clock.getTime()-1).toISOString(),id); },
    expireSessions() { clock = new Date(new Date(NOW).getTime() + 9 * 60 * 60 * 1000); },
    advanceClock(milliseconds: number) { clock = new Date(clock.getTime() + milliseconds); },
    seedPriorXaiTask() {
      seedRow(db, 'request_audit', { id: 'past-xai-task', plan_id: 'xai.responses', user_id: 'member', key_id: 'task-keep',
        credential_id: 'task-old', status: 'ok', upstream_status: 200, created_at: '2026-06-23T12:00:00.000Z' });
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
      setAllowance(db, 12, { user_id: service.id, surface_grant: 'surface:codex', at: NOW });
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
      seedCredential(db, { id: 'usage-grok', kind: 'shared', capability_source: 'grok', label: 'Synthetic Grok', at: NOW });
      const response = (row: { user_id: string; day: string; plan_id: string; response_model: string; credential_id: string;
        requests: number; ok_requests: number; error_requests: number; total_tokens: number; token_measurements: number;
        provider_cost_usd_ticks: number; cost_measurements: number }) => seedRow(db, 'usage_daily', { ...row, last_seen_at: NOW });
      response({ user_id: owner, day: "2026-06-24", plan_id: "grok.responses", response_model: "grok-observed-zero", credential_id: "usage-grok",
        requests: 4, ok_requests: 3, error_requests: 1, total_tokens: 0, token_measurements: 1, provider_cost_usd_ticks: 0, cost_measurements: 1 });
      response({ user_id: owner, day: "2026-06-23", plan_id: "codex.responses", response_model: "codex-unmeasured", credential_id: "fixture-codex",
        requests: 2, ok_requests: 2, error_requests: 0, total_tokens: 0, token_measurements: 0, provider_cost_usd_ticks: 0, cost_measurements: 0 });
      seedRow(db, 'usage_daily', { user_id: owner, day: '2026-06-24', plan_id: 'codex.responses', response_model: 'gpt-5.5', credential_id: 'fixture-codex',
        requests: 2, ok_requests: 2, total_tokens: 110, token_measurements: 1, api_equivalent_usd_ticks: 7100000, api_equivalent_measurements: 1, last_seen_at: NOW });
      response({ user_id: owner, day: "2026-05-30", plan_id: "grok.responses", response_model: "older-observation", credential_id: "usage-grok",
        requests: 8, ok_requests: 8, error_requests: 0, total_tokens: 80, token_measurements: 8, provider_cost_usd_ticks: 100, cost_measurements: 8 });
      response({ user_id: "other", day: "2026-06-24", plan_id: "codex.responses", response_model: "other-private-model", credential_id: "fixture-codex",
        requests: 900, ok_requests: 900, error_requests: 0, total_tokens: 0, token_measurements: 0, provider_cost_usd_ticks: 0, cost_measurements: 0 });
      seedRow(db, 'media_usage_daily', { user_id: owner, day: '2026-06-24', plan_id: 'xai.images_generations', capability: 'image_generation',
        credential_id: 'usage-grok', started_jobs: 2, completed_jobs: 1, outputs: 0, output_measurements: 1, provider_cost_usd_ticks: 0,
        cost_measurements: 1, last_seen_at: NOW });
    },
    quotaDefault(surface: string) { return db.sqlite.prepare("SELECT monthly_allowance FROM organization_surface_credit_defaults WHERE surface_grant = ?").get(`surface:${surface}`)?.monthly_allowance; },
    setQuotaDefault(surface: string, allowance: number) { setAllowance(db, allowance, { surface_grant: `surface:${surface}` }); },
    seedRemainingLayouts() {
      // Invalid display-only metadata: no credential is generated or usable.
      seedUser(db, { id: 'layout-long', email: 'long.person.for.console.layout.and.precise.return@example.test', role: 'user', at: NOW });
      db.sqlite.prepare("UPDATE api_keys SET name=? WHERE id='member-key'").run('长名称工作密钥 Workstation for scoped configuration and review');
    },
    seedSetupOverlap(owner: string, name = "Workstation") {
      // Same-name overlapping family, with invalid display-only key material.
      for (const suffix of ['old','new']) {
        const id = `${owner}-setup-${suffix}`;
        seedKey(db, { id, user_id: owner, key_prefix: `display_${owner === "member" ? "member" : "service"}_${suffix}`,
          key_hash: `invalid-setup-${id}`, name, family_id: `family:${owner}-setup`, expires_at: '2026-09-01T00:00:00.000Z', at: NOW,
          bindings: { 'surface:codex': 'fixture-codex' } });
      }
    },
    seedAdminLayouts() {
      // Invalid display-only fixtures. No provider token, OAuth callback or key is generated.
      for (let index = 0; index < 16; index++) seedCredential(db, { id: index === 0 ? 'fixture-grok' : `layout-${index}`, capability_source: 'grok',
        label: index === 0 ? 'Synthetic Grok shared identifier' : `Synthetic operations account ${index} 长名称用于验证窄屏重排与对象可读性`,
        status: index === 0 ? 'reauth_required' : 'active', at: NOW });
      seedUser(db, { id: 'layout-operator', email: 'display-only-long-operator-address@example.test', role: 'admin', at: NOW });
      for (let index = 0; index < 105; index++) seedRow(db, 'control_changes', { id: `layout-${String(index).padStart(3,'0')}`, at: NOW,
        actor_kind: 'console', actor_email: 'display-only-long-operator-address@example.test', actor_user_id: 'layout-operator', actor_role: 'admin',
        action: 'credential.grok_refresh', result: index === 104 ? 'denied' : 'ok', request_id: 'display-only', meta: '{}', subjects: '[["credential","fixture-grok"]]' });
    },
    seedMemberReceipt(recordId: string) {
      seedRow(db, 'credit_admissions', { attempt_id: recordId, user_id: 'member', key_id: 'member-key', surface_grant: 'surface:codex',
        period_start: '2026-06-01', plan_id: 'codex.responses', credit_charge: 1, admitted_at: NOW });
      seedRow(db, 'request_audit', { id: recordId, plan_id: 'codex.responses', user_id: 'member', key_id: 'member-key',
        credential_id: 'fixture-codex', status: 'error', upstream_status: 503, created_at: NOW });
    },
    seedRequestHistory() {
      for (let index = 0; index < 28; index++) {
        const failed = index === 27;
        seedRow(db, 'request_audit', { id: `history-${String(index).padStart(2, "0")}`, request_id: 'request-shared', plan_id: 'codex.responses',
          user_id: 'member', key_id: 'member-key', credential_id: 'fixture-codex', status: failed ? "error" : "ok",
          upstream_status: failed ? null : 200, error_code: failed ? "provider_upstream_transport_error" : null,
          latency_ms: failed ? null : 125, total_tokens: failed ? null : 10, provider_cost_usd_ticks: null, created_at: NOW });
      }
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
