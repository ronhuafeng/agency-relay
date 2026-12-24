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
  /** The email ChatGPT reports for an account; an account without one reports none. */
  const emails = new Map<string, string>();
  const provider: string[] = [];
  /** Runs inside the authorization-code exchange, before ChatGPT answers. */
  let duringExchange: (() => Promise<void>) | null = null;
  /** ChatGPT's answer about an account's limits. */
  let usage = (_headers: Headers): Response | Promise<Response> => { throw Error("Unexpected allowance read"); };
  f.deps.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://auth.openai.com/oauth/token") {
      const account = codes.get(new URLSearchParams(String(init.body)).get("code") ?? "")!;
      const hook = duringExchange; duringExchange = null;
      await hook?.();
      const claims = Buffer.from(JSON.stringify({ sub: "opaque", email: emails.get(account), "https://api.openai.com/auth": { chatgpt_user_id: "subject-" + account, chatgpt_account_id: account } })).toString("base64url");
      return Response.json({ access_token: "access-" + account, expires_in: 3600, refresh_token: "refresh-" + account, id_token: `synthetic.${claims}.synthetic` });
    }
    if (url === "https://chatgpt.com/backend-api/codex/responses") {
      provider.push(new Headers(init.headers).get("ChatGPT-Account-Id")!);
      return new Response("data: " + JSON.stringify({ type: "response.completed", response: { id: "synthetic", model: "fixture", output: [] } }) + "\n\n",
        { headers: { "Content-Type": "text/event-stream" } });
    }
    if (url === "https://chatgpt.com/backend-api/wham/usage") return usage(new Headers(init.headers));
    throw Error("Unexpected provider operation");
  };
  vi.stubGlobal("fetch", f.deps.fetch); onTestFinished(() => { vi.unstubAllGlobals(); });
  const cookies: Record<string, string> = {};
  for (const id of ["ada", "bo", "admin"]) {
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
  return { f, vaults, provider, cookies, emails, web, begin, complete, connections, audits, run,
    duringExchange: (hook: () => Promise<void>) => { duringExchange = hook; }, answerUsage: (answer: typeof usage) => { usage = answer; } };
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

  it("shows the ChatGPT account's email to the connection's owner and to nobody else", async () => {
    const j = await journey();
    const email = "ada-chatgpt@mail.example.test";
    j.emails.set("plan-ada", email);
    expect((await j.complete("ada", await j.begin("ada"), "plan-ada")).status).toBe(303);
    const [{ credential_id: id }] = await j.connections("ada") as Array<{ credential_id: string }>;
    const issued = await j.web("ada", "/me/keys", { name: "desktop", surfaces: ["codex"], personal_codex_id: id });
    const { api_key: secret, key } = await issued.json() as { api_key: string; key: { id: string } };
    await (await j.run(secret)).text(); await j.f.ctx.flush();
    // Every page and API below has this connection to show, in a state that needs its owner.
    j.f.db.sqlite.prepare("UPDATE credentials SET status = 'reauth_required' WHERE id = ?").run(id);
    expect(j.f.db.sqlite.prepare("SELECT upstream_email, label FROM credentials WHERE id = ?").get(id)).toEqual({ upstream_email: email, label: expect.not.stringContaining(email) });
    const page = async (user: string, path: string) => {
      const response = await handleRequest(new Request(origin + path, { headers: { Cookie: "__Host-agency-console=" + j.cookies[user], Accept: "text/html", "Sec-Fetch-Dest": "document" } }), j.f.env, j.f.ctx, j.f.deps);
      return { path, status: response.status, text: await response.text() };
    };
    const connection = `chatgpt:${id}`;
    const pages = [
      "", "?view=credentials", `?view=credentials&credential=${connection}`, `?view=credentials&credential=${connection}&section=timeline`,
      "?view=people", ...["credits", "keys", "access", "identity", "timeline"].map(section => `?view=people&person=ada&section=${section}`), `?view=people&person=ada&key=${key.id}`,
      "?view=timeline", `?view=timeline&subject=credential:${id}`, "?view=timeline&subject=user:ada", `?view=timeline&subject=api_key:${key.id}`,
      "?view=requests", `?view=requests&audit_credential=${id}`, "?view=usage", "?view=usage&person=ada", "?view=catalog",
      "?view=search&q=ada-chatgpt", `?view=search&q=${id}`, "?view=search&q=ada"
    ];
    const shown = await Promise.all(pages.map(query => page("admin", "/admin" + query)));
    expect(shown.filter(item => item.text.includes(email)).map(item => item.path)).toEqual([]);
    // The timeline names this connection to an administrator, so it is a place the email would have reached.
    expect(shown.find(item => item.path.endsWith(`subject=credential:${id}`))).toMatchObject({ status: 200, text: expect.stringContaining(`ChatGPT · ${id.slice(-8)}`) });
    // The operator API, on its own host, and the administrator session's reads of the same objects.
    const read = async (path: string, response: Promise<Response>) => { const { status, text } = await response.then(async r => ({ status: r.status, text: await r.text() })); return { path, status, leaks: text.includes(email) }; };
    const operatorApi = (path: string) => read(path, handleRequest(new Request("https://api.trustedtunnel.app" + path, { headers: { Authorization: "Bearer admin-secret" } }), j.f.env, j.f.ctx, j.f.deps));
    const reads = await Promise.all([
      ...["/admin/credentials", `/admin/credentials/${id}`, `/admin/credentials/${id}/retirement`, "/admin/credential-defaults", "/admin/users/ada", `/admin/keys/${key.id}/credential-bindings`, "/admin/usage?scope=all&limit=100"].map(operatorApi),
      ...["/admin/credentials", "/admin/credential-status"].map(path => read(path, j.web("admin", path)))
    ]);
    expect(reads.filter(item => item.leaks)).toEqual([]);
    // A personal connection is no object of the operator API; every other read answered.
    expect(reads.filter(item => item.status !== 200).map(item => [item.path, item.status])).toEqual([[`/admin/credentials/${id}`, 404], [`/admin/credentials/${id}/retirement`, 404]]);
    expect(JSON.stringify(j.f.db.sqlite.prepare("SELECT * FROM control_changes").all())).not.toContain(email);
    // Another member sees neither it nor the connection; the owner sees which account to sign in with.
    expect((await read("bo", j.web("bo", "/me/credentials"))).leaks).toBe(false);
    expect((await read("ada", j.web("ada", "/me/credentials"))).leaks).toBe(true);
    expect((await page("ada", "/admin?area=me&view=credentials")).text.includes(email)).toBe(true);
    const again = await handleRequest(new Request(`${origin}/me/credentials/${id}/reconnect`, { method: "POST", headers: { Origin: origin, Cookie: "__Host-agency-console=" + j.cookies.ada, Accept: "text/html", "Sec-Fetch-Dest": "document" } }), j.f.env, j.f.ctx, j.f.deps);
    expect((await again.text()).includes(email)).toBe(true);
    // ChatGPT reports no email this time: the page names none rather than the earlier one.
    j.emails.delete("plan-ada");
    expect((await j.complete("ada", await j.begin("ada", id), "plan-ada")).headers.get("Location")).toBe(`/admin?area=me&view=credentials#${id}`);
    expect(await (await j.web("ada", "/me/credentials")).json()).toMatchObject({ connections: [{ id, status: "active", email: null }] });
  });

  it("answers the owner without usage when the ledgers fail, and records the failure", async () => {
    const j = await journey();
    expect((await j.complete("ada", await j.begin("ada"), "plan-ada")).status).toBe(303);
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    j.f.db.failReads("usage_daily");
    const response = await j.web("ada", "/me/credentials");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tokens: null, connections: [{ status: "active" }] });
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)) as { event: string; read?: string })).toContainEqual(expect.objectContaining({ event: "console_read_degraded", read: "personal_usage" }));
  });

  it("says which account case refused a sign-in, and changes nothing", async () => {
    const j = await journey();
    const code = async (response: Response) => ({ status: response.status, code: (await response.json() as { error: { code: string } }).error.code });
    expect((await j.complete("ada", await j.begin("ada"), "plan-ada")).status).toBe(303);
    const before = await j.connections("ada") as Array<{ credential_id: string }>;
    // The browser is still signed in to the account that is already connected.
    expect(await code(await j.complete("ada", await j.begin("ada"), "plan-ada"))).toEqual({ status: 409, code: "personal_account_connected" });
    expect(await code(await j.complete("bo", await j.begin("bo"), "plan-ada"))).toEqual({ status: 409, code: "personal_account_connected" });
    expect(await code(await j.complete("ada", await j.begin("ada", before[0]!.credential_id), "plan-other"))).toEqual({ status: 409, code: "personal_account_mismatch" });
    expect(await j.connections("ada")).toEqual(before);
    expect(await j.connections("bo")).toEqual([]);
    // A refused sign-in keeps no grant: only the connected account's vault holds one.
    expect([...j.vaults.entries()].filter(([name, kv]) => name.startsWith("personal-codex:") && kv.size > 0)).toHaveLength(1);
  });

  it("tells a native sign-in that ChatGPT refused that nothing was connected, and returns to the subscriptions", async () => {
    const j = await journey();
    const callback = new URL(loopback); callback.searchParams.set("state", await j.begin("ada")); callback.searchParams.set("code", "synthetic-refused");
    j.duringExchange(async () => { throw new Error("synthetic provider outage"); });
    const response = await handleRequest(new Request(origin + "/me/credentials/complete", { method: "POST", body: new URLSearchParams({ return: "/admin?area=me&view=credentials", callback_url: callback.href }),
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

  it("reads the remaining allowance for the owner with their own grant, and for nobody else", async () => {
    const j = await journey();
    expect((await j.complete("ada", await j.begin("ada"), "plan-ada")).status).toBe(303);
    const [{ credential_id: id }] = await j.connections("ada") as Array<{ credential_id: string }>;
    const asked: Array<[string | null, string | null]> = [];
    const resetsAt = Math.floor(Date.now() / 1000) + 7_200;
    j.answerUsage(headers => {
      asked.push([headers.get("Authorization"), headers.get("ChatGPT-Account-Id")]);
      return Response.json({ email: "ada-chatgpt@mail.example.test", plan_type: "plus", rate_limit: { allowed: true, limit_reached: false,
        primary_window: { used_percent: 14, limit_window_seconds: 18_000, reset_at: resetsAt } } });
    });
    const path = `/me/credentials/${id}/allowance`;
    const own = await j.web("ada", path);
    expect([own.status, own.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
    const body = await own.json() as { allowance: { windows: Array<{ resetsInSeconds: number }> } };
    expect(body).toEqual({ allowance: { plan: "plus", state: null, windows: [{ name: null, seconds: 18_000, remainingPercent: 86, resetsAt, resetsInSeconds: expect.any(Number) }] } });
    expect(body.allowance.windows[0]!.resetsInSeconds).toBeGreaterThan(7_100);
    expect(asked).toEqual([["Bearer access-plan-ada", "plan-ada"]]);

    // An administrator and another member get the answer an unknown connection gets.
    const unknown = await j.web("ada", "/me/credentials/personal_00000000-0000-4000-8000-000000000000/allowance");
    const refusal = await unknown.json() as { error: { code: string } };
    expect(unknown.status).toBe(404);
    for (const user of ["admin", "bo"]) {
      const response = await j.web(user, path);
      expect([user, response.status, (await response.json() as typeof refusal).error.code]).toEqual([user, 404, refusal.error.code]);
    }
    expect((await j.web("ada", path, {})).status).toBeGreaterThanOrEqual(400);
    const signedOut = await handleRequest(new Request(origin + path, { headers: { Accept: "application/json" } }), j.f.env, j.f.ctx, j.f.deps);
    expect([200, 404]).not.toContain(signedOut.status);
    expect(asked).toHaveLength(1);

    expect((await j.web("ada", `/me/credentials/${id}/disconnect`, { confirm: "1" })).status).toBeLessThan(400);
    expect(await (await j.web("ada", path)).json()).toEqual({ allowance: null });
    expect(asked).toHaveLength(1);
  });

  it.each([
    ["ChatGPT refuses", () => new Response(null, { status: 403 })],
    ["ChatGPT fails", () => { throw new TypeError("synthetic network failure"); }],
    ["ChatGPT answers something else", () => new Response("<html>")]
  ])("says the allowance is unread, never zero, when %s", async (_, answer) => {
    const j = await journey();
    expect((await j.complete("ada", await j.begin("ada"), "plan-ada")).status).toBe(303);
    const [{ credential_id: id }] = await j.connections("ada") as Array<{ credential_id: string }>;
    j.answerUsage(answer);
    const response = await j.web("ada", `/me/credentials/${id}/allowance`);
    expect([response.status, await response.json()]).toEqual([200, { allowance: null }]);
    // The connection itself is untouched.
    expect(await (await j.web("ada", "/me/credentials")).json()).toMatchObject({ connections: [{ id, status: "active" }] });
  });
});
