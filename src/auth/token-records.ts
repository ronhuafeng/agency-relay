import type { CapabilitySource } from "./credential-policy";

/**
 * The token record of one credential, as its TokenAuthority stores it. A shared credential's
 * object holds one; a personal ChatGPT grant holds one inside its vault record.
 */
export interface CredentialTokenRecord {
  credential_id: string;
  capability_source: CapabilitySource;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  /** The OIDC client a Grok refresh token was issued to. */
  oidc_client_id?: string;
  expires_at?: string;
  upstream_account_id?: string;
  upstream_email?: string;
  /** A disconnected credential keeps no record. */
  status: "active" | "reauth_required";
  last_refresh_at?: string;
}

/** A record as a caller supplies it: the TokenAuthority object's name fixes its identity. */
export type CredentialTokenInput = Omit<CredentialTokenRecord, "credential_id" | "capability_source">;

/** Grok token material an operator supplies, before it becomes a stored record. */
export interface GrokTokenMaterial {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  oidc_client_id?: string;
  expires_at?: string;
  upstream_account_id?: string;
}

/** A usable access token and the provider's account id it belongs to. */
export interface FreshAccessToken {
  access_token: string;
  upstream_account_id?: string;
}
