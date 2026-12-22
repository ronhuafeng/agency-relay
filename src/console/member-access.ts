import { listMemberKeys, type PublicApiKey } from "../auth/api-keys";
import { hasXaiAccess } from "../auth/xai-access";
import { keyIsLive, type KeyLifecycle } from "../auth/key-state";
import { keyCapacityBlocker } from "../auth/bindings";
import { CREDIT_SURFACE_IDS, listSurfaceCreditStates, type CreditSurfaceId, type SurfaceCreditState } from "../auth/credits";
import { listCredentialDefaults, type OrganizationSurface } from "../auth/credential-defaults";
import { credentialUsableAs, surfaceSource } from "../auth/credential-policy";
import { CODEX_OAUTH } from "../auth/oauth";
import { assertSlotCredentialMetadata } from "../auth/slots";
import { listExecutionPlans } from "../plans/execution-plans";
import { queryClientVerification, type KeyClientVerificationRow } from "../usage/queries";

export type ReadFact<T> = { known: true; value: T } | { known: false };
export type MemberSurface = CreditSurfaceId;
export type Entitlement = "eligible" | "zero" | "disabled" | "unknown";
export type DefaultCondition = "not-granted" | "configured" | "missing" | "unavailable" | "unknown";
export interface MemberSurfaceFact {
  id: MemberSurface;
  quota: ReadFact<SurfaceCreditState>;
  entitlement: Entitlement;
  default: DefaultCondition;
  /** A new key may include this service: it is entitled and has a usable connection. */
  selectable: boolean;
  existing: ReadFact<{ total: number; live: number; metadataReady: number; metadataUnknown: number }>;
  reason: "access-denied" | "unknown" | "disabled" | "zero" | "exhausted" | "capacity" | "no-key" | "default-unavailable" | "default-unknown" | "expired" | "binding-unavailable" | "binding-unknown" | "metadata-ready";
}
export interface MemberKeyFact {
  key: PublicApiKey;
  bindings: Array<{ surface: MemberSurface; state: "not-granted" | "ready" | "paused" | "missing" | "unavailable" | "personal-reauth" | "unknown" }>;
  preflight: Array<{surface: MemberSurface; entitlement: Entitlement; replaceable: boolean | null; xaiAllowed: boolean | null}>;
  replacement: { allowed: boolean | null; reason: "permission" | "revoked" | "policy" | "binding" | "family" | "capacity" | "unknown" | null };
  family: { id: string | null; liveSecrets: number; relatives: Array<{ id: string; prefix: string; state: KeyLifecycle["state"]; expires_at: string }> };
  tasks: ReadFact<KeyClientVerificationRow[]>;
}
export interface MemberAccessModel {
  keys: ReadFact<MemberKeyFact[]>;
  surfaces: MemberSurfaceFact[];
  /** Whether the owner's key capacity admits a new key family. */
  capacity: "available" | "key_family_cap" | "unknown";
  /** An eligible personal Codex connection can serve a new Codex key. */
  personalCodex: boolean;
  /** Capacity admits a new key and at least one service is selectable. */
  canCreate: boolean;
  asOf: string;
}
interface BindingRow { api_key_id: string; surface_grant: string; credential_id: string }
interface CredentialMetadata { status: string; capability_source: string; kind: string; admission_state: "enabled" | "paused" }
const surfaces: MemberSurface[] = CREDIT_SURFACE_IDS;
const grant = (surface: MemberSurface): OrganizationSurface => `surface:${surface}`;
const surfaceOf = (scope: string): MemberSurface | null => surfaces.find(surface => scope === grant(surface)) ?? null;
const unknown = { known: false } as const;
/** The optional reads a member page shows as unknown instead of failing the document. */
export type MemberAccessRead = "keys" | "task_evidence" | "quotas" | "defaults" | "bindings" | "credential_metadata" | "xai_access" | "personal_connections";
/** Records that an optional read failed and the page shows it as unknown (ConsoleRead.degraded). */
export type DegradedRead = (read: MemberAccessRead, error: unknown) => void;
function entitlement(state: SurfaceCreditState | undefined): Entitlement {
  if (!state) return "unknown";
  if (state.mode === "disabled") return "disabled";
  return state.mode === "unlimited" || (state.monthly_allowance ?? 0) > 0 ? "eligible" : "zero";
}

/** No provider requests or token refreshes. Each independent read owns its failure.
 * `personalCodex` reports whether the owner holds a usable personal Codex connection;
 * the caller reads it with the page facts that list those connections. */
export async function readMemberAccess(env: Env, userId: string, now: Date, personalCodex: boolean | Promise<boolean> = false,
  degraded: DegradedRead = () => {}): Promise<MemberAccessModel> {
  async function read<T>(name: MemberAccessRead, operation: () => Promise<T>): Promise<ReadFact<T>> {
    try { return { known: true, value: await operation() }; } catch (error) { degraded(name, error); return unknown; }
  }
  // The task-evidence read is scoped to this account's own keys, so it starts with the
  // inventory instead of waiting for it; it is used only when that inventory has keys.
  const [inventory, verification, quotas, defaults, bindings, personal] = await Promise.all([
    read("keys", () => listMemberKeys(env, userId, now)),
    read("task_evidence", () => queryClientVerification(env, userId)),
    read("quotas", () => listSurfaceCreditStates(env, now, userId)),
    read("defaults", () => listCredentialDefaults(env)),
    read("bindings", async () => (await env.DB.prepare(`SELECT b.api_key_id, b.surface_grant, b.credential_id
      FROM api_key_surface_credentials AS b JOIN api_keys AS k ON k.id = b.api_key_id WHERE k.user_id = ?`).bind(userId).all<BindingRow>()).results),
    Promise.resolve(personalCodex).catch((error: unknown) => { degraded("personal_connections", error); return false; })
  ]);
  // Cache credential metadata by credential across old bindings and defaults.
  // A failed ChatGPT read cannot erase a known Grok key or its revoke/rename controls.
  const credentials = new Map<string, Promise<ReadFact<CredentialMetadata | null>>>();
  const permissions = new Map<string, Promise<ReadFact<boolean>>>();
  function permission(credentialId: string): Promise<ReadFact<boolean>> {
    let pending = permissions.get(credentialId);
    if (!pending) {
      pending = read("xai_access", () => hasXaiAccess(env, userId, credentialId));
      permissions.set(credentialId, pending);
    }
    return pending;
  }
  const credential = (surface: MemberSurface, id: string) => {
    const source = surfaceSource(grant(surface));
    const key = `${source}:${id}`;
    let pending = credentials.get(key);
    if (!pending) {
      pending = read("credential_metadata", async () => {
        // One statement: a personal connection is usable only by its owner's current client.
        const row = await env.DB.prepare(`SELECT status, capability_source, kind, admission_state,
            kind = 'personal' AND EXISTS (SELECT 1 FROM usable_personal_codex_connections WHERE credential_id = c.id AND owner_user_id = ?3 AND client_id = ?4) AS usable
          FROM credentials AS c WHERE id = ?1 AND capability_source = ?2`)
          .bind(id, source, userId, CODEX_OAUTH.clientId).first<CredentialMetadata & {usable: number}>();
        if (!row) return null;
        const {usable, ...meta} = row;
        if (meta.kind !== "personal") return meta;
        return usable ? meta : {...meta,status:"reauth_required"};
      });
      credentials.set(key, pending);
    }
    return pending;
  };
  const metadataAllows = (surface: MemberSurface, value: CredentialMetadata | null): boolean => {
    try { assertSlotCredentialMetadata(surfaceSource(grant(surface)), value); return true; } catch { return false; }
  };
  const serviceFacts: MemberSurfaceFact[] = await Promise.all(surfaces.map(async id => {
    const state = quotas.known ? quotas.value.find(value => value.surface_grant === grant(id)) : undefined;
    const row = defaults.known ? defaults.value.find(value => value.surface_grant === grant(id)) : undefined;
    let condition: DefaultCondition = defaults.known ? "missing" : "unknown";
    const credentialId = row?.credential_id ?? null;
    if (credentialId) {
      const [metadata, access] = await Promise.all([credential(id, credentialId), id === "xai" ? permission(credentialId) : null]);
      condition = access && !access.known ? "unknown" : access && !access.value ? "not-granted" : !metadata.known ? "unknown"
        : credentialUsableAs(surfaceSource(grant(id)), metadata.value) ? "configured" : "unavailable";
    }
    const rights = entitlement(state);
    return { id, quota: state ? { known: true, value: state } : unknown, entitlement: rights, default: condition,
      selectable: rights === "eligible" && (condition === "configured" || id === "codex" && personal),
      existing: unknown, reason: "unknown" };
  }));
  const keys = inventory.known ? inventory.value : [];
  const liveFamilies = keys.filter(key => keyIsLive(key, now.getTime())).map(key => key.family_id).filter((id): id is string => id !== null);
  const capacity = !inventory.known ? "unknown" : keyCapacityBlocker(liveFamilies, null) ? "key_family_cap" : "available";
  const observations = inventory.known && keys.length ? verification : { known: true, value: [] } as const;
  const projected: MemberKeyFact[] = await Promise.all(keys.map(async key => {
    const keySurfaces = key.scopes.map(surfaceOf);
    const conditions = await Promise.all(keySurfaces.filter((surface): surface is MemberSurface => surface !== null).map(async surface => {
      if (!bindings.known) return { surface, state: "unknown" as const, selectable: null, replaceable: null, xaiAllowed: null };
      const row = bindings.value.find(binding => binding.api_key_id === key.id && binding.surface_grant === grant(surface));
      const credentialId = row?.credential_id ?? null;
      if (!credentialId) return { surface, state: "missing" as const, selectable: false, replaceable: false, xaiAllowed: null };
      const [metadata, access] = await Promise.all([credential(surface, credentialId), surface === "xai" ? permission(credentialId) : null]);
      const replaceable = metadata.known ? metadata.value?.kind==="personal"
        ? metadata.value.status==="active" && metadata.value.admission_state==="enabled" : credentialUsableAs(surfaceSource(grant(surface)), metadata.value) : null;
      const checks = {surface, replaceable, xaiAllowed: access?.known ? access.value : null};
      if (access && !access.known) return { ...checks, state: "unknown" as const, selectable: null };
      if (access && !access.value) return { ...checks, state: "not-granted" as const, selectable: false };
      if (!metadata.known) return { ...checks, state: "unknown" as const, selectable: null };
      if (surface==="codex" && metadata.value?.admission_state==="paused") return {...checks,state:"paused" as const,selectable:false};
      if (metadata.value?.kind === "personal" && !metadataAllows(surface, metadata.value)) {
        return { ...checks, state: "personal-reauth" as const, selectable: false };
      }
      return { ...checks, state: metadataAllows(surface, metadata.value) ? "ready" as const : "unavailable" as const, selectable: replaceable };
    }));
    const relatives = keys.filter(other => key.family_id !== null && other.family_id === key.family_id);
    const liveSecrets = relatives.filter(other => keyIsLive(other, now.getTime())).length;
    let reason: MemberKeyFact["replacement"]["reason"] = null;
    if (key.status !== "active") reason = "revoked";
    // A key's surfaces are its bindings: with none there is nothing a replacement could copy.
    else if (conditions.length === 0) reason = "binding";
    else if (keySurfaces.some(surface => serviceFacts.find(fact => fact.id === surface)?.entitlement === "unknown")) reason = "unknown";
    else if (keySurfaces.some(surface => serviceFacts.find(fact => fact.id === surface)?.entitlement !== "eligible")) reason = "policy";
    else if (conditions.some(condition => condition.selectable === null) || key.family_id === null) reason = "unknown";
    else if (conditions.some(condition => condition.state === "not-granted")) reason = "permission";
    else if (conditions.some(condition => !condition.selectable)) reason = "binding";
    else {
      const blocker = keyCapacityBlocker(liveFamilies, key.family_id);
      reason = blocker === "key_family_overlap" ? "family" : blocker === "key_family_cap" ? "capacity" : null;
    }
    const preflight = conditions.map(({surface, replaceable, xaiAllowed}) => ({surface, replaceable, xaiAllowed,
      entitlement: serviceFacts.find(fact => fact.id === surface)?.entitlement ?? "unknown" as const}));
    return { key, preflight, bindings: conditions.map(({ surface, state }) => ({ surface, state })), replacement: { allowed: reason === "unknown" ? null : reason === null, reason },
      family: { id: key.family_id, liveSecrets, relatives: relatives.filter(other => other.id !== key.id).map(other => ({ id: other.id, prefix: other.key_prefix, state: other.lifecycle.state, expires_at: other.expires_at })) },
      tasks: observations.known ? { known: true, value: observations.value.filter(row => row.key_id === key.id && row.user_id === userId) } : unknown };
  }));
  for (const fact of serviceFacts) {
    const relevant = projected.filter(item => item.key.scopes.includes(grant(fact.id)));
    const active = relevant.filter(item => item.key.lifecycle.state === "active");
    const ready = active.filter(item => item.bindings.find(binding => binding.surface === fact.id)?.state === "ready").length;
    const unobserved = active.filter(item => item.bindings.find(binding => binding.surface === fact.id)?.state === "unknown").length;
    fact.existing = inventory.known ? { known: true, value: { total: relevant.length, live: active.length, metadataReady: ready, metadataUnknown: unobserved } } : unknown;
    const missingKeyReason = capacity === "key_family_cap" ? "capacity" : relevant.length ? "expired" : "no-key";
    const allAccessDenied = active.length > 0 && active.every(item => item.bindings.some(binding => binding.surface === fact.id && binding.state === "not-granted"));
    fact.reason = (allAccessDenied || (inventory.known && !active.length && fact.default === "not-granted")) ? "access-denied"
      : fact.entitlement === "unknown" ? "unknown" : fact.entitlement === "disabled" ? "disabled" : fact.entitlement === "zero" ? "zero"
      : fact.quota.known && fact.quota.value.mode === "limited" && (fact.quota.value.remaining_credits ?? 0) <= 0 ? "exhausted"
      : !inventory.known ? "unknown" : !active.length ? (fact.default === "configured" ? missingKeyReason : fact.default === "unknown" ? "default-unknown" : "default-unavailable") : ready ? "metadata-ready" : unobserved ? "binding-unknown" : "binding-unavailable";
  }
  return { keys: inventory.known ? { known: true, value: projected } : unknown, surfaces: serviceFacts, capacity,
    personalCodex: personal && serviceFacts.some(fact => fact.id === "codex" && fact.entitlement === "eligible"),
    canCreate: capacity === "available" && serviceFacts.some(fact => fact.selectable), asOf: now.toISOString() };
}

export function verificationSurface(planId: string): MemberSurface | null {
  const plan = listExecutionPlans().find(value => value.id === planId);
  return plan ? surfaceOf(plan.surfaceGrant) : null;
}
