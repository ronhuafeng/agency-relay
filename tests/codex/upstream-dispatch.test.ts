import { expect, it } from "vitest";
import { CODEX_OAUTH } from "../../src/auth/oauth";
import { issueMemberKey } from "../../src/auth/api-keys";
import { listExecutionPlans, type ExecutionPlan } from "../../src/plans/execution-plans";
import { handleRequest } from "../../src/router";
import { makeFixture, type Fixture } from "../router/fixture";
import { TEST_CODEX_USER_AGENT } from "../support/identity-version";
import { seedCredential, seedPersonalConnection, seedUser } from "../support/rows";

/*
 * Outbound contract of the Codex Execution Plans and their aliases. The wire origin of each
 * upstream is written here from the upstream contracts, not read from the plan catalog: ChatGPT
 * HTTP goes through the egress proxy, which is addressed on its reserved host with the upstream
 * path and told the upstream origin in a control header; a WebSocket and every other upstream go
 * directly to its fixed origin. Template filling is proven by the plan-path tests.
 */
const PROXY = "http://egress-proxy.internal";
const CHATGPT = "https://chatgpt.com";
const OPENAI = "https://api.openai.com";
const WIRE_ORIGIN: Record<ExecutionPlan["upstream"]["id"], { http: string; socket: string }> = {
  chatgpt: { http: PROXY, socket: CHATGPT },
  openai: { http: OPENAI, socket: OPENAI },
  chatgpt_api: { http: "https://api.chatgpt.com", socket: "https://api.chatgpt.com" },
  codex_cloud: { http: "https://codex-cloud-backend.chatgpt.com", socket: "https://codex-cloud-backend.chatgpt.com" },
  grok_cli: { http: "https://cli-chat-proxy.grok.com", socket: "https://cli-chat-proxy.grok.com" },
  xai: { http: "https://api.x.ai", socket: "https://api.x.ai" }
};

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "WS";
interface Case { readonly plan: string; readonly method: Method; readonly path: string; readonly target: string }

/** Representative rows: each upstream and transport, templated and dotted segments, a guarded query and aliases. */
const REPRESENTATIVE: readonly Case[] = [
  { plan: "codex.models", method: "GET", path: "/backend-api/codex/models", target: `${PROXY}/backend-api/codex/models` },
  { plan: "codex.models", method: "GET", path: "/v1/models", target: `${PROXY}/backend-api/codex/models` },
  { plan: "codex.responses", method: "POST", path: "/v1/responses", target: `${PROXY}/backend-api/codex/responses` },
  { plan: "codex.responses_websocket", method: "WS", path: "/v1/responses", target: `${CHATGPT}/backend-api/codex/responses` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/backend-api/codex/audio/transcriptions", target: `${PROXY}/backend-api/transcribe` },
  { plan: "codex.live_sideband", method: "WS", path: "/v1/live/rtc_fixture", target: `${OPENAI}/v1/live/rtc_fixture` },
  { plan: "codex.files_uploaded", method: "POST", path: "/backend-api/files/file_fixture/uploaded", target: `${PROXY}/backend-api/files/file_fixture/uploaded` },
  { plan: "codex.set_voice", method: "PATCH", path: "/backend-api/settings/account_user_setting?feature=voice_name&value=ember", target: `${PROXY}/backend-api/settings/account_user_setting` },
  { plan: "codex.personal_plugin_skill", method: "GET", path: "/backend-api/ps/plugins/plugin.a_1/skills/skill.name", target: `${PROXY}/backend-api/ps/plugins/plugin.a_1/skills/skill.name` },
  { plan: "codex.content", method: "GET", path: "/backend-api/estuary/content/", target: `${PROXY}/backend-api/estuary/content` },
  { plan: "codex.personal_custom_bundle", method: "GET", path: "/codex/config/bundle", target: `${PROXY}/backend-api/codex/config/bundle` },
  { plan: "codex.remote_socket", method: "WS", path: "/backend-api/wham/remote/control/server", target: `${CHATGPT}/backend-api/wham/remote/control/server` },
  { plan: "codex.hangup", method: "POST", path: "/v1/realtime/calls/rtc_fixture/hangup", target: `${OPENAI}/v1/realtime/calls/rtc_fixture/hangup` },
  { plan: "codex.turn_costs", method: "POST", path: "/v1/analytics/codex/turn-costs", target: "https://api.chatgpt.com/v1/analytics/codex/turn-costs" },
  { plan: "codex.cloud_models", method: "GET", path: "/v2/models", target: "https://codex-cloud-backend.chatgpt.com/v2/models" }
];

/** Segment values the fixture accepts: owner-bound file and call ids name the resources the fixture creates first. */
function filled(template: string): string {
  return template.replace(/\{([a-z_]+)\}/g, (_, name: string) =>
    name === "file_id" ? "file_fixture" : name === "call_id" ? "rtc_fixture" : "fixture_1");
}

/** Every Codex plan, at its canonical path and at each alias, sent to its upstream's wire origin. */
const CATALOG: readonly Case[] = listExecutionPlans()
  .filter(plan => plan.protocol === "openai/codex")
  .flatMap(plan => {
    const method: Method = plan.upgrade === "websocket" ? "WS" : plan.method;
    const origin = WIRE_ORIGIN[plan.upstream.id][method === "WS" ? "socket" : "http"];
    const query = plan.requestGuard === "voice_setting" ? "?feature=voice_name&value=ember" : "";
    const target = origin + filled(plan.upstream.path);
    return [plan.path, ...(plan.aliases ?? [])].map(path => ({ plan: plan.id, method, path: filled(path) + query, target }));
  });

async function personalKey(f: Fixture) {
  const owner = "dispatch_owner";
  const connection = "connection_" + owner;
  Object.assign(f.tokenAuthority, {
    async getPersonalAccessToken() {
      return { ok: true, value: { access_token: "fixture_token", upstream_account_id: "account_fixture" } };
    }
  });
  seedUser(f.db, { id: owner, email: owner + "@example.com", login_capable: true });
  const at = f.deps.now().toISOString();
  seedCredential(f.db, { id: connection, kind: "personal", label: owner, at });
  seedPersonalConnection(f.db, { credential_id: connection, owner_user_id: owner, client_id: CODEX_OAUTH.clientId, subject: "subject_" + owner });
  const key = await issueMemberKey(f.env, {
    actorKind: "access", userId: owner, role: "user", email: owner + "@example.com", subject: null, sessionEpoch: 0, requestId: null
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
        // Remote pairing and the device socket require an enrollment bearer; other routes strip it.
        "X-Agency-Remote-Token": "device.fixture",
        ...(item.method === "WS" ? { Upgrade: "websocket" } : {})
      },
      body: item.method === "POST" || item.method === "PUT" ? "{}" : undefined
    }), f.env, f.ctx, f.deps);
    await response.arrayBuffer().catch(() => undefined);
    await f.ctx.flush();
    const call = f.fetchCalls.at(-1);
    const audit = f.db.audit.at(-1);
    return {
      status: response.status,
      target: call ? call.url.split("?")[0] : null,
      upgrade: call?.headers.get("Upgrade") ?? null,
      proxyOrigin: call?.headers.get("x-egress-origin") ?? null,
      plan: audit?.plan_id ?? null
    };
  }
  // Resource-bound operations need their creating call first.
  await send({ plan: "codex.realtime_calls", method: "POST", path: "/backend-api/codex/realtime/calls", target: "" });
  await send({ plan: "codex.files_create", method: "POST", path: "/backend-api/files", target: "" });
  return { f, send };
}

it.each([...REPRESENTATIVE, ...CATALOG].map(item => [`${item.method} ${item.path}`, item] as const))(
  "sends %s to its declared upstream",
  async (_name, item) => {
    const { send } = await dispatchFixture();
    const before = await send(item);
    expect(before).toMatchObject({ target: item.target, plan: item.plan });
    expect(before.upgrade).toBe(item.method === "WS" ? "websocket" : null);
    if (item.target.startsWith(PROXY)) {
      expect(before.proxyOrigin).toBe(CHATGPT);
    } else {
      expect(before.proxyOrigin).toBeNull();
    }
  }
);
