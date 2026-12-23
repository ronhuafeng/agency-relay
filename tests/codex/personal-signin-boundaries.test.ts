import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Actor } from "../../src/auth/actor";
import { commitUserEmail } from "../../src/auth/principal";
import { TokenAuthority } from "../../src/auth/token-authority";
import { handleRequest } from "../../src/router";
import { consoleCookie, makeFixture } from "../router/fixture";
import { seedUser } from "../support/rows";

const origin = "https://admin.example.test";
const loopback = "http://localhost:1455/auth/callback";
const operator: Actor = { actorKind: "admin_secret", email: null, userId: null, role: null, requestId: "login-change" };

/** A member and an administrator who sign in to the console, and ChatGPT's token and Responses endpoints. */
async function journey() {
  const f = makeFixture();
  // TokenAuthority reads the wall clock, so the Worker side must too.
  f.deps.now = () => new Date();
  const vaults = new Map<string, Map<string, unknown>>();
  const authorities = new Map<string, TokenAuthority>();
  Object.assign(f.env, { TOKEN_AUTHORITY: { idFromName: (name: string) => name, get: (id: string) => {
    let authority = authorities.get(id);
    if (!authority) {
      const kv = new Map<string, unknown>(); vaults.set(id, kv);
      const storage = { get: (k: string) => Promise.resolve(kv.get(k)), put: (k: string, v: unknown) => Promise.resolve(kv.set(k, v)),
        delete: (k: string) => Promise.resolve(kv.delete(k)), deleteAll: async () => kv.clear(), setAlarm: async () => {}, deleteAlarm: async () => {},
        transaction: <T>(fn: (tx: unknown) => T) => fn(storage) };
      authority = new TokenAuthority({ storage } as unknown as DurableObjectState, f.env); authorities.set(id, authority);
    }
    return authority;
  } } });
  const codes = new Map<string, string>();
  const provider: string[] = [];
  /** Runs inside the authorization-code exchange, before ChatGPT answers. */
  let duringExchange: (() => Promise<void>) | null = null;
  f.deps.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://auth.openai.com/oauth/token") {
      const account = codes.get(new URLSearchParams(String(init.body)).get("code") ?? "")!;
      const hook = duringExchange; duringExchange = null;
      await hook?.();
      const claims = Buffer.from(JSON.stringify({ sub: "opaque", "https://api.openai.com/auth": { chatgpt_user_id: "subject-" + account, chatgpt_account_id: account } })).toString("base64url");
      return Response.json({ access_token: "access-" + account, expires_in: 3600, refresh_token: "refresh-" + account, id_token: `synthetic.${claims}.synthetic` });
    }
    if (url === "https://chatgpt.com/backend-api/codex/responses") {
      provider.push(new Headers(init.headers).get("ChatGPT-Account-Id")!);
      return new Response("data: " + JSON.stringify({ type: "response.completed", response: { id: "synthetic", model: "fixture", output: [] } }) + "\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    }
    throw Error("Unexpected provider operation");
  };
  vi.stubGlobal("fetch", f.deps.fetch); onTestFinished(() => { vi.unstubAllGlobals(); });
  const cookies: Record<string, string> = {};
  for (const id of ["ada", "admin"]) {
    seedUser(f.db, { id, email: `${id}@example.com`, role: id === "admin" ? "admin" : "user" });
    cookies[id] = await consoleCookie(f, `${id}@example.com`);
  }
  const web = (user: string, path: string, body?: object) => handleRequest(new Request(origin + path, { method: body ? "POST" : "GET",
    headers: { Origin: origin, Cookie: "__Host-agency-console=" + cookies[user], Accept: "application/json", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : null }), f.env, f.ctx, f.deps);
  const begin = async (user: string, target?: string) => {
    const response = await web(user, "/me/credentials" + (target ? `/${target}/reconnect` : "/connect"), {});
    expect(response.status).toBe(200);
    return new URL((await response.json() as { authorizeUrl: string }).authorizeUrl).searchParams.get("state")!;
  };
  const complete = (user: string, state: string, account: string) => {
    const code = crypto.randomUUID(); codes.set(code, account);
    const callback = new URL(loopback); callback.searchParams.set("state", state); callback.searchParams.set("code", code);
    return web(user, "/me/credentials/complete", { callback_url: callback.href });
  };
  const connections = (user: string) => f.env.DB.prepare(`SELECT credential_id, owner_user_id, upstream_account_id, vault_id, credential_generation
    FROM personal_codex_connections WHERE owner_user_id = ?`).bind(user).all().then(result => result.results);
  const audits = () => f.env.DB.prepare("SELECT action, actor_user_id FROM control_changes WHERE action LIKE 'personal_codex.%' ORDER BY rowid")
    .all().then(result => result.results);
  const run = (key: string) => handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", { method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "fixture", store: false, stream: true, input: [{ role: "user", content: "synthetic turn" }] }) }), f.env, f.ctx, f.deps);
  return { f, vaults, provider, cookies, web, begin, complete, connections, audits, run,
    duringExchange: (hook: () => Promise<void>) => { duringExchange = hook; } };
}

describe("personal ChatGPT sign-in boundaries", () => {
  it("binds nothing when the member's login changes while ChatGPT exchanges the code", async () => {
    const j = await journey();
    const state = await j.begin("ada");
    j.duringExchange(() => commitUserEmail(j.f.env, operator, "ada", "ada.renamed@example.com", j.f.deps.now()).then(() => {}));
    const response = await j.complete("ada", state, "plan-ada");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "personal_connection_changed" } });
    expect(await j.connections("ada")).toEqual([]);
    expect(await j.audits()).toEqual([]);
    // The grant staged for the candidate is discarded, not kept for a later login to adopt.
    expect([...j.vaults.entries()].filter(([id]) => id.startsWith("personal-codex:")).every(([, kv]) => kv.size === 0)).toBe(true);
  });

  it("keeps an existing connection's generation when the login changes during its reauthorization", async () => {
    const j = await journey();
    expect((await j.complete("ada", await j.begin("ada"), "plan-ada")).status).toBe(303);
    const [before] = await j.connections("ada") as Array<{ credential_id: string }>;
    const state = await j.begin("ada", before!.credential_id);
    j.duringExchange(() => commitUserEmail(j.f.env, operator, "ada", "ada.renamed@example.com", j.f.deps.now()).then(() => {}));
    expect((await j.complete("ada", state, "plan-ada")).status).toBe(409);
    expect(await j.connections("ada")).toEqual([before]);
    expect(await j.audits()).toEqual([{ action: "personal_codex.connect", actor_user_id: "ada" }]);
  });

  it("tells a native sign-in that ChatGPT refused that nothing was connected, and returns to the subscriptions", async () => {
    const j = await journey();
    const callback = new URL(loopback); callback.searchParams.set("state", await j.begin("ada")); callback.searchParams.set("code", "synthetic-refused");
    j.duringExchange(async () => { throw new Error("synthetic provider outage"); });
    const response = await handleRequest(new Request(origin + "/me/credentials/complete", { method: "POST", body: new URLSearchParams({ callback_url: callback.href }),
      headers: { Origin: origin, Referer: origin + "/me/credentials/connect", Cookie: "__Host-agency-console=" + j.cookies.ada, Accept: "text/html", "Sec-Fetch-Dest": "document", "Content-Type": "application/x-www-form-urlencoded" } }), j.f.env, j.f.ctx, j.f.deps);
    expect(response.status).toBe(502);
    const html = await response.text();
    expect(html).toContain('data-console-terminal-result="rejected" data-console-next="/admin?area=me&amp;view=credentials"');
    expect(html).toContain('data-error-code="chatgpt_oauth_exchange_failed"');
    expect(html).not.toContain("synthetic-refused");
    expect(await j.connections("ada")).toEqual([]);
  });

  it("lets an administrator connect, use and disconnect their own subscription through /me like any member", async () => {
    const j = await journey();
    expect((await j.complete("admin", await j.begin("admin"), "plan-admin")).status).toBe(303);
    const [connection] = await j.connections("admin") as Array<{ credential_id: string; owner_user_id: string; upstream_account_id: string }>;
    expect(connection).toMatchObject({ owner_user_id: "admin", upstream_account_id: "plan-admin" });
    const issued = await j.web("admin", "/me/keys", { name: "desktop", surfaces: ["codex"], personal_codex_id: connection!.credential_id });
    expect(issued.status).toBe(201);
    const key = (await issued.json() as { api_key: string }).api_key;
    const used = await j.run(key);
    expect(used.status).toBe(200); await used.text(); await j.f.ctx.flush();
    expect(j.provider).toEqual(["plan-admin"]);
    // Another member reaches the same path and is refused; the administrator's own command succeeds.
    const disconnect = `/me/credentials/${connection!.credential_id}/disconnect`;
    expect((await j.web("ada", disconnect, { confirm: true })).status).toBe(404);
    expect((await j.web("admin", disconnect, { confirm: true })).status).toBe(303);
    expect((await j.run(key)).ok).toBe(false);
    expect(j.provider).toEqual(["plan-admin"]);
    expect(await j.audits()).toEqual(["connect", "disconnect"].map(action => ({ action: "personal_codex." + action, actor_user_id: "admin" })));
  });
});
