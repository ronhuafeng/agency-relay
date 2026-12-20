import type { CredentialKind } from "./credential-defaults";
import type { TokenAuthority } from "./token-authority";

/**
 * The TokenAuthority Durable Object that holds one connection's tokens. The name is
 * storage identity: a ChatGPT connection's object is named by its id, a Grok
 * connection's by `subscription:` and its id.
 */
export function tokenAuthority(env: Env, kind: CredentialKind, id: string): DurableObjectStub<TokenAuthority> {
  return env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(kind === "codex" ? id : `subscription:${id}`));
}

/** Removes a connection's stored token material. */
export async function revokeStoredTokens(env: Env, kind: CredentialKind, id: string): Promise<void> {
  const stub = tokenAuthority(env, kind, id);
  await (kind === "codex" ? stub.revoke() : stub.revokeSubscription());
}
