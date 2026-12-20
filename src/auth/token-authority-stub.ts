import type { CapabilitySource } from "./credential-policy";
import type { TokenRecords } from "./token-authority";

/**
 * The tokens of one credential, held by its TokenAuthority Durable Object. The object's
 * name is storage identity: a ChatGPT credential's object is named by its id, a Grok
 * credential's by `subscription:` and its id, a name kept because live Grok records are stored under it.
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

/** The TokenAuthority object holding one generation of a personal Codex grant. */
export function personalGrantVault(env: Env, vaultId: string) {
  return env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(`personal-codex:${vaultId}`));
}
