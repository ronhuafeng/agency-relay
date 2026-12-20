import type { CapabilitySource } from "./credential-policy";

/**
 * The token record a ChatGPT credential stores, in the shape it is stored in: `auth_id`
 * is the credential's id and `account_id` the provider's account id.
 */
export interface ChatGptTokenRecord {
  auth_id: string;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_at?: string;
  account_id?: string;
  email?: string;
  status: "active" | "reauth_required" | "revoked";
  last_refresh_at?: string;
}

/**
 * The token record a Grok credential stores, in the shape it is stored in: `account_id`
 * is the credential's id and `account_ref` the provider's account id.
 */
export interface GrokTokenRecord {
  account_id: string;
  capability_source: CapabilitySource;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  oidc_client_id?: string;
  expires_at?: string;
  account_ref?: string;
  email?: string;
  status: "pending_credential" | "active" | "reauth_required" | "retiring" | "revoked";
  last_refresh_at?: string;
}

/** Grok token material an operator supplies, before it becomes a stored record. */
export interface GrokTokenMaterial {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  oidc_client_id?: string;
  expires_at?: string;
  account_ref?: string;
  email?: string;
}

/** A usable access token and the provider's account id it belongs to. */
export interface FreshAccessToken {
  access_token: string;
  upstream_account_id?: string;
}
