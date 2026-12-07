import { expect, it } from "vitest";
import { issueMemberKey } from "../../src/auth/api-keys";
import { handleRequest } from "../../src/router";
import { makeFixture, type Fixture } from "../router/fixture";

function personalFixture() {
  const f = makeFixture();
  Object.assign(f.env, {
    SIWC_CLIENT_ID: "hosted-partner", SIWC_HOSTED_PLAN_APPROVED: "true",
    SIWC_PLAN_ACCOUNT_SCOPE: "personal_account", SIWC_TOKEN_AUTH_METHOD: "none",
    SIWC_REDIRECT_URI: "https://admin.example.test/me/subscriptions/callback"
  });
  f.db.forgetIdentityVersions(); // Public API is not impersonating a Codex CLI version.
  const reads: string[] = [];
  Object.assign(f.tokenAuthority, {
    async getPersonalAccessToken(connection: string, vaultId: string, keyId: string, generation: number) {
      // Only the remote encrypted-token store is a double. Slot and credit use real SQLite.
      expect(f.tokenAuthority.currentName).toBe("personal-codex:" + vaultId);
      expect(vaultId).toBe("vault_" + connection);
      expect(generation).toBe(1);
      reads.push(keyId);
      return { ok: true, value: { access_token: "fixture_" + connection } };
    }
  });
  return { f, reads };
}

async function memberKey(f: Fixture, owner: string) {
  const connection = "connection_" + owner;
  const email = owner + "@example.com";
  f.db.seedConsoleUser({ id: owner, email });
  await f.env.DB.batch([
    f.env.DB.prepare("INSERT INTO codex_auths(id,kind,label,status,created_at,updated_at) VALUES (?,'personal',?,'active',?,?)")
      .bind(connection, owner, f.deps.now().toISOString(), f.deps.now().toISOString()),
    f.env.DB.prepare(`INSERT INTO personal_codex_connections(codex_auth_id,owner_user_id,issuer,client_id,subject,session_epoch,credential_generation,vault_id)
      VALUES (?,?,'https://auth.openai.com','hosted-partner',?,0,1,?)`).bind(connection, owner, "subject_" + owner, "vault_" + connection)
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
    const isModels = String(url) === "https://api.openai.com/v1/models";
    expect(String(url)).toBe(isModels ? "https://api.openai.com/v1/models" : "https://api.openai.com/v1/responses");
    expect(init?.redirect).toBe("manual");
    expect([...headers.keys()].sort()).toEqual(isModels ? ["accept", "authorization"] : ["accept", "authorization", "content-type"]);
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
    return new Response(event + event, { headers: { "Content-Type": "text/event-stream", "OpenAI-Project": "private", "X-RateLimit-Remaining-Requests": "9" } });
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
      expect(response.headers.has("openai-project")).toBe(false);
      expect(response.headers.get("x-ratelimit-remaining-requests")).toBe("9");
      const events = (await response.text()).trim().split("\n\n");
      expect(events).toHaveLength(2);
      const completed = JSON.parse(events[0]!.slice(6));
      expect(completed.type).toBe("response.completed");
      expect(completed.response.id).toBe(outputId);
      if (turn === 1) history.push(...completed.response.output, next);
    }
    await f.ctx.flush();
    const rows = f.db.audit.filter(row => row.user_id === member.owner && row.route_profile_id === "codex.responses");
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({
      key_id: member.id, codex_auth_id: member.connection, subscription_account_id: member.connection,
      egress_profile_id: "chatgpt_plan_public_api", status: "ok"
    });
    expect(rows.map(row => [row.response_id, row.total_tokens])).toEqual([[member.owner + "_1", null], [member.owner + "_2", 0]]);
    expect([...f.db.usageDaily.values()].find(row => row.user_id === member.owner)).toMatchObject({
      requests: 2, token_measurements: 1, total_tokens: 0
    });
    expect(reads.filter(id => id === member.id)).toHaveLength(3);
  }
});

it("completes a missing SSE content type only when the original client accepts SSE", async () => {
  const { f } = personalFixture();
  const key = await memberKey(f, "sse-owner");
  const event = 'data: {"type":"response.completed"}\n\n';
  f.deps.fetch = async (_url, init) => {
    expect(new Headers(init?.headers).get("accept")).toBe("text/event-stream");
    return new Response(new TextEncoder().encode(event));
  };
  for (const [accept, contentType] of [["application/json", null], ["text/event-stream", "text/event-stream"]]) {
    const response = await ingress(f, key.token, "/v1/responses", { stream: true, store: false },
      accept ? { Accept: accept } : {});
    expect(response.headers.get("content-type")).toBe(contentType);
    expect(await response.text()).toBe(event);
  }
  await f.ctx.flush();
});

it("rejects unsupported operations, disabled credentials, and login changes before any credential or credit", async () => {
  const { f, reads } = personalFixture();
  const { token, owner, connection } = await memberKey(f, "owner");
  for (const path of ["/backend-api/transcribe", "/backend-api/codex/realtime/calls", "/backend-api/codex/live"]) {
    expect((await ingress(f, token, path, {})).status).toBe(403);
  }
  expect((await ingress(f, token, "/backend-api/codex/responses", undefined, { Upgrade: "websocket" })).status).toBe(426);
  await f.env.DB.prepare("UPDATE users SET console_session_epoch=1 WHERE id=?").bind(owner).run();
  expect((await ingress(f, token, "/v1/models")).status).toBe(403);
  await f.env.DB.prepare("UPDATE users SET console_session_epoch=0 WHERE id=?").bind(owner).run();
  await f.env.DB.prepare("UPDATE personal_codex_connections SET vault_id=NULL WHERE codex_auth_id=?").bind(connection).run();
  expect((await ingress(f, token, "/v1/responses", {})).status).toBe(403);
  await f.ctx.flush();
  expect(reads).toEqual([]);
  expect(f.fetchCalls).toHaveLength(0);
  expect((await f.env.DB.prepare("SELECT count(*) AS n FROM credit_admissions").first())?.n).toBe(0);
});

it("does not follow redirects or count an HTTP-accepted nonterminal SSE stream as confirmed inference", async () => {
  const { f } = personalFixture();
  const { token, id } = await memberKey(f, "owner");
  const targets: string[] = [];
  let redirect = true;
  f.deps.fetch = async (url, init) => {
    targets.push(String(url));
    expect(init?.redirect).toBe("manual");
    return redirect ? new Response(null, { status: 307, headers: { Location: "https://elsewhere.example" } })
      : new Response("data: {\"type\":\"response.created\"}\n\n", { headers: { "Content-Type": "text/event-stream" } });
  };
  const payload = { model: "fixture-model", input: [], stream: true, store: false };
  const rejected = await ingress(f, token, "/v1/responses", payload);
  expect(rejected.status).toBe(502);
  expect(rejected.headers.get("location")).toBeNull();
  redirect = false;
  const stream = await ingress(f, token, "/v1/responses", payload);
  expect(stream.status).toBe(200);
  expect(await stream.text()).toContain("response.created"); // Non-interfering observation.
  await f.ctx.flush();
  expect(targets).toEqual(Array(2).fill("https://api.openai.com/v1/responses"));
  expect(f.db.audit.filter(r => r.key_id === id).map(r => [r.upstream_status, r.status, r.error_code, r.total_tokens]))
    .toEqual([[307, "error", "upstream_redirect_rejected", null], [200, "error", "personal_codex_result_unconfirmed", null]]);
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
    await f.env.DB.prepare("UPDATE personal_codex_connections SET credential_generation=2 WHERE codex_auth_id=?")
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
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(await new Response(init?.body).json()).toEqual(invalid);
    return Response.json(error, { status: 400 });
  };
  const response = await ingress(f, token, "/v1/responses", invalid);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual(error);
  await f.ctx.flush();
  expect(dispatches).toBe(1);
  expect(f.db.audit.filter(r => r.key_id === id)).toMatchObject([{
    status: "error", upstream_status: 400, codex_auth_id: connection, total_tokens: null
  }]);
  expect((await f.env.DB.prepare("SELECT credit_charge FROM credit_admissions WHERE key_id=?").bind(id).all()).results)
    .toEqual([{ credit_charge: 1 }]);
});

it("records a provider-confirmed failed SSE result and its reported usage rather than HTTP success or unknown", async () => {
  const { f } = personalFixture();
  const { token, id } = await memberKey(f, "owner");
  const event = JSON.stringify({ type: "response.failed", response: {
    id: "fixture_failure", model: "fixture-model", status: "failed", usage: { total_tokens: 3 }
  } });
  f.deps.fetch = async () => new Response("data: " + event + "\n\n", { headers: { "Content-Type": "text/event-stream" } });
  const res = await ingress(f, token, "/v1/responses", { model: "fixture-model", store: false, stream: true, input: [] });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain(event);
  await f.ctx.flush();
  expect(f.db.audit.filter(r => r.key_id === id)).toMatchObject([{
    status: "error", upstream_status: 200, error_code: "personal_codex_result_failed", total_tokens: 3
  }]);
});
