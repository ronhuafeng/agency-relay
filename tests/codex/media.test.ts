import { expect, it } from "vitest";
import { handleRequest } from "../../src/router";
import { createKey, createUser, importSharedCredential, makeFixture } from "../router/fixture";

async function mediaFixture() {
  const f = makeFixture();
  const user = await createUser(f, "media@example.com");
  const other = await createUser(f, "other@example.com");
  const issue = async (id: string) => (await createKey(f, id, ["surface:codex"])).api_key;
  const owner = await issue(user.user.id);
  const second = await issue(user.user.id);
  const foreign = await issue(other.user.id);
  await importSharedCredential(f);
  async function send(path: string, method: "POST" | "GET" | "PUT" | "WS" | "PATCH" | "DELETE", key = owner) {
    const response = await handleRequest(new Request("https://api.trustedtunnel.app" + path, {
      method: method === "WS" ? "GET" : method,
      headers: {
        Authorization: "Bearer " + key, "ChatGPT-Account-Id": "foreign",
        ...(method === "WS" ? { Upgrade: "websocket" } : {})
      },
      body: method === "POST" ? new Uint8Array([0, 255, 17]) : undefined
    }), f.env, f.ctx, f.deps);
    await response.arrayBuffer();
    await f.ctx.flush();
    return response.status;
  }
  return { f, send, second, foreign };
}

it("preserves image bytes and uses only the native voice catalog and personal voice preference", async () => {
  const { f, send } = await mediaFixture();
  for (const operation of ["generations", "edits"]) {
    for (const base of ["/v1", "/backend-api/codex"]) {
      expect(await send(base + "/images/" + operation, "POST")).toBe(200);
      const call = f.fetchCalls.at(-1)!;
      expect(call.url).toBe("https://chatgpt.com/backend-api/codex/images/" + operation);
      expect(call.rawBody).toEqual(new Uint8Array([0, 255, 17]));
      expect(call.authorization).toBe("Bearer shared_access");
    }
  }
  expect(await send("/backend-api/settings/voices?voice_mode=wingman&spoken_language=zh", "GET")).toBe(200);
  expect(f.fetchCalls.at(-1)).toMatchObject({
    method: "GET", url: "https://chatgpt.com/backend-api/settings/voices?voice_mode=wingman&spoken_language=zh"
  });
  const setting = "/backend-api/settings/account_user_setting?feature=";
  expect(await send(setting + "other&value=test", "PATCH")).toBe(400);
  expect(await send(setting + "voice_name&value=test", "PATCH")).toBe(403);
  expect(f.fetchCalls).toHaveLength(5);
});

it("binds both sideband forms to the call creator before charging", async () => {
  const { f, send, second, foreign } = await mediaFixture();
  const fetch = f.deps.fetch;
  f.deps.fetch = async (url, init) => {
    await fetch(url, init);
    return String(url).endsWith("/realtime/calls")
      ? new Response(null, { status: 201, headers: { Location: "/v1/realtime/calls/rtc_fixture?test=true" } })
      : new Response(null, { status: 403 });
  };
  expect(await send("/v1/realtime/calls", "POST")).toBe(201);
  for (const path of ["/v1/realtime?call_id=rtc_fixture", "/v1/live/rtc_fixture"]) {
    const before = f.db.audit.length;
    expect(await send(path, "WS", foreign)).toBe(404);
    expect(await send(path, "WS", second)).toBe(404);
    expect(f.db.audit.length).toBe(before);
    expect(await send(path, "WS")).toBe(403);
    const call = f.fetchCalls.at(-1)!;
    expect(call.url).toBe("https://api.openai.com" + path);
    expect(call.headers.get("Upgrade")).toBe("websocket");
    expect(call.headers.get("ChatGPT-Account-Id")).toBe("acct_shared");
    expect(call.authorization).toBe("Bearer shared_access");
  }
  expect(f.fetchCalls).toHaveLength(3);
  const rows = await f.env.DB.prepare("SELECT * FROM codex_media_bindings").all();
  expect(rows.results).toHaveLength(1);
  expect(JSON.stringify(rows.results)).not.toContain("rtc_fixture");
});

it("records a call creation whose call cannot be bound to its caller as a failed attempt", async () => {
  const { f, send, foreign } = await mediaFixture();
  const fetch = f.deps.fetch;
  let location = "/v1/realtime/calls/rtc_taken";
  f.deps.fetch = async (url, init) => {
    await fetch(url, init);
    return new Response("v=0 answer", { status: 201, headers: { Location: location, "Content-Type": "application/sdp" } });
  };
  const created = await handleRequest(new Request("https://api.trustedtunnel.app/v1/realtime/calls", {
    method: "POST", headers: { Authorization: "Bearer " + foreign }, body: "v=0 offer"
  }), f.env, f.ctx, f.deps);
  expect(created.status).toBe(201);
  expect(created.headers.get("location")).toBe(location);
  expect(await created.text()).toBe("v=0 answer");
  await f.ctx.flush();
  // Another account's existing call ID and an ID that cannot be stored are both refused, never released.
  expect(await send("/v1/realtime/calls", "POST")).toBe(502);
  location = "/v1/realtime/calls/bad.id";
  expect(await send("/v1/realtime/calls", "POST")).toBe(502);
  expect(f.db.audit.filter(row => row.plan_id === "codex.realtime_calls").map(row => [row.status, row.upstream_status, row.error_code]))
    .toEqual([["ok", 201, null], ["error", 201, "invalid_media_metadata"], ["error", 201, "invalid_media_metadata"]]);
  expect(await send("/v1/realtime?call_id=rtc_taken", "WS")).toBe(404);
});

it("binds file creation before releasing it and rejects unknown, expired and foreign finalization", async () => {
  const { f, send, foreign } = await mediaFixture();
  f.accountResponses.set("/backend-api/files", { file_id: "file_fixture" });
  expect(await send("/backend-api/files", "POST")).toBe(200);
  const path = "/v1/files/file_fixture/uploaded";
  expect(await send(path, "POST", foreign)).toBe(404);
  expect(await send("/backend-api/files/missing/uploaded", "POST")).toBe(404);
  expect(await send(path, "POST")).toBe(200);
  await f.env.DB.prepare("UPDATE codex_media_bindings SET expires_at=0").run();
  expect(await send(path, "POST")).toBe(404);
  expect(f.fetchCalls.map(call => call.url)).toEqual([
    "https://chatgpt.com/backend-api/files", "https://chatgpt.com/backend-api/files/file_fixture/uploaded"
  ]);
  expect(f.db.audit.filter(row => row.plan_id === "codex.files_create")).toEqual([
    expect.objectContaining({ status: "ok", upstream_status: 200, error_code: null })
  ]);
  f.accountResponses.set("/backend-api/files", { file_id: "../bad" });
  expect(await send("/v1/files", "POST")).toBe(502);
  // An accepted create whose file cannot be bound is a failed attempt, not a success.
  expect(f.db.audit.filter(row => row.plan_id === "codex.files_create").at(-1)).toMatchObject({
    status: "error", upstream_status: 200, error_code: "invalid_media_metadata"
  });
});

it("routes search and experimental media to their respective fixed origins", async () => {
  const { f, send } = await mediaFixture();
  for (const [path, target] of [
    ["/v1/alpha/search", "https://chatgpt.com/backend-api/codex/alpha/search"],
    ["/backend-api/codex/alpha/search", "https://chatgpt.com/backend-api/codex/alpha/search"],
    ["/v1/audio/translations", "https://api.openai.com/v1/audio/translations"],
    ["/v1/images/variations", "https://api.openai.com/v1/images/variations"]
  ] as const) {
    expect(await send(path, "POST")).toBe(200);
    expect(f.fetchCalls.at(-1)).toMatchObject({ url: target, method: "POST", authorization: "Bearer shared_access" });
  }
  expect(await send("/v1/realtime/calls/rtc_unknown/hangup", "POST")).toBe(404);
  expect(f.fetchCalls).toHaveLength(4);
});

it("does not grant access to shared rooms, stored media or derived credentials", async () => {
  const { f, send } = await mediaFixture();
  for (const path of ["/backend-api/estuary/content", "/backend-api/estuary/decryption_proxy",
    "/backend-api/estuary/public_content/enc/x", "/backend-api/messaging/rooms/r/files/f"]) {
    expect(await send(path, "GET")).toBe(403);
  }
  for (const path of ["/backend-api/messaging/rooms/r/files", "/v1/realtime/client_secrets"]) {
    expect(await send(path, "POST")).toBe(403);
  }
  for (const path of ["/backend-api/messaging/rooms/x%2Fy/files/f", "/backend-api/estuary/public_content/enc/x/y",
    "/v1/realtime/calls/x/hangup/more"]) {
    expect(await send(path, "GET")).toBe(404);
  }
  expect(f.fetchCalls).toHaveLength(0);
  expect(f.db.audit).toHaveLength(0);
});

it("denies shared Dot discovery, notification and room access before upstream dispatch", async () => {
  const { f, send } = await mediaFixture();
  for (const path of ["tbo", "tbo/primary", "tbo/d", "tbo/d/automations", "wham/accounts/check",
    "celsius/ws/user", "messaging/rooms/r", "messaging/rooms/r/messages"]) {
    expect(await send("/backend-api/" + path, "GET")).toBe(403);
  }
  for (const path of ["dots/d/dm", "rooms/r/live", "rooms/r/read", "rooms/r/responding_heartbeat",
    "rooms/r/messages", "rooms/r/messages/m/reactions"]) {
    expect(await send("/backend-api/messaging/" + path, "POST")).toBe(403);
  }
  expect(await send("/backend-api/tbo/d%2Fother", "GET")).toBe(404);
  expect(await send("/backend-api/messaging/rooms/r/messages", "DELETE")).toBe(405);
  expect(await send("/backend-api/messaging/rooms/r/messages/m/reactions", "DELETE")).toBe(403);
  expect(f.fetchCalls).toHaveLength(0);
});

it("rejects shared credentials for personal APIs before any provider request", async () => {
  const { f, send } = await mediaFixture();
  for (const path of ["wham/usage", "wham/profiles/me", "wham/rate-limit-reset-credits", "ps/plugins/list", "hazelnuts"]) {
    expect(await send("/backend-api/" + path, "GET")).toBe(403);
  }
  expect(await send("/backend-api/ps/plugins/test/shares", "PUT")).toBe(403);
  expect(await send("/backend-api/ps/mcp", "POST")).toBe(403);
  expect(await send("/backend-api/wham/remote/control/server/enroll", "POST")).toBe(403);
  expect(await send("/backend-api/ps/plugins/p%2Fq/shares", "PUT")).toBe(404);
  expect(await send("/v2/models", "GET")).toBe(403);
  expect(f.fetchCalls).toHaveLength(0);
});
