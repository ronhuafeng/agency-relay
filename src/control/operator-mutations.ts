/**
 * Operator mutations that compose several auth-layer steps for the admin API and the console.
 * A single-step change calls its auth-layer `commit*` function directly with `ctx.actor`.
 * HTTP authentication, confirmation, parsing and response projection stay with the routes.
 */
import type { Actor } from "../auth/actor";
import { tokenAuthority } from "../auth/token-authority-stub";
import { normalizeCodexImport } from "../codex/session-import";
import { completeCodexOAuth } from "../codex/oauth";
import { nowIso } from "../crypto";
import { readTokenResult } from "../auth/token-result";
import { completeGrokOAuth } from "../grok/oauth";
import { CODEX_OAUTH, GROK_OAUTH, beginOAuth, type OAuthCallbackInput } from "../auth/oauth";
import { createCredential as insertCredential, getCredential, requireCredential, type CredentialRow } from "../auth/credentials";
import { type CapabilitySource } from "../auth/credential-policy";
import { changeStatement, type ChangeEntry } from "../auth/changes";
import { HttpError } from "../errors";
import { normalizeGrokImport } from "../grok/session-import";
import type { CredentialImportInput } from "../session-import";
import type { AppDependencies } from "../types";
import type { CredentialTokenInput } from "../auth/token-records";
import { surfaceGrant, type SurfaceId } from "../plans/execution-plans";
import {
  clearPersonalCreditPolicy,
  commitOrganizationCreditDefaults,
  commitPersonalCreditPolicy,
  getSurfaceCreditPolicy,
  listOrganizationCreditDefaults,
  listSurfaceCreditStates,
  type ExpectedCreditPolicy,
  type SurfaceCreditState
} from "../auth/credits";

export interface OperatorMutationContext {
  env: Env;
  deps: AppDependencies;
  actor: Actor;
  now: Date;
}

/** An unconditional audit row, written after the operation it records. */
async function audit(ctx: OperatorMutationContext, entry: ChangeEntry): Promise<void> {
  await changeStatement(ctx.env, ctx.actor, entry, nowIso(ctx.now)).run();
}

export async function setSurfaceCreditPolicy(
  ctx: OperatorMutationContext,
  input: {
    user_id: string;
    surface: SurfaceId;
    mode?: "limited" | "unlimited" | "disabled";
    monthly_allowance?: number | null;
    expected?: ExpectedCreditPolicy;
  }
): Promise<SurfaceCreditState> {
  const grant = surfaceGrant(input.surface);
  const previous = (await listSurfaceCreditStates(ctx.env, ctx.now, input.user_id))
    .find((state) => state.surface_grant === grant);
  const mode = input.mode ?? "limited";
  return commitPersonalCreditPolicy(ctx.env, ctx.actor, {
    user_id: input.user_id,
    surface_grant: grant,
    mode,
    monthly_allowance: mode === "limited" ? input.monthly_allowance ?? null : null,
    previous_mode: previous?.source === "personal" ? previous.mode : null,
    previous_monthly_allowance: previous?.source === "personal" ? previous.monthly_allowance : null,
    expected: input.expected
  }, ctx.now);
}

export async function removeSurfaceCreditPolicy(
  ctx: OperatorMutationContext,
  input: { user_id: string; surface: SurfaceId; expected?: ExpectedCreditPolicy }
): Promise<{ deleted: boolean; state: SurfaceCreditState }> {
  const grant = surfaceGrant(input.surface);
  const previous = await getSurfaceCreditPolicy(ctx.env, input.user_id, grant);
  return clearPersonalCreditPolicy(ctx.env, ctx.actor, {
    user_id: input.user_id,
    surface_grant: grant,
    previous_mode: previous?.mode ?? null,
    previous_monthly_allowance: previous?.monthly_allowance ?? null,
    expected: input.expected
  }, ctx.now);
}

export async function setOrganizationCreditDefault(
  ctx: OperatorMutationContext,
  input: { surface: SurfaceId; monthly_allowance: number }
) {
  const grant = surfaceGrant(input.surface);
  const current = (await listOrganizationCreditDefaults(ctx.env))
    .find((row) => row.surface_grant === grant);
  if (!current) throw new HttpError(503, "Organization allowance is unavailable.", "server_error", "credit_default_unavailable");
  return (await commitOrganizationCreditDefaults(ctx.env, ctx.actor, [{
    surface_grant: grant,
    monthly_allowance: input.monthly_allowance,
    expected_monthly_allowance: current.monthly_allowance
  }], ctx.now))[0];
}

export async function createCredential(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  input: { label: string }
): Promise<CredentialRow> {
  const credential = await insertCredential(ctx.env, source, input, ctx.now);
  await audit(ctx, {
    action: `credential.${source}_create`,
    subjects: [["credential", credential.id]],
    meta: { label: credential.label }
  });
  return credential;
}

export async function beginCredentialOAuth(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string,
  redirectUri?: string | null
): Promise<{ credential_id: string; session_id: string; authorize_url: string; redirect_uri: string; expires_at: string }> {
  await requireCredential(ctx.env, source, credentialId);
  const pending = await beginOAuth(ctx.env, source === "chatgpt" ? CODEX_OAUTH : GROK_OAUTH, {
    credential_id: credentialId,
    redirect_uri: redirectUri
  }, ctx.now);
  await audit(ctx, {
    action: `credential.${source}_oauth_start`,
    subjects: [["credential", credentialId]],
    meta: { session_id: pending.id, redirect_uri: pending.redirect_uri }
  });
  return {
    credential_id: credentialId,
    session_id: pending.id,
    authorize_url: pending.authorize_url,
    redirect_uri: pending.redirect_uri,
    expires_at: pending.expires_at
  };
}

/** Stores a credential's token and records how it arrived; the stored record is read back for the response. */
async function storeToken(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string,
  token: CredentialTokenInput,
  action: string,
  meta: Record<string, string | number | boolean | null>
): Promise<CredentialRow> {
  readTokenResult(await tokenAuthority(ctx.env, credentialId).save(source, token));
  const credential = await requireCredential(ctx.env, source, credentialId);
  await audit(ctx, {
    action: `credential.${source}_${action}`,
    subjects: [["credential", credentialId]],
    meta: { refresh_available: Boolean(token.refresh_token), ...meta }
  });
  return credential;
}

/** Exchanges the authorization code and stores the credential's first token. */
export async function completeCredentialOAuth(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string,
  input: OAuthCallbackInput
): Promise<{ credential: CredentialRow; refresh_available: boolean }> {
  await requireCredential(ctx.env, source, credentialId);
  const token: CredentialTokenInput = source === "chatgpt"
    ? await completeCodexOAuth(ctx.env, ctx.deps, input, credentialId, ctx.now)
    : await completeGrokOAuth(ctx.env, ctx.deps, input, credentialId, ctx.now);
  const credential = await storeToken(ctx, source, credentialId, token, "oauth_complete", {
    expires_at: token.expires_at ?? null,
    upstream_email_set: Boolean(token.upstream_email)
  });
  return { credential, refresh_available: Boolean(token.refresh_token) };
}

/** Stores operator-supplied token material for a credential: a recovery interface. */
export async function importCredential(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string,
  input: CredentialImportInput
): Promise<{
  credential: CredentialRow;
  diagnostics: { expires_at_defaulted: boolean; refresh_available: boolean; secrets_echoed: false; import_source: string; warnings: string[] };
}> {
  await requireCredential(ctx.env, source, credentialId);
  const imported = source === "chatgpt" ? normalizeCodexImport(input, ctx.now) : normalizeGrokImport(input, ctx.now);
  const credential = await storeToken(ctx, source, credentialId, imported.token, "import", {
    import_source: imported.import_source,
    warning_count: imported.warnings.length
  });
  return {
    credential,
    diagnostics: {
      expires_at_defaulted: imported.expires_at_defaulted,
      refresh_available: Boolean(imported.token.refresh_token),
      secrets_echoed: false,
      import_source: imported.import_source,
      warnings: imported.warnings
    }
  };
}

export async function refreshCredential(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string
): Promise<{
  credential: CredentialRow;
  diagnostics: { refreshed: true; refresh_available: boolean; previous_expires_at: string | null; expires_at_changed: boolean };
}> {
  const before = await requireCredential(ctx.env, source, credentialId);
  const refreshed = readTokenResult(await tokenAuthority(ctx.env, credentialId).refreshNow());
  const credential = (await getCredential(ctx.env, source, credentialId)) ?? before;
  await audit(ctx, {
    action: `credential.${source}_refresh`,
    subjects: [["credential", credentialId]],
    meta: { refresh_available: refreshed.refresh_available }
  });
  return {
    credential,
    diagnostics: {
      refreshed: true,
      refresh_available: refreshed.refresh_available,
      previous_expires_at: before.expires_at,
      expires_at_changed: before.expires_at !== credential.expires_at
    }
  };
}
