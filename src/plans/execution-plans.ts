import type { UpstreamTarget } from "./upstreams";
/**
 * One immutable Execution Plan per accepted ingress.
 * Exact lookup only — no registry, shadow selector, or candidate list.
 * Product surfaces: Codex (ChatGPT), Grok, and admin-authorized xAI API.
 * Staging hostnames/grants/slots are not product surfaces; environment remains a
 * data-model field for subscription metadata only.
 * Route selection is hostname+method+path only. Shared host, grant, protocol
 * and credential slot have one Provider profile declaration.
 */
export const EXECUTION_PLAN_SET_VERSION = "adr-0017.v1";
export const CODEX_API_HOSTNAME = "api.trustedtunnel.app";
export const XAI_API_HOSTNAME = "xai.trustedtunnel.app";
const providerPathSegment = "(?![^/]*%2[fF])[^/]{1,200}";
/** Shared with the Grok owner check. xAI file routes keep PROVIDER_PATH_SEGMENT. */
export const XAI_OBJECT_ID = "[A-Za-z0-9_-]{1,200}";
export const XAI_FILE_ID_PATTERN = `file_${XAI_OBJECT_ID}`;

type PlanEnvironment = "production";
export type CredentialSlotId = "chatgpt_production" | "grok_production";

export function isChatgptProductionSlot(slot: string): boolean {
  return slot === "chatgpt_production";
}

/**
 * Execution modes (M7: do not add convert/normalize/chat_completions modes).
 * - transparent: opaque single-pass request/response (no body parse)
 * - video_start/video_poll: owner-bound xAI asynchronous control responses
 * - file_upload/file_owner: owner-bound xAI Files operations
 * - websocket_transparent: opaque bidirectional WebSocket relay
 */
export type ExecutionMode =
  | "transparent"
  | "file_upload"
  | "file_owner"
  | "video_start"
  | "video_poll"
  | "websocket_transparent";

/** Provider wire dialect labels only. */
export type IngressProtocol = "openai/codex" | "xai/grok" | "xai/api";

/** active | deprecated only. */
export type PlanSupportStatus = "active" | "deprecated";
export type VideoCapability = "video_generation" | "video_edit" | "video_extension";
export type UsageObserver = "responses" | "image" | "video" | "none";
export type CreditCharge = 0 | 1;
export type ResponseHeaderPolicy = "complete_missing_sse_content_type";
export type UpstreamClientIdentity = "codex_cli" | "grok_build" | "none";


/** Path omitted: the upstream path is the plan's canonical path. */
type UpstreamDeclaration = Omit<UpstreamTarget, "path"> & { readonly path?: string };

const CHATGPT: UpstreamDeclaration = { id: "chatgpt" };
const OPENAI: UpstreamDeclaration = { id: "openai" };
const CHATGPT_API: UpstreamDeclaration = { id: "chatgpt_api" };
const CODEX_CLOUD: UpstreamDeclaration = { id: "codex_cloud" };
const GROK_CLI: UpstreamDeclaration = { id: "grok_cli" };
const XAI: UpstreamDeclaration = { id: "xai" };

export interface ExecutionPlan {
  /** Stable plan id projected to audit/readiness/docs. */
  id: string;
  hostname: string;
  environment: PlanEnvironment;
  /** Exact surface grant required, e.g. surface:grok:production */
  surfaceGrant: `surface:${string}:${PlanEnvironment}`;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  pathname: string | RegExp;
  upgrade?: "websocket";
  protocol: IngressProtocol;
  credentialSlot: CredentialSlotId;
  mode: ExecutionMode;
  /** Official Provider client identity used for native pass-through or fallback projection. */
  upstreamClientIdentity: UpstreamClientIdentity;
  /** Exact provider metadata observer; none preserves a fully opaque body. */
  usageObserver: UsageObserver;
  /** Exact response-header projection; absent means preserve Provider headers. */
  responseHeaderPolicy?: ResponseHeaderPolicy;
  /** Relay-owned fixed Credit charged before this plan's Provider attempt. */
  creditCharge: CreditCharge;
  /** Selects task-related request observations; an ok status alone does not prove terminal task completion. */
  realTask: boolean;
  /** Usage capability bound when a video start returns a provider request_id. */
  mediaCapability?: VideoCapability;
  /** Operations on private upstream data or account-wide preferences. */
  personalOnly?: boolean;
  /** Sends the caller's remote-control enrollment bearer upstream instead of the slot credential. */
  upstreamCredential?: "remote_token";
  /** The only request this operation accepts. voice_setting: `feature=voice_name`, a value, no body. */
  requestGuard?: "voice_setting";
  /** An owner-bound media resource the request names, by path segment or the `call_id` query. */
  ownedResource?: { readonly kind: "file" | "call"; readonly from: -1 | -2 | "call_id" };
  /** An owner-bound media resource a successful response creates. */
  createdResource?: "file" | "call";
  /** Records an admission receipt the caller can look up by its client request id. */
  admissionReceipt?: true;
  /** The one upstream operation this plan performs, reached through one egress. */
  upstream: UpstreamTarget;
  /** Historical ingress paths on the same host that are rewritten onto this plan's canonical path. */
  aliases?: readonly string[];
  /** Canonical route label for audit and presentation; required for RegExp pathname. */
  auditPath?: string;
  supportStatus: PlanSupportStatus;
  notes: string;
}

export function publicExecutionPlanPath(plan: ExecutionPlan): string {
  const path = plan.auditPath ?? (typeof plan.pathname === "string" ? plan.pathname : null);
  if (!path) {
    throw new Error(`Execution Plan ${plan.id} has no canonical public path`);
  }
  return path;
}

/** One writable declaration of the facts shared by every operation on a surface. */
export interface ProviderRelayProfile {
  readonly id: "codex" | "grok" | "xai";
  readonly hostname: string;
  readonly environment: PlanEnvironment;
  readonly surfaceGrant: `surface:${string}:${PlanEnvironment}`;
  readonly protocol: IngressProtocol;
  readonly credentialSlot: CredentialSlotId;
  readonly clientLabel: "Codex" | "Grok" | "xAI API";
}

export const PROVIDER_RELAY_PROFILES = {
  codex: {
    id: "codex",
    hostname: CODEX_API_HOSTNAME,
    environment: "production",
    surfaceGrant: "surface:codex:production",
    protocol: "openai/codex",
    credentialSlot: "chatgpt_production",
    clientLabel: "Codex"
  },
  grok: {
    id: "grok",
    hostname: "grok.trustedtunnel.app",
    environment: "production",
    surfaceGrant: "surface:grok:production",
    protocol: "xai/grok",
    credentialSlot: "grok_production",
    clientLabel: "Grok"
  },
  xai: {
    id: "xai",
    hostname: XAI_API_HOSTNAME,
    environment: "production",
    surfaceGrant: "surface:xai:production",
    protocol: "xai/api",
    credentialSlot: "grok_production",
    clientLabel: "xAI API"
  }
} as const satisfies Record<ProviderRelayProfile["id"], ProviderRelayProfile>;

type PlanOperation = Omit<ExecutionPlan, "hostname" | "environment" | "surfaceGrant" | "protocol" | "credentialSlot" | "upstream"> & {
  upstream: UpstreamDeclaration;
};

function bindProfile(profile: ProviderRelayProfile, operation: PlanOperation): ExecutionPlan {
  const canonical = operation.auditPath ?? (typeof operation.pathname === "string" ? operation.pathname : null);
  if (!canonical) throw new Error(`Execution Plan ${operation.id} has no canonical public path`);
  return {
    ...operation,
    upstream: { ...operation.upstream, path: operation.upstream.path ?? canonical },
    hostname: profile.hostname,
    environment: profile.environment,
    surfaceGrant: profile.surfaceGrant,
    protocol: profile.protocol,
    credentialSlot: profile.credentialSlot
  };
}

const PROFILE_BY_GRANT = new Map<string, ProviderRelayProfile>(
  Object.values(PROVIDER_RELAY_PROFILES).map(profile => [profile.surfaceGrant, profile])
);

/** Read projection of the one profile declaration. Unknown grants stay unknown. */
export function profileForSurfaceGrant(grant: string): ProviderRelayProfile | undefined {
  return PROFILE_BY_GRANT.get(grant);
}

/**
 * Grammar of a `{name}` path segment. Dot and message ids may be composite (`~`);
 * plugin, skill and remote-control ids may also contain dots.
 */
const PATH_SEGMENT_PATTERNS = {
  default: "[A-Za-z0-9_-]{1,200}",
  dot: "[A-Za-z0-9_~-]{1,200}",
  message: "[A-Za-z0-9_~-]{1,200}",
  plugin_id: "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,199}",
  remote_plugin_id: "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,199}",
  skill_id: "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,199}",
  skill_name: "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,199}",
  environment_id: "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,199}",
  client_id: "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,199}"
} as const;

export function pathSegmentPattern(name: string): string {
  return Object.hasOwn(PATH_SEGMENT_PATTERNS, name) && name !== "default"
    ? PATH_SEGMENT_PATTERNS[name as keyof typeof PATH_SEGMENT_PATTERNS]
    : PATH_SEGMENT_PATTERNS.default;
}

function codexTransportPlan(
  name: string,
  auditPath: string,
  transport: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "WS",
  upstream: UpstreamDeclaration,
  options: { realTask?: boolean } &
    Pick<ExecutionPlan, "personalOnly" | "aliases" | "upstreamCredential" | "requestGuard" | "ownedResource" | "createdResource"> = {}
): PlanOperation {
  const socket = transport === "WS";
  const pattern = auditPath.replace(/\{([a-z_]+)\}/g, (_, name: string) => pathSegmentPattern(name));
  return {
    id: `codex.${name}`,
    auditPath,
    pathname: pattern === auditPath ? auditPath : new RegExp(`^${pattern}$`),
    method: socket ? "GET" : transport,
    ...(socket ? { upgrade: "websocket" as const } : {}),
    mode: socket ? "websocket_transparent" : "transparent",
    upstreamClientIdentity: "none",
    usageObserver: "none",
    creditCharge: name === "voices" ? 0 : 1,
    ...options,
    realTask: options.realTask ?? false,
    upstream,
    supportStatus: "active",
    notes: `Codex ${name} transport`
  };
}

/** Historical paths of generated personal backend plans, on the Codex host. */
const PERSONAL_BACKEND_ALIASES: Readonly<Record<string, readonly string[]>> = {
  memory_summary: ["/v1/memories/trace_summarize"],
  custom_bundle: ["/codex/config/bundle"]
};

/** Personal ChatGPT backend operations below `/backend-api`, as `METHOD path`. Each is one plan. */
const PERSONAL_BACKEND_OPERATIONS: Readonly<Record<string, string>> = {
  memory_summary: "POST /codex/memories/trace_summarize",
  user_settings: "GET /wham/settings/user",
  config_bundle: "GET /wham/config/bundle",
  workspace_messages: "GET /wham/workspace-messages",
  credit_nudge: "POST /wham/accounts/send_add_credits_nudge_email",
  feedback_share: "POST /wham/feedback/share",
  profile: "GET /wham/profiles/me",
  usage: "GET /wham/usage",
  reset_credits: "GET /wham/rate-limit-reset-credits",
  consume_reset: "POST /wham/rate-limit-reset-credits/consume",
  task_usage: "POST /wham/usage/thread_usage/query_v2",
  thread_usage: "POST /wham/usage/thread_usage/query",
  plan_history: "GET /wham/usage/plan_limit_history",
  thread_estimates: "POST /wham/usage/thread-estimates/query",
  statsig: "POST /wham/statsig/bootstrap",
  daily_tokens: "GET /wham/usage/daily-token-usage-breakdown",
  credit_events: "GET /wham/usage/credit-usage-events",
  workspace_tokens: "GET /wham/usage/daily-workspace-user-token-usage-breakdown",
  workspace_credits: "GET /wham/usage/daily-workspace-user-credit-usage",
  workspace_counts: "GET /wham/analytics/daily-workspace-usage-counts",
  plugin_metrics: "GET /wham/analytics/daily-plugin-usage-metrics",
  skill_metrics: "GET /wham/analytics/daily-skill-usage-metrics",
  security_setup: "GET /wham/security-setup",
  connectors: "GET /connectors/directory/list",
  workspace_connectors: "GET /connectors/directory/list_workspace",
  apps_batch: "POST /ps/apps/batch",
  suggested_plugins: "GET /ps/plugins/suggested/codex",
  plugins: "GET /ps/plugins/list",
  shared_plugins: "GET /ps/plugins/workspace/shared",
  plugin_search: "GET /ps/plugins/search",
  installed_plugins: "GET /ps/plugins/installed",
  plugin_keys: "GET /ps/plugins/signing-keys",
  created_plugins: "GET /ps/plugins/workspace/created",
  plugin_upload: "POST /public/plugins/workspace/upload-url",
  plugin_create: "POST /public/plugins/workspace",
  remote_enroll: "POST /wham/remote/control/server/enroll",
  remote_refresh: "POST /wham/remote/control/server/refresh",
  remote_pair: "POST /wham/remote/control/server/pair",
  remote_pair_status: "POST /wham/remote/control/server/pair/status",
  custom_bundle: "GET /codex/config/bundle",
  analytics_events: "POST /codex/analytics-events/events",
  skills: "GET /hazelnuts",
  featured_plugins: "GET /plugins/featured",
  mcp_post: "POST /ps/mcp",
  mcp_get: "GET /ps/mcp",
  mcp_delete: "DELETE /ps/mcp",
  plugin: "GET /ps/plugins/{plugin_id}",
  plugin_install: "POST /ps/plugins/{plugin_id}/install",
  plugin_uninstall: "POST /ps/plugins/{remote_plugin_id}/uninstall",
  plugin_shares: "PUT /ps/plugins/{remote_plugin_id}/shares",
  plugin_update: "POST /public/plugins/workspace/{remote_plugin_id}",
  plugin_delete: "DELETE /public/plugins/workspace/{remote_plugin_id}",
  remote_clients: "GET /wham/remote/control/environments/{environment_id}/clients",
  remote_revoke: "DELETE /wham/remote/control/environments/{environment_id}/clients/{client_id}",
  skill_download: "POST /hazelnuts/{skill_id}/files/download",
  plugin_skill: "GET /ps/plugins/{plugin_id}/skills/{skill_name}",
  legacy_enable: "POST /plugins/{plugin_id}/enable",
  legacy_uninstall: "POST /plugins/{plugin_id}/uninstall"
};

/** Pairing uses the device's enrollment bearer, never the member OAuth token. */
const REMOTE_TOKEN_OPERATIONS: ReadonlySet<string> = new Set(["remote_pair", "remote_pair_status"]);

function personalBackendPlans(): PlanOperation[] {
  return Object.entries(PERSONAL_BACKEND_OPERATIONS).map(([name, operation]) => {
    const [method, path] = operation.split(" ");
    if (!path?.startsWith("/") || !(method === "GET" || method === "POST" || method === "PUT" || method === "DELETE")) {
      throw new Error("Invalid Codex backend operation");
    }
    const aliases = PERSONAL_BACKEND_ALIASES[name];
    return codexTransportPlan("personal_" + name, "/backend-api" + path, method, CHATGPT, {
      personalOnly: true,
      ...(aliases ? { aliases } : {}),
      ...(REMOTE_TOKEN_OPERATIONS.has(name) ? { upstreamCredential: "remote_token" as const } : {})
    });
  });
}

function codexProductionPlans(): ExecutionPlan[] {
  const plans: PlanOperation[] = [
    {
      id: "codex.models",
      method: "GET",
      pathname: "/backend-api/codex/models",
      mode: "transparent",
      upstreamClientIdentity: "codex_cli",
      usageObserver: "none",
      creditCharge: 0,
      realTask: false,
      auditPath: "/backend-api/codex/models",
      upstream: CHATGPT,
      aliases: ["/v1/models"],
      supportStatus: "active",
      notes: "Codex models — ChatGPT backend /backend-api/codex/models through egress"
    },
    {
      id: "codex.responses",
      method: "POST",
      pathname: "/backend-api/codex/responses",
      mode: "transparent",
      upstreamClientIdentity: "codex_cli",
      usageObserver: "responses",
      creditCharge: 1,
      realTask: true,
      admissionReceipt: true,
      auditPath: "/backend-api/codex/responses",
      upstream: CHATGPT,
      aliases: ["/v1/responses"],
      supportStatus: "active",
      notes: "Codex Responses — single-pass transparent ChatGPT backend. Compaction is a compaction_trigger input item on this path, not a separate route."
    },
    {
      id: "codex.responses_websocket",
      method: "GET",
      pathname: "/backend-api/codex/responses",
      upgrade: "websocket",
      mode: "websocket_transparent",
      upstreamClientIdentity: "none",
      usageObserver: "none",
      creditCharge: 1,
      realTask: false,
      auditPath: "/backend-api/codex/responses",
      upstream: CHATGPT,
      aliases: ["/v1/responses"],
      supportStatus: "active",
      notes: "Codex Responses WebSocket handshake"
    },
    {
      id: "codex.audio_transcriptions",
      method: "POST",
      pathname: "/backend-api/transcribe",
      mode: "transparent",
      upstreamClientIdentity: "none",
      usageObserver: "none",
      creditCharge: 1,
      realTask: true,
      auditPath: "/backend-api/transcribe",
      upstream: CHATGPT,
      aliases: ["/v1/audio/transcriptions", "/backend-api/codex/audio/transcriptions"],
      supportStatus: "active",
      notes: "Codex transcriptions — opaque ChatGPT backend /backend-api/transcribe through egress. Not a /backend-api/codex path."
    },
    {
      id: "codex.realtime_calls",
      method: "POST",
      pathname: "/backend-api/codex/realtime/calls",
      mode: "transparent",
      upstreamClientIdentity: "none",
      usageObserver: "none",
      creditCharge: 1,
      realTask: true,
      auditPath: "/backend-api/codex/realtime/calls",
      createdResource: "call",
      upstream: CHATGPT,
      aliases: ["/v1/realtime/calls"],
      supportStatus: "active",
      notes: "Codex Realtime call create — opaque ChatGPT backend /realtime/calls through egress"
    },
    {
      id: "codex.live",
      method: "POST",
      pathname: "/backend-api/codex/live",
      mode: "transparent",
      upstreamClientIdentity: "none",
      usageObserver: "none",
      creditCharge: 1,
      realTask: true,
      auditPath: "/backend-api/codex/live",
      createdResource: "call",
      upstream: CHATGPT,
      aliases: ["/v1/live"],
      supportStatus: "active",
      notes: "Exploratory backend /live POST through egress. Frameless WebRTC uses realtime/calls."
    },
    codexTransportPlan("realtime_websocket", "/backend-api/codex/realtime", "WS",
      { ...OPENAI, path: "/v1/realtime" }, { aliases: ["/v1/realtime"], ownedResource: { kind: "call", from: "call_id" } }),
    codexTransportPlan("live_websocket", "/backend-api/codex/live", "WS",
      { ...OPENAI, path: "/v1/live" }, { aliases: ["/v1/live"] }),
    codexTransportPlan("live_sideband", "/backend-api/codex/live/{call_id}", "WS",
      { ...OPENAI, path: "/v1/live/{call_id}" }, { aliases: ["/v1/live/{call_id}"], ownedResource: { kind: "call", from: -1 } }),
    codexTransportPlan("audio_speech", "/backend-api/codex/audio/speech", "POST",
      { ...OPENAI, path: "/v1/audio/speech" }, { realTask: true, aliases: ["/v1/audio/speech"] }),
    codexTransportPlan("files_create", "/backend-api/files", "POST", CHATGPT, { aliases: ["/v1/files"], createdResource: "file" }),
    codexTransportPlan("files_uploaded", "/backend-api/files/{file_id}/uploaded", "POST", CHATGPT,
      { realTask: true, aliases: ["/v1/files/{file_id}/uploaded"], ownedResource: { kind: "file", from: -2 } }),
    codexTransportPlan("images_generations", "/backend-api/codex/images/generations", "POST", CHATGPT,
      { realTask: true, aliases: ["/v1/images/generations"] }),
    codexTransportPlan("images_edits", "/backend-api/codex/images/edits", "POST", CHATGPT,
      { realTask: true, aliases: ["/v1/images/edits"] }),
    codexTransportPlan("voices", "/backend-api/settings/voices", "GET", CHATGPT),
    codexTransportPlan("set_voice", "/backend-api/settings/account_user_setting", "PATCH", CHATGPT,
      { personalOnly: true, requestGuard: "voice_setting" }),
    codexTransportPlan("search", "/backend-api/codex/alpha/search", "POST", CHATGPT,
      { realTask: true, aliases: ["/v1/alpha/search"] }),
    codexTransportPlan("dot_accounts", "/backend-api/wham/accounts/check", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_catalog", "/backend-api/tbo", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_primary", "/backend-api/tbo/primary", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_detail", "/backend-api/tbo/{dot}", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_automations", "/backend-api/tbo/{dot}/automations", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_dm", "/backend-api/messaging/dots/{dot}/dm", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_room", "/backend-api/messaging/rooms/{room}", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_messages", "/backend-api/messaging/rooms/{room}/messages", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_send", "/backend-api/messaging/rooms/{room}/messages", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_read", "/backend-api/messaging/rooms/{room}/read", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_typing", "/backend-api/messaging/rooms/{room}/responding_heartbeat", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_react", "/backend-api/messaging/rooms/{room}/messages/{message}/reactions", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_unreact", "/backend-api/messaging/rooms/{room}/messages/{message}/reactions", "DELETE", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_presence", "/backend-api/messaging/rooms/{room}/live", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("dot_socket", "/backend-api/celsius/ws/user", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("room_upload", "/backend-api/messaging/rooms/{room}/files", "POST", CHATGPT, { personalOnly: true }),
    codexTransportPlan("room_file", "/backend-api/messaging/rooms/{room}/files/{file_id}", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("content", "/backend-api/estuary/content", "GET", CHATGPT,
      { personalOnly: true, aliases: ["/backend-api/estuary/content/"] }),
    codexTransportPlan("decryption_proxy", "/backend-api/estuary/decryption_proxy", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("encrypted_content", "/backend-api/estuary/public_content/enc/{id}", "GET", CHATGPT, { personalOnly: true }),
    codexTransportPlan("audio_translations", "/v1/audio/translations", "POST", OPENAI, { realTask: true }),
    codexTransportPlan("image_variations", "/v1/images/variations", "POST", OPENAI, { realTask: true }),
    codexTransportPlan("videos_create", "/v1/videos", "POST", OPENAI, { personalOnly: true }),
    codexTransportPlan("video_status", "/v1/videos/{id}", "GET", OPENAI, { personalOnly: true }),
    codexTransportPlan("client_secrets", "/v1/realtime/client_secrets", "POST", OPENAI, { personalOnly: true }),
    ...personalBackendPlans(),
    codexTransportPlan("remote_socket", "/backend-api/wham/remote/control/server", "WS", CHATGPT,
      { personalOnly: true, upstreamCredential: "remote_token" }),
    codexTransportPlan("organization_messages", "/v1/organization-messages", "GET", OPENAI, { personalOnly: true }),
    codexTransportPlan("provider_usage", "/v1/usage/me", "GET", OPENAI, { personalOnly: true }),
    codexTransportPlan("turn_costs", "/v1/analytics/codex/turn-costs", "POST", CHATGPT_API, { personalOnly: true }),
    codexTransportPlan("cloud_models", "/v2/models", "GET", CODEX_CLOUD, { personalOnly: true }),
    codexTransportPlan("hangup", "/v1/realtime/calls/{call_id}/hangup", "POST", OPENAI,
      { ownedResource: { kind: "call", from: -2 } })
  ];
  return plans.map(operation => bindProfile(PROVIDER_RELAY_PROFILES.codex, operation));
}

function grokProductionPlans(): ExecutionPlan[] {
  const plans: PlanOperation[] = [
    {
      id: "grok.production.models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/models",
      mode: "transparent",
      upstreamClientIdentity: "grok_build",
      upstream: GROK_CLI,
      auditPath: "/v1/models",
      supportStatus: "active",
      notes: "Transparent Grok CLI gateway catalog"
    },
    {
      id: "grok.production.language_models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/language-models",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/language-models",
      supportStatus: "active",
      notes: "Transparent xAI language-model catalog"
    },
    {
      id: "grok.production.image_generation_models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/image-generation-models",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/image-generation-models",
      supportStatus: "active",
      notes: "Transparent xAI image-model catalog"
    },
    {
      id: "grok.production.video_generation_models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/video-generation-models",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/video-generation-models",
      supportStatus: "active",
      notes: "Transparent xAI video-model catalog"
    },
    {
      id: "grok.production.tts_voices",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/tts/voices",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/tts/voices",
      supportStatus: "active",
      notes: "Transparent xAI TTS voice catalog"
    },
    {
      id: "grok.production.language_model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/language-models/${providerPathSegment}$`),
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/language-models/{model_id}",
      supportStatus: "active",
      notes: "Transparent xAI language-model detail"
    },
    {
      id: "grok.production.image_generation_model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/image-generation-models/${providerPathSegment}$`),
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/image-generation-models/{model_id}",
      supportStatus: "active",
      notes: "Transparent xAI image-model detail"
    },
    {
      id: "grok.production.video_generation_model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/video-generation-models/${providerPathSegment}$`),
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/video-generation-models/{model_id}",
      supportStatus: "active",
      notes: "Transparent xAI video-model detail"
    },
    {
      id: "grok.production.tts_voice",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/tts/voices/${providerPathSegment}$`),
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/tts/voices/{voice_id}",
      supportStatus: "active",
      notes: "Transparent xAI TTS voice detail"
    },
    {
      id: "grok.production.tokenize_text",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: "/v1/tokenize-text",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/tokenize-text",
      supportStatus: "active",
      notes: "Opaque xAI text tokenization"
    },
    {
      id: "grok.production.chat_completions",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/chat/completions",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/chat/completions",
      supportStatus: "active",
      notes: "Single-pass transparent xAI Chat Completions"
    },
    {
      id: "grok.production.tts",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/tts",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/tts",
      supportStatus: "active",
      notes: "Single-pass transparent xAI text to speech"
    },
    {
      id: "grok.production.stt",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/stt",
      mode: "transparent",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/stt",
      supportStatus: "active",
      notes: "Single-pass transparent xAI speech to text"
    },
    {
      id: "grok.production.responses",
      creditCharge: 1,
      realTask: true,
      method: "POST",
      pathname: "/v1/responses",
      mode: "transparent",
      upstreamClientIdentity: "grok_build",
      usageObserver: "responses",
      responseHeaderPolicy: "complete_missing_sse_content_type",
      upstream: GROK_CLI,
      auditPath: "/v1/responses",
      supportStatus: "active",
      notes: "Single-pass transparent Grok CLI gateway"
    },
    {
      id: "grok.production.images_generations",
      creditCharge: 1,
      realTask: true,
      method: "POST",
      pathname: "/v1/images/generations",
      mode: "transparent",
      upstreamClientIdentity: "none",
      usageObserver: "image",
      upstream: XAI,
      auditPath: "/v1/images/generations",
      supportStatus: "active",
      notes: "Single-pass transparent xAI image generation"
    },
    {
      id: "grok.production.images_edits",
      creditCharge: 1,
      realTask: true,
      method: "POST",
      pathname: "/v1/images/edits",
      mode: "transparent",
      upstreamClientIdentity: "none",
      usageObserver: "image",
      upstream: XAI,
      auditPath: "/v1/images/edits",
      supportStatus: "active",
      notes: "Single-pass transparent xAI image editing"
    },
    {
      id: "grok.production.videos_generations",
      creditCharge: 1,
      realTask: true,
      method: "POST",
      pathname: "/v1/videos/generations",
      mode: "video_start",
      upstreamClientIdentity: "none",
      usageObserver: "video",
      mediaCapability: "video_generation",
      upstream: XAI,
      auditPath: "/v1/videos/generations",
      supportStatus: "active",
      notes: "Opaque xAI video start with owner-bound control response"
    },
    {
      id: "grok.production.videos_edits",
      creditCharge: 1,
      realTask: true,
      method: "POST",
      pathname: "/v1/videos/edits",
      mode: "video_start",
      upstreamClientIdentity: "none",
      usageObserver: "video",
      mediaCapability: "video_edit",
      upstream: XAI,
      auditPath: "/v1/videos/edits",
      supportStatus: "active",
      notes: "Opaque xAI video edit start with owner-bound control response"
    },
    {
      id: "grok.production.videos_extensions",
      creditCharge: 1,
      realTask: true,
      method: "POST",
      pathname: "/v1/videos/extensions",
      mode: "video_start",
      upstreamClientIdentity: "none",
      usageObserver: "video",
      mediaCapability: "video_extension",
      upstream: XAI,
      auditPath: "/v1/videos/extensions",
      supportStatus: "active",
      notes: "Opaque xAI video extension start with owner-bound control response"
    },
    {
      id: "grok.production.videos_poll",
      creditCharge: 1,
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/videos/${XAI_OBJECT_ID}$`),
      mode: "video_poll",
      upstreamClientIdentity: "none",
      usageObserver: "video",
      upstream: XAI,
      auditPath: "/v1/videos/{request_id}",
      supportStatus: "active",
      notes: "Owner-bound xAI video status polling"
    },
    {
      id: "grok.production.files_upload",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: "/v1/files",
      mode: "file_upload",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/files",
      supportStatus: "active",
      notes: "Opaque xAI file upload with owner-bound metadata response"
    },
    {
      id: "grok.production.files_metadata",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/files/${XAI_FILE_ID_PATTERN}$`),
      mode: "file_owner",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/files/{file_id}",
      supportStatus: "active",
      notes: "Owner-bound xAI file metadata"
    },
    {
      id: "grok.production.files_content",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/files/${XAI_FILE_ID_PATTERN}/content$`),
      mode: "file_owner",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/files/{file_id}/content",
      supportStatus: "active",
      notes: "Owner-bound streaming xAI file content"
    },
    {
      id: "grok.production.files_delete",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "DELETE",
      pathname: new RegExp(`^/v1/files/${XAI_FILE_ID_PATTERN}$`),
      mode: "file_owner",
      upstreamClientIdentity: "none",
      upstream: XAI,
      auditPath: "/v1/files/{file_id}",
      supportStatus: "active",
      notes: "Owner-bound xAI file deletion"
    }
  ];
  return plans.map(operation => bindProfile(PROVIDER_RELAY_PROFILES.grok, operation));
}

function xaiProductionPlans(): ExecutionPlan[] {
  type XaiRoute = Pick<ExecutionPlan,
    | "id"
    | "method"
    | "pathname"
    | "auditPath"
    | "upgrade"
    | "mediaCapability"
    | "creditCharge"
    | "usageObserver"
    | "responseHeaderPolicy"
    | "realTask"
  > & {
    mode?: ExecutionMode;
  };
  const routes: ReadonlyArray<XaiRoute> = [
    {
      id: "xai.production.models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/models",
      auditPath: "/v1/models"
    },
    {
      id: "xai.production.model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/models/${providerPathSegment}$`),
      auditPath: "/v1/models/{model_id}"
    },
    {
      id: "xai.production.language_models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/language-models",
      auditPath: "/v1/language-models"
    },
    {
      id: "xai.production.image_generation_models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/image-generation-models",
      auditPath: "/v1/image-generation-models"
    },
    {
      id: "xai.production.video_generation_models",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/video-generation-models",
      auditPath: "/v1/video-generation-models"
    },
    {
      id: "xai.production.tts_voices",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/tts/voices",
      auditPath: "/v1/tts/voices"
    },
    {
      id: "xai.production.language_model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/language-models/${providerPathSegment}$`),
      auditPath: "/v1/language-models/{model_id}"
    },
    {
      id: "xai.production.image_generation_model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/image-generation-models/${providerPathSegment}$`),
      auditPath: "/v1/image-generation-models/{model_id}"
    },
    {
      id: "xai.production.video_generation_model",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/video-generation-models/${providerPathSegment}$`),
      auditPath: "/v1/video-generation-models/{model_id}"
    },
    {
      id: "xai.production.tts_voice",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/tts/voices/${providerPathSegment}$`),
      auditPath: "/v1/tts/voices/{voice_id}"
    },
    {
      id: "xai.production.tokenize_text",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/tokenize-text",
      auditPath: "/v1/tokenize-text"
    },
    {
      id: "xai.production.chat_completions",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/chat/completions",
      auditPath: "/v1/chat/completions"
    },
    {
      id: "xai.production.chat_deferred_completion",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/chat/deferred-completion/${providerPathSegment}$`),
      auditPath: "/v1/chat/deferred-completion/{request_id}"
    },
    {
      id: "xai.production.tts",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/tts",
      auditPath: "/v1/tts"
    },
    {
      id: "xai.production.stt",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/stt",
      auditPath: "/v1/stt"
    },
    {
      id: "xai.production.responses",
      creditCharge: 1,
      usageObserver: "responses",
      responseHeaderPolicy: "complete_missing_sse_content_type",
      realTask: true,
      method: "POST",
      pathname: "/v1/responses",
      auditPath: "/v1/responses"
    },
    {
      id: "xai.production.responses_compact",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: "/v1/responses/compact",
      auditPath: "/v1/responses/compact"
    },
    {
      id: "xai.production.response",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/responses/${providerPathSegment}$`),
      auditPath: "/v1/responses/{response_id}"
    },
    {
      id: "xai.production.response_delete",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "DELETE",
      pathname: new RegExp(`^/v1/responses/${providerPathSegment}$`),
      auditPath: "/v1/responses/{response_id}"
    },
    {
      id: "xai.production.images_generations",
      creditCharge: 1,
      usageObserver: "image",
      realTask: true,
      method: "POST",
      pathname: "/v1/images/generations",
      auditPath: "/v1/images/generations"
    },
    {
      id: "xai.production.images_edits",
      creditCharge: 1,
      usageObserver: "image",
      realTask: true,
      method: "POST",
      pathname: "/v1/images/edits",
      auditPath: "/v1/images/edits"
    },
    {
      id: "xai.production.videos_generations",
      creditCharge: 1,
      usageObserver: "video",
      realTask: true,
      method: "POST",
      pathname: "/v1/videos/generations",
      auditPath: "/v1/videos/generations",
      mediaCapability: "video_generation"
    },
    {
      id: "xai.production.videos_edits",
      creditCharge: 1,
      usageObserver: "video",
      realTask: true,
      method: "POST",
      pathname: "/v1/videos/edits",
      auditPath: "/v1/videos/edits",
      mediaCapability: "video_edit"
    },
    {
      id: "xai.production.videos_extensions",
      creditCharge: 1,
      usageObserver: "video",
      realTask: true,
      method: "POST",
      pathname: "/v1/videos/extensions",
      auditPath: "/v1/videos/extensions",
      mediaCapability: "video_extension"
    },
    {
      id: "xai.production.video",
      creditCharge: 1,
      usageObserver: "video",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/videos/${providerPathSegment}$`),
      auditPath: "/v1/videos/{request_id}"
    },
    {
      id: "xai.production.files_upload",
      creditCharge: 1,
      usageObserver: "none",
      realTask: true,
      method: "POST",
      pathname: "/v1/files",
      auditPath: "/v1/files"
    },
    {
      id: "xai.production.files_list",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/files",
      auditPath: "/v1/files"
    },
    {
      id: "xai.production.file",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/files/${providerPathSegment}$`),
      auditPath: "/v1/files/{file_id}"
    },
    {
      id: "xai.production.file_content",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/files/${providerPathSegment}/content$`),
      auditPath: "/v1/files/{file_id}/content"
    },
    {
      id: "xai.production.file_delete",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "DELETE",
      pathname: new RegExp(`^/v1/files/${providerPathSegment}$`),
      auditPath: "/v1/files/{file_id}"
    },
    {
      id: "xai.production.custom_voices",
      creditCharge: 0,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/custom-voices",
      auditPath: "/v1/custom-voices"
    },
    {
      id: "xai.production.batches",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/batches",
      auditPath: "/v1/batches"
    },
    {
      id: "xai.production.batches_create",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: "/v1/batches",
      auditPath: "/v1/batches"
    },
    {
      id: "xai.production.batch",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/batches/${providerPathSegment}$`),
      auditPath: "/v1/batches/{batch_id}"
    },
    {
      id: "xai.production.batch_requests",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/batches/${providerPathSegment}/requests$`),
      auditPath: "/v1/batches/{batch_id}/requests"
    },
    {
      id: "xai.production.batch_requests_add",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: new RegExp(`^/v1/batches/${providerPathSegment}/requests$`),
      auditPath: "/v1/batches/{batch_id}/requests"
    },
    {
      id: "xai.production.batch_results",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: new RegExp(`^/v1/batches/${providerPathSegment}/results$`),
      auditPath: "/v1/batches/{batch_id}/results"
    },
    {
      id: "xai.production.batch_cancel",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: new RegExp(`^/v1/batches/${providerPathSegment}:cancel$`),
      auditPath: "/v1/batches/{batch_id}:cancel"
    },
    {
      id: "xai.production.file_public_url",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: new RegExp(`^/v1/files/${providerPathSegment}/public-url$`),
      auditPath: "/v1/files/{file_id}/public-url"
    },
    {
      id: "xai.production.file_public_url_revoke",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: new RegExp(`^/v1/files/${providerPathSegment}/public-url/revoke$`),
      auditPath: "/v1/files/{file_id}/public-url/revoke"
    },
    {
      id: "xai.production.documents_search",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: "/v1/documents/search",
      auditPath: "/v1/documents/search"
    },
    {
      id: "xai.production.realtime_client_secrets",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "POST",
      pathname: "/v1/realtime/client_secrets",
      auditPath: "/v1/realtime/client_secrets"
    },
    {
      id: "xai.production.responses_websocket",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/responses",
      auditPath: "/v1/responses",
      upgrade: "websocket",
      mode: "websocket_transparent"
    },
    {
      id: "xai.production.tts_websocket",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/tts",
      auditPath: "/v1/tts",
      upgrade: "websocket",
      mode: "websocket_transparent"
    },
    {
      id: "xai.production.stt_websocket",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/stt",
      auditPath: "/v1/stt",
      upgrade: "websocket",
      mode: "websocket_transparent"
    },
    {
      id: "xai.production.realtime_websocket",
      creditCharge: 1,
      usageObserver: "none",
      realTask: false,
      method: "GET",
      pathname: "/v1/realtime",
      auditPath: "/v1/realtime",
      upgrade: "websocket",
      mode: "websocket_transparent"
    }
  ];

  return routes.map((route) => bindProfile(PROVIDER_RELAY_PROFILES.xai, {
    ...route,
    mode: route.mode ?? "transparent",
    upstreamClientIdentity: "none",
    upstream: XAI,
    supportStatus: "active",
    notes: `Single-pass transparent xAI API ${route.auditPath}`
  }));
}

/** Single source of route identity — production hostnames only. */
export const EXECUTION_PLANS: readonly ExecutionPlan[] = [
  ...codexProductionPlans(),
  ...grokProductionPlans(),
  ...xaiProductionPlans()
] as const;

const PLAN_BY_ID = new Map(EXECUTION_PLANS.map((plan) => [plan.id, plan]));
if (PLAN_BY_ID.size !== EXECUTION_PLANS.length) {
  throw new Error("Execution Plan ids must be unique");
}
for (const plan of EXECUTION_PLANS) {
  // The Grok and xAI transports forward the canonical path unchanged.
  if (plan.protocol !== "openai/codex" && plan.upstream.path !== publicExecutionPlanPath(plan)) {
    throw new Error(`Execution Plan ${plan.id} must forward its canonical path`);
  }
}

/** Exact task-producing plans that can prove a client did real work. */
export const REAL_TASK_EXECUTION_PLAN_IDS: readonly string[] = EXECUTION_PLANS
  .filter((plan) => plan.realTask)
  .map((plan) => plan.id);

export interface ExecutionPlanPresentation {
  clientLabel: "Codex" | "Grok" | "xAI API" | "Client";
  usageLabel: string;
  usageObserver: UsageObserver;
  costBasis: "provider_reported" | "openai_standard" | "none";
}

/**
 * One exact projection for operator-facing Execution Plan labels and billing.
 * Historical ids are explicit exceptions. Unknown ids are never inferred.
 */
export function executionPlanPresentation(planId: string): ExecutionPlanPresentation {
  if (planId === "codex.historical.responses") {
    return {
      clientLabel: "Codex",
      usageLabel: "Codex",
      usageObserver: "responses",
      costBasis: "openai_standard"
    };
  }
  if (planId === "N/A") {
    return {
      clientLabel: "Client",
      usageLabel: "历史记录 · 来源未记录",
      usageObserver: "none",
      costBasis: "none"
    };
  }

  const plan = PLAN_BY_ID.get(planId);
  if (!plan) {
    return {
      clientLabel: "Client",
      usageLabel: planId,
      usageObserver: "none",
      costBasis: "none"
    };
  }

  const profile = PROFILE_BY_GRANT.get(plan.surfaceGrant);
  if (!profile) {
    return {
      clientLabel: "Client",
      usageLabel: plan.id,
      usageObserver: plan.usageObserver,
      costBasis: "none"
    };
  }
  if (profile.id === "codex") {
    return {
      clientLabel: profile.clientLabel,
      usageLabel: profile.clientLabel,
      usageObserver: plan.usageObserver,
      costBasis: plan.usageObserver === "responses" ? "openai_standard" : "none"
    };
  }
  const clientLabel = profile.clientLabel;
  const usagePrefix = clientLabel === "xAI API" ? "xAI" : clientLabel;
  const usageLabel = plan.usageObserver === "responses"
    ? `${usagePrefix} 响应`
    : plan.usageObserver === "image"
      ? `${usagePrefix} 图像`
      : plan.usageObserver === "video"
        ? `${usagePrefix} 视频`
        : clientLabel;
  return {
    clientLabel,
    usageLabel,
    usageObserver: plan.usageObserver,
    costBasis: plan.credentialSlot === "grok_production" ? "provider_reported" : "none"
  };
}

const BY_HOST = new Map<string, ExecutionPlan[]>();
for (const plan of EXECUTION_PLANS) {
  const list = BY_HOST.get(plan.hostname) ?? [];
  list.push(plan);
  BY_HOST.set(plan.hostname, list);
}

export function listExecutionPlans(): readonly ExecutionPlan[] {
  return EXECUTION_PLANS;
}

export function listHostnames(): string[] {
  return [...BY_HOST.keys()];
}

/** Host has accepted plans (for auth-before-policy). */
export function plansForHostname(hostname: string): ExecutionPlan[] | null {
  const plans = BY_HOST.get(hostname.toLowerCase());
  return plans ? [...plans] : null;
}

/**
 * Exact plan match. Does not read the body.
 * Returns null when host is known but method/path/upgrade is not accepted.
 */
export function matchExecutionPlan(request: Request, plans: readonly ExecutionPlan[]): ExecutionPlan | null {
  const url = new URL(request.url);
  const upgrade = request.headers.get("Upgrade")?.toLowerCase();
  if (upgrade === "websocket") {
    const ws = plans.find((plan) =>
      plan.upgrade === "websocket"
      && plan.method === request.method
      && pathnameMatches(plan.pathname, url.pathname)
    );
    return ws ?? null;
  }
  return plans.find((plan) =>
    plan.upgrade === undefined
    && plan.method === request.method
    && pathnameMatches(plan.pathname, url.pathname)
  ) ?? null;
}

export function slotSourceEnvironment(slot: CredentialSlotId): {
  source: "chatgpt" | "grok";
  environment: PlanEnvironment;
} {
  if (isChatgptProductionSlot(slot)) {
    return { source: "chatgpt", environment: "production" };
  }
  return { source: "grok", environment: "production" };
}

/** Documented surface grants issuable to new API keys. Each grant maps to at least one plan. */
export const ISSUABLE_SURFACE_GRANTS: ReadonlySet<string> = new Set(
  Object.values(PROVIDER_RELAY_PROFILES).map(profile => profile.surfaceGrant)
);

export function pathnameMatches(pattern: string | RegExp, pathname: string): boolean {
  if (typeof pattern === "string") {
    return pattern === pathname;
  }
  return pattern.test(pathname);
}

/** Retained ok metadata is bounded by the originating protocol, not a client-success assertion. */
export function executionPlanEvidence(planId:string): "http_acceptance" | "recorded_result" {
  return listExecutionPlans().find(plan=>plan.id===planId)?.protocol === "openai/codex" ? "http_acceptance" : "recorded_result";
}
