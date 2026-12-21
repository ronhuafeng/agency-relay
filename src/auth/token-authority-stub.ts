import type { CapabilitySource } from "./credential-policy";
import type { CredentialTokenInput } from "./token-records";

/** The tokens of one shared credential, held by the TokenAuthority object named by its credential id. */
export function tokenAuthority(env: Env, id: string) {
  const stub = env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(id));
  return {
    save: (source: CapabilitySource, record: CredentialTokenInput) => stub.save(source, id, record),
    fresh: () => stub.fresh(),
    refreshNow: () => stub.refreshNow(),
    revoke: () => stub.revoke()
  };
}

/** The TokenAuthority object holding one generation of a personal Codex grant. */
export function personalGrantVault(env: Env, vaultId: string) {
  return env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(`personal-codex:${vaultId}`));
}
