import { expect, it } from "vitest";
import { CODEX_OAUTH } from "../../src/auth/oauth";
import { issueMemberKey } from "../../src/auth/api-keys";
import { handleRequest } from "../../src/router";
import { makeFixture, type Fixture } from "../router/fixture";
import { TEST_CODEX_USER_AGENT } from "../support/identity-version";
import { seedUser } from "../support/rows";

function personalFixture() {
  const f = makeFixture();
  const reads: string[] = [];
  Object.assign(f.tokenAuthority, {
    async getPersonalAccessToken(connection: string, vaultId: string, keyId: string, generation: number) {
      // Only the remote encrypted-token store is a double. Slot and credit use real SQLite.
      expect(f.tokenAuthority.currentName).toBe("personal-codex:" + vaultId);
      expect(vaultId).toBe("vault_" + connection);
      expect(generation).toBe(1);
      reads.push(keyId);
      return { ok: true, value: { access_token: "fixture_" + connection, account_id: "account_" + connection } };
    }
  });
  return { f, reads };
}

async function memberKey(f: Fixture, owner: string) {
  const connection = "connection_" + owner;
  const email = owner + "@example.com";
  seedUser(f.db, { id: owner, email, login_capable: true });
  await f.env.DB.batch([
    f.env.DB.prepare("INSERT INTO credentials(id,kind,label,status,created_at,updated_at,capability_source) VALUES (?,'personal',?,'active',?,?,'chatgpt')")
      .bind(connection, owner, f.deps.now().toISOString(), f.deps.now().toISOString()),
    f.env.DB.prepare(`INSERT INTO personal_codex_connections(credential_id,owner_user_id,client_id,subject,upstream_account_id,session_epoch,credential_generation,vault_id)
      VALUES (?,?,?,?,?,0,1,?)`).bind(connection, owner, CODEX_OAUTH.clientId, "subject_" + owner, "account_" + connection, "vault_" + connection)
  ]);
  const key = await issueMemberKey(f.env, {
    kind: "access", userId: owner, role: "user", email, subject: null, sessionEpoch: 0, requestId: null
  }, owner, { name: owner + " key", personal_codex_id: connection, surfaces: ["codex"] }, f.deps.now());
  return { token: key.token, id: key.id, owner, connection };
}

function ingress(f: Fixture, token: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return handleRequest(new Request("https://api.trustedtunnel.app" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: "Bearer " + token, "ChatGPT-Account-Id": "foreign", Cookie: "not-for-provider",
      Originator: "codex_cli_rs", "X-OpenAI-Actor-Authorization": "private", "OpenAI-Organization": "other",
      "Session-Id": "session", "Thread-Id": "thread", "X-Unrecognized-Private": "private",
      ...headers
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }), f.env, f.ctx, f.deps);
}

it("discovers each member's catalog and forwards two stateless turns to that same account; counts each observed completion once", async () => {
  const { f, reads } = personalFixture();
  const a = await memberKey(f, "alice");
  const b = await memberKey(f, "bob");
  const catalog = { models: [{ slug: "fixture-model", visibility: "list", display_name: "Synthetic model" }] };
  const first = { role: "user", content: "one" };
  const next = { role: "user", content: "two" };
  let expectedOwner = "";
  let expectedInput: unknown[] = [];
  let outputId = "";
  f.deps.fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    const isModels = new URL(String(url)).pathname === "/backend-api/codex/models";
    expect(new URL(String(url)).origin).toBe("http://egress-proxy.internal");
    expect(new URL(String(url)).pathname).toBe(isModels ? "/backend-api/codex/models" : "/backend-api/codex/responses");
    expect(headers.get("chatgpt-account-id")).toBe("account_connection_" + expectedOwner);
    expect(headers.get("Originator")).toBe("codex_exec");
    expect(headers.get("User-Agent")).toBe(TEST_CODEX_USER_AGENT);
    expect(headers.get("x-egress-secret")).toBe("egress-secret");
    expect(headers.has("cookie")).toBe(false);
    expect(headers.get("authorization")).toBe("Bearer fixture_connection_" + expectedOwner);
    if (isModels) {
      expect(init?.method).toBe("GET");
      return Response.json(catalog);
    }
    expect(init?.method).toBe("POST");
    expect(await new Response(init?.body).json()).toEqual({
      model: "fixture-model", store: false, stream: true, input: expectedInput
    });
    const output = { role: "assistant", content: [{ type: "output_text", text: "answer for " + outputId }] };
    const receipt = { id: outputId, model: "fixture-model", output: [output],
      ...(expectedInput.length === 1 ? {} : { usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } }) };
    const event = "data: " + JSON.stringify({ type: "response.completed", response: receipt }) + "\n\n";
    return new Response(event + event, { headers: { "Content-Type": "text/event-stream", "X-RateLimit-Remaining-Requests": "9" } });
  };
  for (const member of [a, b]) {
    expectedOwner = member.owner;
    const models = await ingress(f, member.token, "/backend-api/codex/models?client_version=1.2.3");
    expect(await models.json()).toEqual(catalog);
    const history: unknown[] = [first];
    for (const turn of [1, 2]) {
      expectedInput = history;
      outputId = member.owner + "_" + turn;
      const response = await ingress(f, member.token, "/backend-api/codex/responses", {
        model: "fixture-model", input: history, stream: true, store: false
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-ratelimit-remaining-requests")).toBe("9");
      const events = (await response.text()).trim().split("\n\n");
      expect(events).toHaveLength(2);
      const completed = JSON.parse(events[0]!.slice(6));
      expect(completed.type).toBe("response.completed");
      expect(completed.response.id).toBe(outputId);
      if (turn === 1) history.push(...completed.response.output, next);
    }
    await f.ctx.flush();
    const rows = f.db.audit.filter(row => row.user_id === member.owner && row.plan_id === "codex.responses");
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({
      key_id: member.id, credential_id: member.connection,
      status: "ok"
    });
    expect(rows.map(row => row.total_tokens)).toEqual([null, 0]);
    expect([...f.db.usageDaily.values()].find(row => row.user_id === member.owner)).toMatchObject({
      requests: 2, token_measurements: 1, total_tokens: 0
    });
    expect(reads.filter(id => id === member.id)).toHaveLength(3);
  }
});

it("keeps personal media and socket requests on their own credential", async () => {
  const { f } = personalFixture();
  const { token, connection } = await memberKey(f, "media_owner");
  for (const path of ["/backend-api/transcribe", "/backend-api/codex/realtime/calls", "/backend-api/codex/live"]) {
    const response = await ingress(f, token, path, {});
    expect(response.status).toBe(200);
    await response.text();
  }
  for (const path of ["/backend-api/codex/responses", "/v1/live", "/v1/realtime"]) {
    await (await ingress(f, token, path, undefined, { Upgrade: "websocket" })).text();
  }
  await f.ctx.flush();
  expect(f.fetchCalls).toHaveLength(6);
  for (const call of f.fetchCalls) {
    expect(call.authorization).toBe("Bearer fixture_" + connection);
    expect(call.headers.get("ChatGPT-Account-Id")).toBe("account_" + connection);
    expect(call.headers.has("x-openai-actor-authorization")).toBe(false);
  }
});

it.each([undefined, new Uint8Array()])("accepts an empty personal voice PATCH (case %#)", async body => {
  const { f } = personalFixture();
  const { token, connection } = await memberKey(f, "voice_owner");
  const path = "/settings/account_user_setting?feature=voice_name&value=test";
  const response = await handleRequest(new Request("https://api.trustedtunnel.app/backend-api" + path, {
    method: "PATCH", headers: { Authorization: "Bearer " + token }, body
  }), f.env, f.ctx, f.deps);
  expect(response.status).toBe(200);
  await response.text();
  await f.ctx.flush();
  expect(f.fetchCalls[0]).toMatchObject({
    method: "PATCH", url: "http://egress-proxy.internal/backend-api" + path, authorization: "Bearer fixture_" + connection,
    rawBody: new Uint8Array()
  });
});

it("rejects voice PATCH bytes before reading a personal credential", async () => {
  const { f, reads } = personalFixture();
  const { token } = await memberKey(f, "voice_owner");
  const response = await handleRequest(new Request(
    "https://api.trustedtunnel.app/backend-api/settings/account_user_setting?feature=voice_name&value=test",
    { method: "PATCH", headers: { Authorization: "Bearer " + token }, body: new Uint8Array([0]) }
  ), f.env, f.ctx, f.deps);
  expect(response.status).toBe(400);
  await f.ctx.flush();
  expect(reads).toEqual([]);
  expect(f.fetchCalls).toHaveLength(0);
});

it("rejects disabled credentials and login changes before any credential or credit", async () => {
  const { f, reads } = personalFixture();
  const { token, owner, connection } = await memberKey(f, "owner");
  await f.env.DB.prepare("UPDATE users SET console_session_epoch=1 WHERE id=?").bind(owner).run();
  expect((await ingress(f, token, "/v1/models")).status).toBe(403);
  await f.env.DB.prepare("UPDATE users SET console_session_epoch=0 WHERE id=?").bind(owner).run();
  await f.env.DB.prepare("UPDATE personal_codex_connections SET vault_id=NULL WHERE credential_id=?").bind(connection).run();
  expect((await ingress(f, token, "/v1/responses", {})).status).toBe(403);
  await f.ctx.flush();
  expect(reads).toEqual([]);
  expect(f.fetchCalls).toHaveLength(0);
  expect((await f.env.DB.prepare("SELECT count(*) AS n FROM credit_admissions").first())?.n).toBe(0);
});

it.each([
  { path: "/v1/models", body: undefined },
  { path: "/v1/responses", body: { model: "fixture-model", store: false, stream: true, input: [] } }
])("does not use a token from the previous authorization when $path reaches admission", async ({ path, body }) => {
  const { f } = personalFixture();
  const { token, id, connection } = await memberKey(f, "owner");
  let resolved = false;
  Object.assign(f.tokenAuthority, { async getPersonalAccessToken() {
    // Authorization changes after resolution starts but before the old result
    // returns. The exact previous generation is not authority for the new one.
    await f.env.DB.prepare("UPDATE personal_codex_connections SET credential_generation=2 WHERE credential_id=?")
      .bind(connection).run();
    resolved = true;
    return { ok: true, value: { access_token: "fixture_previous_generation" } };
  } });
  const response = await ingress(f, token, path, body);
  expect(resolved).toBe(true);
  expect(response.status).toBe(403);
  await f.ctx.flush();
  expect(f.fetchCalls).toEqual([]);
  expect(f.db.audit.filter(r => r.key_id === id)).toEqual([]);
  expect((await f.env.DB.prepare("SELECT count(*) AS n FROM credit_admissions WHERE key_id=?").bind(id).first())?.n).toBe(0);
});

it("preserves a provider payload rejection as one charged attempt without fallback or invented token measurement", async () => {
  const { f } = personalFixture();
  const { token, id, connection } = await memberKey(f, "owner");
  const invalid = { model: "fixture-model", previous_response_id: "fixture_old", stream: false, store: true };
  const error = { error: { code: "fixture_invalid_parameters" } };
  let dispatches = 0;
  f.deps.fetch = async (url, init) => {
    dispatches++;
    expect(String(url)).toBe("http://egress-proxy.internal/backend-api/codex/responses");
    expect(await new Response(init?.body).json()).toEqual(invalid);
    return Response.json(error, { status: 400 });
  };
  const response = await ingress(f, token, "/v1/responses", invalid);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual(error);
  await f.ctx.flush();
  expect(dispatches).toBe(1);
  expect(f.db.audit.filter(r => r.key_id === id)).toMatchObject([{
    status: "error", upstream_status: 400, credential_id: connection, total_tokens: null
  }]);
  expect((await f.env.DB.prepare("SELECT credit_charge FROM credit_admissions WHERE key_id=?").bind(id).all()).results)
    .toEqual([{ credit_charge: 1 }]);
});

it("uses the member credential for personal room, content and public API paths", async () => {
  const { f } = personalFixture();
  const { token, connection } = await memberKey(f, "rooms_owner");
  for (const [path, method] of [
    ["/backend-api/messaging/rooms/room_1/files", "POST"],
    ["/backend-api/messaging/rooms/room_1/files/file-1", "GET"],
    ["/backend-api/estuary/content/?id=file_1", "GET"],
    ["/backend-api/estuary/decryption_proxy?id=f", "GET"],
    ["/backend-api/estuary/public_content/enc/enc_id", "GET"],
    ["/v1/videos", "POST"], ["/v1/videos/job_1", "GET"], ["/v1/realtime/client_secrets", "POST"]
  ] as const) {
    const response = await ingress(f, token, path, method === "GET" ? undefined : {});
    expect(response.status, path).toBe(200);
    if (path.endsWith("client_secrets")) expect(response.headers.get("cache-control")).toBe("no-store");
    await response.arrayBuffer();
    const url = path.startsWith("/v1/") ? "https://api.openai.com" + path
      : "http://egress-proxy.internal" + path.replace("/?", "?");
    expect(f.fetchCalls.at(-1)).toMatchObject({ url, method, authorization: "Bearer fixture_" + connection });
  }
  await f.ctx.flush();
});

it("forwards personal Dot operations with the owner's token and preserves message and cursor data", async () => {
  const { f } = personalFixture();
  const { token, connection } = await memberKey(f, "dot_owner");
  const room = "/messaging/rooms/room-1";
  const reactions = room + "/messages/m~1/reactions";
  for (const [method, paths] of [
    ["GET", ["/wham/accounts/check", "/celsius/ws/user", "/tbo?limit=25&cursor=a%2Fb", "/tbo/primary",
      "/tbo/d~1", "/tbo/d~1/automations", room, room + "/messages?reply_root_message_id=m_1"]],
    ["POST", ["/messaging/dots/d~1/dm", room + "/messages", reactions, room + "/read", room + "/live", room + "/responding_heartbeat"]],
    ["DELETE", [reactions]]
  ] as const) {
    for (const path of paths) {
      const body = path.endsWith("/messages") ? JSON.stringify({content:{text:"fixture"}, request_id:"r1"}) : undefined;
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/backend-api" + path, {
        method, headers: { Authorization: "Bearer " + token }, body
      }), f.env, f.ctx, f.deps);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await response.arrayBuffer();
      expect(f.fetchCalls.at(-1)).toMatchObject({method, url:"http://egress-proxy.internal/backend-api" + path,
        authorization: "Bearer fixture_" + connection});
      if (body) expect(new TextDecoder().decode(f.fetchCalls.at(-1)?.rawBody)).toBe(body);
    }
  }
  await f.ctx.flush();
});

it("keeps subscriber and device bearers separate on personal control, MCP and reporting routes", async () => {
  const { f } = personalFixture();
  const { token, connection } = await memberKey(f, "control_owner");
  const remote = "/backend-api/wham/remote/control/server";
  for (const [method, path, device = false] of [
    ["GET", "/backend-api/wham/usage"], ["GET", "/backend-api/wham/profiles/me"],
    ["GET", "/backend-api/wham/rate-limit-reset-credits"],
    ["POST", "/v1/memories/trace_summarize"], ["PUT", "/backend-api/ps/plugins/a.1/shares"],
    ["POST", "/backend-api/ps/mcp"], ["GET", "/backend-api/ps/mcp"], ["DELETE", "/backend-api/ps/mcp"],
    ["POST", remote + "/enroll"], ["POST", remote + "/pair", true], ["POST", remote + "/pair/status", true],
    ["WS", remote, true], ["GET", "/v2/models"], ["POST", "/v1/analytics/codex/turn-costs"],
    ["GET", "/v1/usage/me"], ["GET", "/v1/organization-messages"]
  ] as const) {
    const body = method === "POST" || method === "PUT" ? '{"sample":1}' : undefined;
    const response = await handleRequest(new Request("https://api.trustedtunnel.app" + path, {
      method: method === "WS" ? "GET" : method, body,
      headers: { Authorization: "Bearer " + token, "X-Agency-Remote-Token": "device.fixture",
        "ChatGPT-Account-Id": "foreign", ...(method === "WS" ? {Upgrade:"websocket"} : {}) }
    }), f.env, f.ctx, f.deps);
    await response.arrayBuffer();
    const url = method === "WS" ? "https://chatgpt.com" + remote
      : path === "/v2/models" ? "https://codex-cloud-backend.chatgpt.com/v2/models"
      : path.includes("/analytics/") ? "https://api.chatgpt.com" + path
      : path.startsWith("/v1/memories") ? "http://egress-proxy.internal/backend-api/codex/memories/trace_summarize"
      : path.startsWith("/v1/") ? "https://api.openai.com" + path
      : "http://egress-proxy.internal" + path;
    const call = f.fetchCalls.at(-1)!;
    expect(call, path).toMatchObject({ url, authorization: device ? "Bearer device.fixture" : "Bearer fixture_" + connection });
    expect(call.headers.has("x-agency-remote-token")).toBe(false);
    expect(call.headers.get("chatgpt-account-id")).toBe(device ? null : "account_" + connection);
    if (body) expect(new TextDecoder().decode(call.rawBody)).toBe(body);
    if (method !== "WS") expect(response.headers.get("cache-control")).toBe("no-store");
  }
  const before = f.fetchCalls.length;
  expect((await ingress(f, token, remote + "/pair", {})).status).toBe(400);
  expect(f.fetchCalls.length).toBe(before);
  await f.ctx.flush();
});

it("forwards account and workspace mutations only to their native personal backend paths", async () => {
  const { f } = personalFixture();
  const { token, connection } = await memberKey(f, "workspace_owner");
  for (const [method, suffixes] of [
    ["POST", [
      "wham/accounts/send_add_credits_nudge_email", "wham/feedback/share", "wham/rate-limit-reset-credits/consume",
      "ps/plugins/test/install", "ps/plugins/test/uninstall", "public/plugins/workspace/upload-url",
      "public/plugins/workspace", "public/plugins/workspace/test", "wham/remote/control/server/refresh",
      "codex/analytics-events/events", "plugins/test/enable", "plugins/test/uninstall"
    ]],
    ["DELETE", ["public/plugins/workspace/test", "wham/remote/control/environments/e/clients/c"]]
  ] as const) {
    for (const suffix of suffixes) {
      const result = await handleRequest(new Request("https://api.trustedtunnel.app/backend-api/" + suffix, {
        method, headers: {Authorization: "Bearer " + token}, body: method === "POST" ? "{}" : undefined
      }), f.env, f.ctx, f.deps);
      expect(result.status, suffix).toBe(200);
      await result.arrayBuffer();
      expect(f.fetchCalls.at(-1)).toMatchObject({
        method, url: "http://egress-proxy.internal/backend-api/" + suffix, authorization: "Bearer fixture_" + connection
      });
    }
  }
  await f.ctx.flush();
});
