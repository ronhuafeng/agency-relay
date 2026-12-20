import { expect, it } from "vitest";
import { issueMemberKey } from "../../src/auth/api-keys";
import { listExecutionPlans } from "../../src/plans/execution-plans";
import { handleRequest } from "../../src/router";
import { makeFixture, type Fixture } from "../router/fixture";
import { TEST_CODEX_USER_AGENT } from "../support/identity-version";

/*
 * Outbound contract for every Codex Execution Plan and every legacy alias.
 * Expected targets are written from the upstream contracts, not computed by the
 * dispatcher: ChatGPT HTTP goes through the egress proxy, which is addressed on its reserved
 * host with the upstream path and told the upstream origin in a control header; WebSocket and
 * public-API, ChatGPT API and Codex Cloud operations go directly to their fixed origin. A new
 * Codex plan must add its row here before it can pass.
 */
const PROXY = "http://codex-egress.internal";
const CHATGPT = "https://chatgpt.com";
const OPENAI = "https://api.openai.com";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "WS";
interface Case { readonly plan: string; readonly method: Method; readonly path: string; readonly target: string }

const CANONICAL: readonly Case[] = [
  { plan: "codex.models", method: "GET", path: "/backend-api/codex/models", target: `${PROXY}/backend-api/codex/models` },
  { plan: "codex.responses", method: "POST", path: "/backend-api/codex/responses", target: `${PROXY}/backend-api/codex/responses` },
  { plan: "codex.responses_websocket", method: "WS", path: "/backend-api/codex/responses", target: `${CHATGPT}/backend-api/codex/responses` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/backend-api/transcribe", target: `${PROXY}/backend-api/transcribe` },
  { plan: "codex.realtime_calls", method: "POST", path: "/backend-api/codex/realtime/calls", target: `${PROXY}/backend-api/codex/realtime/calls` },
  { plan: "codex.live", method: "POST", path: "/backend-api/codex/live", target: `${PROXY}/backend-api/codex/live` },
  { plan: "codex.realtime_websocket", method: "WS", path: "/backend-api/codex/realtime", target: `${OPENAI}/v1/realtime` },
  { plan: "codex.live_websocket", method: "WS", path: "/backend-api/codex/live", target: `${OPENAI}/v1/live` },
  { plan: "codex.live_sideband", method: "WS", path: "/backend-api/codex/live/rtc_fixture", target: `${OPENAI}/v1/live/rtc_fixture` },
  { plan: "codex.audio_speech", method: "POST", path: "/backend-api/codex/audio/speech", target: `${OPENAI}/v1/audio/speech` },
  { plan: "codex.files_create", method: "POST", path: "/backend-api/files", target: `${PROXY}/backend-api/files` },
  { plan: "codex.files_uploaded", method: "POST", path: "/backend-api/files/file_fixture/uploaded", target: `${PROXY}/backend-api/files/file_fixture/uploaded` },
  { plan: "codex.images_generations", method: "POST", path: "/backend-api/codex/images/generations", target: `${PROXY}/backend-api/codex/images/generations` },
  { plan: "codex.images_edits", method: "POST", path: "/backend-api/codex/images/edits", target: `${PROXY}/backend-api/codex/images/edits` },
  { plan: "codex.voices", method: "GET", path: "/backend-api/settings/voices", target: `${PROXY}/backend-api/settings/voices` },
  { plan: "codex.set_voice", method: "PATCH", path: "/backend-api/settings/account_user_setting?feature=voice_name&value=ember", target: `${PROXY}/backend-api/settings/account_user_setting` },
  { plan: "codex.search", method: "POST", path: "/backend-api/codex/alpha/search", target: `${PROXY}/backend-api/codex/alpha/search` },
  { plan: "codex.dot_accounts", method: "GET", path: "/backend-api/wham/accounts/check", target: `${PROXY}/backend-api/wham/accounts/check` },
  { plan: "codex.dot_catalog", method: "GET", path: "/backend-api/tbo", target: `${PROXY}/backend-api/tbo` },
  { plan: "codex.dot_primary", method: "GET", path: "/backend-api/tbo/primary", target: `${PROXY}/backend-api/tbo/primary` },
  { plan: "codex.dot_detail", method: "GET", path: "/backend-api/tbo/dot_1", target: `${PROXY}/backend-api/tbo/dot_1` },
  { plan: "codex.dot_automations", method: "GET", path: "/backend-api/tbo/dot_1/automations", target: `${PROXY}/backend-api/tbo/dot_1/automations` },
  { plan: "codex.dot_dm", method: "POST", path: "/backend-api/messaging/dots/dot_1/dm", target: `${PROXY}/backend-api/messaging/dots/dot_1/dm` },
  { plan: "codex.dot_room", method: "GET", path: "/backend-api/messaging/rooms/room_1", target: `${PROXY}/backend-api/messaging/rooms/room_1` },
  { plan: "codex.dot_messages", method: "GET", path: "/backend-api/messaging/rooms/room_1/messages", target: `${PROXY}/backend-api/messaging/rooms/room_1/messages` },
  { plan: "codex.dot_send", method: "POST", path: "/backend-api/messaging/rooms/room_1/messages", target: `${PROXY}/backend-api/messaging/rooms/room_1/messages` },
  { plan: "codex.dot_read", method: "POST", path: "/backend-api/messaging/rooms/room_1/read", target: `${PROXY}/backend-api/messaging/rooms/room_1/read` },
  { plan: "codex.dot_typing", method: "POST", path: "/backend-api/messaging/rooms/room_1/responding_heartbeat", target: `${PROXY}/backend-api/messaging/rooms/room_1/responding_heartbeat` },
  { plan: "codex.dot_react", method: "POST", path: "/backend-api/messaging/rooms/room_1/messages/msg_1/reactions", target: `${PROXY}/backend-api/messaging/rooms/room_1/messages/msg_1/reactions` },
  { plan: "codex.dot_unreact", method: "DELETE", path: "/backend-api/messaging/rooms/room_1/messages/msg_1/reactions", target: `${PROXY}/backend-api/messaging/rooms/room_1/messages/msg_1/reactions` },
  { plan: "codex.dot_presence", method: "POST", path: "/backend-api/messaging/rooms/room_1/live", target: `${PROXY}/backend-api/messaging/rooms/room_1/live` },
  { plan: "codex.dot_socket", method: "GET", path: "/backend-api/celsius/ws/user", target: `${PROXY}/backend-api/celsius/ws/user` },
  { plan: "codex.room_upload", method: "POST", path: "/backend-api/messaging/rooms/room_1/files", target: `${PROXY}/backend-api/messaging/rooms/room_1/files` },
  { plan: "codex.room_file", method: "GET", path: "/backend-api/messaging/rooms/room_1/files/file-1", target: `${PROXY}/backend-api/messaging/rooms/room_1/files/file-1` },
  { plan: "codex.content", method: "GET", path: "/backend-api/estuary/content", target: `${PROXY}/backend-api/estuary/content` },
  { plan: "codex.decryption_proxy", method: "GET", path: "/backend-api/estuary/decryption_proxy", target: `${PROXY}/backend-api/estuary/decryption_proxy` },
  { plan: "codex.encrypted_content", method: "GET", path: "/backend-api/estuary/public_content/enc/enc_id", target: `${PROXY}/backend-api/estuary/public_content/enc/enc_id` },
  { plan: "codex.audio_translations", method: "POST", path: "/v1/audio/translations", target: `${OPENAI}/v1/audio/translations` },
  { plan: "codex.image_variations", method: "POST", path: "/v1/images/variations", target: `${OPENAI}/v1/images/variations` },
  { plan: "codex.videos_create", method: "POST", path: "/v1/videos", target: `${OPENAI}/v1/videos` },
  { plan: "codex.video_status", method: "GET", path: "/v1/videos/job_1", target: `${OPENAI}/v1/videos/job_1` },
  { plan: "codex.client_secrets", method: "POST", path: "/v1/realtime/client_secrets", target: `${OPENAI}/v1/realtime/client_secrets` },
  { plan: "codex.personal_memory_summary", method: "POST", path: "/backend-api/codex/memories/trace_summarize", target: `${PROXY}/backend-api/codex/memories/trace_summarize` },
  { plan: "codex.personal_user_settings", method: "GET", path: "/backend-api/wham/settings/user", target: `${PROXY}/backend-api/wham/settings/user` },
  { plan: "codex.personal_config_bundle", method: "GET", path: "/backend-api/wham/config/bundle", target: `${PROXY}/backend-api/wham/config/bundle` },
  { plan: "codex.personal_workspace_messages", method: "GET", path: "/backend-api/wham/workspace-messages", target: `${PROXY}/backend-api/wham/workspace-messages` },
  { plan: "codex.personal_credit_nudge", method: "POST", path: "/backend-api/wham/accounts/send_add_credits_nudge_email", target: `${PROXY}/backend-api/wham/accounts/send_add_credits_nudge_email` },
  { plan: "codex.personal_feedback_share", method: "POST", path: "/backend-api/wham/feedback/share", target: `${PROXY}/backend-api/wham/feedback/share` },
  { plan: "codex.personal_profile", method: "GET", path: "/backend-api/wham/profiles/me", target: `${PROXY}/backend-api/wham/profiles/me` },
  { plan: "codex.personal_usage", method: "GET", path: "/backend-api/wham/usage", target: `${PROXY}/backend-api/wham/usage` },
  { plan: "codex.personal_reset_credits", method: "GET", path: "/backend-api/wham/rate-limit-reset-credits", target: `${PROXY}/backend-api/wham/rate-limit-reset-credits` },
  { plan: "codex.personal_consume_reset", method: "POST", path: "/backend-api/wham/rate-limit-reset-credits/consume", target: `${PROXY}/backend-api/wham/rate-limit-reset-credits/consume` },
  { plan: "codex.personal_task_usage", method: "POST", path: "/backend-api/wham/usage/thread_usage/query_v2", target: `${PROXY}/backend-api/wham/usage/thread_usage/query_v2` },
  { plan: "codex.personal_thread_usage", method: "POST", path: "/backend-api/wham/usage/thread_usage/query", target: `${PROXY}/backend-api/wham/usage/thread_usage/query` },
  { plan: "codex.personal_plan_history", method: "GET", path: "/backend-api/wham/usage/plan_limit_history", target: `${PROXY}/backend-api/wham/usage/plan_limit_history` },
  { plan: "codex.personal_thread_estimates", method: "POST", path: "/backend-api/wham/usage/thread-estimates/query", target: `${PROXY}/backend-api/wham/usage/thread-estimates/query` },
  { plan: "codex.personal_statsig", method: "POST", path: "/backend-api/wham/statsig/bootstrap", target: `${PROXY}/backend-api/wham/statsig/bootstrap` },
  { plan: "codex.personal_daily_tokens", method: "GET", path: "/backend-api/wham/usage/daily-token-usage-breakdown", target: `${PROXY}/backend-api/wham/usage/daily-token-usage-breakdown` },
  { plan: "codex.personal_credit_events", method: "GET", path: "/backend-api/wham/usage/credit-usage-events", target: `${PROXY}/backend-api/wham/usage/credit-usage-events` },
  { plan: "codex.personal_workspace_tokens", method: "GET", path: "/backend-api/wham/usage/daily-workspace-user-token-usage-breakdown", target: `${PROXY}/backend-api/wham/usage/daily-workspace-user-token-usage-breakdown` },
  { plan: "codex.personal_workspace_credits", method: "GET", path: "/backend-api/wham/usage/daily-workspace-user-credit-usage", target: `${PROXY}/backend-api/wham/usage/daily-workspace-user-credit-usage` },
  { plan: "codex.personal_workspace_counts", method: "GET", path: "/backend-api/wham/analytics/daily-workspace-usage-counts", target: `${PROXY}/backend-api/wham/analytics/daily-workspace-usage-counts` },
  { plan: "codex.personal_plugin_metrics", method: "GET", path: "/backend-api/wham/analytics/daily-plugin-usage-metrics", target: `${PROXY}/backend-api/wham/analytics/daily-plugin-usage-metrics` },
  { plan: "codex.personal_skill_metrics", method: "GET", path: "/backend-api/wham/analytics/daily-skill-usage-metrics", target: `${PROXY}/backend-api/wham/analytics/daily-skill-usage-metrics` },
  { plan: "codex.personal_security_setup", method: "GET", path: "/backend-api/wham/security-setup", target: `${PROXY}/backend-api/wham/security-setup` },
  { plan: "codex.personal_connectors", method: "GET", path: "/backend-api/connectors/directory/list", target: `${PROXY}/backend-api/connectors/directory/list` },
  { plan: "codex.personal_workspace_connectors", method: "GET", path: "/backend-api/connectors/directory/list_workspace", target: `${PROXY}/backend-api/connectors/directory/list_workspace` },
  { plan: "codex.personal_apps_batch", method: "POST", path: "/backend-api/ps/apps/batch", target: `${PROXY}/backend-api/ps/apps/batch` },
  { plan: "codex.personal_suggested_plugins", method: "GET", path: "/backend-api/ps/plugins/suggested/codex", target: `${PROXY}/backend-api/ps/plugins/suggested/codex` },
  { plan: "codex.personal_plugins", method: "GET", path: "/backend-api/ps/plugins/list", target: `${PROXY}/backend-api/ps/plugins/list` },
  { plan: "codex.personal_shared_plugins", method: "GET", path: "/backend-api/ps/plugins/workspace/shared", target: `${PROXY}/backend-api/ps/plugins/workspace/shared` },
  { plan: "codex.personal_plugin_search", method: "GET", path: "/backend-api/ps/plugins/search", target: `${PROXY}/backend-api/ps/plugins/search` },
  { plan: "codex.personal_installed_plugins", method: "GET", path: "/backend-api/ps/plugins/installed", target: `${PROXY}/backend-api/ps/plugins/installed` },
  { plan: "codex.personal_plugin_keys", method: "GET", path: "/backend-api/ps/plugins/signing-keys", target: `${PROXY}/backend-api/ps/plugins/signing-keys` },
  { plan: "codex.personal_created_plugins", method: "GET", path: "/backend-api/ps/plugins/workspace/created", target: `${PROXY}/backend-api/ps/plugins/workspace/created` },
  { plan: "codex.personal_plugin_upload", method: "POST", path: "/backend-api/public/plugins/workspace/upload-url", target: `${PROXY}/backend-api/public/plugins/workspace/upload-url` },
  { plan: "codex.personal_plugin_create", method: "POST", path: "/backend-api/public/plugins/workspace", target: `${PROXY}/backend-api/public/plugins/workspace` },
  { plan: "codex.personal_remote_enroll", method: "POST", path: "/backend-api/wham/remote/control/server/enroll", target: `${PROXY}/backend-api/wham/remote/control/server/enroll` },
  { plan: "codex.personal_remote_refresh", method: "POST", path: "/backend-api/wham/remote/control/server/refresh", target: `${PROXY}/backend-api/wham/remote/control/server/refresh` },
  { plan: "codex.personal_remote_pair", method: "POST", path: "/backend-api/wham/remote/control/server/pair", target: `${PROXY}/backend-api/wham/remote/control/server/pair` },
  { plan: "codex.personal_remote_pair_status", method: "POST", path: "/backend-api/wham/remote/control/server/pair/status", target: `${PROXY}/backend-api/wham/remote/control/server/pair/status` },
  { plan: "codex.personal_custom_bundle", method: "GET", path: "/backend-api/codex/config/bundle", target: `${PROXY}/backend-api/codex/config/bundle` },
  { plan: "codex.personal_analytics_events", method: "POST", path: "/backend-api/codex/analytics-events/events", target: `${PROXY}/backend-api/codex/analytics-events/events` },
  { plan: "codex.personal_skills", method: "GET", path: "/backend-api/hazelnuts", target: `${PROXY}/backend-api/hazelnuts` },
  { plan: "codex.personal_featured_plugins", method: "GET", path: "/backend-api/plugins/featured", target: `${PROXY}/backend-api/plugins/featured` },
  { plan: "codex.personal_mcp_post", method: "POST", path: "/backend-api/ps/mcp", target: `${PROXY}/backend-api/ps/mcp` },
  { plan: "codex.personal_mcp_get", method: "GET", path: "/backend-api/ps/mcp", target: `${PROXY}/backend-api/ps/mcp` },
  { plan: "codex.personal_mcp_delete", method: "DELETE", path: "/backend-api/ps/mcp", target: `${PROXY}/backend-api/ps/mcp` },
  { plan: "codex.personal_plugin", method: "GET", path: "/backend-api/ps/plugins/plugin.a_1", target: `${PROXY}/backend-api/ps/plugins/plugin.a_1` },
  { plan: "codex.personal_plugin_install", method: "POST", path: "/backend-api/ps/plugins/plugin.a_1/install", target: `${PROXY}/backend-api/ps/plugins/plugin.a_1/install` },
  { plan: "codex.personal_plugin_uninstall", method: "POST", path: "/backend-api/ps/plugins/remote~p.2/uninstall", target: `${PROXY}/backend-api/ps/plugins/remote~p.2/uninstall` },
  { plan: "codex.personal_plugin_shares", method: "PUT", path: "/backend-api/ps/plugins/remote~p.2/shares", target: `${PROXY}/backend-api/ps/plugins/remote~p.2/shares` },
  { plan: "codex.personal_plugin_update", method: "POST", path: "/backend-api/public/plugins/workspace/remote~p.2", target: `${PROXY}/backend-api/public/plugins/workspace/remote~p.2` },
  { plan: "codex.personal_plugin_delete", method: "DELETE", path: "/backend-api/public/plugins/workspace/remote~p.2", target: `${PROXY}/backend-api/public/plugins/workspace/remote~p.2` },
  { plan: "codex.personal_remote_clients", method: "GET", path: "/backend-api/wham/remote/control/environments/env_1/clients", target: `${PROXY}/backend-api/wham/remote/control/environments/env_1/clients` },
  { plan: "codex.personal_remote_revoke", method: "DELETE", path: "/backend-api/wham/remote/control/environments/env_1/clients/client_1", target: `${PROXY}/backend-api/wham/remote/control/environments/env_1/clients/client_1` },
  { plan: "codex.personal_skill_download", method: "POST", path: "/backend-api/hazelnuts/skill_1/files/download", target: `${PROXY}/backend-api/hazelnuts/skill_1/files/download` },
  { plan: "codex.personal_plugin_skill", method: "GET", path: "/backend-api/ps/plugins/plugin.a_1/skills/skill.name", target: `${PROXY}/backend-api/ps/plugins/plugin.a_1/skills/skill.name` },
  { plan: "codex.personal_legacy_enable", method: "POST", path: "/backend-api/plugins/plugin.a_1/enable", target: `${PROXY}/backend-api/plugins/plugin.a_1/enable` },
  { plan: "codex.personal_legacy_uninstall", method: "POST", path: "/backend-api/plugins/plugin.a_1/uninstall", target: `${PROXY}/backend-api/plugins/plugin.a_1/uninstall` },
  { plan: "codex.remote_socket", method: "WS", path: "/backend-api/wham/remote/control/server", target: `${CHATGPT}/backend-api/wham/remote/control/server` },
  { plan: "codex.organization_messages", method: "GET", path: "/v1/organization-messages", target: `${OPENAI}/v1/organization-messages` },
  { plan: "codex.provider_usage", method: "GET", path: "/v1/usage/me", target: `${OPENAI}/v1/usage/me` },
  { plan: "codex.turn_costs", method: "POST", path: "/v1/analytics/codex/turn-costs", target: "https://api.chatgpt.com/v1/analytics/codex/turn-costs" },
  { plan: "codex.cloud_models", method: "GET", path: "/v2/models", target: "https://codex-cloud-backend.chatgpt.com/v2/models" },
  { plan: "codex.hangup", method: "POST", path: "/v1/realtime/calls/rtc_fixture/hangup", target: `${OPENAI}/v1/realtime/calls/rtc_fixture/hangup` }
];

const ALIASES: readonly Case[] = [
  { plan: "codex.models", method: "GET", path: "/v1/models", target: `${PROXY}/backend-api/codex/models` },
  { plan: "codex.responses", method: "POST", path: "/v1/responses", target: `${PROXY}/backend-api/codex/responses` },
  { plan: "codex.responses_websocket", method: "WS", path: "/v1/responses", target: `${CHATGPT}/backend-api/codex/responses` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/v1/audio/transcriptions", target: `${PROXY}/backend-api/transcribe` },
  { plan: "codex.audio_transcriptions", method: "POST", path: "/backend-api/codex/audio/transcriptions", target: `${PROXY}/backend-api/transcribe` },
  { plan: "codex.realtime_calls", method: "POST", path: "/v1/realtime/calls", target: `${PROXY}/backend-api/codex/realtime/calls` },
  { plan: "codex.live", method: "POST", path: "/v1/live", target: `${PROXY}/backend-api/codex/live` },
  { plan: "codex.realtime_websocket", method: "WS", path: "/v1/realtime", target: `${OPENAI}/v1/realtime` },
  { plan: "codex.live_websocket", method: "WS", path: "/v1/live", target: `${OPENAI}/v1/live` },
  { plan: "codex.live_sideband", method: "WS", path: "/v1/live/rtc_fixture", target: `${OPENAI}/v1/live/rtc_fixture` },
  { plan: "codex.audio_speech", method: "POST", path: "/v1/audio/speech", target: `${OPENAI}/v1/audio/speech` },
  { plan: "codex.files_create", method: "POST", path: "/v1/files", target: `${PROXY}/backend-api/files` },
  { plan: "codex.files_uploaded", method: "POST", path: "/v1/files/file_fixture/uploaded", target: `${PROXY}/backend-api/files/file_fixture/uploaded` },
  { plan: "codex.images_generations", method: "POST", path: "/v1/images/generations", target: `${PROXY}/backend-api/codex/images/generations` },
  { plan: "codex.images_edits", method: "POST", path: "/v1/images/edits", target: `${PROXY}/backend-api/codex/images/edits` },
  { plan: "codex.search", method: "POST", path: "/v1/alpha/search", target: `${PROXY}/backend-api/codex/alpha/search` },
  { plan: "codex.content", method: "GET", path: "/backend-api/estuary/content/", target: `${PROXY}/backend-api/estuary/content` },
  { plan: "codex.personal_memory_summary", method: "POST", path: "/v1/memories/trace_summarize", target: `${PROXY}/backend-api/codex/memories/trace_summarize` },
  { plan: "codex.personal_custom_bundle", method: "GET", path: "/codex/config/bundle", target: `${PROXY}/backend-api/codex/config/bundle` }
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
      proxyOrigin: call?.headers.get("x-codex-egress-origin") ?? null,
      proxyRoute: call?.headers.get("x-codex-egress-route") ?? null,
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
    if (item.target.startsWith(PROXY)) {
      expect(before.proxyOrigin).toBe(CHATGPT);
      // The route label is the path with every identifier replaced by a `{name}` placeholder.
      const sentPath = item.target.slice(PROXY.length);
      expect(before.proxyRoute).not.toBeNull();
      expect(sentPath).toMatch(new RegExp(`^${before.proxyRoute!.replace(/\{[a-z_]+\}/g, "[^/]+")}$`));
      for (const id of ["dot_1", "room_1", "msg_1", "file_fixture", "file-1", "enc_id"]) {
        expect(before.proxyRoute, id).not.toContain(id);
      }
    } else {
      expect(before.proxyOrigin).toBeNull();
      expect(before.proxyRoute).toBeNull();
    }
  }
);
