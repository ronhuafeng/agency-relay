import {createElement} from "react";
import {consoleDocument} from "./console-shell";
import {RuntimeToolsReview} from "./ui/pages/runtime";
import {readLarkOpenApiDomains} from "../runtime/connectors/lark-doc/openapi";
import {readRuntimeInstallation} from "../runtime/installations";
import { setXaiAccess } from "../auth/xai-access";
import { type JsonObject, ownerInput, readFormObject, stringField, nullableStringField, creditPolicyField, requiredNonNegativeIntegerField, stringArrayField, requireConfirmation, operatorMutationContext, capabilitySourceField } from "../control/input";
import { tokenAuthority } from "../auth/token-authority-stub";
import { invalidRuntimeOperation } from "../runtime/installations";
import { readRuntimeForm, mutateRuntimeInstallation, runtimeToolNames } from "../runtime/console";
import {runtimeInstallations} from "../runtime/profiles";
import { isDashboardPageToken } from "./dashboard-page";
import { readTokenResult } from "../auth/token-result";
import { clearConsoleSessionCookie } from "../auth/console-session";
import { consoleError } from "./ui/messages";
import { commitHumanUser, commitUserEmail, commitUserRole, commitUserStatus, userRole, userStatus } from "../auth/principal";
import { commitServiceAccount, commitServiceName } from "../auth/service-accounts";
import { commitServiceOwner } from "../auth/service-delegation";
import { commitCredentialAdmission } from "../auth/credential-admission";
import { commitCredentialDefault, migrateCredentialBindings, disconnectCredential, retryCredentialCleanup, type OrganizationSurface } from "../auth/credential-defaults";
import { sharedCredentialSource } from "../auth/credentials";
import { adminDashboardResponse, consoleHtmlResponse, dashboardCredentialForMutation, dashboardKeyReturnUrl, dashboardPersonReturnUrl, consoleLifecycleOutcome, consoleUnknownOutcome } from "./dashboard";
import { type DashboardMutationFlash } from "./dashboard-data";
import type { AdminQuery, DashboardViewKey } from "./admin-location";
import { beginCredentialOAuth, completeCredentialOAuth, createCredential, issueApiKey, issueReplacementApiKey, refreshCredential, removeSurfaceCreditPolicy, revokeApiKey, setSurfaceCreditPolicy, setApiKeyCredentialBinding } from "../control/operator-mutations";
import { PRODUCT_ACCESS } from "./client-setup";
import { readCodexAccountSnapshot, unavailableCodexAccountSnapshot } from "../codex/account";
import { assertCurrentAdmin, type Actor } from "../auth/actor";
import { DailyUsagePlanExceedsAllowance, saveDailyUsageSettings } from "../codex/daily-usage";
import { getUser, getApiKeyById } from "../auth/access-store";
import { type SurfaceCredentialSelection } from "../auth/bindings";
import { HttpError, adminAuthRequired, credentialNotFound, methodNotAllowed, requiredTrimmedString } from "../errors";
import { type AppDependencies, type RequestContext } from "../types";
import { CREDIT_SURFACE_IDS, CREDIT_SURFACE_PATTERN, isCreditSurfaceId, commitOrganizationCreditDefaults, surfaceGrantForCreditId, type CreditSurfaceId, type SurfaceCreditState } from "../auth/credits";
import { adminHref, credentialHref, inventoryUrl, runtimeAdminHref } from "./ui/href";
import { CATALOG_ACTION, catalogMutation, type CatalogAction } from "./catalog-mutations";

export async function routeDashboardUiMutation(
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
  const runtime=/^\/admin\/ui\/runtime-installations\/([a-z][a-z0-9-]{0,63})$/.exec(url.pathname);
  if(runtime) {
    if(url.search)throw invalidRuntimeOperation();
    const feishu=runtimeInstallations(env).some(service=>service.id===runtime[1]&&service.profile==="lark.doc");
    const body=await readRuntimeForm(request,feishu?128*1024:undefined);
    const section=body.action==="access"?"members":body.action==="tools"?"tools":"settings";
    let search="";
    let page=1;
    if(section==="members") {
      const {returnSearch,returnPage}=body;
      search=returnSearch&&returnSearch.length<=256&&!/[\u0000-\u001f\u007f]/.test(returnSearch)?returnSearch.trim():"";
      page=returnPage&&isDashboardPageToken(returnPage)?Number(returnPage):1;
      delete body.returnSearch;
      delete body.returnPage;
    }
    const return_url=runtimeAdminHref(runtime[1],section,search,page);
    let flash:DashboardMutationFlash;
    let status=200;
    try {
      if(body.action==="tools"&&body.review==="1") {
        delete body.review;
        const selected=runtimeToolNames(body);
        const domains=await readLarkOpenApiDomains();
        const installation=await readRuntimeInstallation(env,admin,runtime[1]!);
        if(installation.profile!=="lark.doc"||installation.phase!=="ready"||!installation.feishu_tools
          ||installation.state==="unconfigured"||installation.state==="retired"||String(installation.revision)!==body.expectedRevision) {
          throw new HttpError(409,"Read current tool settings.","invalid_request_error","runtime_changed");
        }
        const nonce=crypto.randomUUID();
        const main=createElement(RuntimeToolsReview,{installation,domains,selected,operationId:crypto.randomUUID()});
        return consoleHtmlResponse(consoleDocument({title:"确认工具变更 · Agency Relay",nonce,main}),200,nonce);
      }
      await mutateRuntimeInstallation(env,admin,runtime[1]!,body,operator.now);
      flash={kind:"runtime_changed",return_url,message:"工具服务已更新。"};
    } catch(error) {
      if(body.action==="tools"&&error instanceof HttpError&&error.code==="runtime_changed") {
        // A browser can repeat a POST after losing the socket before the response headers.
        const current=await readRuntimeInstallation(env,admin,runtime[1]!).catch(()=>null);
        if(!current||current.operation_id===body.operationId) {
          return consoleUnknownOutcome(return_url,"这次工具变更结果尚未确认。请读取当前配置，核对开放的工具。","查看当前配置");
        }
        return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,{kind:"runtime_error",return_url,
          error_code:"runtime_changed",message:"服务配置版本已变化。请核对当前工具选择后重新确认。"},409);
      }
      // Actor/revision rejection can occur after staging across D1 and the DO.
      // Only input validation is known not to have written; all other uncertain
      // outcomes require a GET, never an automatic repeat of this POST.
      if(!(error instanceof HttpError)||(error.status!==400&&error.code!=="runtime_path_taken")) {
        return consoleUnknownOutcome(return_url,"工具服务操作结果尚未确认。请重新打开页面读取当前状态。",body.action==="tools"?"查看当前配置":undefined);
      }
      status=error.status;flash={kind:"runtime_error",return_url,error_code:error.code ?? "unknown",message:error.code==="runtime_path_taken"?"此路径已被占用或保留。请使用其他路径。":"输入无效，请检查表单。"};
    }
    return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,flash,status);
  }
  const body = await readFormObject(request, ["clients", "key_ids", "default_surfaces"]);
  const catalogAction = CATALOG_ACTION.exec(url.pathname);
  if (catalogAction) {
    const result = await catalogMutation(request, env, deps, admin, catalogAction[1] as CatalogAction, body);
    return result instanceof Response ? result : dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, result.flash, result.status);
  }

  const credentialDefault = new RegExp(`^/admin/ui/credential-defaults/(${CREDIT_SURFACE_PATTERN})$`).exec(url.pathname);
  const retirementTask = /^\/admin\/ui\/credentials\/([^/]+)\/(migrate|cleanup)$/.exec(url.pathname);
  if (credentialDefault || retirementTask) {
    const credentialId = retirementTask ? decodeURIComponent(retirementTask[1]!) : undefined;
    const source = credentialId === undefined ? undefined : await sharedCredentialSource(env, credentialId);
    if (source === null) throw credentialNotFound();
    const surface = credentialDefault?.[1];
    const grant = surface ? `surface:${surface}` as OrganizationSurface : undefined;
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
          if (!isCreditSurfaceId(value)) throw new HttpError(400,"Invalid surface","invalid_request_error","invalid_surface");
          return `surface:${value}` as OrganizationSurface;
        });
        const migration = await migrateCredentialBindings(env, credentialActorValue, {capability_source:source!,credential_id:credentialId!,replacement_credential_id:requiredTrimmedString(body,"replacement_credential_id"),key_ids:stringArrayField(body,"key_ids") ?? [],default_surfaces:defaults}, operator.now);
        flash = {kind:"credential_migrated",capability_source:source!,credential_id:credentialId!,bindings:migration.migrated_bindings,defaults:migration.migrated_defaults};
      } else {
        const completion = await retryCredentialCleanup(env,credentialActorValue,{capability_source:source!,credential_id:credentialId!},() => tokenAuthority(env, credentialId!).revoke(),operator.now);
        flash = {kind:"credential_cleanup",capability_source:source!,credential_id:credentialId!,token_cleanup:completion.token_cleanup};
      }
      return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,flash,200,undefined,...mutationReturn(body));
    } catch (error) {
      if (retirementTask?.[2] === "cleanup" && error instanceof HttpError && error.status === 403) {
        return consoleUnknownOutcome(credentialHref(source!, credentialId!));
      }
      if (!(error instanceof HttpError && error.code === "xai_access_denied")) {
        assertHtmlMutationError(error, [400, 409, 422]);
      }
      return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,{kind:"credential_task_error",capability_source:source,credential_id:credentialId,surface_grant:grant,...consoleError(error.code)},error.status,undefined,...mutationReturn(body));
    }
  }

  if (url.pathname === "/admin/ui/users") {
    const email = nullableStringField(body, "email") ?? "";
    try {
      const user = await commitHumanUser(env, admin, email, operator.now);
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, { kind: "user_created", user_id: user.id, email: user.email });
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) {
        return consoleLifecycleOutcome({ rejected: true, next:"login", label: "重新登录", message: "你的登录身份或管理员权限已改变，这次添加成员没有执行。请重新登录并查看当前状态。" });
      }
      assertHtmlMutationError(error, [400, 409]);
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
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
      return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,{kind:"service_owner_changed",user_id:id},200,stringField(body,"person_return"));
    } catch (error) {
      assertHtmlMutationError(error, [400, 403, 409]);
      return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,{kind:"service_error",user_id:id,action:"owner",display_name:"",...consoleError(error.code)},error.status,stringField(body,"person_return"));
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
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, { kind: "service_changed", user_id: user.id, action, display_name: user.display_name! }, 200, stringField(body, "person_return"));
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) return consoleLifecycleOutcome({ rejected: true, next:"login", label: "重新登录", message: "管理员身份已改变，这次服务账号操作没有执行。请重新登录后查看当前状态。" });
      assertHtmlMutationError(error, [400, 409]);
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, { kind: "service_error", user_id: id, action, display_name: displayName, ...consoleError(error.code) }, error.status, stringField(body, "person_return"));
    }
  }

  const createKey = url.pathname === "/admin/ui/keys";
  if (createKey) {
    const grants = formProductScopes(body);
    const created = await issueApiKey(operator, {
      user_id: requiredTrimmedString(body, "user_id"),
      name: typeof body.name === "string" ? body.name : "",
      grants,
      expires_at: dashboardKeyExpiry(body),
      credential_bindings: formCredentialBindings(body, grants)
    });
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "key_created",
      token: created.token,
      key_id: created.id,
      key_prefix: created.key_prefix,
      user_id: created.user_id,
      email: (await getUser(env, created.user_id))?.email ?? null,
      scopes: created.scopes
    });
  }

  const replaceMatch = /^\/admin\/ui\/keys\/([^/]+)\/replace$/.exec(url.pathname);
  if (replaceMatch) {
    requireConfirmation(body, "Replace key");
    const keyId = decodeURIComponent(replaceMatch[1]);
    let result: Awaited<ReturnType<typeof issueReplacementApiKey>>;
    try {
      result = await issueReplacementApiKey(operator, keyId, dashboardKeyExpiry(body));
    } catch (error) {
      if (!(error instanceof HttpError) || !["invalid_expires_at", "expiry_in_past", "expiry_too_far", "invalid_expires_at_utc"].includes(error.code ?? "")) throw error;
      const key = await getApiKeyById(env, keyId);
      if (!key) throw error;
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {kind:"key_replacement_error", key_id:keyId, user_id:key.user_id, ...consoleError(error.code)}, error.status, stringField(body, "key_return"));
    }
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "key_replacement_created",
      token: result.replacement.token,
      key_id: result.replacement.id,
      key_prefix: result.replacement.key_prefix,
      user_id: result.replacement.user_id,
      email: (await getUser(env, result.replacement.user_id))?.email ?? null,
      scopes: result.replacement.scopes,
      previous_key_id: result.previous.id,
      previous_key_prefix: result.previous.key_prefix,
      old_key_remains_active: result.old_key_remains_active
    }, 200, stringField(body, "key_return"));
  }

  const bindingMatch = new RegExp(`^/admin/ui/keys/([^/]+)/credential-bindings/(${CREDIT_SURFACE_PATTERN})$`).exec(url.pathname);
  if (bindingMatch) {
    const keyId = decodeURIComponent(bindingMatch[1]);
    const surface = bindingMatch[2];
    const result = await setApiKeyCredentialBinding(operator, {
      api_key_id: keyId,
      surface_grant: `surface:${surface}` as SurfaceCredentialSelection["surface_grant"],
      credential_id: requiredTrimmedString(body, "credential_id")
    });
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_binding",
      key_id: keyId,
      surface_grant: result.surface_grant
    }, 200, stringField(body, "key_return"));
  }

  const revokeMatch = /^\/admin\/ui\/keys\/([^/]+)\/revoke$/.exec(url.pathname);
  if (revokeMatch) {
    requireConfirmation(body, "Revoke");
    const result = await revokeApiKey(operator, decodeURIComponent(revokeMatch[1]));
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "key_revoked",
      key_id: result.id,
      key_prefix: result.key_prefix,
      already_revoked: result.already_revoked
    }, 200, stringField(body, "key_return"));
  }

  const lifecycleMatch = /^\/admin\/ui\/users\/([^/]+)\/(role|email|status)$/.exec(url.pathname);
  if (lifecycleMatch) {
    requireConfirmation(body, "Member change");
    const userId = decodeURIComponent(lifecycleMatch[1]!);
    const action = lifecycleMatch[2]!;
    const returnUrl = stringField(body, "person_return");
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
        flash = { kind: "user_status", user_id: userId, email: changed.email, status };
      }
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) {
        return consoleLifecycleOutcome({ rejected: true, next:"login", label: "重新登录", message: "你的登录身份或管理员权限已改变，这次管理操作没有执行。请重新登录并查看当前状态。" });
      }
      assertHtmlMutationError(error, [400, 409]);
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
        kind: "user_lifecycle_error", user_id: userId, action, email: stringField(body, "email") ?? "", ...consoleError(error.code)
      }, error.status, returnUrl);
    }
    if (userId === admin.userId && (action === "email" || (flash.kind === "user_status" && flash.status === "disabled"))) {
      return consoleLifecycleOutcome({ next:"login", label: "重新登录", cookie: clearConsoleSessionCookie(),
        message: action === "email" ? "邮箱已迁移，旧控制台会话已失效。请使用新邮箱重新登录。密钥和历史不变，撤销或更换密钥需单独操作。" : "账号已停用，旧控制台会话已失效。请联系其他管理员恢复账号后重新登录。" });
    }
    if (userId === admin.userId && flash.kind === "user_role" && flash.role === "user") {
      return consoleLifecycleOutcome({ next:"member-keys", label: "打开我的密钥", message: "你现在是普通成员，组织管理权限已结束。个人密钥、额度和历史不变。" });
    }
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, flash, 200, returnUrl);
  }

  if (url.pathname === "/admin/ui/credit-defaults") {
    requireConfirmation(body, "Default change");
    try {
      const defaults = await commitOrganizationCreditDefaults(env, admin, CREDIT_SURFACE_IDS.map(surface => ({
        surface_grant: surfaceGrantForCreditId(surface), monthly_allowance:requiredNonNegativeIntegerField(body,surface),
        expected_monthly_allowance:requiredNonNegativeIntegerField(body,`expected_${surface}`)
      })), operator.now);
      return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,{kind:"credit_default",defaults});
    } catch (error) {
      assertHtmlMutationError(error, [400, 409]);
      return dashboardAfterMutation(env, deps.fetch, url,admin,requestContext,{kind:"credit_default_error",...consoleError(error.code)},error.status);
    }
  }

  const xaiAccess = /^\/admin\/ui\/users\/([^/]+)\/xai-access\/([^/]+)$/.exec(url.pathname);
  if (xaiAccess) {
    const userId = decodeURIComponent(xaiAccess[1]!);
    const credentialId = decodeURIComponent(xaiAccess[2]!);
    const target = adminHref("people", {person: userId}, "xai-access");
    requireConfirmation(body, "xAI connection permission change");
    const action = stringField(body, "action");
    if (action !== "grant" && action !== "revoke") throw new HttpError(400, "Choose a permission action.", "invalid_request_error", "invalid_xai_access");
    const granted = action === "grant";
    const expectedRevision = requiredNonNegativeIntegerField(body, "expected_revision");
    try {
      await setXaiAccess(env, admin, {user_id: userId, credential_id: credentialId, granted, expected_granted: !granted, expected_revision: expectedRevision}, operator.now);
    } catch (error) {
      if (error instanceof HttpError && error.code === "xai_access_changed") {
        return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {kind:"xai_access_error", user_id:userId, ...consoleError(error.code)}, error.status, stringField(body, "person_return"));
      }
      if (error instanceof HttpError && error.status === 403) throw error;
      return consoleUnknownOutcome(target, "xAI 访问权限的保存结果尚未确认。请重新读取这个账号的连接权限。");
    }
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {kind:"xai_access", user_id:userId, credential_id:credentialId, granted}, 200, stringField(body, "person_return"));
  }

  const userCreditMatch = new RegExp(`^/admin/ui/users/([^/]+)/credits/(${CREDIT_SURFACE_PATTERN})$`).exec(url.pathname);
  if (userCreditMatch) {
    const userId = decodeURIComponent(userCreditMatch[1]);
    const surface = userCreditMatch[2] as CreditSurfaceId;
    const email = (await getUser(env, userId))?.email ?? null;
    const creditPolicyPage = (state: Pick<SurfaceCreditState, "mode" | "monthly_allowance" | "source">) => dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credit_policy",
      user_id: userId,
      email,
      surface,
      mode: state.mode,
      monthly_allowance: state.monthly_allowance,
      source: state.source
    }, 200, stringField(body, "person_return"));
    const action = stringField(body, "action") ?? "set";
    if (action === "inherit") {
      requireConfirmation(body, "Credit removal");
      const removed = await removeSurfaceCreditPolicy(operator, { user_id: userId, surface });
      return creditPolicyPage(removed.state);
    }
    requireConfirmation(body, "Credit change");
    const state = await setSurfaceCreditPolicy(operator, {
      user_id: userId,
      surface,
      ...creditPolicyField(body)
    });
    return creditPolicyPage(state);
  }

  // Dashboard credentials: creation, OAuth, refresh, admission, daily usage and disconnect.
  if (url.pathname === "/admin/ui/credentials") {
    const credential = await createCredential(operator, capabilitySourceField(body), { label: requiredTrimmedString(body, "label") });
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_created", capability_source: credential.capability_source, credential_id: credential.id
    }, 200, undefined, ...mutationReturn(body));
  }

  const credentialMatch = /^\/admin\/ui\/credentials\/([^/]+)\/(oauth\/start|oauth\/complete|refresh|logout|pause|resume|daily-usage)$/.exec(url.pathname);
  if (!credentialMatch) throw new HttpError(404, "Admin UI route not found", "invalid_request_error", "not_found");
  const credentialId = decodeURIComponent(credentialMatch[1]!);
  const action = credentialMatch[2]!;
  const source = await sharedCredentialSource(env, credentialId);
  // Admission and daily usage exist for ChatGPT credentials only.
  if (!source || (source !== "chatgpt" && ["pause", "resume", "daily-usage"].includes(action))) throw credentialNotFound();

  if (action === "daily-usage") {
    const returnFields = mutationReturn(body);
    const actor = admin;
    try {
      await saveDailyUsageSettings(env, deps.fetch, actor, credentialId, body, deps.now, request.signal);
    } catch (error) {
      if (error instanceof HttpError && ([400, 409].includes(error.status) || error.code === "daily_usage_allowance_unavailable")) {
        await assertCurrentAdmin(env, actor);
        const message = error instanceof DailyUsagePlanExceedsAllowance
          ? `这次没有保存。到上游重置前计划使用 ${error.plannedPercent}%，上游当前剩余 ${error.remainingPercent}%。请调低每日比例。`
          : consoleError(error.code).message;
        return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
          kind: "credential_task_error", capability_source: "chatgpt", credential_id: credentialId, section: "daily-usage", message, error_code: error.code
        }, error.status, undefined, ...returnFields);
      }
      if (error instanceof HttpError && error.status < 500) throw error;
      return consoleUnknownOutcome(`${credentialHref("chatgpt", credentialId)}#daily-usage`, "每日用量设置尚未确认。请打开连接查看当前设置。");
    }
    await assertCurrentAdmin(env, actor);
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_daily_usage", capability_source: "chatgpt", credential_id: credentialId
    }, 200, undefined, ...returnFields);
  }

  if (action === "pause" || action === "resume") {
    const state = action === "pause" ? "paused" : "enabled";
    requireConfirmation(body, state === "paused" ? "Pause" : "Resume");
    const credential = await commitCredentialAdmission(env, admin, credentialId, state, operator.now);
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_admission", capability_source: "chatgpt", credential_id: credential.id, admission_state: credential.admission_state
    }, 200, undefined, ...mutationReturn(body));
  }

  if (action === "oauth/start") {
    const result = await beginCredentialOAuth(operator, source, credentialId, nullableStringField(body, "redirect_uri"));
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_oauth_started",
      capability_source: source,
      credential_id: credentialId,
      session_id: result.session_id,
      authorize_url: result.authorize_url,
      redirect_uri: result.redirect_uri
    }, 200, undefined, ...mutationReturn(body));
  }

  if (action === "oauth/complete") {
    requireConfirmation(body, "OAuth complete");
    await completeCredentialOAuth(operator, source, credentialId, {
      session_id: nullableStringField(body, "session_id"),
      state: nullableStringField(body, "state"),
      code: nullableStringField(body, "code"),
      callback_url: nullableStringField(body, "callback_url")
    });
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_imported", capability_source: source, credential_id: credentialId
    }, 200, undefined, ...mutationReturn(body));
  }

  if (action === "refresh") {
    requireConfirmation(body, "Refresh");
    try {
      await refreshCredential(operator, source, credentialId);
    } catch (error) {
      // A known ChatGPT refresh failure renders on the connection; other failures use the error page.
      if (source !== "chatgpt" || !(error instanceof HttpError) || ![
        "reauth_required", "missing_refresh_token", "codex_token_refresh_failed",
        "invalid_token_response", "missing_access_token", "credential_inactive", "credential_lifecycle_changed"
      ].includes(error.code ?? "")) throw error;
      return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
        kind: "credential_refresh_error", capability_source: source, credential_id: credentialId, ...consoleError(error.code)
      }, error.status, undefined, ...mutationReturn(body));
    }
    return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
      kind: "credential_refreshed", capability_source: source, credential_id: credentialId
    }, 200, undefined, ...mutationReturn(body));
  }

  requireConfirmation(body, "Logout");
  let result: Awaited<ReturnType<typeof disconnectCredential>>;
  try { result = await disconnectCredential(env,admin,{capability_source:source,credential_id:credentialId},() => tokenAuthority(env, credentialId).revoke(),operator.now); }
  catch(error) {
    if (error instanceof HttpError && error.status === 403) return consoleUnknownOutcome(credentialHref(source, credentialId));
    throw error;
  }
  return dashboardAfterMutation(env, deps.fetch, url, admin, requestContext, {
    kind: "credential_disconnected", capability_source: source, credential_id: credentialId, token_cleanup: result.token_cleanup
  }, 200, undefined, ...mutationReturn(body));
}



/** The page that shows each mutation result. A new result kind must name its page. */
const MUTATION_RESULT_VIEW: Record<DashboardMutationFlash["kind"], DashboardViewKey> = {
  runtime_changed: "runtime", runtime_error: "runtime", catalog_changed: "catalog", catalog_error: "catalog",
  credential_admission: "credentials", credential_cleanup: "credentials", credential_created: "credentials", credential_imported: "credentials", credential_refreshed: "credentials", credential_daily_usage: "credentials", credential_default: "credentials",
  credential_disconnected: "credentials", credential_migrated: "credentials", credential_oauth_started: "credentials",
  credential_refresh_error: "credentials", credential_task_error: "credentials",
  key_created: "setup", key_replacement_created: "setup",
  credit_default: "credit-policy", credit_default_error: "credit-policy",
  credential_binding: "people", key_replacement_error: "people", key_revoked: "people", credit_policy: "people",
  service_changed: "people", service_error: "people", service_owner_changed: "people",
  user_create_error: "people", user_created: "people", user_email: "people", user_lifecycle_error: "people", user_role: "people", user_status: "people",
  xai_access: "people", xai_access_error: "people"
};

async function dashboardAfterMutation(
  env: Env,
  upstreamFetch: typeof fetch,
  url: URL,
  admin: Actor,
  requestContext: RequestContext,
  flash: DashboardMutationFlash,
  status = 200,
  keyReturn?: string,
  credentialSearch?: string,
  credentialPage?: string
): Promise<Response> {
  const view = MUTATION_RESULT_VIEW[flash.kind];
  const now = new Date(requestContext.startedAt);
  // The result page is a location the console writes, or a validated return the form submitted.
  let page = adminHref(view);
  if (flash.kind === "runtime_changed" || flash.kind === "runtime_error" || flash.kind === "catalog_changed" || flash.kind === "catalog_error") page = `/admin${new URL(flash.return_url, url).search}`;
  if (view === "credentials") {
    const credential = dashboardCredentialForMutation(flash);
    const search = credentialSearch && credentialSearch.length <= 256 && !/[\u0000-\u001f\u007f]/.test(credentialSearch) ? credentialSearch.trim() : "";
    page = adminHref("credentials", {credential, q: search || null, page: credential && credentialPage && isDashboardPageToken(credentialPage) ? credentialPage : null});
  }
  if (view === "people") {
    const person = "user_id" in flash ? flash.user_id : url.searchParams.get("person");
    page = adminHref("people", {person: person || null,
      task: flash.kind === "user_create_error" ? "add-person" : flash.kind === "service_error" && flash.action === "create" ? "add-service" : null});
    if (["xai_access", "xai_access_error", "credit_policy", "user_status", "user_role", "user_email", "user_lifecycle_error", "service_changed", "service_owner_changed", "service_error"].includes(flash.kind) && "user_id" in flash && flash.user_id) {
      const destination = dashboardPersonReturnUrl(keyReturn, url, flash.user_id, now);
      if (destination) page = `${destination.pathname}${destination.search}`;
    }
    if (flash.kind === "key_replacement_error") {
      const action = new URL(url);
      action.searchParams.set("person", flash.user_id);
      const destination = dashboardKeyReturnUrl(keyReturn ?? null, action, flash.key_id, now)
        ?? dashboardKeyReturnUrl(keyReturn ?? null, action, flash.key_id, now, "setup");
      page = destination ? `/admin${destination.search}` : adminHref("people", {person: flash.user_id, key: flash.key_id});
    }
    if (flash.kind === "credential_binding" || flash.kind === "key_revoked") {
      const destination = dashboardKeyReturnUrl(keyReturn ?? null, url, flash.key_id, now);
      if (destination) page = `/admin${destination.search}`;
    }
  }
  if (flash.kind === "key_created" || flash.kind === "key_replacement_created") {
    let search: Pick<AdminQuery, "q" | "page"> = {};
    if (flash.kind === "key_replacement_created") {
      const action = new URL(url);
      action.searchParams.set("person", flash.user_id);
      const destination = dashboardKeyReturnUrl(keyReturn ?? null, action, flash.previous_key_id, now);
      const setupDestination = destination ? null : dashboardKeyReturnUrl(keyReturn ?? null, action, flash.previous_key_id, now, "setup");
      if (setupDestination) search = {q: setupDestination.searchParams.get("q") || undefined, page: setupDestination.searchParams.get("page") || undefined};
      const previous = destination ? `/admin${destination.search}` : adminHref("people", {person: flash.user_id, key: flash.previous_key_id});
      flash = { ...flash, previous_key_url: previous, return_url: inventoryUrl(previous, {key: null}, "keys") };
    }
    page = adminHref("setup", {person: flash.user_id, key: flash.key_id, ...search});
  }
  const pageUrl = new URL(page, url.origin);
  const response = await adminDashboardResponse({
    env,
    url: pageUrl,
    identity: admin,
    now: new Date(requestContext.startedAt),
    requestId: requestContext.requestId,
    mutationFlash: flash,
    loadCodexAccount: async (credentialId) => {
      // Rendering a known refresh failure must not retry the provider operation.
      if (flash.kind === "credential_refresh_error" || flash.kind === "credential_admission") return unavailableCodexAccountSnapshot();
      try {
        const freshToken = readTokenResult(await tokenAuthority(env, credentialId).fresh());
        return await readCodexAccountSnapshot(upstreamFetch, freshToken);
      } catch {
        return unavailableCodexAccountSnapshot();
      }
    }
  });
  return status === 200 ? response : new Response(response.body, { status, headers: response.headers });
}

function formProductScopes(body: JsonObject): string[] {
  return (stringArrayField(body, "clients") ?? []).map((clientId) => {
    const access = PRODUCT_ACCESS[clientId as keyof typeof PRODUCT_ACCESS];
    if (!access) {
      throw new HttpError(400, "Unknown client", "invalid_request_error", "invalid_clients");
    }
    return access.grant;
  });
}

function formCredentialBindings(body: JsonObject, scopes: readonly string[]): SurfaceCredentialSelection[] {
  return scopes.map((scope) => {
    const surface = new RegExp(`^surface:(${CREDIT_SURFACE_PATTERN})$`).exec(scope)?.[1];
    if (!surface) {
      throw new HttpError(400, "Unknown Surface Grant", "invalid_request_error", "invalid_surface_grant");
    }
    return {
      surface_grant: scope as SurfaceCredentialSelection["surface_grant"],
      credential_id: requiredTrimmedString(body, `${surface}_credential_id`)
    } as SurfaceCredentialSelection;
  });
}

function mutationReturn(body: JsonObject): [string | undefined, string | undefined] {
  return [stringField(body, "return_q"), stringField(body, "return_page")];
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
