export interface CodexAuthRow {
  id: string;
  kind: "shared";
  label: string;
  upstream_email: string | null;
  upstream_account_id: string | null;
  status: string;
  admission_state: "enabled" | "paused";
  daily_usage_policy?: string | null;
  daily_usage_revision?: number;
  expires_at: string | null;
  last_refresh_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CodexToken {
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

export interface FreshAccessToken {
  access_token: string;
  account_id?: string;
}

export interface CodexAuthRefreshResult {
  auth_id: string;
  refresh_available: boolean;
}
