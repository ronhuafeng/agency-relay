import type { CapabilitySource } from "./credential-policy";
import type { TokenRecords } from "./token-authority";

/**
 * The tokens of one credential, held by its TokenAuthority Durable Object. The object's
 * name is storage identity: a ChatGPT credential's object is named by its id, a Grok
 * credential's by `subscription:` and its id.
 */
export function tokenAuthority<S extends CapabilitySource>(env: Env, source: S, id: string) {
  const stub = env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(source === "chatgpt" ? id : `subscription:${id}`));
  return {
    save: (record: TokenRecords[S]) => stub.save(source, record),
    fresh: () => stub.fresh(source),
    refreshNow: () => stub.refreshNow(source),
    revoke: () => stub.revoke(source)
  };
}

/** Removes a credential's stored token material. */
export async function revokeStoredTokens(env: Env, source: CapabilitySource, id: string): Promise<void> {
  await tokenAuthority(env, source, id).revoke();
}
