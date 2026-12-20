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
 * is the credential's id and `account_ref` the provider's account id. Records written
 * earlier may also hold `capability_source` and `email`; nothing reads them.
 */
export interface GrokTokenRecord {
  account_id: string;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  oidc_client_id?: string;
  expires_at?: string;
  account_ref?: string;
  status: "active" | "reauth_required" | "revoked";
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
}

/** A usable access token and the provider's account id it belongs to. */
export interface FreshAccessToken {
  access_token: string;
  upstream_account_id?: string;
}
