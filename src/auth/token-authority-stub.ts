import type { CredentialKind } from "./credential-defaults";
import type { TokenRecords } from "./token-authority";

/**
 * The tokens of one connection, held by its TokenAuthority Durable Object. The object's
 * name is storage identity: a ChatGPT connection's object is named by its id, a Grok
 * connection's by `subscription:` and its id.
 */
export function tokenAuthority<K extends CredentialKind>(env: Env, kind: K, id: string) {
  const stub = env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(kind === "codex" ? id : `subscription:${id}`));
  return {
    save: (record: TokenRecords[K]) => stub.save(kind, record),
    fresh: () => stub.fresh(kind),
    refreshNow: () => stub.refreshNow(kind),
    revoke: () => stub.revoke(kind),
    purge: () => stub.purge(kind)
  };
}

/** Removes a connection's stored token material. */
export async function revokeStoredTokens(env: Env, kind: CredentialKind, id: string): Promise<void> {
  await tokenAuthority(env, kind, id).revoke();
}
