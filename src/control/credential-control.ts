import {
  commitCredentialDefault,
  defaultCredentialProbe,
  disconnectCredential,
  migrateCredentialBindings,
  previewCredentialRetirement,
  PROVIDER_RESOURCE_BOUNDARY,
  readAdminCredentialDefaults,
  readServiceAvailability,
  retryCredentialCleanup
} from "../auth/credential-defaults";
import { sharedCredentialSource } from "../auth/credentials";
import { surfaceGrantForCreditId } from "../auth/credits";
import { operatorActor } from "./mutation-audit";
import type { OperatorMutationContext } from "./operator-mutations";
import { readJsonObject, stringArrayField } from "./input";
import { revokeStoredTokens } from "../auth/token-authority-stub";
import { credentialNotFound, jsonResponse, methodNotAllowed, requiredTrimmedString } from "../errors";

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
      credential_id: requiredTrimmedString(body, "credential_id")
    }, operator.now);
    return jsonResponse({
      surface_grant: surfaceGrantForCreditId(setDefault[1]!),
      provider_resources_not_migrated: PROVIDER_RESOURCE_BOUNDARY
    });
  }
  const retirement = /^\/admin\/credentials\/([^/]+)\/(retirement|migrate|force-disconnect|cleanup)$/.exec(url.pathname);
  if (!retirement) return null;
  const credentialId = decodeURIComponent(retirement[1]!);
  const action = retirement[2]!;
  const source = await sharedCredentialSource(env, credentialId);
  if (!source) throw credentialNotFound();
  if (action === "retirement" && request.method === "GET") {
    return jsonResponse(await previewCredentialRetirement(env, source, credentialId), { headers: { "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") {
    throw methodNotAllowed();
  }
  const actor = operatorActor(operator);
  const cleanup = () => revokeStoredTokens(env, source, credentialId);
  if (action === "migrate") {
    const body = await readJsonObject(request);
    return jsonResponse(await migrateCredentialBindings(env, actor, {
      capability_source: source,
      credential_id: credentialId,
      replacement_credential_id: requiredTrimmedString(body, "replacement_credential_id"),
      key_ids: stringArrayField(body, "key_ids") ?? [],
      default_surfaces: (stringArrayField(body, "default_surfaces") ?? []).map(surfaceGrantForCreditId)
    }, operator.now));
  }
  if (action === "force-disconnect") {
    return jsonResponse(await disconnectCredential(env, actor, { capability_source: source, credential_id: credentialId, force: true }, cleanup, operator.now));
  }
  return jsonResponse(await retryCredentialCleanup(env, actor, { capability_source: source, credential_id: credentialId }, cleanup, operator.now));
}

export async function serviceAvailabilityResponse(env: Env, now: Date): Promise<Response> {
  return jsonResponse({
    services: await readServiceAvailability(env, defaultCredentialProbe(env), now)
  }, { headers: { "Cache-Control": "no-store" } });
}
