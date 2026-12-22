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
import { isSurfaceId, SURFACE_IDS, surfaceGrant, type SurfaceId } from "../plans/execution-plans";

import type { OperatorMutationContext } from "./operator-mutations";
import { readJsonObject, stringArrayField } from "./input";
import { tokenAuthority } from "../auth/token-authority-stub";
import { credentialNotFound, HttpError, jsonResponse, methodNotAllowed, requiredTrimmedString } from "../errors";

export async function credentialControlResponse(
  request: Request,
  env: Env,
  url: URL,
  operator: OperatorMutationContext
): Promise<Response | null> {
  if (url.pathname === "/admin/credential-defaults" && request.method === "GET") {
    return jsonResponse({
      defaults: await readAdminCredentialDefaults(env, defaultCredentialProbe(env))
    }, { headers: { "Cache-Control": "no-store" } });
  }
  const setDefault = new RegExp(`^/admin/credential-defaults/(${SURFACE_IDS.join("|")})$`).exec(url.pathname);
  if (setDefault && request.method === "PUT") {
    const body = await readJsonObject(request);
    const grant = surfaceGrant(setDefault[1] as SurfaceId);
    await commitCredentialDefault(env, operator.actor, {
      surface_grant: grant,
      credential_id: requiredTrimmedString(body, "credential_id")
    }, operator.now);
    return jsonResponse({
      surface_grant: grant,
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
  const actor = operator.actor;
  const cleanup = () => tokenAuthority(env, credentialId).revoke();
  if (action === "migrate") {
    const body = await readJsonObject(request);
    return jsonResponse(await migrateCredentialBindings(env, actor, {
      capability_source: source,
      credential_id: credentialId,
      replacement_credential_id: requiredTrimmedString(body, "replacement_credential_id"),
      key_ids: stringArrayField(body, "key_ids") ?? [],
      default_surfaces: (stringArrayField(body, "default_surfaces") ?? []).map(surface => {
        if (!isSurfaceId(surface)) throw new HttpError(400, `Surface must be ${SURFACE_IDS.join(", ")}`, "invalid_request_error", "invalid_surface");
        return surfaceGrant(surface);
      })
    }, operator.now));
  }
  if (action === "force-disconnect") {
    return jsonResponse(await disconnectCredential(env, actor, { capability_source: source, credential_id: credentialId, force: true }, cleanup, operator.now));
  }
  return jsonResponse(await retryCredentialCleanup(env, actor, { capability_source: source, credential_id: credentialId }, cleanup, operator.now));
}

export async function serviceAvailabilityResponse(env: Env): Promise<Response> {
  return jsonResponse({
    services: await readServiceAvailability(env, defaultCredentialProbe(env))
  }, { headers: { "Cache-Control": "no-store" } });
}
