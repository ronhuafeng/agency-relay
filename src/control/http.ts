import { listXaiAccess, setXaiAccess } from "../auth/xai-access";
import { authorizeConsole } from "../console/http";
import { assertConsoleReadAuthority } from "../console/read-authority";
import { routeDashboardUiMutation } from "../console/mutations";
import { isDashboardRoute, wantsHtml, isAdminDashboardPage } from "../console/request";
import { commitLifecycle, ownerInput, publicService, publicCreditState, optionalOAuthStartBody, readJsonObject, capabilitySourceField, nullableStringField, creditPolicyField, requiredNonNegativeIntegerField, stringArrayField, credentialBindingsField, requireConfirmation, operatorMutationContext, hasQueryParams } from "./input";
import { tokenAuthority } from "../auth/token-authority-stub";
import { parseUsageQuery, MAX_USAGE_RANGE_DAYS } from "../usage/usage-query";
import { runtimeControlResponse } from "../runtime/control";
import { commitServiceOwner, readServiceOwner } from "../auth/service-delegation";
import { commitHumanUser } from "../auth/principal";
import { commitServiceAccount, commitServiceName } from "../auth/service-accounts";
import { commitCredentialAdmission } from "../auth/credential-admission";
import { disconnectCredential } from "../auth/credential-defaults";
import { routeConsoleLogin } from "../console/login";
import { readTokenResult } from "../auth/token-result";
import { credentialStatusResponse, credentialEventsResponse } from "../console/credential-status";
import { credentialControlResponse } from "./credential-control";

import { adminDashboardResponse, consoleReadFailure } from "../console/dashboard";
import { dashboardReadView } from "../console/admin-location";
import { ConsoleRead } from "../console/read-recovery";
import { consoleVersionedClientResponse, consoleStylesheetResponse } from "../console/app";
import { beginCredentialOAuth, completeCredentialOAuth, createCredential, importCredential, issueApiKey, refreshCredential, removeSurfaceCreditPolicy, revokeApiKey, setSurfaceCreditPolicy, setApiKeyCredentialBinding, setOrganizationCreditDefault } from "./operator-mutations";
import { readCodexAccountSnapshot, unavailableCodexAccountSnapshot } from "../codex/account";
import { cleanupRequestAudit, requestAuditRetentionDays, queryMediaUsageSummary, queryRequestAttemptState, queryUsageSummary, MEDIA_USAGE_ROW_FIELDS, USAGE_ROW_FIELDS } from "../usage/queries";
import { listCredentials, publicCredential, requireCredential, sharedCredentialSource } from "../auth/credentials";
import { getUser } from "../auth/access-store";
import { listApiKeySurfaceCredentials, type SurfaceCredentialSelection } from "../auth/bindings";
import { HttpError, adminRouteNotFound, credentialNotFound, jsonResponse, methodNotAllowed, requiredTrimmedString, serviceNotFound, userNotFound } from "../errors";
import { CODEX_API_HOSTNAME } from "../plans/execution-plans";
import { egressProxyReadiness } from "../egress/fetch";
import { type AppDependencies, type RequestContext } from "../types";
import { CREDIT_SURFACE_PATTERN, listOrganizationCreditDefaults, listSurfaceCreditStates, type CreditSurfaceId } from "../auth/credits";

const DAY_MS = 24 * 60 * 60 * 1000;

interface RequestAuditCleanupResult {
  deleted: number;
  retention_days: number;
  cutoff: string;
}

export async function routeAdmin(request: Request, env: Env, url: URL, deps: AppDependencies, requestContext: RequestContext): Promise<Response> {
  if (request.method === "GET" && url.hostname === env.ADMIN_DASHBOARD_HOST && wantsHtml(request)
    && (isAdminDashboardPage(url, env) || /^\/me\/service-accounts\/[^/]+$/.test(url.pathname))) {
    const read = new ConsoleRead(request.signal, dashboardReadView(url));
    try { return await dispatchAdmin(request, env, url, deps, requestContext, read); }
    catch (error) {
      // No previous page or principal may escape if the final authority read failed.
      if (error instanceof HttpError) throw error;
      read.failure("console_read_failed", error);
      return consoleReadFailure(url, read.id);
    }
  }
  return dispatchAdmin(request,env,url,deps,requestContext);
}

async function dispatchAdmin(request: Request, env: Env, url: URL, deps: AppDependencies, requestContext: RequestContext, read?: ConsoleRead): Promise<Response> {
  if (url.hostname === env.ADMIN_DASHBOARD_HOST && request.method === "GET" && url.search === "") {
    const asset = consoleVersionedClientResponse(url.pathname) ?? consoleStylesheetResponse(url.pathname);
    if (asset) return asset;
  }
  if (url.hostname === env.ADMIN_DASHBOARD_HOST) {
    const login = await routeConsoleLogin(request, env, url, deps, requestContext);
    if (login) return login;
  }
  const authorized = await authorizeConsole(request, env, url, requestContext, deps.now, deps.fetch, read);
  if (authorized instanceof Response) return authorized;
  const admin = authorized;
  if (["/admin/credential-status", "/admin/events/credentials"].includes(url.pathname)) {
    if (url.hostname !== env.ADMIN_DASHBOARD_HOST || request.method !== "GET" || admin.actorKind !== "console" || !admin.userId) {
      throw new HttpError(403, "Console administrator required", "authentication_error", "admin_required");
    }
    if (url.pathname === "/admin/events/credentials") return credentialEventsResponse(request, env);
    const response = await credentialStatusResponse(env, admin.userId, new Date(requestContext.startedAt));
    await assertConsoleReadAuthority(request, env, admin.userId, admin.email, "admin", admin.sessionEpoch, deps.now);
    return response;
  }
  const operator = operatorMutationContext(env, deps, admin);
  const runtimeResponse = await runtimeControlResponse(request, env, url, operator);
  if (runtimeResponse) return runtimeResponse;
  const credentialResponse = await credentialControlResponse(request, env, url, operator);
  if (credentialResponse) return credentialResponse;

  if (isAdminDashboardPage(url, env) && request.method === "GET") {
    const response = await adminDashboardResponse({
      unchangedRevision: request.headers.get("X-Console-Revision"),
      env,
      url,
      identity: admin,
      now: new Date(requestContext.startedAt),
      requestId: requestContext.requestId,
      loadCodexAccount: async (credentialId) => {
        try {
          const freshToken = readTokenResult(await tokenAuthority(env, "chatgpt", credentialId).fresh());
          return await readCodexAccountSnapshot(deps.fetch, freshToken, request.signal);
        } catch {
          return unavailableCodexAccountSnapshot();
        }
      }
    }, read);
    if (admin.actorKind === "console") await assertConsoleReadAuthority(request, env, admin.userId, admin.email, "admin", admin.sessionEpoch, deps.now, read);
    return response;
  }

  // Access Dashboard mutations (dashboard host only — allowlist).
  if (url.hostname === env.ADMIN_DASHBOARD_HOST && url.pathname.startsWith("/admin/ui/")) {
    return routeDashboardUiMutation(request, env, url, deps, requestContext, admin);
  }

  if (url.pathname === "/admin/users" && request.method === "POST") {
    const body = await readJsonObject(request);
    return jsonResponse({ user: await commitHumanUser(env, admin, body.email, operator.now) }, { status: 201 });
  }

  const userIdentityMatch = /^\/admin\/users\/([^/]+)$/.exec(url.pathname);
  if (userIdentityMatch && request.method === "GET") {
    const user = await getUser(env, decodeURIComponent(userIdentityMatch[1]!));
    if (!user) throw userNotFound();
    return jsonResponse({ user: { ...publicService(user), email: user.email } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (url.pathname === "/admin/services" && request.method === "POST") {
    const body = await readJsonObject(request);
    return jsonResponse({ user: await commitServiceAccount(env, admin, body.display_name, operator.now) }, { status: 201 });
  }
  const ownerMatch = /^\/admin\/services\/([^/]+)\/owner$/.exec(url.pathname);
  if (ownerMatch) {
    const id = decodeURIComponent(ownerMatch[1]!);
    if (request.method === "GET") {
      const user = await getUser(env,id);
      if (!user || user.account_kind !== "service") throw serviceNotFound();
      return jsonResponse({owner:await readServiceOwner(env,id)}, {headers:{"Cache-Control":"no-store"}});
    }
    if (request.method === "POST") {
      const body = await readJsonObject(request); requireConfirmation(body,"Change service owner; credentials unchanged");
      return jsonResponse({owner:await commitServiceOwner(env,admin,id,ownerInput(body),operator.now),credentials_unchanged:true});
    }
  }
  const serviceMatch = /^\/admin\/services\/([^/]+)(\/name)?$/.exec(url.pathname);
  if (serviceMatch) {
    const id = decodeURIComponent(serviceMatch[1]!);
    if (!serviceMatch[2] && request.method === "GET") {
      const user = await getUser(env, id);
      if (!user || user.account_kind !== "service") throw new HttpError(404, "Service not found", "invalid_request_error", "user_not_found");
      return jsonResponse({ user: publicService(user) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (request.method === "POST" && serviceMatch[2]) {
      const body = await readJsonObject(request);
      return jsonResponse({ user: publicService(await commitServiceName(env, admin, id, body.display_name, operator.now)) });
    }
  }

  const lifecycleMatch = /^\/admin\/users\/([^/]+)\/(role|status|email|admin-protection)$/.exec(url.pathname);
  if (lifecycleMatch && request.method === "POST") {
    return jsonResponse(await commitLifecycle(operator, decodeURIComponent(lifecycleMatch[1]!), lifecycleMatch[2]!, await readJsonObject(request)));
  }

  const createKeyMatch = /^\/admin\/users\/([^/]+)\/keys$/.exec(url.pathname);
  if (createKeyMatch && request.method === "POST") {
    const body = await readJsonObject(request);
    const issued = await issueApiKey(operator, {
      user_id: decodeURIComponent(createKeyMatch[1]),
      name: typeof body.name === "string" ? body.name : "",
      scopes: stringArrayField(body, "scopes") ?? [],
      expires_at: nullableStringField(body, "expires_at"),
      credential_bindings: "credential_bindings" in body ? credentialBindingsField(body) : undefined
    });
    return jsonResponse({
      api_key: issued.token,
      key: {
        id: issued.id,
        user_id: issued.user_id,
        key_prefix: issued.key_prefix,
        status: issued.status,
        scopes: JSON.stringify(issued.scopes),
        expires_at: issued.expires_at,
        last_used_at: issued.last_used_at,
        created_at: issued.created_at,
        revoked_at: issued.revoked_at
      }
    }, { status: 201 });
  }

  const revokeKeyMatch = /^\/admin\/keys\/([^/]+)$/.exec(url.pathname);
  if (revokeKeyMatch && request.method === "DELETE") {
    const keyId = decodeURIComponent(revokeKeyMatch[1]);
    return jsonResponse(await revokeApiKey(operator, keyId));
  }

  const xaiAccess = /^\/admin\/users\/([^/]+)\/xai-access(?:\/([^/]+))?$/.exec(url.pathname);
  if (xaiAccess) {
    const userId = decodeURIComponent(xaiAccess[1]!);
    if (!xaiAccess[2] && request.method === "GET") {
      return jsonResponse({connections: await listXaiAccess(env, userId)}, {headers: {"Cache-Control": "no-store"}});
    }
    if (xaiAccess[2] && request.method === "PUT") {
      const body = await readJsonObject(request);
      if (typeof body.granted !== "boolean" || typeof body.expected_granted !== "boolean" || !Number.isSafeInteger(body.expected_revision) || Number(body.expected_revision) < 0) {
        throw new HttpError(400, "Supply the expected and requested grant states.", "invalid_request_error", "invalid_xai_access");
      }
      await setXaiAccess(env, admin, {
        user_id: userId, credential_id: decodeURIComponent(xaiAccess[2]), granted: body.granted, expected_granted: body.expected_granted, expected_revision: Number(body.expected_revision)
      }, deps.now());
      return new Response(null, {status: 204});
    }
    throw methodNotAllowed();
  }

  const userCreditsMatch = new RegExp(`^/admin/users/([^/]+)/credits(?:/(${CREDIT_SURFACE_PATTERN}))?$`).exec(url.pathname);
  if (userCreditsMatch) {
    const userId = decodeURIComponent(userCreditsMatch[1]);
    const surface = userCreditsMatch[2] as CreditSurfaceId | undefined;
    if (!surface && request.method === "GET") {
      return jsonResponse({
        kind: "surface_credit_states",
        user_id: userId,
        period: "utc_month",
        states: (await listSurfaceCreditStates(env, deps.now(), userId)).map(publicCreditState)
      }, { headers: { "Cache-Control": "no-store" } });
    }
    if (surface && request.method === "PUT") {
      const body = await readJsonObject(request);
      const state = await setSurfaceCreditPolicy(operator, {
        user_id: userId,
        surface,
        ...creditPolicyField(body)
      });
      return jsonResponse({ kind: "surface_credit_state", state: publicCreditState(state) });
    }
    if (surface && request.method === "DELETE") {
      const removed = await removeSurfaceCreditPolicy(operator, { user_id: userId, surface });
      return jsonResponse({ deleted: removed.deleted, state: publicCreditState(removed.state) });
    }
    throw methodNotAllowed();
  }

  const creditDefaultMatch = new RegExp(`^/admin/credit-defaults(?:/(${CREDIT_SURFACE_PATTERN}))?$`).exec(url.pathname);
  if (creditDefaultMatch && !creditDefaultMatch[1] && request.method === "GET") {
    return jsonResponse({
      kind: "organization_credit_defaults",
      defaults: await listOrganizationCreditDefaults(env)
    }, { headers: { "Cache-Control": "no-store" } });
  }
  if (creditDefaultMatch?.[1] && request.method === "PUT") {
    const body = await readJsonObject(request);
    return jsonResponse(await setOrganizationCreditDefault(operator, {
      surface: creditDefaultMatch[1] as CreditSurfaceId,
      monthly_allowance: requiredNonNegativeIntegerField(body, "monthly_allowance")
    }));
  }

  if (url.pathname === "/admin/credentials" && request.method === "GET") {
    const credentials = await listCredentials(env);
    return jsonResponse(
      { credentials: credentials.map(publicCredential) },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (url.pathname === "/admin/credentials" && request.method === "POST") {
    const body = await readJsonObject(request);
    const credential = await createCredential(operator, capabilitySourceField(body), { label: requiredTrimmedString(body, "label") });
    return jsonResponse({ credential: publicCredential(credential) }, { status: 201 });
  }

  const credentialMatch = /^\/admin\/credentials\/([^/]+)(?:\/(refresh|import|oauth\/start|oauth\/complete|pause|resume))?$/.exec(url.pathname);
  if (credentialMatch) {
    const credentialId = decodeURIComponent(credentialMatch[1]!);
    const action = credentialMatch[2];
    const source = await sharedCredentialSource(env, credentialId);
    if (!source) throw credentialNotFound();
    if (!action && request.method === "GET") {
      return jsonResponse(
        { credential: publicCredential(await requireCredential(env, source, credentialId)) },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!action && request.method === "DELETE") {
      const outcome = await disconnectCredential(env, admin, { capability_source: source, credential_id: credentialId },
        () => tokenAuthority(env, source, credentialId).revoke(), operator.now);
      return jsonResponse({
        credential_id: credentialId,
        revoked: true,
        completion: outcome.completion,
        token_cleanup: outcome.token_cleanup,
        ...(outcome.recovery ? { recovery: outcome.recovery } : {})
      });
    }
    if ((action === "pause" || action === "resume") && request.method === "POST") {
      const body = await readJsonObject(request);
      requireConfirmation(body, action === "pause" ? "Pause" : "Resume");
      const credential = await commitCredentialAdmission(env, admin, credentialId, action === "pause" ? "paused" : "enabled", operator.now);
      return jsonResponse({ credential: publicCredential(credential) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "refresh" && request.method === "POST") {
      const result = await refreshCredential(operator, source, credentialId);
      return jsonResponse({ credential: publicCredential(result.credential), diagnostics: result.diagnostics });
    }
    if (action === "import" && request.method === "POST") {
      const body = await readJsonObject(request);
      const result = await importCredential(operator, source, credentialId, {
        session: nullableStringField(body, "session"),
        content: nullableStringField(body, "content"),
        access_token: nullableStringField(body, "access_token"),
        refresh_token: nullableStringField(body, "refresh_token"),
        id_token: nullableStringField(body, "id_token"),
        oidc_issuer: nullableStringField(body, "oidc_issuer"),
        oidc_client_id: nullableStringField(body, "oidc_client_id"),
        expires_at: nullableStringField(body, "expires_at"),
        upstream_account_id: nullableStringField(body, "upstream_account_id"),
        email: nullableStringField(body, "email")
      });
      return jsonResponse({ credential: publicCredential(result.credential), diagnostics: result.diagnostics }, { status: 201 });
    }
    if (action === "oauth/start" && request.method === "POST") {
      const body = await optionalOAuthStartBody(request);
      return jsonResponse(await beginCredentialOAuth(operator, source, credentialId, nullableStringField(body, "redirect_uri")));
    }
    if (action === "oauth/complete" && request.method === "POST") {
      const body = await readJsonObject(request);
      const result = await completeCredentialOAuth(operator, source, credentialId, {
        session_id: nullableStringField(body, "session_id"),
        state: nullableStringField(body, "state"),
        code: nullableStringField(body, "code"),
        callback_url: nullableStringField(body, "callback_url")
      });
      return jsonResponse({
        credential: publicCredential(result.credential),
        diagnostics: { refresh_available: result.refresh_available, secrets_echoed: false }
      }, { status: 201 });
    }
    throw methodNotAllowed();
  }

  const keyBindingsMatch = new RegExp(`^/admin/keys/([^/]+)/credential-bindings(?:/(${CREDIT_SURFACE_PATTERN}))?$`).exec(url.pathname);
  if (keyBindingsMatch) {
    const keyId = decodeURIComponent(keyBindingsMatch[1]);
    const surfaceId = keyBindingsMatch[2];
    if (!surfaceId && request.method === "GET") {
      return jsonResponse({ bindings: await listApiKeySurfaceCredentials(env, keyId) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (surfaceId && request.method === "PUT") {
      const body = await readJsonObject(request);
      const binding = await setApiKeyCredentialBinding(operator, {
        api_key_id: keyId,
        surface_grant: `surface:${surfaceId}` as SurfaceCredentialSelection["surface_grant"],
        credential_id: requiredTrimmedString(body, "credential_id")
      });
      return jsonResponse({ binding });
    }
    throw methodNotAllowed();
  }

  if (url.pathname === "/admin/usage" && request.method === "GET") {
    return routeAdminUsage(env, url);
  }

  if (url.pathname === "/admin/request-state" && request.method === "GET") {
    return routeAdminRequestState(env);
  }

  if (url.pathname === "/admin/readiness" && request.method === "GET") {
    return routeAdminReadiness(env, deps);
  }

  if (url.pathname === "/admin/request-audit/cleanup" && request.method === "POST") {
    return jsonResponse(await runRequestAuditCleanup(env, deps));
  }

  throw adminRouteNotFound();
}

export function isAdminSurface(request: Request, url: URL, env: Env): boolean {
  if (url.hostname === CODEX_API_HOSTNAME) {
    return url.pathname.startsWith("/admin/");
  }
  return isDashboardRoute(request, url, env);
}

async function routeAdminUsage(env: Env, url: URL): Promise<Response> {
  if (!hasQueryParams(url)) {
    return jsonResponse(usageQueryGuide(), { headers: { "Cache-Control": "no-store" } });
  }

  const parsed = parseUsageQuery(url, {allowCredential: true});
  try {
    const query = {
      mode: parsed.mode,
      byCredential: parsed.byCredential,
      day: parsed.filters.day,
      from: parsed.filters.from,
      to: parsed.filters.to,
      user_id: parsed.filters.user_id,
      plan_id: parsed.filters.plan_id,
      q: parsed.filters.q,
      limit: parsed.filters.limit
    };
    const [summary, media] = await Promise.all([queryUsageSummary(env, {
      ...query,
      response_model: parsed.filters.response_model,
    }), queryMediaUsageSummary(env, query)]);
    return jsonResponse({
      kind: "usage_summary",
      source: ["usage_daily", "media_usage_daily"],
      timezone: "UTC",
      granularity: parsed.byCredential ? "user_plan_model_credential" : "user_plan_model",
      filters: parsed.filters,
      totals: summary.totals,
      rows: summary.rows,
      media_totals: media.totals,
      media_rows: media.rows
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (isUsageSchemaUnavailableError(error)) {
      throw new HttpError(503, "Usage summary schema is unavailable", "server_error", "usage_schema_unavailable");
    }
    throw error;
  }
}

async function routeAdminRequestState(env: Env): Promise<Response> {
  const routes = await queryRequestAttemptState(env);
  return jsonResponse({
    kind: "system_request_attempt_state",
    source: "request_audit",
    timezone: "UTC",
    routes
  }, { headers: { "Cache-Control": "no-store" } });
}

/** Reports what this Worker is bound to. It never calls a provider. */
async function routeAdminReadiness(env: Env, deps: AppDependencies): Promise<Response> {
  const database = await env.DB.prepare("SELECT 1 AS ok").first().then(() => "available" as const, () => "unavailable" as const);
  const tokenAuthority = env.TOKEN_AUTHORITY ? "available" as const : "unavailable" as const;
  const egressProxy = egressProxyReadiness(env);
  return jsonResponse({
    kind: "readiness",
    generated_at: deps.now().toISOString(),
    database,
    token_authority_binding: tokenAuthority,
    egress_proxy: egressProxy,
    production_ready: database === "available" && tokenAuthority === "available" && egressProxy === "configured"
  }, { headers: { "Cache-Control": "no-store" } });
}

function usageQueryGuide() {
  return {
    kind: "usage_query_guide",
    source: ["usage_daily", "media_usage_daily"],
    timezone: "UTC",
    granularity: "user_plan_model",
    query_required: true,
    query_modes: [
      "/admin/usage?scope=all&limit=100",
      "/admin/usage?day=2026-07-07&limit=100",
      "/admin/usage?from=2026-07-01&to=2026-07-07&limit=100"
    ],
    params: {
      scope: ["all"],
      day: "YYYY-MM-DD",
      from: "YYYY-MM-DD",
      to: "YYYY-MM-DD",
      user_id: "optional string",
      plan_id: "optional exact execution plan id",
      response_model: "optional string",
      q: "optional literal person or Responses model search, at most 256 characters",
      limit: "required integer, 1..1000"
    },
    row_schema: USAGE_ROW_FIELDS,
    media_row_schema: MEDIA_USAGE_ROW_FIELDS,
    notes: [
      "数据查询必须指定查询方式。",
      `显式 from/to 区间最多 ${MAX_USAGE_RANGE_DAYS} 个 UTC 日（含首尾）；更长历史可显式使用 scope=all 或拆分区间。`,
      "模型响应记录按账号、路由和 response_model 分组。",
      "媒体记录按账号、路由和 capability 分组。",
      "response_model 只过滤模型响应记录。媒体记录使用其余适用的过滤条件。",
      "total_tokens 已经是合计。",
      "cached_input_tokens 是 input_tokens 的一部分。",
      "测量次数为 0 时，数值 0 表示未知，不是观察到的 0。",
      "服务商费用是服务商计划中的暂定计量，不是已结算的收费或发票。"
    ]
  };
}

async function runRequestAuditCleanup(env: Env, deps: AppDependencies): Promise<RequestAuditCleanupResult> {
  const retentionDays = requestAuditRetentionDays(env.REQUEST_AUDIT_RETENTION_DAYS);
  const cutoff = new Date(deps.now().getTime() - retentionDays * DAY_MS).toISOString();
  const deleted = await cleanupRequestAudit(env, cutoff);
  return {
    deleted,
    retention_days: retentionDays,
    cutoff
  };
}

function isUsageSchemaUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /usage_daily|users/i.test(message) && /no such table|no such column|SQLITE_ERROR|D1_ERROR/i.test(message);
}
