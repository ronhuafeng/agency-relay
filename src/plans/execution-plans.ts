import type { UpstreamTarget } from "./upstreams";
import type { CapabilitySource } from "../auth/credential-policy";
/**
 * One immutable Execution Plan per accepted ingress.
 * Exact lookup only — no registry, shadow selector, or candidate list.
 * Product surfaces: Codex (ChatGPT), Grok, and admin-authorized xAI API.
 * Route selection is hostname+method+path only. Shared host, grant, executor,
 * credential slot, cost basis, path-segment grammar and default terminal point have
 * one Provider profile declaration.
 */
export const CODEX_API_HOSTNAME = "api.trustedtunnel.app";
const XAI_API_HOSTNAME = "xai.trustedtunnel.app";
/** Any one provider path segment except an encoded slash. */
const PROVIDER_PATH_SEGMENT = "(?![^/]*%2[fF])[^/]{1,200}";
/** Shared with the Grok owner check. xAI file routes keep PROVIDER_PATH_SEGMENT. */
export const XAI_OBJECT_ID = "[A-Za-z0-9_-]{1,200}";
export const XAI_FILE_ID_PATTERN = `file_${XAI_OBJECT_ID}`;


/**
 * Execution modes. Do not add convert/normalize/chat_completions modes.
 * - transparent: opaque single-pass request/response (no body parse)
 * - video_start/video_poll: owner-bound xAI asynchronous control responses
 * - file_upload/file_owner: owner-bound xAI Files operations
 * A plan with `upgrade: "websocket"` is the opaque bidirectional WebSocket relay.
 */
type ExecutionMode =
  | "transparent"
  | "file_upload"
  | "file_owner"
  | "video_start"
  | "video_poll";

/** The executor module that runs a plan: Codex, or the Grok executor that also serves xAI. */
type PlanExecutor = "codex" | "grok";

/**
 * What a plan's recorded usage is valued by.
 * - openai_standard: API-equivalent value of observed Responses token usage at OpenAI Standard rates.
 * - provider_reported: the amount the provider reports for the request.
 * - none: the plan records no valued usage.
 */
type CostBasis = "openai_standard" | "provider_reported" | "none";

export type ImageCapability = "image_generation" | "image_edit";
export type VideoCapability = "video_generation" | "video_edit" | "video_extension";
/** The capability a media ledger row records. */
type MediaCapability = ImageCapability | VideoCapability;
const VIDEO_CAPABILITIES: readonly MediaCapability[] = ["video_generation", "video_edit", "video_extension"];

export function isVideoCapability(capability: MediaCapability | undefined): capability is VideoCapability {
  return capability !== undefined && VIDEO_CAPABILITIES.includes(capability);
}
export type UsageObserver = "responses" | "image" | "video" | "none";
type CreditCharge = 0 | 1;
export type UpstreamClientIdentity = "codex_cli" | "grok_build" | "none";
/**
 * When a plan's Provider Attempt records its terminal outcome.
 * - headers: when the upstream response headers or WebSocket handshake arrive; the body stays opaque.
 * - body: when the response body ends, after any response observer and plan-owned safety effect.
 */
type AttemptTerminal = "headers" | "body";

/** Path omitted: the upstream path is the plan's canonical path. */
type UpstreamDeclaration = Omit<UpstreamTarget, "path"> & { readonly path?: string };

const CHATGPT: UpstreamDeclaration = { id: "chatgpt" };
const OPENAI: UpstreamDeclaration = { id: "openai" };
const CHATGPT_API: UpstreamDeclaration = { id: "chatgpt_api" };
const CODEX_CLOUD: UpstreamDeclaration = { id: "codex_cloud" };
const GROK_CLI: UpstreamDeclaration = { id: "grok_cli" };
const XAI: UpstreamDeclaration = { id: "xai" };

/** An owner-bound media resource a request names: a `{name}` segment of the plan path, or the `call_id` query. */
type OwnedResource =
  | { readonly kind: "file" | "call"; readonly segment: string }
  | { readonly kind: "call"; readonly query: "call_id" };

export interface ExecutionPlan {
  /** Stable plan id projected to audit/readiness/docs. */
  id: string;
  hostname: string;
  /** Exact surface grant required, e.g. surface:grok */
  surfaceGrant: SurfaceGrant;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Canonical path. `{name}` marks a segment whose value the request supplies, in its profile's grammar. */
  path: string;
  /** Generated from `path` when it has `{name}` segments; without it the request path equals `path`. */
  pattern?: RegExp;
  upgrade?: "websocket";
  executor: PlanExecutor;
  /** The provider whose credential serves the plan. */
  credentialSlot: CapabilitySource;
  mode: ExecutionMode;
  /** Official Provider client identity used for native pass-through or fallback projection. */
  upstreamClientIdentity: UpstreamClientIdentity;
  /** Exact provider metadata observer; none preserves a fully opaque body. */
  usageObserver: UsageObserver;
  /** When the Provider Attempt records its terminal outcome. */
  terminalAt: AttemptTerminal;
  /** What the plan's recorded usage is valued by. */
  costBasis: CostBasis;
  /** Relay-owned fixed Credit charged before this plan's Provider attempt. */
  creditCharge: CreditCharge;
  /** Selects task-related request observations; an ok status alone does not prove terminal task completion. */
  realTask: boolean;
  /**
   * The media ledger capability of the plan's starts. Every image plan and every video start
   * declares one of its own kind; a video poll declares none.
   */
  mediaCapability?: MediaCapability;
  /** Operations on private upstream data or account-wide preferences. */
  personalOnly?: boolean;
  /** Sends the caller's remote-control enrollment bearer upstream instead of the slot credential. */
  upstreamCredential?: "remote_token";
  /** The only request this operation accepts. voice_setting: `feature=voice_name`, a value, no body. */
  requestGuard?: "voice_setting";
  /** An owner-bound media resource the request names. */
  ownedResource?: OwnedResource;
  /** An owner-bound media resource a successful response creates. */
  createdResource?: "file" | "call";
  /**
   * The xAI files a successful response outputs are bound to the caller before the response
   * closes; a failed binding fails the response. Grok only: xAI API authority is shared-team.
   */
  bindsOutputFiles?: true;
  /** The one upstream operation this plan performs. */
  upstream: UpstreamTarget;
  /** Other ingress paths on the same host that clients call and that are rewritten onto this plan's canonical path. */
  aliases?: readonly string[];
}

/** Grammar of each `{name}` path segment a profile's plans use; `default` serves any other name. */
type SegmentGrammar = Readonly<Record<string, string>>;

/** One writable declaration of the facts shared by every operation on a surface. */
interface ProviderRelayProfile {
  readonly id: "codex" | "grok" | "xai";
  readonly hostname: string;
  readonly surfaceGrant: `surface:${ProviderRelayProfile["id"]}`;
  readonly executor: PlanExecutor;
  /** The provider whose credentials serve the surface: the one map from surface to provider. */
  readonly credentialSlot: CapabilitySource;
  /**
   * What the surface's usage is valued by. openai_standard values Responses token usage only,
   * so a plan without the Responses observer has none.
   */
  readonly costBasis: Exclude<CostBasis, "none">;
  /** The terminal point of every plan that declares none. */
  readonly terminalAt: AttemptTerminal;
  readonly segments: SegmentGrammar;
}

/**
 * Codex segment grammar. Dot and message ids may be composite (`~`);
 * plugin, skill and remote-control ids may also contain dots.
 */
const CODEX_SEGMENTS = {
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

export const PROVIDER_RELAY_PROFILES = {
  codex: {
    id: "codex",
    hostname: CODEX_API_HOSTNAME,
    surfaceGrant: "surface:codex",
    executor: "codex",
    credentialSlot: "chatgpt",
    costBasis: "openai_standard",
    terminalAt: "headers",
    segments: CODEX_SEGMENTS
  },
  grok: {
    id: "grok",
    hostname: "grok.trustedtunnel.app",
    surfaceGrant: "surface:grok",
    executor: "grok",
    credentialSlot: "grok",
    costBasis: "provider_reported",
    terminalAt: "body",
    // Owner-bound Files and video jobs accept only the provider's own id shapes.
    segments: {
      model_id: PROVIDER_PATH_SEGMENT,
      voice_id: PROVIDER_PATH_SEGMENT,
      file_id: XAI_FILE_ID_PATTERN,
      request_id: XAI_OBJECT_ID
    }
  },
  xai: {
    id: "xai",
    hostname: XAI_API_HOSTNAME,
    surfaceGrant: "surface:xai",
    executor: "grok",
    credentialSlot: "grok",
    costBasis: "provider_reported",
    terminalAt: "headers",
    segments: { default: PROVIDER_PATH_SEGMENT }
  }
} as const satisfies Record<ProviderRelayProfile["id"], ProviderRelayProfile>;

/** A service (`codex`, `grok`, `xai`): the id of its relay profile. */
export type SurfaceId = keyof typeof PROVIDER_RELAY_PROFILES;
/** A service's grant, as keys, policies and plans name it. */
export type SurfaceGrant = (typeof PROVIDER_RELAY_PROFILES)[SurfaceId]["surfaceGrant"];

/** Every service, in the order of the relay profiles. */
export const SURFACE_IDS = Object.keys(PROVIDER_RELAY_PROFILES) as readonly SurfaceId[];

export function isSurfaceId(value: string): value is SurfaceId {
  return Object.hasOwn(PROVIDER_RELAY_PROFILES, value);
}

export function surfaceGrant(id: SurfaceId): SurfaceGrant {
  return PROVIDER_RELAY_PROFILES[id].surfaceGrant;
}

/** Every service's grant; these are the grants a key may hold. */
export const SURFACE_GRANTS: readonly SurfaceGrant[] = SURFACE_IDS.map(surfaceGrant);

const PROFILE_BY_GRANT = new Map<string, ProviderRelayProfile>(
  Object.values(PROVIDER_RELAY_PROFILES).map(profile => [profile.surfaceGrant, profile])
);

/** Read projection of the one profile declaration. Unknown grants stay unknown. */
export function profileForSurfaceGrant(grant: string): ProviderRelayProfile | undefined {
  return PROFILE_BY_GRANT.get(grant);
}

/** The service a grant names. Stored grants are always a profile's; any other is a defect. */
export function surfaceOf(grant: string): SurfaceId {
  const profile = PROFILE_BY_GRANT.get(grant);
  if (!profile) throw new Error(`Unknown surface grant: ${grant}`);
  return profile.id;
}

/** One `{name}` path-template segment; group 1 is the name. */
export const PATH_PARAMETER = /^\{([a-z_]+)\}$/;

/**
 * The matcher of a `{name}` path template on the surface of `plan`, or null for a template
 * without segments. Literal text matches exactly; each segment takes its profile grammar.
 */
export function pathTemplatePattern(plan: Pick<ExecutionPlan, "surfaceGrant">, template: string): RegExp | null {
  const segments: SegmentGrammar = profileForSurfaceGrant(plan.surfaceGrant)?.segments ?? {};
  const pieces = template.split(/(\{[a-z_]+\})/);
  if (pieces.length === 1) return null;
  return new RegExp(`^${pieces.map(piece => {
    const name = PATH_PARAMETER.exec(piece)?.[1];
    if (name === undefined) return piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const grammar = Object.hasOwn(segments, name) ? segments[name] : segments.default;
    if (grammar === undefined) throw new Error(`Path template ${template} names {${name}} without a grammar`);
    return grammar;
  }).join("")}$`);
}

/** `METHOD /path`, or `WS /path` for the WebSocket relay of a GET. */
type Route = `${ExecutionPlan["method"] | "WS"} /${string}`;

/** The facts an operation declares; omitted facts take the defaults of `operation`. */
type OperationFacts = Partial<Pick<ExecutionPlan,
  | "mode"
  | "upstreamClientIdentity"
  | "usageObserver"
  | "terminalAt"
  | "creditCharge"
  | "realTask"
  | "mediaCapability"
  | "personalOnly"
  | "upstreamCredential"
  | "requestGuard"
  | "ownedResource"
  | "createdResource"
  | "bindsOutputFiles"
  | "aliases"
>>;

/** One operation of a surface, before its profile binds host, grant, executor, slot and cost basis. */
interface PlanOperation extends Omit<ExecutionPlan,
  "id" | "hostname" | "surfaceGrant" | "executor" | "credentialSlot" | "costBasis" | "upstream" | "pattern"
  | "terminalAt"> {
  name: string;
  terminalAt?: AttemptTerminal;
  upstream: UpstreamDeclaration;
}

/**
 * The one way to declare an operation. Defaults: transparent, no client identity, no observer,
 * one Credit, not a real task, the profile's terminal point.
 */
function operation(name: string, route: Route, upstream: UpstreamDeclaration, facts: OperationFacts = {}): PlanOperation {
  const [transport, path] = route.split(" ") as [ExecutionPlan["method"] | "WS", string];
  const socket = transport === "WS";
  return {
    mode: "transparent",
    upstreamClientIdentity: "none",
    usageObserver: "none",
    creditCharge: 1,
    realTask: false,
    ...facts,
    name,
    path,
    method: socket ? "GET" : transport,
    ...(socket ? { upgrade: "websocket" as const } : {}),
    upstream
  };
}

function bindProfile(profile: ProviderRelayProfile, { name, ...operation }: PlanOperation): ExecutionPlan {
  const plan: ExecutionPlan = {
    ...operation,
    id: `${profile.id}.${name}`,
    terminalAt: operation.terminalAt ?? profile.terminalAt,
    upstream: { ...operation.upstream, path: operation.upstream.path ?? operation.path },
    hostname: profile.hostname,
    surfaceGrant: profile.surfaceGrant,
    executor: profile.executor,
    credentialSlot: profile.credentialSlot,
    costBasis: profile.costBasis === "openai_standard" && operation.usageObserver !== "responses" ? "none" : profile.costBasis
  };
  const pattern = pathTemplatePattern(plan, plan.path);
  if (pattern) plan.pattern = pattern;
  // A headers-time terminal never reads the body, so it cannot carry an observer, a control mode or a created resource.
  if (plan.terminalAt === "headers" && (plan.usageObserver !== "none" || plan.mode !== "transparent" || plan.bindsOutputFiles
    || plan.createdResource !== undefined)) {
    throw new Error(`Execution Plan ${plan.id} settles at headers but observes its response`);
  }
  const capability = plan.mediaCapability, video = isVideoCapability(capability);
  if (plan.usageObserver === "image" ? capability === undefined || video
    : capability !== undefined && (!video || plan.usageObserver !== "video")) {
    throw new Error(`Execution Plan ${plan.id} declares a media capability its observer does not record`);
  }
  if (plan.mode === "video_start" && !video) {
    throw new Error(`Execution Plan ${plan.id} starts a video without its capability`);
  }
  const owned = plan.ownedResource;
  if (owned && "segment" in owned && !plan.path.split("/").includes(`{${owned.segment}}`)) {
    throw new Error(`Execution Plan ${plan.id} owns a resource its path does not name`);
  }
  return plan;
}

/** Other ingress paths of generated personal backend plans, on the Codex host. */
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
  return Object.entries(PERSONAL_BACKEND_OPERATIONS).map(([name, declaration]) => {
    const [method, path] = declaration.split(" ");
    if (!path?.startsWith("/") || !(method === "GET" || method === "POST" || method === "PUT" || method === "DELETE")) {
      throw new Error("Invalid Codex backend operation");
    }
    const aliases = PERSONAL_BACKEND_ALIASES[name];
    return operation("personal_" + name, `${method} /backend-api${path}` as Route, CHATGPT, {
      personalOnly: true,
      ...(aliases ? { aliases } : {}),
      ...(REMOTE_TOKEN_OPERATIONS.has(name) ? { upstreamCredential: "remote_token" as const } : {})
    });
  });
}

function codexPlans(): ExecutionPlan[] {
  const plans: PlanOperation[] = [
    operation("models", "GET /backend-api/codex/models", CHATGPT,
      { upstreamClientIdentity: "codex_cli", creditCharge: 0, aliases: ["/v1/models"] }),
    operation("responses", "POST /backend-api/codex/responses", CHATGPT, {
      upstreamClientIdentity: "codex_cli", usageObserver: "responses", terminalAt: "body",
      realTask: true, aliases: ["/v1/responses"]
    }),
    operation("responses_websocket", "WS /backend-api/codex/responses", CHATGPT, { aliases: ["/v1/responses"] }),
    operation("audio_transcriptions", "POST /backend-api/transcribe", CHATGPT,
      { realTask: true, aliases: ["/v1/audio/transcriptions", "/backend-api/codex/audio/transcriptions"] }),
    operation("realtime_calls", "POST /backend-api/codex/realtime/calls", CHATGPT,
      { realTask: true, createdResource: "call", terminalAt: "body", aliases: ["/v1/realtime/calls"] }),
    operation("live", "POST /backend-api/codex/live", CHATGPT,
      { realTask: true, createdResource: "call", terminalAt: "body", aliases: ["/v1/live"] }),
    operation("realtime_websocket", "WS /backend-api/codex/realtime", { ...OPENAI, path: "/v1/realtime" },
      { aliases: ["/v1/realtime"], ownedResource: { kind: "call", query: "call_id" } }),
    operation("live_websocket", "WS /backend-api/codex/live", { ...OPENAI, path: "/v1/live" }, { aliases: ["/v1/live"] }),
    operation("live_sideband", "WS /backend-api/codex/live/{call_id}", { ...OPENAI, path: "/v1/live/{call_id}" },
      { aliases: ["/v1/live/{call_id}"], ownedResource: { kind: "call", segment: "call_id" } }),
    operation("audio_speech", "POST /backend-api/codex/audio/speech", { ...OPENAI, path: "/v1/audio/speech" },
      { realTask: true, aliases: ["/v1/audio/speech"] }),
    operation("files_create", "POST /backend-api/files", CHATGPT,
      { aliases: ["/v1/files"], createdResource: "file", terminalAt: "body" }),
    operation("files_uploaded", "POST /backend-api/files/{file_id}/uploaded", CHATGPT,
      { realTask: true, aliases: ["/v1/files/{file_id}/uploaded"], ownedResource: { kind: "file", segment: "file_id" } }),
    operation("images_generations", "POST /backend-api/codex/images/generations", CHATGPT,
      { realTask: true, aliases: ["/v1/images/generations"] }),
    operation("images_edits", "POST /backend-api/codex/images/edits", CHATGPT,
      { realTask: true, aliases: ["/v1/images/edits"] }),
    operation("voices", "GET /backend-api/settings/voices", CHATGPT, { creditCharge: 0 }),
    operation("set_voice", "PATCH /backend-api/settings/account_user_setting", CHATGPT,
      { personalOnly: true, requestGuard: "voice_setting" }),
    operation("search", "POST /backend-api/codex/alpha/search", CHATGPT,
      { realTask: true, aliases: ["/v1/alpha/search"] }),
    operation("dot_accounts", "GET /backend-api/wham/accounts/check", CHATGPT, { personalOnly: true }),
    operation("dot_catalog", "GET /backend-api/tbo", CHATGPT, { personalOnly: true }),
    operation("dot_primary", "GET /backend-api/tbo/primary", CHATGPT, { personalOnly: true }),
    operation("dot_detail", "GET /backend-api/tbo/{dot}", CHATGPT, { personalOnly: true }),
    operation("dot_automations", "GET /backend-api/tbo/{dot}/automations", CHATGPT, { personalOnly: true }),
    operation("dot_dm", "POST /backend-api/messaging/dots/{dot}/dm", CHATGPT, { personalOnly: true }),
    operation("dot_room", "GET /backend-api/messaging/rooms/{room}", CHATGPT, { personalOnly: true }),
    operation("dot_messages", "GET /backend-api/messaging/rooms/{room}/messages", CHATGPT, { personalOnly: true }),
    operation("dot_send", "POST /backend-api/messaging/rooms/{room}/messages", CHATGPT, { personalOnly: true }),
    operation("dot_read", "POST /backend-api/messaging/rooms/{room}/read", CHATGPT, { personalOnly: true }),
    operation("dot_typing", "POST /backend-api/messaging/rooms/{room}/responding_heartbeat", CHATGPT, { personalOnly: true }),
    operation("dot_react", "POST /backend-api/messaging/rooms/{room}/messages/{message}/reactions", CHATGPT, { personalOnly: true }),
    operation("dot_unreact", "DELETE /backend-api/messaging/rooms/{room}/messages/{message}/reactions", CHATGPT, { personalOnly: true }),
    operation("dot_presence", "POST /backend-api/messaging/rooms/{room}/live", CHATGPT, { personalOnly: true }),
    operation("dot_socket", "GET /backend-api/celsius/ws/user", CHATGPT, { personalOnly: true }),
    operation("room_upload", "POST /backend-api/messaging/rooms/{room}/files", CHATGPT, { personalOnly: true }),
    operation("room_file", "GET /backend-api/messaging/rooms/{room}/files/{file_id}", CHATGPT, { personalOnly: true }),
    operation("content", "GET /backend-api/estuary/content", CHATGPT,
      { personalOnly: true, aliases: ["/backend-api/estuary/content/"] }),
    operation("decryption_proxy", "GET /backend-api/estuary/decryption_proxy", CHATGPT, { personalOnly: true }),
    operation("encrypted_content", "GET /backend-api/estuary/public_content/enc/{id}", CHATGPT, { personalOnly: true }),
    operation("audio_translations", "POST /v1/audio/translations", OPENAI, { realTask: true }),
    operation("image_variations", "POST /v1/images/variations", OPENAI, { realTask: true }),
    operation("client_secrets", "POST /v1/realtime/client_secrets", OPENAI, { personalOnly: true }),
    ...personalBackendPlans(),
    operation("remote_socket", "WS /backend-api/wham/remote/control/server", CHATGPT,
      { personalOnly: true, upstreamCredential: "remote_token" }),
    operation("organization_messages", "GET /v1/organization-messages", OPENAI, { personalOnly: true }),
    operation("provider_usage", "GET /v1/usage/me", OPENAI, { personalOnly: true }),
    operation("turn_costs", "POST /v1/analytics/codex/turn-costs", CHATGPT_API, { personalOnly: true }),
    operation("cloud_models", "GET /v2/models", CODEX_CLOUD, { personalOnly: true }),
    operation("hangup", "POST /v1/realtime/calls/{call_id}/hangup", OPENAI,
      { ownedResource: { kind: "call", segment: "call_id" } })
  ];
  return plans.map(declared => bindProfile(PROVIDER_RELAY_PROFILES.codex, declared));
}

/** xAI API catalog reads and direct tasks that the Grok and xAI API surfaces declare identically. */
function xaiCatalogAndDirectTasks(): PlanOperation[] {
  return [
    operation("language_models", "GET /v1/language-models", XAI, { creditCharge: 0 }),
    operation("image_generation_models", "GET /v1/image-generation-models", XAI, { creditCharge: 0 }),
    operation("video_generation_models", "GET /v1/video-generation-models", XAI, { creditCharge: 0 }),
    operation("tts_voices", "GET /v1/tts/voices", XAI, { creditCharge: 0 }),
    operation("language_model", "GET /v1/language-models/{model_id}", XAI, { creditCharge: 0 }),
    operation("image_generation_model", "GET /v1/image-generation-models/{model_id}", XAI, { creditCharge: 0 }),
    operation("video_generation_model", "GET /v1/video-generation-models/{model_id}", XAI, { creditCharge: 0 }),
    operation("tts_voice", "GET /v1/tts/voices/{voice_id}", XAI, { creditCharge: 0 }),
    operation("chat_completions", "POST /v1/chat/completions", XAI, { realTask: true }),
    operation("tts", "POST /v1/tts", XAI, { realTask: true }),
    operation("stt", "POST /v1/stt", XAI, { realTask: true })
  ];
}

function grokPlans(): ExecutionPlan[] {
  const plans: PlanOperation[] = [
    operation("models", "GET /v1/models", GROK_CLI, { upstreamClientIdentity: "grok_build", creditCharge: 0 }),
    ...xaiCatalogAndDirectTasks(),
    operation("tokenize_text", "POST /v1/tokenize-text", XAI),
    operation("responses", "POST /v1/responses", GROK_CLI,
      { upstreamClientIdentity: "grok_build", usageObserver: "responses", realTask: true }),
    operation("images_generations", "POST /v1/images/generations", XAI,
      { usageObserver: "image", realTask: true, mediaCapability: "image_generation", bindsOutputFiles: true }),
    operation("images_edits", "POST /v1/images/edits", XAI,
      { usageObserver: "image", realTask: true, mediaCapability: "image_edit", bindsOutputFiles: true }),
    operation("videos_generations", "POST /v1/videos/generations", XAI,
      { mode: "video_start", usageObserver: "video", realTask: true, mediaCapability: "video_generation" }),
    operation("videos_edits", "POST /v1/videos/edits", XAI,
      { mode: "video_start", usageObserver: "video", realTask: true, mediaCapability: "video_edit" }),
    operation("videos_extensions", "POST /v1/videos/extensions", XAI,
      { mode: "video_start", usageObserver: "video", realTask: true, mediaCapability: "video_extension" }),
    operation("videos_poll", "GET /v1/videos/{request_id}", XAI, { mode: "video_poll", usageObserver: "video" }),
    operation("files_upload", "POST /v1/files", XAI, { mode: "file_upload" }),
    operation("files_metadata", "GET /v1/files/{file_id}", XAI, { mode: "file_owner" }),
    operation("files_content", "GET /v1/files/{file_id}/content", XAI, { mode: "file_owner" }),
    operation("files_delete", "DELETE /v1/files/{file_id}", XAI, { mode: "file_owner" })
  ];
  return plans.map(declared => bindProfile(PROVIDER_RELAY_PROFILES.grok, declared));
}

/**
 * The xAI API surface. Unobserved operations settle at response headers (the profile default);
 * an observed operation settles when its response body ends.
 */
function xaiPlans(): ExecutionPlan[] {
  const plans: PlanOperation[] = [
    operation("models", "GET /v1/models", XAI, { creditCharge: 0 }),
    operation("model", "GET /v1/models/{model_id}", XAI, { creditCharge: 0 }),
    ...xaiCatalogAndDirectTasks(),
    operation("tokenize_text", "POST /v1/tokenize-text", XAI, { realTask: true }),
    operation("chat_deferred_completion", "GET /v1/chat/deferred-completion/{request_id}", XAI),
    operation("responses", "POST /v1/responses", XAI, { usageObserver: "responses", terminalAt: "body", realTask: true }),
    operation("responses_compact", "POST /v1/responses/compact", XAI),
    operation("response", "GET /v1/responses/{response_id}", XAI),
    operation("response_delete", "DELETE /v1/responses/{response_id}", XAI),
    operation("images_generations", "POST /v1/images/generations", XAI,
      { usageObserver: "image", terminalAt: "body", realTask: true, mediaCapability: "image_generation" }),
    operation("images_edits", "POST /v1/images/edits", XAI,
      { usageObserver: "image", terminalAt: "body", realTask: true, mediaCapability: "image_edit" }),
    operation("videos_generations", "POST /v1/videos/generations", XAI,
      { usageObserver: "video", terminalAt: "body", realTask: true, mediaCapability: "video_generation" }),
    operation("videos_edits", "POST /v1/videos/edits", XAI,
      { usageObserver: "video", terminalAt: "body", realTask: true, mediaCapability: "video_edit" }),
    operation("videos_extensions", "POST /v1/videos/extensions", XAI,
      { usageObserver: "video", terminalAt: "body", realTask: true, mediaCapability: "video_extension" }),
    operation("video", "GET /v1/videos/{request_id}", XAI, { usageObserver: "video", terminalAt: "body" }),
    operation("files_upload", "POST /v1/files", XAI, { realTask: true }),
    operation("files_list", "GET /v1/files", XAI),
    operation("file", "GET /v1/files/{file_id}", XAI),
    operation("file_content", "GET /v1/files/{file_id}/content", XAI),
    operation("file_delete", "DELETE /v1/files/{file_id}", XAI),
    operation("custom_voices", "GET /v1/custom-voices", XAI, { creditCharge: 0 }),
    operation("batches", "GET /v1/batches", XAI),
    operation("batches_create", "POST /v1/batches", XAI),
    operation("batch", "GET /v1/batches/{batch_id}", XAI),
    operation("batch_requests", "GET /v1/batches/{batch_id}/requests", XAI),
    operation("batch_requests_add", "POST /v1/batches/{batch_id}/requests", XAI),
    operation("batch_results", "GET /v1/batches/{batch_id}/results", XAI),
    operation("batch_cancel", "POST /v1/batches/{batch_id}:cancel", XAI),
    operation("file_public_url", "POST /v1/files/{file_id}/public-url", XAI),
    operation("file_public_url_revoke", "POST /v1/files/{file_id}/public-url/revoke", XAI),
    operation("documents_search", "POST /v1/documents/search", XAI),
    operation("realtime_client_secrets", "POST /v1/realtime/client_secrets", XAI),
    operation("responses_websocket", "WS /v1/responses", XAI),
    operation("tts_websocket", "WS /v1/tts", XAI),
    operation("stt_websocket", "WS /v1/stt", XAI),
    operation("realtime_websocket", "WS /v1/realtime", XAI)
  ];
  return plans.map(declared => bindProfile(PROVIDER_RELAY_PROFILES.xai, declared));
}

export const EXECUTION_PLANS: readonly ExecutionPlan[] = [
  ...codexPlans(),
  ...grokPlans(),
  ...xaiPlans()
] as const;

const PLAN_BY_ID = new Map(EXECUTION_PLANS.map((plan) => [plan.id, plan]));
if (PLAN_BY_ID.size !== EXECUTION_PLANS.length) {
  throw new Error("Execution Plan ids must be unique");
}

/** Exact task-producing plans that can prove a client did real work. */
export const REAL_TASK_EXECUTION_PLAN_IDS: readonly string[] = EXECUTION_PLANS
  .filter((plan) => plan.realTask)
  .map((plan) => plan.id);

/** The plan with this id, or undefined for an id outside the catalog. */
export function executionPlanById(planId: string): ExecutionPlan | undefined {
  return PLAN_BY_ID.get(planId);
}

/** The cost basis of a recorded plan id. Every recorded id is a catalog plan. */
export function planCostBasis(planId: string): CostBasis {
  const plan = PLAN_BY_ID.get(planId);
  if (!plan) throw new Error(`Plan ${planId} is not in the catalog`);
  return plan.costBasis;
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
      && planPathMatches(plan, url.pathname)
    );
    return ws ?? null;
  }
  return plans.find((plan) =>
    plan.upgrade === undefined
    && plan.method === request.method
    && planPathMatches(plan, url.pathname)
  ) ?? null;
}

export function planPathMatches(plan: Pick<ExecutionPlan, "path" | "pattern">, pathname: string): boolean {
  return plan.pattern ? plan.pattern.test(pathname) : plan.path === pathname;
}
