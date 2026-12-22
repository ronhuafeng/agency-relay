import type {RuntimeProfileId} from "./profiles";
import type {RuntimeTransportError} from "./oauth";

// Feishu's hosted server negotiates this version during initialize.
const FEISHU_VERSION = "2025-03-26";
const versions = new Set(["2024-11-05", FEISHU_VERSION, "2025-06-18", "2025-11-25", "2026-07-28"]);
const authorizationErrors = ["invalid_token", "insufficient_scope", "access_denied", "runtime_capacity_exceeded", "temporarily_unavailable"] as const;
type AuthorizationError = typeof authorizationErrors[number];
type DiscoveryMethod = "initialize" | "tools/list";
type ToolOutcome = "result" | "tool_error" | "rpc_error";
const oauthErrors = ["invalid_request", "invalid_client_metadata", "invalid_client", "invalid_grant", "invalid_scope",
  "unauthorized_client", "unsupported_grant_type", "access_denied", "client_consent_limit", "temporarily_unavailable"] as const;
type OAuthError = typeof oauthErrors[number];
/** Why a Runtime OAuth step or bearer admission was refused. Fixed vocabulary, never peer input. */
export type RuntimeOAuthReason =
  | "request_invalid" | "metadata_invalid" | "rate_limited" | "capacity_reached" | "unavailable" | "browser_write_rejected"
  | "client_unknown" | "resource_unknown" | "authority_missing" | "authority_changed"
  | "transaction_unknown" | "browser_binding_mismatch" | "principal_changed" | "feishu_service_unreviewed" | "consent_limit"
  | "grant_unknown" | "family_ended" | "grant_revoked" | "grant_mismatch" | "grant_replayed" | "grant_rejected" | "scope_mismatch"
  | "token_unknown";
export type RuntimeOAuthStep = "register" | "authorize" | "consent" | "token";

export function mcpVersionSupported(version: string, connector: RuntimeProfileId): boolean {
  return versions.has(version) && (version !== FEISHU_VERSION || connector === "lark.doc");
}

export function mcpDiscoveryMethod(value: unknown): DiscoveryMethod | undefined {
  return value === "initialize" || value === "tools/list" ? value : undefined;
}

export function mcpAuthorizationError(value: unknown): AuthorizationError | "authorization_rejected" {
  return authorizationErrors.find(error => error === value) ?? "authorization_rejected";
}

export function logRuntimeMcp(fields: {
  connector: RuntimeProfileId;
  stage: "protocol" | "authorization" | "discovery" | "call";
  method?: DiscoveryMethod | "tools/call";
  protocol_version?: unknown;
  http_status: number;
  error?: RuntimeTransportError | AuthorizationError | "authorization_rejected";
  reason?: RuntimeOAuthReason;
  duration_ms?: number;
  tool_count?: number;
  tool?: string;
  terminal?: "completed" | "cancelled" | "error";
  request_bytes?: number;
  response_bytes?: number;
  headers_ms?: number;
  uat_http_status?: number;
  tat_http_status?: number;
  eligible_uat_tools?: number;
  eligible_tat_tools?: number;
  has_next_page?: boolean;
  rpc_outcome?: ToolOutcome;
}) {
  const {connector,stage,method,protocol_version,http_status,error,reason,duration_ms,tool_count,tool,terminal,
    request_bytes,response_bytes,headers_ms,uat_http_status,tat_http_status,eligible_uat_tools,eligible_tat_tools,
    has_next_page,rpc_outcome} = fields;
  const version = typeof protocol_version === "string" && versions.has(protocol_version) ? protocol_version : "unknown";
  // Only fixed metadata is emitted. Protocol values supplied by peers must pass the allowlist.
  console.log({event:"runtime_mcp",connector,stage,method,protocol_version:version,http_status,error,reason,duration_ms,tool_count,
    tool,terminal,request_bytes,response_bytes,headers_ms,uat_http_status,tat_http_status,eligible_uat_tools,eligible_tat_tools,
    has_next_page,rpc_outcome});
}

/** OAuth registration, authorization, consent and token outcomes under the same
 * `runtime_mcp` event. Codes, tokens, client IDs, redirect URIs and bodies are
 * never fields; the error and reason come from fixed vocabularies. */
export function logRuntimeOAuth(fields: {
  step: RuntimeOAuthStep;
  http_status: number;
  error?: unknown;
  reason?: RuntimeOAuthReason;
  connector?: RuntimeProfileId;
  grant_type?: unknown;
}) {
  const {step,http_status,reason,connector} = fields;
  const error: OAuthError | "oauth_rejected" | undefined =
    fields.error === undefined ? undefined : oauthErrors.find(value => value === fields.error) ?? "oauth_rejected";
  const grant_type = fields.grant_type === "authorization_code" || fields.grant_type === "refresh_token" ? fields.grant_type : undefined;
  console.log({event:"runtime_mcp",stage:"oauth",step,connector,http_status,error,reason,grant_type});
}
