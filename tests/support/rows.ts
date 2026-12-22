import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/**
 * One builder per seeded row kind. A builder writes the columns a test names and leaves every
 * other column to the schema's own default. A required column without a schema default gets a
 * synthetic value; the database still enforces its CHECK, FOREIGN KEY and trigger rules.
 * Builders take snake_case column names, so a renamed column changes the call sites with it.
 * A row kind without a builder of its own goes through `seedRow`, which names every column it
 * writes.
 */

/** created_at / updated_at of a seeded row unless the test names its own (`at` sets both). */
export const SEEDED_AT = "2026-06-01T00:00:00.000Z";

type Database = DatabaseSync | { readonly sqlite: DatabaseSync };
type Value = string | number | boolean | null | undefined;
type Row = Record<string, Value>;
type Stamped = { at?: string; created_at?: string; updated_at?: string };

export type UserSeed = Row & Stamped & {
  id: string;
  /**
   * A person's login mailbox, stored as given (the schema requires it canonical). A person
   * without one (or with null) gets a synthetic mailbox outside every organization domain; a
   * service has none.
   */
  email?: string | null;
  role?: "admin" | "user";
  status?: "active" | "disabled";
  account_kind?: "human" | "service";
  display_name?: string | null;
};

export function seedUser(db: Database, seed: UserSeed): void {
  const { at, ...row } = defined(seed);
  const service = row.account_kind === "service";
  seedRow(db, "users", {
    status: "active",
    account_kind: "human",
    ...stamps(at),
    ...row,
    email: service ? null : row.email ?? syntheticMailbox(row.id)
  });
}

/** A canonical mailbox no organization domain matches, derived from the row id. */
function syntheticMailbox(id: string): string {
  const local = id.toLowerCase().replace(/[^a-z0-9._+-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${local || "user"}@seeded.invalid`;
}

export type CredentialSeed = Row & Stamped & {
  id: string;
  capability_source?: "chatgpt" | "grok";
  kind?: "shared" | "personal";
  label?: string;
  status?: "pending_credential" | "active" | "reauth_required" | "retiring" | "revoked";
};

/** A provider connection. Defaults: a shared, active ChatGPT connection labelled with its id. */
export function seedCredential(db: Database, seed: CredentialSeed): void {
  const { at, ...row } = defined(seed);
  seedRow(db, "credentials", {
    capability_source: "chatgpt",
    label: row.id,
    status: "active",
    ...stamps(at),
    ...row
  });
}

export type KeySeed = Record<string, Value | readonly string[] | Record<string, string>> & Omit<Stamped, "updated_at"> & {
  id: string;
  user_id: string;
  /** `status` is derived from `revoked_at`; "revoked" without `revoked_at` revokes at creation. */
  status?: "active" | "revoked";
  /** `family:<id>` unless named; keys of one family name the same value. */
  family_id?: string;
  /**
   * surface_grant → credential id, written as api_key_surface_credentials rows. These rows are
   * the key's grants; a key seeded without them grants no surface.
   */
  bindings?: Record<string, string>;
  /** created_at / updated_at of the binding rows; the key's created_at unless named. */
  bound_at?: string;
  /** A key has no grant list of its own; its bindings are its grants. */
  grants?: never;
};

/**
 * An API key row. The defaults name a key no request can present (the prefix and hash are
 * synthetic); a test that authenticates with the key passes its real prefix and hash.
 */
export function seedKey(db: Database, seed: KeySeed): void {
  const { at, bindings = {}, bound_at, status, ...columns } = seed;
  const row = defined(columns as Row & { id: string });
  const createdAt = row.created_at ?? at ?? SEEDED_AT;
  seedRow(db, "api_keys", {
    name: `key ${row.id}`,
    key_prefix: `prefix_${row.id}`,
    key_hash: `hash_${row.id}`,
    expires_at: "2099-01-01T00:00:00.000Z",
    family_id: `family:${row.id}`,
    ...row,
    revoked_at: status === "revoked" ? row.revoked_at ?? createdAt : row.revoked_at,
    created_at: createdAt
  });
  const boundAt = bound_at ?? createdAt;
  for (const [surfaceGrant, credentialId] of Object.entries(bindings)) {
    seedRow(db, "api_key_surface_credentials", {
      api_key_id: row.id,
      surface_grant: surfaceGrant,
      credential_id: credentialId,
      created_at: boundAt,
      updated_at: boundAt
    });
  }
}

/**
 * A monthly credit allowance. Without `user_id` it sets the organization default of one surface,
 * or of every surface; with `user_id` it writes that member's policy for one surface.
 */
export function setAllowance(
  db: Database,
  allowance: number | "unlimited" | "disabled",
  scope: { user_id?: string; surface_grant?: string; at?: string } = {}
): void {
  const sqlite = sqliteOf(db);
  if (scope.user_id === undefined) {
    if (typeof allowance !== "number") throw new TypeError("An organization default is a number");
    if (scope.surface_grant === undefined) {
      sqlite.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance = ?").run(allowance);
    } else {
      sqlite.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance = ? WHERE surface_grant = ?")
        .run(allowance, scope.surface_grant);
    }
    return;
  }
  if (scope.surface_grant === undefined) throw new TypeError("A member policy names one surface");
  const at = scope.at ?? SEEDED_AT;
  sqlite.prepare(
    `INSERT INTO user_surface_credit_policies
       (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, surface_grant) DO UPDATE SET
       mode = excluded.mode, monthly_allowance = excluded.monthly_allowance, updated_at = excluded.updated_at`
  ).run(...values([
    scope.user_id,
    scope.surface_grant,
    typeof allowance === "number" ? "limited" : allowance,
    typeof allowance === "number" ? allowance : null,
    at,
    at
  ]));
}

/** The organization's default connection for one surface. */
export function setDefaultCredential(db: Database, surfaceGrant: string, credentialId: string, at = SEEDED_AT): void {
  sqliteOf(db).prepare(
    `INSERT INTO organization_surface_credential_defaults (surface_grant, credential_id, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (surface_grant) DO UPDATE SET credential_id = excluded.credential_id, updated_at = excluded.updated_at`
  ).run(surfaceGrant, credentialId, at, at);
}

export type CreditUsageSeed = Row & {
  user_id: string;
  surface_grant: string;
  period_start: string;
  consumed_credits?: number;
};

/** A member's consumed credits in one monthly period. */
export function seedCreditUsage(db: Database, seed: CreditUsageSeed): void {
  seedRow(db, "user_surface_credit_usage", defined(seed));
}

export type PersonalConnectionSeed = Row & {
  credential_id: string;
  owner_user_id: string;
  upstream_account_id?: string;
  vault_id?: string | null;
};

/**
 * The owner side of a personal ChatGPT connection; its `credentials` row (kind 'personal') must
 * exist first. Defaults make it usable: session epoch 0, generation 1 and a vault.
 */
export function seedPersonalConnection(db: Database, seed: PersonalConnectionSeed): void {
  seedRow(db, "personal_codex_connections", {
    session_epoch: 0,
    subject: `subject_${seed.credential_id}`,
    upstream_account_id: `account_${seed.credential_id}`,
    credential_generation: 1,
    vault_id: `vault_${seed.credential_id}`,
    ...defined(seed)
  });
}

/** A column given as `undefined` is not named, so the builder's default still applies. */
function defined<T extends Row>(row: T): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as T;
}

/** One row of `table` with exactly the named columns; every other column keeps its schema default. */
export function seedRow(db: Database, table: string, row: Row): void {
  const columns = Object.keys(row).filter((column) => row[column] !== undefined);
  sqliteOf(db).prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
  ).run(...values(columns.map((column) => row[column])));
}

function stamps(at: string | undefined): { created_at: string; updated_at: string } {
  return { created_at: at ?? SEEDED_AT, updated_at: at ?? SEEDED_AT };
}

function values(input: readonly Value[]): SQLInputValue[] {
  return input.map((value) => typeof value === "boolean" ? Number(value) : value ?? null);
}

function sqliteOf(db: Database): DatabaseSync {
  return "sqlite" in db ? db.sqlite : db;
}
