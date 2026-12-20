import {
  commitCredentialDefault,
  defaultCredentialProbe,
  disconnectCredential,
  migrateCredentialBindings,
  previewCredentialRetirement,
  PROVIDER_RESOURCE_BOUNDARY,
  readAdminCredentialDefaults,
  readServiceAvailability,
  retryCredentialCleanup,
  type CredentialKind
} from "../auth/credential-defaults";
import { surfaceGrantForCreditId } from "../auth/credits";
import { operatorActor } from "./mutation-audit";
import type { OperatorMutationContext } from "./operator-mutations";
import { readJsonObject, stringArrayField } from "./input";
import { jsonResponse, methodNotAllowed, requiredTrimmedString } from "../errors";

export async function credentialControlResponse(
  request: Request,
  env: Env,
  url: URL,
  operator: OperatorMutationContext
): Promise<Response | null> {
  if (url.pathname === "/admin/credential-defaults" && request.method === "GET") {
    return jsonResponse({
      defaults: await readAdminCredentialDefaults(env, defaultCredentialProbe(env), operator.now)
    }, { headers: { "Cache-Control": "no-store" } });
  }
  const setDefault = /^\/admin\/credential-defaults\/(codex|grok|xai)$/.exec(url.pathname);
  if (setDefault && request.method === "PUT") {
    const body = await readJsonObject(request);
    await commitCredentialDefault(env, operatorActor(operator), {
      surface_grant: surfaceGrantForCreditId(setDefault[1]!),
      credential_account_id: requiredTrimmedString(body, "credential_account_id")
    }, operator.now);
    return jsonResponse({
      surface_grant: surfaceGrantForCreditId(setDefault[1]!),
      provider_resources_not_migrated: PROVIDER_RESOURCE_BOUNDARY
    });
  }
  const retirement = /^\/admin\/(codex-auths|subscriptions)\/([^/]+)\/(retirement|migrate|force-disconnect|cleanup)$/.exec(url.pathname);
  if (!retirement) return null;
  const kind: CredentialKind = retirement[1] === "codex-auths" ? "codex" : "grok";
  const accountId = decodeURIComponent(retirement[2]!);
  const action = retirement[3]!;
  if (action === "retirement" && request.method === "GET") {
    return jsonResponse(await previewCredentialRetirement(env, kind, accountId), { headers: { "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") {
    throw methodNotAllowed();
  }
  const actor = operatorActor(operator);
  const cleanup = () => revokeStoredCredential(env, kind, accountId);
  if (action === "migrate") {
    const body = await readJsonObject(request);
    return jsonResponse(await migrateCredentialBindings(env, actor, {
      kind,
      account_id: accountId,
      replacement_account_id: requiredTrimmedString(body, "replacement_account_id"),
      key_ids: stringArrayField(body, "key_ids") ?? [],
      default_surfaces: (stringArrayField(body, "default_surfaces") ?? []).map(surfaceGrantForCreditId)
    }, operator.now));
  }
  if (action === "force-disconnect") {
    return jsonResponse(await disconnectCredential(env, actor, { kind, account_id: accountId, force: true }, cleanup, operator.now));
  }
  return jsonResponse(await retryCredentialCleanup(env, actor, { kind, account_id: accountId }, cleanup, operator.now));
}

export async function serviceAvailabilityResponse(env: Env, now: Date): Promise<Response> {
  return jsonResponse({
    services: await readServiceAvailability(env, defaultCredentialProbe(env), now)
  }, { headers: { "Cache-Control": "no-store" } });
}

async function revokeStoredCredential(env: Env, kind: CredentialKind, accountId: string): Promise<void> {
  if (kind === "codex") {
    await env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(accountId)).revoke();
    return;
  }
  await env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(`subscription:${accountId}`)).revokeSubscription();
}
