import { expect, it } from "vitest";
import { issueMemberKey } from "../../src/auth/api-keys";
import { listExecutionPlans } from "../../src/plans/execution-plans";
import { handleRequest } from "../../src/router";
import { makeFixture, type Fixture } from "../router/fixture";
import { TEST_CODEX_USER_AGENT } from "../support/identity-version";

/*
 * Outbound contract for every Codex Execution Plan and every legacy alias.
 * Expected targets are written from the upstream contracts, not computed by the
 * dispatcher: ChatGPT HTTP goes through the Codex egress shim; WebSocket and
 * public-API operations go directly to their fixed origin. A new Codex plan must
 * add its row here before it can pass.
 */
const SHIM = "http://codex-egress.internal";
const CHATGPT = "https://chatgpt.com";
const OPENAI = "https://api.openai.com";

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "WS";
interface Case { readonly plan: string; readonly method: Method; readonly path: string; readonly target: string }

const CANONICAL: readonly Case[] = [
  { plan: "codex.models", method: "GET", path: "/backend-api/codex/models", target: `${SHIM}/backend-api/codex/models` },
  { plan: "codex.responses", method: "POST", path: "/backend-api/codex/responses", target: `${SHIM}/backend-api/codex/responses` },
  { plan: "codex.responses_websocket", method: "WS", path: "/backend-api/codex/responses", target: `${CHATGPT}/backend-api/codex/responses` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/backend-api/transcribe", target: `${SHIM}/backend-api/transcribe` },
  { plan: "codex.realtime_calls", method: "POST", path: "/backend-api/codex/realtime/calls", target: `${SHIM}/backend-api/codex/realtime/calls` },
  { plan: "codex.live", method: "POST", path: "/backend-api/codex/live", target: `${SHIM}/backend-api/codex/live` },
  { plan: "codex.realtime_websocket", method: "WS", path: "/backend-api/codex/realtime", target: `${OPENAI}/v1/realtime` },
  { plan: "codex.live_websocket", method: "WS", path: "/backend-api/codex/live", target: `${OPENAI}/v1/live` },
  { plan: "codex.live_sideband", method: "WS", path: "/backend-api/codex/live/rtc_fixture", target: `${OPENAI}/v1/live/rtc_fixture` },
  { plan: "codex.audio_speech", method: "POST", path: "/backend-api/codex/audio/speech", target: `${OPENAI}/v1/audio/speech` },
  { plan: "codex.files_create", method: "POST", path: "/backend-api/files", target: `${SHIM}/backend-api/files` },
  { plan: "codex.files_uploaded", method: "POST", path: "/backend-api/files/file_fixture/uploaded", target: `${SHIM}/backend-api/files/file_fixture/uploaded` },
  { plan: "codex.images_generations", method: "POST", path: "/backend-api/codex/images/generations", target: `${SHIM}/backend-api/codex/images/generations` },
  { plan: "codex.images_edits", method: "POST", path: "/backend-api/codex/images/edits", target: `${SHIM}/backend-api/codex/images/edits` },
  { plan: "codex.voices", method: "GET", path: "/backend-api/settings/voices", target: `${SHIM}/backend-api/settings/voices` },
  { plan: "codex.set_voice", method: "PATCH", path: "/backend-api/settings/account_user_setting?feature=voice_name&value=ember", target: `${SHIM}/backend-api/settings/account_user_setting` },
  { plan: "codex.search", method: "POST", path: "/backend-api/codex/alpha/search", target: `${SHIM}/backend-api/codex/alpha/search` },
  { plan: "codex.dot_accounts", method: "GET", path: "/backend-api/wham/accounts/check", target: `${SHIM}/backend-api/wham/accounts/check` },
  { plan: "codex.dot_catalog", method: "GET", path: "/backend-api/tbo", target: `${SHIM}/backend-api/tbo` },
  { plan: "codex.dot_primary", method: "GET", path: "/backend-api/tbo/primary", target: `${SHIM}/backend-api/tbo/primary` },
  { plan: "codex.dot_detail", method: "GET", path: "/backend-api/tbo/dot_1", target: `${SHIM}/backend-api/tbo/dot_1` },
  { plan: "codex.dot_automations", method: "GET", path: "/backend-api/tbo/dot_1/automations", target: `${SHIM}/backend-api/tbo/dot_1/automations` },
  { plan: "codex.dot_dm", method: "POST", path: "/backend-api/messaging/dots/dot_1/dm", target: `${SHIM}/backend-api/messaging/dots/dot_1/dm` },
  { plan: "codex.dot_room", method: "GET", path: "/backend-api/messaging/rooms/room_1", target: `${SHIM}/backend-api/messaging/rooms/room_1` },
  { plan: "codex.dot_messages", method: "GET", path: "/backend-api/messaging/rooms/room_1/messages", target: `${SHIM}/backend-api/messaging/rooms/room_1/messages` },
  { plan: "codex.dot_send", method: "POST", path: "/backend-api/messaging/rooms/room_1/messages", target: `${SHIM}/backend-api/messaging/rooms/room_1/messages` },
  { plan: "codex.dot_read", method: "POST", path: "/backend-api/messaging/rooms/room_1/read", target: `${SHIM}/backend-api/messaging/rooms/room_1/read` },
  { plan: "codex.dot_typing", method: "POST", path: "/backend-api/messaging/rooms/room_1/responding_heartbeat", target: `${SHIM}/backend-api/messaging/rooms/room_1/responding_heartbeat` },
  { plan: "codex.dot_react", method: "POST", path: "/backend-api/messaging/rooms/room_1/messages/msg_1/reactions", target: `${SHIM}/backend-api/messaging/rooms/room_1/messages/msg_1/reactions` },
  { plan: "codex.dot_unreact", method: "DELETE", path: "/backend-api/messaging/rooms/room_1/messages/msg_1/reactions", target: `${SHIM}/backend-api/messaging/rooms/room_1/messages/msg_1/reactions` },
  { plan: "codex.dot_presence", method: "POST", path: "/backend-api/messaging/rooms/room_1/live", target: `${SHIM}/backend-api/messaging/rooms/room_1/live` },
  { plan: "codex.dot_socket", method: "GET", path: "/backend-api/celsius/ws/user", target: `${SHIM}/backend-api/celsius/ws/user` },
  { plan: "codex.room_upload", method: "POST", path: "/backend-api/messaging/rooms/room_1/files", target: `${SHIM}/backend-api/messaging/rooms/room_1/files` },
  { plan: "codex.room_file", method: "GET", path: "/backend-api/messaging/rooms/room_1/files/file-1", target: `${SHIM}/backend-api/messaging/rooms/room_1/files/file-1` },
  { plan: "codex.content", method: "GET", path: "/backend-api/estuary/content", target: `${SHIM}/backend-api/estuary/content` },
  { plan: "codex.decryption_proxy", method: "GET", path: "/backend-api/estuary/decryption_proxy", target: `${SHIM}/backend-api/estuary/decryption_proxy` },
  { plan: "codex.encrypted_content", method: "GET", path: "/backend-api/estuary/public_content/enc/enc_id", target: `${SHIM}/backend-api/estuary/public_content/enc/enc_id` },
  { plan: "codex.audio_translations", method: "POST", path: "/v1/audio/translations", target: `${OPENAI}/v1/audio/translations` },
  { plan: "codex.image_variations", method: "POST", path: "/v1/images/variations", target: `${OPENAI}/v1/images/variations` },
  { plan: "codex.videos_create", method: "POST", path: "/v1/videos", target: `${OPENAI}/v1/videos` },
  { plan: "codex.video_status", method: "GET", path: "/v1/videos/job_1", target: `${OPENAI}/v1/videos/job_1` },
  { plan: "codex.client_secrets", method: "POST", path: "/v1/realtime/client_secrets", target: `${OPENAI}/v1/realtime/client_secrets` },
  { plan: "codex.hangup", method: "POST", path: "/v1/realtime/calls/rtc_fixture/hangup", target: `${OPENAI}/v1/realtime/calls/rtc_fixture/hangup` }
];

const ALIASES: readonly Case[] = [
  { plan: "codex.models", method: "GET", path: "/v1/models", target: `${SHIM}/backend-api/codex/models` },
  { plan: "codex.responses", method: "POST", path: "/v1/responses", target: `${SHIM}/backend-api/codex/responses` },
  { plan: "codex.responses_websocket", method: "WS", path: "/v1/responses", target: `${CHATGPT}/backend-api/codex/responses` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/v1/audio/transcriptions", target: `${SHIM}/backend-api/transcribe` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/backend-api/codex/audio/transcriptions", target: `${SHIM}/backend-api/transcribe` },
  { plan: "codex.realtime_calls", method: "POST", path: "/v1/realtime/calls", target: `${SHIM}/backend-api/codex/realtime/calls` },
  { plan: "codex.live", method: "POST", path: "/v1/live", target: `${SHIM}/backend-api/codex/live` },
  { plan: "codex.realtime_websocket", method: "WS", path: "/v1/realtime", target: `${OPENAI}/v1/realtime` },
  { plan: "codex.live_websocket", method: "WS", path: "/v1/live", target: `${OPENAI}/v1/live` },
  { plan: "codex.live_sideband", method: "WS", path: "/v1/live/rtc_fixture", target: `${OPENAI}/v1/live/rtc_fixture` },
  { plan: "codex.audio_speech", method: "POST", path: "/v1/audio/speech", target: `${OPENAI}/v1/audio/speech` },
  { plan: "codex.files_create", method: "POST", path: "/v1/files", target: `${SHIM}/backend-api/files` },
  { plan: "codex.files_uploaded", method: "POST", path: "/v1/files/file_fixture/uploaded", target: `${SHIM}/backend-api/files/file_fixture/uploaded` },
  { plan: "codex.images_generations", method: "POST", path: "/v1/images/generations", target: `${SHIM}/backend-api/codex/images/generations` },
  { plan: "codex.images_edits", method: "POST", path: "/v1/images/edits", target: `${SHIM}/backend-api/codex/images/edits` },
  { plan: "codex.search", method: "POST", path: "/v1/alpha/search", target: `${SHIM}/backend-api/codex/alpha/search` },
  { plan: "codex.content", method: "GET", path: "/backend-api/estuary/content/", target: `${SHIM}/backend-api/estuary/content` }
];

async function personalKey(f: Fixture) {
  const owner = "dispatch_owner";
  const connection = "connection_" + owner;
  Object.assign(f.tokenAuthority, {
    async getPersonalAccessToken() {
      return { ok: true, value: { access_token: "fixture_token", account_id: "account_fixture" } };
    }
  });
  f.db.seedConsoleUser({ id: owner, email: owner + "@example.com" });
  await f.env.DB.batch([
    f.env.DB.prepare("INSERT INTO codex_auths(id,kind,label,status,created_at,updated_at) VALUES (?,'personal',?,'active',?,?)")
      .bind(connection, owner, f.deps.now().toISOString(), f.deps.now().toISOString()),
    f.env.DB.prepare(`INSERT INTO personal_codex_connections(codex_auth_id,owner_user_id,client_id,subject,upstream_account_id,session_epoch,credential_generation,vault_id)
      VALUES (?,?,?,?,?,0,1,?)`).bind(connection, owner, f.env.CODEX_CLIENT_ID, "subject_" + owner, "account_" + connection, "vault_" + connection)
  ]);
  const key = await issueMemberKey(f.env, {
    kind: "access", userId: owner, role: "user", email: owner + "@example.com", subject: null, sessionEpoch: 0, requestId: null
  }, owner, { name: "dispatch key", personal_codex_id: connection, surfaces: ["codex"] }, f.deps.now());
  return key.token;
}

async function dispatchFixture() {
  const f = makeFixture();
  const token = await personalKey(f);
  f.accountResponses.set("/backend-api/files", { file_id: "file_fixture" });
  const fetch = f.deps.fetch;
  f.deps.fetch = async (url, init) => {
    const response = await fetch(url, init);
    return String(url).endsWith("/realtime/calls")
      ? new Response(null, { status: 201, headers: { Location: "/v1/realtime/calls/rtc_fixture" } })
      : response;
  };
  async function send(item: Case) {
    const response = await handleRequest(new Request("https://api.trustedtunnel.app" + item.path, {
      method: item.method === "WS" ? "GET" : item.method,
      headers: {
        Authorization: "Bearer " + token, "User-Agent": TEST_CODEX_USER_AGENT,
        ...(item.method === "WS" ? { Upgrade: "websocket" } : {})
      },
      body: item.method === "POST" ? "{}" : undefined
    }), f.env, f.ctx, f.deps);
    await response.arrayBuffer().catch(() => undefined);
    await f.ctx.flush();
    const call = f.fetchCalls.at(-1);
    const audit = f.db.audit.at(-1);
    return {
      status: response.status,
      target: call ? call.url.split("?")[0] : null,
      upgrade: call?.headers.get("Upgrade") ?? null,
      plan: audit?.route_profile_id ?? null
    };
  }
  // Resource-bound operations need their creating call first.
  for (const create of ["codex.realtime_calls", "codex.files_create"]) {
    await send(CANONICAL.find(item => item.plan === create)!);
  }
  return { f, send };
}

it("declares one outbound expectation per Codex Execution Plan", () => {
  const codexPlans = listExecutionPlans().filter(plan => plan.protocol === "openai/codex").map(plan => plan.id).sort();
  expect(CANONICAL.map(item => item.plan).sort()).toEqual(codexPlans);
});

it.each([...CANONICAL, ...ALIASES].map(item => [`${item.method} ${item.path}`, item] as const))(
  "sends %s to its declared upstream",
  async (_name, item) => {
    const { send } = await dispatchFixture();
    const before = await send(item);
    expect(before).toMatchObject({ target: item.target, plan: item.plan });
    expect(before.upgrade).toBe(item.method === "WS" ? "websocket" : null);
  }
);
