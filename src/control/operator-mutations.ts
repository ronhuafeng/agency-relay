import { commitCredentialAdmission } from "../auth/credential-admission";
import { commitServiceOwner } from "../auth/service-delegation";
/**
 * Canonical operator mutations for ADMIN_SECRET CLI and Access Dashboard.
 * HTTP authentication, confirmation, parsing, and response projection stay in route-admin.ts.
 */
import { keyLifecycle } from "../auth/key-state";
import { commitServiceAccount, commitServiceName } from "../auth/service-accounts";
import type { AdminIdentity } from "../auth/authenticate";
import {
  commitIssuedKey,
  commitReplacement,
  normalizeKeyName,
  resolveKeyExpiry,
  revokeKey,
  type IssuedApiKey as PolicyIssuedKey
} from "../auth/api-keys";
import { defaultCredentialProbe, disconnectCredential, selectIssuanceDefaults, type OrganizationSurface } from "../auth/credential-defaults";
import { revokeStoredTokens, tokenAuthority } from "../auth/token-authority-stub";
import { assertIssuableSurfaceGrants, parseApiKeyScopes } from "../auth/authenticate";
import {
  commitHumanUser,
  commitAdminProtection,
  commitUserEmail,
  commitUserRole,
  commitUserStatus
} from "../auth/principal";
import {
  codexTokenFromParsedSession,
  parseCodexSessionArtifact
} from "../codex/session-import";
import { completeCodexOAuth } from "../codex/oauth";
import { nowIso } from "../crypto";
import { readTokenResult } from "../auth/token-result";
import { completeGrokOAuth } from "../grok/oauth";
import { CODEX_OAUTH, GROK_OAUTH, beginOAuth } from "../auth/oauth";
import {
  listApiKeySurfaceCredentials,
  replaceApiKeySurfaceCredential,
  type SurfaceCredentialSelection
} from "../auth/bindings";
import { getApiKeyById, getUser } from "../auth/access-store";
import { createCredential as insertCredential, getCredential, requireCredential, type CredentialRow } from "../auth/credentials";
import { type CapabilitySource } from "../auth/credential-policy";
import { operatorActor, operatorAuditStatement, type OperatorAuditEntry } from "./mutation-audit";
import { HttpError, keyNotActive, keyNotFound, userNotFound } from "../errors";
import { normalizeGrokImport, parseGrokSessionArtifact } from "../grok/session-import";
import type { AppDependencies } from "../types";
import type { ChatGptTokenRecord, GrokTokenMaterial } from "../auth/token-records";
import type { UserRow } from "../auth/types";
import {
  assertIssuanceEntitlement,
  clearPersonalCreditPolicy,
  commitOrganizationCreditDefaults,
  commitPersonalCreditPolicy,
  getSurfaceCreditPolicy,
  listOrganizationCreditDefaults,
  listSurfaceCreditStates,
  surfaceGrantForCreditId,
  type CreditSurfaceId,
  type SurfaceCreditState
} from "../auth/credits";

export interface OperatorMutationContext {
  env: Env;
  deps: AppDependencies;
  actor: AdminIdentity;
  requestId: string;
  now: Date;
}

const DEFAULT_IMPORTED_TOKEN_TTL_MS = 60 * 60 * 1000;

interface IssuedApiKey {
  id: string;
  key_prefix: string;
  token: string;
  user_id: string;
  status: string;
  scopes: string[];
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

/** An unconditional audit row, written after the operation it records. */
async function audit(ctx: OperatorMutationContext, entry: OperatorAuditEntry): Promise<void> {
  await operatorAuditStatement(ctx.env, operatorActor(ctx), entry, nowIso(ctx.now)).run();
}

export async function createOrganizationUser(ctx: OperatorMutationContext, email: unknown): Promise<UserRow> {
  return commitHumanUser(ctx.env, operatorActor(ctx), email, ctx.now);
}

export async function assignServiceOwner(ctx: OperatorMutationContext, id: string, input: Parameters<typeof commitServiceOwner>[3]) {
  return commitServiceOwner(ctx.env, operatorActor(ctx), id, input, ctx.now);
}

export async function createServiceAccount(ctx: OperatorMutationContext, name: unknown): Promise<UserRow> {
  return commitServiceAccount(ctx.env, operatorActor(ctx), name, ctx.now);
}
export async function renameServiceAccount(ctx: OperatorMutationContext, id: string, name: unknown): Promise<UserRow> {
  return commitServiceName(ctx.env, operatorActor(ctx), id, name, ctx.now);
}

export async function issueApiKey(
  ctx: OperatorMutationContext,
  input: {
    user_id: string;
    name: string;
    scopes: string[];
    expires_at?: string | null;
    credential_bindings?: SurfaceCredentialSelection[];
  }
): Promise<IssuedApiKey> {
  const grants = assertIssuableSurfaceGrants(input.scopes);
  const name = normalizeKeyName(input.name);
  const expiresAt = resolveKeyExpiry(input.expires_at, ctx.now);
  const user = await getUser(ctx.env, input.user_id);
  if (!user) throw userNotFound();
  await assertIssuanceEntitlement(ctx.env, input.user_id, grants, ctx.now);
  const selections = input.credential_bindings === undefined
    ? await selectIssuanceDefaults(ctx.env, grants as OrganizationSurface[], defaultCredentialProbe(ctx.env), ctx.now, input.user_id)
    : input.credential_bindings;
  if (input.credential_bindings) assertCompleteCredentialSelections(grants, selections);
  const issued = await commitIssuedKey(ctx.env, operatorActor(ctx), {
    user_id: input.user_id,
    name,
    scopes: grants,
    expires_at: expiresAt,
    selections,
    action: "key.create"
  }, ctx.now);
  return toIssuedApiKey(issued);
}

/**
 * Create a replacement without touching the existing key.
 * An expired source stays expired; a live source needs separate revocation.
 */
export async function issueReplacementApiKey(
  ctx: OperatorMutationContext,
  keyId: string,
  expiresAt?: string | null,
): Promise<{
  replacement: IssuedApiKey;
  previous: {
    id: string;
    key_prefix: string;
    last_used_at: string | null;
    status: string;
  };
  old_key_remains_active: boolean;
}> {
  const existing = await getApiKeyById(ctx.env, keyId);
  if (!existing) {
    throw keyNotFound();
  }
  if (existing.status !== "active") {
    throw keyNotActive();
  }
  const user = await getUser(ctx.env, existing.user_id);
  if (!user) {
    throw userNotFound();
  }
  const grants = assertIssuableSurfaceGrants(parseApiKeyScopes(existing.scopes));
  const existingBindings = await listApiKeySurfaceCredentials(ctx.env, existing.id);
  if (existingBindings.length !== grants.length
    || grants.some((grant) => !existingBindings.some((binding) => binding.surface_grant === grant))) {
    throw new HttpError(
      409,
      "Existing key does not have a complete credential binding set",
      "invalid_request_error",
      "incomplete_credential_bindings"
    );
  }
  const replacement = toIssuedApiKey(await commitReplacement(ctx.env, operatorActor(ctx), existing, expiresAt, ctx.now));
  return {
    replacement,
    previous: {
      id: existing.id,
      key_prefix: existing.key_prefix,
      last_used_at: existing.last_used_at,
      status: existing.status
    },
    old_key_remains_active: keyLifecycle(existing, user.status, ctx.now.getTime()).state === "active"
  };
}

export async function setApiKeyCredentialBinding(
  ctx: OperatorMutationContext,
  input: SurfaceCredentialSelection & { api_key_id: string }
) {
  const key = await getApiKeyById(ctx.env, input.api_key_id);
  if (!key) {
    throw keyNotFound();
  }
  if (key.status !== "active") {
    throw new HttpError(409, "Only an active key can be rebound", "invalid_request_error", "key_not_active");
  }
  const grants = assertIssuableSurfaceGrants(parseApiKeyScopes(key.scopes));
  if (!grants.includes(input.surface_grant)) {
    throw new HttpError(400, "API key does not grant this Surface", "invalid_request_error", "surface_not_granted");
  }
  return replaceApiKeySurfaceCredential(ctx.env, input, operatorActor(ctx), ctx.now);
}

function assertCompleteCredentialSelections(
  grants: readonly string[],
  selections: readonly SurfaceCredentialSelection[]
): void {
  const selected = selections.map((selection) => selection.surface_grant);
  const unique = new Set(selected);
  if (unique.size !== selected.length
    || selected.length !== grants.length
    || grants.some((grant) => !unique.has(grant as SurfaceCredentialSelection["surface_grant"]))) {
    throw new HttpError(
      400,
      "Provide exactly one credential binding for every Surface Grant",
      "invalid_request_error",
      "invalid_credential_bindings"
    );
  }
}

function toIssuedApiKey(issued: PolicyIssuedKey): IssuedApiKey {
  return {
    id: issued.id,
    key_prefix: issued.key_prefix,
    token: issued.token,
    user_id: issued.user_id,
    status: issued.status,
    scopes: issued.scopes,
    expires_at: issued.expires_at,
    last_used_at: issued.last_used_at,
    created_at: issued.created_at,
    revoked_at: issued.revoked_at
  };
}

export async function revokeApiKey(
  ctx: OperatorMutationContext,
  keyId: string
): Promise<{ id: string; revoked: true; already_revoked: boolean; key_prefix: string | null }> {
  const existing = await getApiKeyById(ctx.env, keyId);
  if (!existing) {
    throw keyNotFound();
  }
  return revokeKey(ctx.env, operatorActor(ctx), existing, ctx.now);
}

export async function setUserStatus(
  ctx: OperatorMutationContext,
  userId: string,
  status: "active" | "disabled"
): Promise<{ id: string; email: string | null; status: string; previous_status: string }> {
  return commitUserStatus(ctx.env, operatorActor(ctx), userId, status, ctx.now);
}

export async function setUserRole(
  ctx: OperatorMutationContext,
  userId: string,
  role: "admin" | "user"
): Promise<{ id: string; role: "admin" | "user"; previous_role: string }> {
  return commitUserRole(ctx.env, operatorActor(ctx), userId, role, ctx.now);
}

export async function changeUserEmail(
  ctx: OperatorMutationContext,
  userId: string,
  email: string
): Promise<{ id: string; email: string; previous_email: string | null }> {
  return commitUserEmail(ctx.env, operatorActor(ctx), userId, email, ctx.now);
}

export function setAdminProtection(ctx: OperatorMutationContext, userId: string, enabled: boolean) {
  return commitAdminProtection(ctx.env, operatorActor(ctx), userId, enabled, ctx.now);
}

export async function setSurfaceCreditPolicy(
  ctx: OperatorMutationContext,
  input: {
    user_id: string;
    surface: CreditSurfaceId;
    mode?: "limited" | "unlimited" | "disabled";
    monthly_allowance?: number | null;
  }
): Promise<SurfaceCreditState> {
  const surfaceGrant = surfaceGrantForCreditId(input.surface);
  const previous = (await listSurfaceCreditStates(ctx.env, ctx.now, input.user_id))
    .find((state) => state.surface_grant === surfaceGrant);
  const mode = input.mode ?? "limited";
  return commitPersonalCreditPolicy(ctx.env, operatorActor(ctx), {
    user_id: input.user_id,
    surface_grant: surfaceGrant,
    mode,
    monthly_allowance: mode === "limited" ? input.monthly_allowance ?? null : null,
    previous_mode: previous?.source === "personal" ? previous.mode : null,
    previous_monthly_allowance: previous?.source === "personal" ? previous.monthly_allowance : null
  }, ctx.now);
}

export async function removeSurfaceCreditPolicy(
  ctx: OperatorMutationContext,
  input: { user_id: string; surface: CreditSurfaceId }
): Promise<{ deleted: boolean; state: SurfaceCreditState }> {
  const surfaceGrant = surfaceGrantForCreditId(input.surface);
  const previous = await getSurfaceCreditPolicy(ctx.env, input.user_id, surfaceGrant);
  return clearPersonalCreditPolicy(ctx.env, operatorActor(ctx), {
    user_id: input.user_id,
    surface_grant: surfaceGrant,
    previous_monthly_allowance: previous?.monthly_allowance ?? null
  }, ctx.now);
}

export async function setOrganizationCreditDefault(
  ctx: OperatorMutationContext,
  input: { surface: CreditSurfaceId; monthly_allowance: number }
) {
  const surfaceGrant = surfaceGrantForCreditId(input.surface);
  const current = (await listOrganizationCreditDefaults(ctx.env))
    .find((row) => row.surface_grant === surfaceGrant);
  if (!current) throw new HttpError(503, "Organization allowance is unavailable.", "server_error", "credit_default_unavailable");
  return (await commitOrganizationCreditDefaults(ctx.env, operatorActor(ctx), [{
    surface_grant: surfaceGrant,
    monthly_allowance: input.monthly_allowance,
    expected_monthly_allowance: current.monthly_allowance
  }], ctx.now))[0];
}

export async function setOrganizationCreditDefaults(ctx: OperatorMutationContext, input: readonly {
  surface: CreditSurfaceId; monthly_allowance: number; expected_monthly_allowance: number;
}[]) {
  return commitOrganizationCreditDefaults(ctx.env, operatorActor(ctx), input.map(({surface,...values}) => ({...values,surface_grant:surfaceGrantForCreditId(surface)})), ctx.now);
}

export async function createCredential(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  input: { label: string }
): Promise<CredentialRow> {
  const credential = await insertCredential(ctx.env, source, input, ctx.now);
  await audit(ctx, {
    action: `credential.${source}_create`,
    targetType: "credential",
    targetId: credential.id,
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
    targetType: "credential",
    targetId: credentialId,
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

export interface OAuthCompletionInput {
  session_id?: string | null;
  state?: string | null;
  code?: string | null;
  callback_url?: string | null;
}

/** Exchanges the authorization code and stores the credential's first token. */
export async function completeCredentialOAuth(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string,
  input: OAuthCompletionInput
): Promise<{ credential: CredentialRow; refresh_available: boolean }> {
  await requireCredential(ctx.env, source, credentialId);
  if (source === "grok") {
    const material = await completeGrokOAuth(ctx.env, ctx.deps, input, credentialId, ctx.now);
    await storeGrokMaterial(ctx, credentialId, material, "credential.grok_oauth_complete", "oauth", []);
    return { credential: await requireCredential(ctx.env, source, credentialId), refresh_available: Boolean(material.refresh_token) };
  }
  const token = await completeCodexOAuth(ctx.env, ctx.deps, input, credentialId, ctx.now);
  readTokenResult(await tokenAuthority(ctx.env, "chatgpt", credentialId).save(token));
  const credential = await requireCredential(ctx.env, source, credentialId);
  await audit(ctx, {
    action: "credential.chatgpt_oauth_complete",
    targetType: "credential",
    targetId: credentialId,
    meta: {
      refresh_available: Boolean(token.refresh_token),
      expires_at: credential.expires_at,
      upstream_email_set: Boolean(credential.upstream_email)
    }
  });
  return { credential, refresh_available: Boolean(token.refresh_token) };
}

export interface CredentialImportInput {
  session?: string | null;
  content?: string | null;
  access_token?: string | null;
  refresh_token?: string | null;
  id_token?: string | null;
  oidc_issuer?: string | null;
  oidc_client_id?: string | null;
  expires_at?: string | null;
  upstream_account_id?: string | null;
  email?: string | null;
}

export interface CredentialImportResult {
  credential: CredentialRow;
  diagnostics: {
    expires_at_defaulted: boolean;
    refresh_available: boolean;
    secrets_echoed: false;
    import_source: string;
    warnings: string[];
  };
}

/** Stores operator-supplied token material for a credential: a recovery interface. */
export async function importCredential(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string,
  input: CredentialImportInput
): Promise<CredentialImportResult> {
  return source === "chatgpt" ? importChatGptCredential(ctx, credentialId, input) : importGrokCredential(ctx, credentialId, input);
}

async function importChatGptCredential(
  ctx: OperatorMutationContext,
  credentialId: string,
  input: CredentialImportInput
): Promise<CredentialImportResult> {
  await requireCredential(ctx.env, "chatgpt", credentialId);
  const sessionBlob = input.session?.trim() || input.content?.trim() || "";
  const expiresAtDefaulted = !sessionBlob && !input.expires_at;
  let token: ChatGptTokenRecord;
  let importSource = "manual_fields";
  let warnings: string[] = [];

  if (sessionBlob) {
    const parsed = parseCodexSessionArtifact(sessionBlob, ctx.now);
    token = codexTokenFromParsedSession(credentialId, parsed, ctx.now);
    importSource = parsed.import_source;
    warnings = parsed.warnings;
    if (input.email?.trim()) {
      token.email = input.email.trim();
    }
    if (input.upstream_account_id?.trim()) {
      token.account_id = input.upstream_account_id.trim();
    }
  } else {
    const accessToken = requireNonEmpty(input.access_token, "access_token");
    token = {
      auth_id: credentialId,
      access_token: accessToken,
      refresh_token: optionalNonEmpty(input.refresh_token),
      id_token: optionalNonEmpty(input.id_token),
      expires_at: optionalNonEmpty(input.expires_at)
        ?? new Date(ctx.now.getTime() + DEFAULT_IMPORTED_TOKEN_TTL_MS).toISOString(),
      account_id: optionalNonEmpty(input.upstream_account_id),
      email: optionalNonEmpty(input.email),
      status: "active",
      last_refresh_at: nowIso(ctx.now)
    };
  }

  readTokenResult(await tokenAuthority(ctx.env, "chatgpt", credentialId).save(token));
  const credential = await requireCredential(ctx.env, "chatgpt", credentialId);
  await audit(ctx, {
    action: "credential.chatgpt_import",
    targetType: "credential",
    targetId: credentialId,
    meta: {
      import_source: importSource,
      refresh_available: Boolean(token.refresh_token),
      warning_count: warnings.length
    }
  });
  return {
    credential,
    diagnostics: {
      expires_at_defaulted: expiresAtDefaulted,
      refresh_available: Boolean(token.refresh_token),
      secrets_echoed: false,
      import_source: importSource,
      warnings
    }
  };
}

async function importGrokCredential(
  ctx: OperatorMutationContext,
  credentialId: string,
  input: CredentialImportInput
): Promise<CredentialImportResult> {
  await requireCredential(ctx.env, "grok", credentialId);
  const sessionBlob = input.session?.trim() || input.content?.trim() || "";
  let material;
  let importSource = "manual_fields";
  let warnings: string[] = [];
  if (sessionBlob) {
    const parsed = parseGrokSessionArtifact(sessionBlob, ctx.now);
    material = parsed;
    importSource = parsed.import_source;
    warnings = parsed.warnings;
  } else {
    material = normalizeGrokImport({
      access_token: input.access_token,
      refresh_token: input.refresh_token,
      id_token: input.id_token,
      oidc_issuer: input.oidc_issuer,
      oidc_client_id: input.oidc_client_id,
      expires_at: input.expires_at,
      upstream_account_id: input.upstream_account_id,
      email: input.email
    });
  }
  await storeGrokMaterial(ctx, credentialId, material, "credential.grok_import", importSource, warnings);
  return {
    credential: await requireCredential(ctx.env, "grok", credentialId),
    diagnostics: {
      expires_at_defaulted: false,
      refresh_available: Boolean(material.refresh_token),
      secrets_echoed: false,
      import_source: importSource,
      warnings
    }
  };
}

async function storeGrokMaterial(
  ctx: OperatorMutationContext,
  credentialId: string,
  material: GrokTokenMaterial,
  action: string,
  importSource: string,
  warnings: string[]
): Promise<void> {
  readTokenResult(await tokenAuthority(ctx.env, "grok", credentialId).save({
    account_id: credentialId,
    capability_source: "grok",
    access_token: material.access_token,
    ...(material.refresh_token ? { refresh_token: material.refresh_token } : {}),
    ...(material.id_token ? { id_token: material.id_token } : {}),
    ...(material.oidc_client_id ? { oidc_client_id: material.oidc_client_id } : {}),
    ...(material.expires_at ? { expires_at: material.expires_at } : {}),
    ...(material.account_ref ? { account_ref: material.account_ref } : {}),
    ...(material.email ? { email: material.email } : {}),
    status: "active",
    last_refresh_at: ctx.now.toISOString()
  }));
  await audit(ctx, {
    action,
    targetType: "credential",
    targetId: credentialId,
    meta: {
      refresh_available: Boolean(material.refresh_token),
      import_source: importSource,
      warning_count: warnings.length
    }
  });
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
  const refreshed = readTokenResult(await tokenAuthority(ctx.env, source, credentialId).refreshNow());
  const credential = (await getCredential(ctx.env, source, credentialId)) ?? before;
  await audit(ctx, {
    action: `credential.${source}_refresh`,
    targetType: "credential",
    targetId: credentialId,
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

export async function setCredentialAdmission(ctx: OperatorMutationContext, credentialId: string, state: CredentialRow["admission_state"]): Promise<CredentialRow> {
  return commitCredentialAdmission(ctx.env, operatorActor(ctx), credentialId, state, ctx.now);
}

/** Disconnect one shared credential. Live bindings block this path. */
export async function disconnectSharedCredential(
  ctx: OperatorMutationContext,
  source: CapabilitySource,
  credentialId: string
): Promise<{
  credential_id: string;
  revoked: true;
  completion: "complete" | "partial";
  token_cleanup: "cleared" | "failed";
  recovery?: "retry_cleanup";
}> {
  const outcome = await disconnectCredential(ctx.env, operatorActor(ctx), {
    capability_source: source,
    credential_id: credentialId
  }, () => revokeStoredTokens(ctx.env, source, credentialId), ctx.now);
  return {
    credential_id: credentialId,
    revoked: true,
    completion: outcome.completion,
    token_cleanup: outcome.token_cleanup,
    ...(outcome.recovery ? { recovery: outcome.recovery } : {})
  };
}

function requireNonEmpty(value: string | null | undefined, field: string): string {
  const normalized = optionalNonEmpty(value);
  if (!normalized) {
    throw new HttpError(400, `${field} is required`, "invalid_request_error", `missing_${field}`);
  }
  return normalized;
}

function optionalNonEmpty(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}
