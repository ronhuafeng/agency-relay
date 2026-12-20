import {applyMigrations, createMiniflare} from "../support/miniflare";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";

// Reuse Wrangler's pinned runtime rather than installing a second workerd.

it("upgrades and publishes through real Workers WebSockets and rejects revoked session authority", async () => {
  const compiled = await build({
    stdin: { contents: `import worker from './src/index';
      export { TokenAuthority, CredentialEvents } from './src/index';
      export default { async fetch(request, env, ctx) {
        if (new URL(request.url).pathname === '/fixture-publish') {
          await env.CREDENTIAL_EVENTS.get(env.CREDENTIAL_EVENTS.idFromName(env.ADMIN_DASHBOARD_HOST)).publish();
          return new Response(null, {status:204});
        }
        return worker.fetch(request,env,ctx);
      }};`, resolveDir: process.cwd(), sourcefile: "credential-runtime-fixture.ts" },
    bundle: true, write: false, format: "esm", platform: "node", external: ["cloudflare:workers"],
    banner: { js: 'import {createRequire} from "node:module";const require=createRequire("/");' },
    define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent"
  });
  const bindings = {
    ADMIN_DASHBOARD_HOST: "console.example.test", CONSOLE_EMAIL_DOMAIN: "example.test",
    API_KEY_HASH_PEPPER: "runtime-synthetic-pepper", ADMIN_SECRET: "runtime-synthetic-operator",
    TOKEN_ENCRYPTION_KEY_V1: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    EGRESS_PROXY_SECRET: "runtime-synthetic-egress",
    FEISHU_APP_ID: "runtime-synthetic-app", FEISHU_APP_SECRET: "runtime-synthetic-secret", REQUEST_AUDIT_RETENTION_DAYS: "7"
  };
  const runtime = createMiniflare({ modules: true, script: compiled.outputFiles[0]!.text,
    compatibilityDate: "2026-06-24", compatibilityFlags: ["nodejs_compat"], bindings,
    d1Databases: { DB: "runtime-credential-db" }, durableObjects: {
      TOKEN_AUTHORITY: { className: "TokenAuthority", useSQLite: true },
      CREDENTIAL_EVENTS: { className: "CredentialEvents", useSQLite: true }
    }
  });
  try {
    const database: D1Database = await runtime.getD1Database("DB");
    await applyMigrations(database);
    // Miniflare's D1 has no synchronous SQLite handle, so these two rows are written through D1.
    await database.prepare(`INSERT INTO users (id,email,canonical_email,role,status,account_kind,login_capable,created_at,updated_at)
      VALUES ('admin','admin@example.test','admin@example.test','admin','active','human',1,'2026-06-24T00:00:00.000Z','2026-06-24T00:00:00.000Z')`).run();
    await database.prepare(`INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at)
      VALUES ('synthetic-account','chatgpt','ChatGPT','active','2026-06-24T00:00:00.000Z','2026-06-24T00:00:00.000Z')`).run();
    const env = { ...bindings, DB: database } as Env;
    const token = await createConsoleSession(env, { id: "admin", email: "admin@example.test", sessionEpoch: 0 });
    const headers = { Upgrade: "websocket", Origin: "https://console.example.test", Cookie: `__Host-agency-console=${token}` };
    const denied = await runtime.dispatchFetch("https://console.example.test/admin/events/credentials", { headers: { ...headers, Origin: "https://attacker.invalid" } });
    expect(denied.status).toBe(403);
    const response = await runtime.dispatchFetch("https://console.example.test/admin/events/credentials", { headers });
    expect(response.status).toBe(101);
    const socket = response.webSocket;
    expect(Boolean(socket)).toBe(true);
    const messages: string[] = [];
    socket.addEventListener("message", (event: MessageEvent) => { messages.push(String(event.data)); });
    const closed = new Promise<number>(resolve => socket.addEventListener("close", (event: CloseEvent) => resolve(event.code)));
    socket.accept();
    await expect.poll(() => messages.length).toBe(1);
    expect(messages).toEqual(['{"type":"connected"}']);
    await database.prepare("UPDATE credentials SET status='reauth_required'").run();
    await runtime.dispatchFetch("https://console.example.test/fixture-publish");
    await expect.poll(() => messages.length).toBe(2);
    expect(messages[1]).toBe('{"type":"credentials-changed"}');
    const status = await runtime.dispatchFetch("https://console.example.test/admin/credential-status", { headers: { Cookie: headers.Cookie, Accept: "application/json" } });
    expect(status.status).toBe(200);
    expect((await status.json()).credentials[0].state).toBe("reauth_required");
    await database.prepare("UPDATE users SET role='user'").run();
    await runtime.dispatchFetch("https://console.example.test/fixture-publish");
    expect(await closed).toBe(4403);
    expect(messages).toHaveLength(2);
    const reconnect = await runtime.dispatchFetch("https://console.example.test/admin/events/credentials", { headers });
    expect(reconnect.status).toBe(403);
  } finally { await runtime.dispose(); }
}, 20000);
