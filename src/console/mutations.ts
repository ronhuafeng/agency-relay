import {createElement} from "react";
import {consoleDocument} from "./console-shell";
import {RuntimeToolsReview} from "./ui/pages/tool-services";
import {readLarkOpenApiDomains} from "../runtime/connectors/lark-doc/openapi";
import {readRuntimeInstallation,readRuntimeOperation} from "../runtime/installations";
import { setXaiAccess } from "../auth/xai-access";
import { type JsonObject, ownerInput, stringField, nullableStringField, creditPolicyField, requiredNonNegativeIntegerField, stringArrayField, requireConfirmation, operatorMutationContext, capabilitySourceField } from "../control/input";
import { tokenAuthority } from "../auth/token-authority-stub";
import { invalidRuntimeOperation } from "../runtime/installations";
import { readRuntimeForm, runtimeFormChange } from "./runtime-data";
import { commitRuntimeChange, type RuntimeChange } from "../runtime/control";
import {runtimeInstallations} from "../runtime/profiles";
import { readTokenResult, tokenResultFromThrown } from "../auth/token-result";
import { clearConsoleSessionCookie } from "../auth/console-session";
import { consoleError } from "./ui/messages";
import { commitHumanUser, commitUserEmail, commitUserRole, commitUserStatus, userRole, userStatus } from "../auth/principal";
import { commitServiceAccount, commitServiceName } from "../auth/service-accounts";
import { commitServiceOwner } from "../auth/service-delegation";
import { commitCredentialAdmission } from "../auth/credential-admission";
import { commitCredentialDefault, migrateCredentialBindings, MigrationRefused, disconnectCredential, retryCredentialCleanup } from "../auth/credential-defaults";
import { getCredential, sharedCredentialSource } from "../auth/credentials";
import { isCodeExchangeFailure } from "../auth/oauth";
import { memberHref } from "./member-href";
import { consoleResponse, consoleHtmlResponse, dashboardCredentialForMutation, consoleLifecycleOutcome, consoleUnknownOutcome } from "./dashboard";
import { type DashboardMutationFlash } from "./dashboard-data";
import type { AdminQuery, DashboardViewKey } from "./admin-location";
import { consoleResultPage, consoleReturnTarget } from "./return-target";
import { runtimeInstallationCommand } from "./runtime-location";
import { beginCredentialOAuth, completeCredentialOAuth, createCredential, refreshCredential, removeSurfaceCreditPolicy, setSurfaceCreditPolicy } from "../control/operator-mutations";
import { issueApiKey, replaceApiKey, revokeApiKey } from "../auth/api-keys";
import { replaceApiKeySurfaceCredential } from "../auth/bindings";
import { readCodexAccountSnapshot, unavailableCodexAccountSnapshot } from "../codex/account";
import { assertCurrentAdmin, type Actor } from "../auth/actor";
import { DailyUsagePlanExceedsAllowance, saveDailyUsageSettings } from "../codex/daily-usage";
import { getApiKeyById } from "../auth/access-store";
import { readPerson } from "./inventory";
import { personLabel } from "./format";
import { productAccessLabels } from "./client-setup";
import { type SurfaceCredentialSelection } from "../auth/bindings";
import { headerMediaType } from "../records";
import { HttpError, adminAuthRequired, credentialNotFound, methodNotAllowed, requiredTrimmedString } from "../errors";
import { type AppDependencies, type RequestContext } from "../types";
import { commitOrganizationCreditDefaults, type ExpectedCreditPolicy, type SurfaceCreditState } from "../auth/credits";
import { isSurfaceId, SURFACE_IDS, surfaceGrant, surfaceOf, type SurfaceGrant, type SurfaceId } from "../plans/execution-plans";
import { accountHref, adminHref, credentialHref, inventoryUrl } from "./ui/href";
import { CATALOG_ACTION, catalogMutation, type CatalogAction } from "./catalog-mutations";

/** The body of a console form post. The fields an endpoint declares as `lists` are
 * arrays however often they occur; any other field is one value, and repeating it
 * is rejected rather than resolved by position. */
export async function readFormObject(request: Request, lists: readonly string[]): Promise<JsonObject> {
  if (headerMediaType(request.headers.get("Content-Type")) !== "application/x-www-form-urlencoded") {
    throw new HttpError(415, "Submit this form as application/x-www-form-urlencoded.", "invalid_request_error", "form_body_required");
  }
  const body: JsonObject = {};
  for (const [key, value] of new URLSearchParams(await request.text())) {
    const existing = body[key];
    if (lists.includes(key)) body[key] = Array.isArray(existing) ? [...existing, value] : [value];
    else if (existing !== undefined) throw new HttpError(400, "Submit each form field once.", "invalid_request_error", "repeated_form_field");
    else body[key] = value;
  }
  return body;
}

function runtimeResult(change:RuntimeChange):string {
  if(change.action==="access")return change.state==="granted"?"已授予成员资格。":"已撤回成员资格。";
  return {configure:"服务配置已建立。",supply:"上游凭据已更新。",path:"服务路径已更新。",rename:"服务名称已更新。",tools:"工具设置已保存。",
    enable:"服务已启用。",disable:"服务已停用。",retire:"服务已退役。",recover:"未完成的凭据变更已处理。"}[change.action];
}

/** The task a tool-service form stands in, so a refused value is answered beside its form. */
function runtimeTask(action:string|undefined):AdminQuery["task"]|null {
  return action==="rename"?"tool-rename":action==="path"?"tool-path":action==="supply"?"tool-credential":null;
}

export async function routeConsoleUiMutation(
  request: Request,
  env: Env,
  url: URL,
  deps: AppDependencies,
  requestContext: RequestContext,
  admin: Actor
): Promise<Response> {
  if (request.method !== "POST") {
    throw methodNotAllowed();
  }
  // Dashboard writes require the console session, not the operator bearer.
  if (admin.actorKind !== "console") {
    throw adminAuthRequired();
  }

  const operator = operatorMutationContext(env, deps, admin);
  const installationId=runtimeInstallationCommand(url.pathname);
  if(installationId) {
    if(url.search)throw invalidRuntimeOperation();
    const feishu=runtimeInstallations(env).some(service=>service.id===installationId&&service.profile==="lark.doc");
    const {return:returnTo,...body}=await readRuntimeForm(request,feishu?128*1024:undefined);
    const section=body.action==="access"?"members":body.action==="tools"?"tools":undefined;
    const return_url=consoleResultPage(returnTo,"runtime",{installation:installationId,section},operator.now);
    let flash:DashboardMutationFlash;
    let status=200;
    try {
      const review=body.action==="tools"&&body.review==="1";
      if(review)delete body.review;
      const change=runtimeFormChange(body);
      if(review&&change.action==="tools") {
        const selected=change.names as string[];
        const domains=await readLarkOpenApiDomains();
        const installation=await readRuntimeInstallation(env,admin,installationId);
        if(installation.profile!=="lark.doc"||installation.phase!=="ready"||!installation.feishu_tools
          ||installation.state==="unconfigured"||installation.state==="retired"||String(installation.revision)!==body.expectedRevision) {
          throw new HttpError(409,"Read current tool settings.","invalid_request_error","runtime_changed");
        }
        const nonce=crypto.randomUUID();
        const main=createElement(RuntimeToolsReview,{installation,domains,selected,operationId:crypto.randomUUID()});
        return consoleHtmlResponse(consoleDocument({title:"确认工具变更 · Agency Relay",layout:"gate",nonce,main}),200,nonce);
      }
      await commitRuntimeChange(env,admin,installationId,change,operator.now);
      flash={kind:"runtime_changed",return_url,message:runtimeResult(change)};
    } catch(error) {
      if(error instanceof HttpError&&error.code==="runtime_changed") {
        // A browser can repeat a POST after losing the socket before the response headers, and a
        // staged change is refused after its first write: both leave a record of this operation,
        // which stays after another administrator's later change.
        const written=await readRuntimeOperation(env,admin,installationId,body.operationId??"").catch(()=>null);
        if(!written||written.length) {
          return consoleUnknownOutcome(return_url,"工具服务的变更结果尚未确认。请核对当前配置。","查看当前配置");
        }
        return dashboardAfterMutation(env, deps, url, admin, requestContext, {kind:"runtime_error",return_url,
          error_code:"runtime_changed",message:"配置或成员资格已变化。请核对当前状态后重新确认。"},409);
      }
      // Actor/revision rejection can occur after staging across D1 and the DO.
      // Only input validation is known not to have written; all other uncertain
      // outcomes require a GET, never an automatic repeat of this POST.
      if(!(error instanceof HttpError)||(error.status!==400&&error.code!=="runtime_path_taken")) {
        return consoleUnknownOutcome(return_url,"工具服务操作结果尚未确认。请重新打开页面读取当前状态。",body.action==="tools"?"查看当前配置":undefined);
      }
      status=error.status;flash={kind:"runtime_error",return_url:inventoryUrl(return_url,{task:runtimeTask(body.action)}),error_code:error.code ?? "unknown",message:error.code==="runtime_path_taken"?"此路径已被占用或保留。请使用其他路径。":"输入无效，请检查表单。"};
    }
    return dashboardAfterMutation(env, deps, url, admin, requestContext, flash,status);
  }
  const {return: returnField, ...body} = await readFormObject(request, ["clients", "key_ids", "default_surfaces"]);
  const returnTo = typeof returnField === "string" ? returnField : undefined;
  const catalogAction = CATALOG_ACTION.exec(url.pathname);
  if (catalogAction) {
    const return_url = consoleResultPage(returnTo, "catalog", {}, operator.now);
    const result = await catalogMutation(request, env, deps, admin, catalogAction[1] as CatalogAction, body, return_url);
    return result instanceof Response ? result : dashboardAfterMutation(env, deps, url, admin, requestContext, result.flash, result.status);
  }
  const afterMutation = (flash: DashboardMutationFlash, status = 200) => dashboardAfterMutation(env, deps, url, admin, requestContext, flash, status, returnTo);

  const credentialDefault = new RegExp(`^/admin/ui/credential-defaults/(${SURFACE_IDS.join("|")})$`).exec(url.pathname);
  const retirementTask = /^\/admin\/ui\/credentials\/([^/]+)\/(migrate|cleanup)$/.exec(url.pathname);
  if (credentialDefault || retirementTask) {
    const credentialId = retirementTask ? decodeURIComponent(retirementTask[1]!) : undefined;
    const source = credentialId === undefined ? undefined : await sharedCredentialSource(env, credentialId);
    if (source === null) throw credentialNotFound();
    const grant = credentialDefault ? surfaceGrant(credentialDefault[1] as SurfaceId) : undefined;
    const credentialActorValue = admin;
    try {
      requireConfirmation(body, "Credential change");
      let flash: DashboardMutationFlash;
      if (grant) {
        const id = requiredTrimmedString(body, "credential_id");
        await commitCredentialDefault(env, credentialActorValue, {surface_grant: grant, credential_id: id}, operator.now);
        flash = {kind:"credential_default",surface_grant:grant,credential_id:id};
      } else if (retirementTask![2] === "migrate") {
        const defaults = (stringArrayField(body,"default_surfaces") ?? []).map(value => {
          if (!isSurfaceId(value)) throw new HttpError(400,"Invalid surface","invalid_request_error","invalid_surface");
          return surfaceGrant(value);
        });
        const migration = await migrateCredentialBindings(env, credentialActorValue, {capability_source:source!,credential_id:credentialId!,replacement_credential_id:requiredTrimmedString(body,"replacement_credential_id"),key_ids:stringArrayField(body,"key_ids") ?? [],default_surfaces:defaults}, operator.now);
        flash = {kind:"credential_migrated",capability_source:source!,credential_id:credentialId!,bindings:migration.migrated_bindings,defaults:migration.migrated_defaults};
      } else {
        const completion = await retryCredentialCleanup(env,credentialActorValue,{capability_source:source!,credential_id:credentialId!},() => tokenAuthority(env, credentialId!).revoke(),operator.now);
        flash = {kind:"credential_cleanup",capability_source:source!,credential_id:credentialId!,token_cleanup:completion.token_cleanup};
      }
      return afterMutation(flash,200);
    } catch (error) {
      if (retirementTask?.[2] === "cleanup" && error instanceof HttpError && error.status === 403) {
        return consoleUnknownOutcome(credentialHref(source!, credentialId!));
      }
      if (!(error instanceof HttpError && error.code === "xai_access_denied")) {
        assertHtmlMutationError(error, [400, 409, 422]);
      }
      return afterMutation({kind:"credential_task_error",stale:staleForm(error),capability_source:source,credential_id:credentialId,surface_grant:grant,...consoleError(error.code),...(error instanceof MigrationRefused ? {message:migrationRefusal(error)} : {})},error.status);
    }
  }

  if (url.pathname === "/admin/ui/users") {
    const email = nullableStringField(body, "email") ?? "";
    try {
      const user = await commitHumanUser(env, admin, email, operator.now);
      return afterMutation({ kind: "user_created", user_id: user.id, email: user.email });
    } catch (error) {
      assertHtmlMutationError(error, [400, 409]);
      return afterMutation({
        kind: "user_create_error", email, ...consoleError(error.code)
      }, error.status);
    }
  }

  const ownerMatch = /^\/admin\/ui\/services\/([^/]+)\/owner$/.exec(url.pathname);
  if (ownerMatch) {
    const id = decodeURIComponent(ownerMatch[1]!);
    try {
      requireConfirmation(body,"Change service owner; credentials unchanged");
      await commitServiceOwner(env,admin,id,ownerInput(body),operator.now);
      return afterMutation({kind:"service_owner_changed",user_id:id},200);
    } catch (error) {
      assertHtmlMutationError(error, [400, 409]);
      return afterMutation({kind:"service_error",user_id:id,action:"owner",display_name:"",...consoleError(error.code)},error.status);
    }
  }
  const serviceMatch = /^\/admin\/ui\/services(?:\/([^/]+)\/name)?$/.exec(url.pathname);
  if (serviceMatch) {
    const id = serviceMatch[1] ? decodeURIComponent(serviceMatch[1]) : undefined;
    const action = id ? "rename" : "create";
    // Normalize only when committing so a rejected draft stays editable as typed.
    const displayName = typeof body.display_name === "string" ? body.display_name : "";
    try {
      const user = id ? await commitServiceName(env, admin, id, displayName, operator.now) : await commitServiceAccount(env, admin, displayName, operator.now);
      return afterMutation({ kind: "service_changed", user_id: user.id, action, display_name: user.display_name! }, 200);
    } catch (error) {
      assertHtmlMutationError(error, [400, 409]);
      return afterMutation({ kind: "service_error", user_id: id, action, display_name: displayName, ...consoleError(error.code) }, error.status);
    }
  }

  const createKey = url.pathname === "/admin/ui/keys";
  if (createKey) {
    const grants = formProductScopes(body);
    const created = await issueApiKey(env, admin, requiredTrimmedString(body, "user_id"), {
      name: body.name ?? "",
      grants,
      expires_at: dashboardKeyExpiry(body),
      credential_bindings: formCredentialBindings(body, grants)
    }, operator.now);
    return afterMutation({
      kind: "key_created",
      token: created.token,
      key_id: created.id,
      key_prefix: created.key_prefix,
      user_id: created.user_id,
      person: await accountLabel(env, created.user_id),
      grants: created.grants
    });
  }

  const replaceMatch = /^\/admin\/ui\/keys\/([^/]+)\/replace$/.exec(url.pathname);
  if (replaceMatch) {
    requireConfirmation(body, "Replace key");
    const keyId = decodeURIComponent(replaceMatch[1]);
    let result: Awaited<ReturnType<typeof replaceApiKey>>;
    try {
      result = await replaceApiKey(env, admin, null, keyId, dashboardKeyExpiry(body), operator.now);
    } catch (error) {
      if (!(error instanceof HttpError) || !["invalid_expires_at", "expiry_in_past", "expiry_too_far", "invalid_expires_at_utc"].includes(error.code ?? "")) throw error;
      const key = await getApiKeyById(env, keyId);
      if (!key) throw error;
      return afterMutation({kind:"key_replacement_error", key_id:keyId, user_id:key.user_id, ...consoleError(error.code)}, error.status);
    }
    return afterMutation({
      kind: "key_replacement_created",
      token: result.replacement.token,
      key_id: result.replacement.id,
      key_prefix: result.replacement.key_prefix,
      user_id: result.replacement.user_id,
      person: await accountLabel(env, result.replacement.user_id),
      grants: result.replacement.grants,
      previous_key_id: result.previous.id,
      previous_key_prefix: result.previous.key_prefix,
      old_key_remains_active: result.old_key_remains_active
    }, 200);
  }

  const bindingMatch = new RegExp(`^/admin/ui/keys/([^/]+)/credential-bindings/(${SURFACE_IDS.join("|")})$`).exec(url.pathname);
  if (bindingMatch) {
    const keyId = decodeURIComponent(bindingMatch[1]);
    const surface = bindingMatch[2] as SurfaceId;
    const result = await replaceApiKeySurfaceCredential(env, {
      api_key_id: keyId,
      surface_grant: surfaceGrant(surface),
      credential_id: requiredTrimmedString(body, "credential_id")
    }, admin, operator.now);
    return afterMutation({
      kind: "credential_binding",
      key_id: keyId,
      user_id: await keyOwner(env, keyId),
      surface_grant: result.surface_grant
    }, 200);
  }

  const revokeMatch = /^\/admin\/ui\/keys\/([^/]+)\/revoke$/.exec(url.pathname);
  if (revokeMatch) {
    requireConfirmation(body, "Revoke");
    const result = await revokeApiKey(env, admin, null, decodeURIComponent(revokeMatch[1]), operator.now);
    return afterMutation({
      kind: "key_revoked",
      key_id: result.id,
      user_id: await keyOwner(env, result.id),
      key_prefix: result.key_prefix,
      already_revoked: result.already_revoked
    }, 200);
  }

  const lifecycleMatch = /^\/admin\/ui\/users\/([^/]+)\/(role|email|status)$/.exec(url.pathname);
  if (lifecycleMatch) {
    requireConfirmation(body, "Member change");
    const userId = decodeURIComponent(lifecycleMatch[1]!);
    const action = lifecycleMatch[2]!;
    let flash: DashboardMutationFlash;
    try {
      if (action === "role") {
        const role = userRole(requiredTrimmedString(body, "role"));
        await commitUserRole(env, admin, userId, role, operator.now);
        flash = { kind: "user_role", user_id: userId, role };
      } else if (action === "email") {
        const changed = await commitUserEmail(env, admin, userId, requiredTrimmedString(body, "email"), operator.now);
        flash = { kind: "user_email", user_id: userId, email: changed.email, previous_email: changed.previous_email };
      } else {
        const status = userStatus(requiredTrimmedString(body, "status"));
        const changed = await commitUserStatus(env, admin, userId, status, operator.now);
        flash = { kind: "user_status", user_id: userId, person: personLabel(changed), status };
      }
    } catch (error) {
      assertHtmlMutationError(error, [400, 409]);
      return afterMutation({
        kind: "user_lifecycle_error", user_id: userId, action, email: stringField(body, "email") ?? "", ...consoleError(error.code)
      }, error.status);
    }
    if (userId === admin.userId && (action === "email" || (flash.kind === "user_status" && flash.status === "disabled"))) {
      return consoleLifecycleOutcome({ title: "账号已更新", href: "/login", label: "重新登录", cookie: clearConsoleSessionCookie(),
        message: action === "email" ? "邮箱已迁移，旧控制台会话已失效。请使用新邮箱重新登录。密钥和历史不变，撤销或更换密钥需单独操作。" : "账号已停用，旧控制台会话已失效。请联系其他管理员恢复账号后重新登录。" });
    }
    if (userId === admin.userId && flash.kind === "user_role" && flash.role === "user") {
      return consoleLifecycleOutcome({ title: "账号已更新", href: memberHref("keys"), label: "打开密钥与客户端", message: "你现在是普通成员，组织管理权限已结束。个人密钥、额度和历史不变。" });
    }
    return afterMutation(flash, 200);
  }

  if (url.pathname === "/admin/ui/credit-defaults") {
    requireConfirmation(body, "Default change");
    try {
      const defaults = await commitOrganizationCreditDefaults(env, admin, SURFACE_IDS.map(surface => ({
        surface_grant: surfaceGrant(surface), monthly_allowance:requiredNonNegativeIntegerField(body,surface),
        expected_monthly_allowance:requiredNonNegativeIntegerField(body,`expected_${surface}`)
      })), operator.now);
      return afterMutation({kind:"credit_default",defaults});
    } catch (error) {
      assertHtmlMutationError(error, [400, 409]);
      return afterMutation({kind:"credit_default_error",...consoleError(error.code)},error.status);
    }
  }

  const xaiAccess = /^\/admin\/ui\/users\/([^/]+)\/xai-access\/([^/]+)$/.exec(url.pathname);
  if (xaiAccess) {
    const userId = decodeURIComponent(xaiAccess[1]!);
    const credentialId = decodeURIComponent(xaiAccess[2]!);
    const target = accountHref(userId, "access");
    requireConfirmation(body, "xAI connection permission change");
    const action = stringField(body, "action");
    if (action !== "grant" && action !== "revoke") throw new HttpError(400, "Choose a permission action.", "invalid_request_error", "invalid_xai_access");
    const granted = action === "grant";
    const expectedRevision = requiredNonNegativeIntegerField(body, "expected_revision");
    const connection = await getCredential(env, "grok", credentialId);
    try {
      await setXaiAccess(env, admin, {user_id: userId, credential_id: credentialId, granted, expected_granted: !granted, expected_revision: expectedRevision}, operator.now);
    } catch (error) {
      if (error instanceof HttpError && error.code === "xai_access_changed") {
        return afterMutation({kind:"xai_access_error", user_id:userId, ...consoleError(error.code)}, error.status);
      }
      if (error instanceof HttpError && error.status === 403) throw error;
      return consoleUnknownOutcome(target, "xAI 访问权限的保存结果尚未确认。请重新读取这个账号的连接权限。");
    }
    return afterMutation({kind:"xai_access", user_id:userId, label:connection!.label, granted}, 200);
  }

  const userCreditMatch = new RegExp(`^/admin/ui/users/([^/]+)/credits/(${SURFACE_IDS.join("|")})$`).exec(url.pathname);
  if (userCreditMatch) {
    const userId = decodeURIComponent(userCreditMatch[1]);
    const surface = userCreditMatch[2] as SurfaceId;
    const creditPolicyPage = (state: Pick<SurfaceCreditState, "mode" | "monthly_allowance" | "source">) => afterMutation({
      kind: "credit_policy",
      user_id: userId,
      surface,
      mode: state.mode,
      monthly_allowance: state.monthly_allowance,
      source: state.source
    }, 200);
    const action = stringField(body, "action") ?? "set";
    if (action === "inherit") {
      requireConfirmation(body, "Credit removal");
      const removed = await removeSurfaceCreditPolicy(operator, { user_id: userId, surface, expected: expectedCreditPolicy(body) });
      return creditPolicyPage(removed.state);
    }
    requireConfirmation(body, "Credit change");
    const state = await setSurfaceCreditPolicy(operator, {
      user_id: userId,
      surface,
      ...creditPolicyField(body),
      expected: expectedCreditPolicy(body)
    });
    return creditPolicyPage(state);
  }

  // Dashboard credentials: creation, OAuth, refresh, admission, daily usage and disconnect.
  if (url.pathname === "/admin/ui/credentials") {
    const credential = await createCredential(operator, capabilitySourceField(body), { label: requiredTrimmedString(body, "label") });
    return afterMutation({
      kind: "credential_created", capability_source: credential.capability_source, credential_id: credential.id
    }, 200);
  }

  const credentialMatch = /^\/admin\/ui\/credentials\/([^/]+)\/(oauth\/start|oauth\/complete|refresh|logout|pause|resume|daily-usage)$/.exec(url.pathname);
  if (!credentialMatch) throw new HttpError(404, "Admin UI route not found", "invalid_request_error", "not_found");
  const credentialId = decodeURIComponent(credentialMatch[1]!);
  const action = credentialMatch[2]!;
  const source = await sharedCredentialSource(env, credentialId);
  // Admission and daily usage exist for ChatGPT credentials only.
  if (!source || (source !== "chatgpt" && ["pause", "resume", "daily-usage"].includes(action))) throw credentialNotFound();

  if (action === "daily-usage") {
    const actor = admin;
    let enabled: boolean;
    try {
      // The schedule form always carries its checkbox; a browser leaves an unchecked one out.
      const fields = body.action === "schedule" && body.enabled === undefined ? { ...body, enabled: "0" } : body;
      enabled = await saveDailyUsageSettings(env, deps.fetch, actor, credentialId, fields, deps.now, request.signal);
    } catch (error) {
      if (error instanceof HttpError && ([400, 409].includes(error.status) || error.code === "daily_usage_allowance_unavailable")) {
        await assertCurrentAdmin(env, actor);
        const message = error instanceof DailyUsagePlanExceedsAllowance
          ? `这次没有保存。到上游重置前计划使用 ${error.plannedPercent}%，上游当前剩余 ${error.remainingPercent}%。请调低每日比例。`
          : consoleError(error.code).message;
        return afterMutation({
          kind: "credential_task_error", stale: staleForm(error), capability_source: "chatgpt", credential_id: credentialId, section: "usage", message, error_code: error.code
        }, error.status);
      }
      if (error instanceof HttpError && error.status < 500) throw error;
      return consoleUnknownOutcome(credentialHref("chatgpt", credentialId, "usage"), "每日用量设置尚未确认。请打开连接查看当前设置。");
    }
    await assertCurrentAdmin(env, actor);
    return afterMutation({
      kind: "credential_daily_usage", capability_source: "chatgpt", credential_id: credentialId, inactive: body.action === "set-date" && !enabled
    }, 200);
  }

  if (action === "pause" || action === "resume") {
    const state = action === "pause" ? "paused" : "enabled";
    requireConfirmation(body, state === "paused" ? "Pause" : "Resume");
    const credential = await commitCredentialAdmission(env, admin, credentialId, state, operator.now);
    return afterMutation({
      kind: "credential_admission", capability_source: "chatgpt", credential_id: credential.id, admission_state: credential.admission_state
    }, 200);
  }

  if (action === "oauth/start") {
    const result = await beginCredentialOAuth(operator, source, credentialId, nullableStringField(body, "redirect_uri"));
    return afterMutation({
      kind: "credential_oauth_started",
      capability_source: source,
      credential_id: credentialId,
      session_id: result.session_id,
      authorize_url: result.authorize_url,
      redirect_uri: result.redirect_uri
    }, 200);
  }

  if (action === "oauth/complete") {
    requireConfirmation(body, "OAuth complete");
    try {
      await completeCredentialOAuth(operator, source, credentialId, {
        session_id: nullableStringField(body, "session_id"),
        state: nullableStringField(body, "state"),
        code: nullableStringField(body, "code"),
        callback_url: nullableStringField(body, "callback_url")
      });
    } catch (error) {
      if (!(error instanceof HttpError) || !isCodeExchangeFailure(error)) throw error;
      return afterMutation({kind: "credential_task_error", stale: false, capability_source: source, credential_id: credentialId, ...consoleError(error.code)}, error.status);
    }
    return afterMutation({
      kind: "credential_imported", capability_source: source, credential_id: credentialId
    }, 200);
  }

  if (action === "refresh") {
    requireConfirmation(body, "Refresh");
    try {
      await refreshCredential(operator, source, credentialId);
    } catch (error) {
      // A refresh outcome the token authority reports renders on the connection; other failures use the error page.
      const failure = tokenResultFromThrown(error);
      if (!failure) throw error;
      return afterMutation({
        kind: "credential_refresh_error", capability_source: source, credential_id: credentialId, ...consoleError(failure.code)
      }, failure.status);
    }
    return afterMutation({
      kind: "credential_refreshed", capability_source: source, credential_id: credentialId
    }, 200);
  }

  requireConfirmation(body, "Logout");
  let result: Awaited<ReturnType<typeof disconnectCredential>>;
  try { result = await disconnectCredential(env,admin,{capability_source:source,credential_id:credentialId,never_authorized:body.never_authorized === "1"},() => tokenAuthority(env, credentialId).revoke(),operator.now); }
  catch(error) {
    if (error instanceof HttpError && error.status === 403) return consoleUnknownOutcome(credentialHref(source, credentialId));
    throw error;
  }
  return afterMutation({
    kind: "credential_disconnected", capability_source: source, credential_id: credentialId, token_cleanup: result.token_cleanup
  }, 200);
}

/** What the form was filled in from changed or could not be read. Any other refusal is answered in the form on screen. */
function staleForm(error: HttpError): boolean {
  return error.status === 409 || error.status >= 500;
}

/** The page that shows each mutation result. A new result kind must name its page. */
const MUTATION_RESULT_VIEW: Record<DashboardMutationFlash["kind"], DashboardViewKey> = {
  runtime_changed: "runtime", runtime_error: "runtime", catalog_changed: "catalog", catalog_error: "catalog",
  credential_admission: "credentials", credential_cleanup: "credentials", credential_created: "credentials", credential_imported: "credentials", credential_refreshed: "credentials", credential_daily_usage: "credentials", credential_default: "credentials",
  credential_disconnected: "credentials", credential_migrated: "credentials", credential_oauth_started: "credentials",
  credential_refresh_error: "credentials", credential_task_error: "credentials",
  key_created: "people", key_replacement_created: "people",
  credit_default: "people", credit_default_error: "people",
  credential_binding: "people", key_replacement_error: "people", key_revoked: "people", credit_policy: "people",
  service_changed: "people", service_error: "people", service_owner_changed: "people",
  user_create_error: "people", user_created: "people", user_email: "people", user_lifecycle_error: "people", user_role: "people", user_status: "people",
  xai_access: "people", xai_access_error: "people"
};

/** The fields that name a result's object on its page, including the tab that holds the changed
 * region. A change to what a connection's head shows opens the default tab; an account's keeps its tab (accountPage). */
function mutationObject(flash: DashboardMutationFlash): AdminQuery {
  switch (flash.kind) {
    case "credit_default": case "credit_default_error": return {tab: "defaults"};
    case "service_error": return {person: flash.user_id, section: "access"};
    case "key_replacement_error": return {person: flash.user_id, key: flash.key_id, task: "configure-client"};
    case "key_revoked": case "credential_binding": return {person: flash.user_id, key: flash.key_id};
    case "xai_access": case "xai_access_error": case "service_owner_changed": return {person: flash.user_id, section: "access"};
    case "credential_daily_usage": return {credential: dashboardCredentialForMutation(flash) ?? undefined, section: "usage"};
    case "credential_task_error": return {credential: dashboardCredentialForMutation(flash) ?? undefined, section: flash.section};
    default: return "user_id" in flash ? {person: flash.user_id} : {credential: dashboardCredentialForMutation(flash) ?? undefined};
  }
}

/** A refused creation keeps the list it was opened from, with its filters, and opens its form again. */
function creationPage(returnTo: string | undefined, task: "add-person" | "add-service", now: Date): string {
  return inventoryUrl(consoleResultPage(returnTo, "people", {}, now), {task});
}

/** A change to what an account's head shows keeps the tab it was made from; a refused value opens its form again. */
function accountPage(returnTo: string | undefined, person: string, task: "change-email" | "rename-service" | null, now: Date): string {
  const target = returnTo && consoleReturnTarget(returnTo);
  const from = target ? new URL(target, "https://console.invalid").searchParams : null;
  const section = from?.get("view") === "people" && from.get("person") === person ? from.get("section") ?? undefined : undefined;
  return inventoryUrl(consoleResultPage(returnTo, "people", {person, section: section as AdminQuery["section"]}, now), {task});
}

async function dashboardAfterMutation(
  env: Env,
  deps: AppDependencies,
  url: URL,
  admin: Actor,
  requestContext: RequestContext,
  flash: DashboardMutationFlash,
  status = 200,
  returnTo?: string
): Promise<Response> {
  // Read after the write, so the page holds the change just made.
  const now = deps.now();
  // The result page: the form's `return` when it is the result object's own page, else that page.
  let page: string;
  if (flash.kind === "runtime_changed" || flash.kind === "runtime_error" || flash.kind === "catalog_changed" || flash.kind === "catalog_error") page = flash.return_url;
  else if (flash.kind === "key_created" || flash.kind === "key_replacement_created") {
    if (flash.kind === "key_replacement_created") {
      // The previous key's own page, without the task the replacement was submitted from.
      const previous = inventoryUrl(consoleResultPage(returnTo, "people", {person: flash.user_id, key: flash.previous_key_id, task: "configure-client"}, now), {task: null});
      flash = { ...flash, previous_key_url: previous, return_url: inventoryUrl(previous, {key: null, section: "keys"}) };
    }
    // A new key opens on its own page, where its one-time package is shown.
    page = adminHref("people", {person: flash.user_id, key: flash.key_id});
  } else if (flash.kind === "user_create_error") page = creationPage(returnTo, "add-person", now);
  else if (flash.kind === "service_error" && flash.action === "create") page = creationPage(returnTo, "add-service", now);
  else if (flash.kind === "user_role" || flash.kind === "user_email" || flash.kind === "user_status") page = accountPage(returnTo, flash.user_id, null, now);
  else if (flash.kind === "user_lifecycle_error") page = accountPage(returnTo, flash.user_id, flash.action === "email" ? "change-email" : null, now);
  else if (flash.kind === "service_changed" && flash.action === "rename") page = accountPage(returnTo, flash.user_id, null, now);
  else if (flash.kind === "service_error" && flash.action === "rename") page = accountPage(returnTo, flash.user_id!, "rename-service", now);
  else page = consoleResultPage(returnTo, MUTATION_RESULT_VIEW[flash.kind], mutationObject(flash), now);
  const pageUrl = new URL(page, url.origin);
  const response = await consoleResponse({
    env,
    url: pageUrl,
    identity: admin,
    now,
    requestId: requestContext.requestId,
    mutationFlash: flash,
    loadCodexAccount: async (credentialId) => {
      // Rendering a known refresh failure must not retry the provider operation.
      if (flash.kind === "credential_refresh_error") return unavailableCodexAccountSnapshot();
      try {
        const freshToken = readTokenResult(await tokenAuthority(env, credentialId).fresh());
        return await readCodexAccountSnapshot(deps.fetch, freshToken);
      } catch {
        return unavailableCodexAccountSnapshot();
      }
    }
  });
  return status === 200 ? response : new Response(response.body, { status, headers: response.headers });
}

/** Why a migration moved nothing, naming the selected items it refused when they can be named. */
function migrationRefusal(error: MigrationRefused): string {
  const accounts = [...new Set(error.keys.map(personLabel))];
  if (error.code === "xai_access_denied") return accounts.length
    ? `这次没有迁移任何项目。以下账号尚未获准使用替代连接的 xAI API：${accounts.join("、")}。请先在「成员与服务」授予权限，或不选它们的密钥。`
    : consoleError(error.code).message;
  const items = [...error.keys.map(key => `密钥「${key.name}」（${personLabel(key)}）`), ...error.defaults.map(surface => `${productAccessLabels([surface])[0]} 的新密钥默认连接`)];
  return items.length ? `这次没有迁移任何项目。以下项目已不再使用这条连接：${items.join("、")}。请重新选择。` : consoleError(error.code).message;
}

/** The account a key belongs to; a key that a command just changed exists. */
async function keyOwner(env: Env, keyId: string): Promise<string> {
  const key = await getApiKeyById(env, keyId);
  if (!key) throw new Error(`Key ${keyId} does not exist`);
  return key.user_id;
}

/** The visible label of an account a key was just issued to; accounts are never deleted. */
async function accountLabel(env: Env, userId: string): Promise<string> {
  const person = await readPerson(env, userId);
  if (!person) throw new Error(`Account ${userId} does not exist`);
  return personLabel(person);
}

/** The effective policy the allowance form was opened with. */
function expectedCreditPolicy(body: JsonObject): ExpectedCreditPolicy {
  const source = body.expected_source;
  if (source !== "personal" && source !== "organization") throw new HttpError(400, "Send the policy the form was opened with.", "invalid_request_error", "invalid_credit_policy");
  return { source, ...creditPolicyField({ mode: body.expected_mode, monthly_allowance: body.expected_monthly_allowance }) };
}

function formProductScopes(body: JsonObject): SurfaceGrant[] {
  return (stringArrayField(body, "clients") ?? []).map((clientId) => {
    if (!isSurfaceId(clientId)) {
      throw new HttpError(400, "Unknown client", "invalid_request_error", "invalid_clients");
    }
    return surfaceGrant(clientId);
  });
}

function formCredentialBindings(body: JsonObject, grants: readonly SurfaceGrant[]): SurfaceCredentialSelection[] {
  return grants.map(grant => ({ surface_grant: grant, credential_id: requiredTrimmedString(body, `${surfaceOf(grant)}_credential_id`) }));
}

/** The form's UTC expiry: absent keeps the issuance default, empty means none chosen. */
function dashboardKeyExpiry(body: JsonObject): string | null | undefined {
  if (!("expires_at_utc" in body)) return undefined;
  const invalid = () => new HttpError(400, "Choose a valid expiry date and time in UTC.", "invalid_request_error", "invalid_expires_at_utc");
  if (typeof body.expires_at_utc !== "string") throw invalid();
  const value = body.expires_at_utc.trim();
  if (!value) return null;
  const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!parts || value.startsWith("0000-")) throw invalid();
  const iso = `${parts[1]}:${parts[2] ?? "00"}.${(parts[3] ?? "").padEnd(3, "0")}Z`;
  const instant = new Date(iso);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString() !== iso) throw invalid();
  return iso;
}

function assertHtmlMutationError(error: unknown, statuses: readonly number[]): asserts error is HttpError {
  if (!(error instanceof HttpError) || !statuses.includes(error.status)) throw error;
}
