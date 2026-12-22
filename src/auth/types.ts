export type AccountKind = "human" | "service";

/** The kinds of object a control change names. */
export const SUBJECT_TYPES = ["user", "api_key", "credential", "upstream", "operation", "tool", "policy"] as const;
export type SubjectType = typeof SUBJECT_TYPES[number];

export interface UserRow {
  id: string;
  email: string | null;
  status: string;
  role?: "admin" | "user";
  account_kind: AccountKind;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface ApiKeyRow {
  id: string;
  user_id: string;
  key_prefix: string;
  key_hash: string;
  /** Derived from `revoked_at`. */
  status: "active" | "revoked";
  /** The key's surface grants: its binding rows, in grant order. */
  grants: string[];
  name: string;
  family_id?: string;
  expires_at: string;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface AuthenticatedUser {
  user: UserRow;
  apiKey: ApiKeyRow;
}
