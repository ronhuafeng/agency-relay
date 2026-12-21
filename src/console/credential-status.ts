import { HttpError, jsonResponse } from "../errors";
import { consoleCookieToken } from "../auth/console-session";
import { bytesToHex, hmacSha256Hex } from "../crypto";
import { credentialEvents } from "../auth/credential-notifications";
import type { CredentialStatus } from "../auth/credential-policy";
import { actionsForState, operatorHintForState, projectStoredState, humanStatusLabel, statusToneForState } from "./auth-management";

export async function credentialStatusResponse(env: Env, actorId: string, now: Date): Promise<Response> {
  const result = await env.DB.prepare(`
    SELECT capability_source || ':' || id AS key, status, expires_at, last_refresh_at,
      CASE capability_source WHEN 'chatgpt' THEN admission_state END AS admission_state
    FROM credentials WHERE kind = 'shared' ORDER BY key LIMIT 1001
  `).all<{ key: string; status: CredentialStatus; expires_at: string | null; last_refresh_at: string | null; admission_state: "enabled" | "paused" | null }>();
  if (!result.success || result.results.length > 1000) throw new HttpError(503, "Credential status unavailable", "server_error", "credential_status_unavailable");
  const credentials = result.results.map(row => {
    const state = projectStoredState(row.status, row.expires_at, now.getTime());
    return { key: row.key, state, refreshable: actionsForState(state).primaryActions.includes("refresh"), admissionState: row.admission_state, statusLabel: humanStatusLabel(state), tone: statusToneForState(state), hint: operatorHintForState(state), expiresAt: row.expires_at, lastRefreshAt: row.last_refresh_at };
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(credentials)));
  const revision = bytesToHex(new Uint8Array(digest));
  return jsonResponse({ actorId, credentials, revision }, { headers: { "Cache-Control": "no-store" } });
}

export async function credentialEventsResponse(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== new URL(request.url).origin || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    throw new HttpError(403, "Same-origin WebSocket required", "authentication_error", "credential_events_denied");
  }
  const token = consoleCookieToken(request);
  if (!token) throw new HttpError(403, "Console session required", "authentication_error", "admin_auth_required");
  if (!env.CREDENTIAL_EVENTS) throw new HttpError(503, "Notifications unavailable", "server_error", "credential_events_unavailable");
  const sessionHash = await hmacSha256Hex(env.API_KEY_HASH_PEPPER, token);
  return credentialEvents(env).fetch(new Request("https://credential-events.internal/", {
    headers: { Upgrade: "websocket", "X-Agency-Session-Hash": sessionHash }
  }));
}
