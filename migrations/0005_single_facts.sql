-- Each fact is stored once and every status column holds only values code writes.
-- users: the login mailbox is `email`, stored canonical. A person always has one and a
--   service never does, so `login_capable` (always account_kind = 'human') goes.
--   `status` is active or disabled.
-- api_keys: revocation is the only status change, so `status` is derived from `revoked_at`.
-- user_surface_credit_usage: the opening balance of a finished one-time migration goes.
-- operator_mutation_audit: `actor_subject` was always NULL. A console session actor is
--   recorded as 'console'.
-- request_audit: three columns had a writer and no reader, and one error code is renamed.

-- A CHECK and a dropped column need new users and api_keys tables. Dropping the old ones
-- would delete the rows that reference them by cascade, so those are set aside and put
-- back unchanged. The rules on choosing a connection do not apply to a restore.
PRAGMA defer_foreign_keys = on;

CREATE TABLE held_users AS
SELECT id, lower(trim(canonical_email)) AS email, status, created_at, updated_at, role,
       console_session_epoch, account_kind, display_name, admin_protected
FROM users;

CREATE TABLE held_api_keys AS
SELECT id, user_id, key_prefix, key_hash, scopes, expires_at, last_used_at, created_at,
       CASE WHEN status = 'active' THEN NULL ELSE COALESCE(revoked_at, created_at) END AS revoked_at,
       name, family_id
FROM api_keys;

CREATE TABLE held_bindings AS
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM api_key_surface_credentials;

CREATE TABLE held_xai_access AS
SELECT user_id, credential_id, updated_at, granted, revision FROM xai_connection_access;

DROP TRIGGER api_key_surface_credentials_selectable_insert;
DROP TRIGGER api_key_surface_credentials_selectable_update;
DROP TRIGGER personal_codex_binding_insert;
DROP TRIGGER personal_codex_binding_update;
DROP TRIGGER xai_access_binding_insert;
DROP TRIGGER xai_access_binding_update;
DROP TRIGGER service_account_owner_insert;
DROP TRIGGER service_account_owner_update;
DROP TRIGGER credit_opening_immutable;
DROP VIEW usable_personal_codex_connections;

DELETE FROM api_key_surface_credentials;
DELETE FROM xai_connection_access;
DROP TABLE api_keys;
DROP TABLE users;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  -- A person's organization login mailbox: trimmed, lower-case, one @, no spaces or
  -- control characters. A service account has none.
  -- The mailbox as canonicalMailbox writes it: one '@', no whitespace or control
  -- character. SQLite folds only ASCII case, so folding other letters stays with that writer.
  -- D1 refuses a GLOB pattern over 50 bytes, so the excluded characters are given as ranges.
  email TEXT CHECK (email IS NULL OR (
    email = lower(trim(email)) AND email GLOB '?*@?*' AND email NOT GLOB '*@*@*'
    AND email NOT GLOB ('*[' || char(1) || '-' || char(32, 127, 160, 5760, 8192) || '-'
      || char(8202, 8232, 8233, 8239, 8287, 12288, 65279) || ']*')
  )),
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  console_session_epoch INTEGER NOT NULL DEFAULT 0,
  account_kind TEXT NOT NULL CHECK (account_kind IN ('human', 'service')),
  display_name TEXT,
  admin_protected INTEGER NOT NULL DEFAULT 0
    CHECK (admin_protected IN (0, 1) AND (admin_protected = 0 OR (
      role = 'admin' AND status = 'active' AND account_kind = 'human'
    ))),
  CHECK ((account_kind = 'human') = (email IS NOT NULL))
);

CREATE UNIQUE INDEX idx_users_email ON users(email);
CREATE UNIQUE INDEX users_service_name_unique
  ON users(lower(trim(display_name)))
  WHERE account_kind = 'service';

CREATE TRIGGER runtime_access_on_human_disable
AFTER UPDATE OF status ON users
WHEN OLD.account_kind = 'human' AND OLD.status = 'active' AND NEW.status = 'disabled'
BEGIN
  UPDATE runtime_installation_access SET revision = revision + 1, updated_at = NEW.updated_at
  WHERE user_id = NEW.id;
END;

CREATE TRIGGER users_service_identity_insert BEFORE INSERT ON users
WHEN NEW.account_kind = 'service' AND (
  NEW.email IS NOT NULL OR NEW.role <> 'user' OR NEW.display_name IS NULL
  OR length(trim(NEW.display_name)) NOT BETWEEN 1 AND 64
)
BEGIN SELECT RAISE(ABORT, 'invalid_service_identity'); END;

CREATE TRIGGER users_service_identity_update BEFORE UPDATE ON users
WHEN NEW.account_kind <> OLD.account_kind OR
  (NEW.account_kind = 'service' AND (
    NEW.email IS NOT NULL OR NEW.role <> 'user' OR NEW.display_name IS NULL
    OR length(trim(NEW.display_name)) NOT BETWEEN 1 AND 64
  ))
BEGIN SELECT RAISE(ABORT, 'invalid_service_identity'); END;

INSERT INTO users (id, email, status, created_at, updated_at, role, console_session_epoch,
                   account_kind, display_name, admin_protected)
SELECT id, email, status, created_at, updated_at, role, console_session_epoch,
       account_kind, display_name, admin_protected
FROM held_users;

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  name TEXT,
  family_id TEXT NOT NULL DEFAULT '',
  -- Revocation is the only change of status; the revocation time records it.
  status TEXT GENERATED ALWAYS AS (CASE WHEN revoked_at IS NULL THEN 'active' ELSE 'revoked' END) VIRTUAL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE UNIQUE INDEX idx_api_keys_prefix ON api_keys(key_prefix);
CREATE INDEX idx_api_keys_user_status ON api_keys(user_id, status);

INSERT INTO api_keys (id, user_id, key_prefix, key_hash, scopes, expires_at, last_used_at, created_at,
                      revoked_at, name, family_id)
SELECT id, user_id, key_prefix, key_hash, scopes, expires_at, last_used_at, created_at,
       revoked_at, name, family_id
FROM held_api_keys;

INSERT INTO api_key_surface_credentials (api_key_id, surface_grant, credential_id, created_at, updated_at)
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM held_bindings;

INSERT INTO xai_connection_access (user_id, credential_id, updated_at, granted, revision)
SELECT user_id, credential_id, updated_at, granted, revision FROM held_xai_access;

DROP TABLE held_users;
DROP TABLE held_api_keys;
DROP TABLE held_bindings;
DROP TABLE held_xai_access;

CREATE VIEW usable_personal_codex_connections AS
SELECT pc.credential_id, pc.owner_user_id, pc.client_id, pc.credential_generation
FROM personal_codex_connections pc
JOIN credentials c ON c.id = pc.credential_id
JOIN users u ON u.id = pc.owner_user_id
WHERE c.kind = 'personal'
  AND c.status = 'active' AND c.admission_state = 'enabled'
  AND u.account_kind = 'human' AND u.status = 'active'
  AND pc.session_epoch = u.console_session_epoch AND pc.vault_id IS NOT NULL;

CREATE TRIGGER service_account_owner_insert BEFORE INSERT ON service_account_owners
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.service_user_id AND account_kind = 'service')
  OR (NEW.owner_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_user_id AND account_kind = 'human' AND status = 'active'))
BEGIN SELECT RAISE(ABORT, 'invalid_service_owner'); END;

CREATE TRIGGER service_account_owner_update BEFORE UPDATE ON service_account_owners
WHEN NEW.service_user_id <> OLD.service_user_id
  OR (NEW.owner_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_user_id AND account_kind = 'human' AND status = 'active'))
BEGIN SELECT RAISE(ABORT, 'invalid_service_owner'); END;

CREATE TRIGGER api_key_surface_credentials_selectable_insert
BEFORE INSERT ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id
  AND (status IN ('retiring', 'revoked') OR admission_state = 'paused'))
BEGIN SELECT RAISE(ABORT, 'credential_not_selectable'); END;

CREATE TRIGGER api_key_surface_credentials_selectable_update
BEFORE UPDATE ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id
  AND (status IN ('retiring', 'revoked') OR admission_state = 'paused'))
BEGIN SELECT RAISE(ABORT, 'credential_not_selectable'); END;

CREATE TRIGGER personal_codex_binding_insert BEFORE INSERT ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND kind = 'personal')
 AND NOT EXISTS (SELECT 1 FROM usable_personal_codex_connections p JOIN api_keys k ON k.user_id = p.owner_user_id
                 WHERE k.id = NEW.api_key_id AND p.credential_id = NEW.credential_id)
BEGIN SELECT RAISE(ABORT, 'personal_codex_unavailable'); END;

CREATE TRIGGER personal_codex_binding_update BEFORE UPDATE OF credential_id, api_key_id, surface_grant ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND kind = 'personal')
 AND NOT EXISTS (SELECT 1 FROM usable_personal_codex_connections p JOIN api_keys k ON k.user_id = p.owner_user_id
                 WHERE k.id = NEW.api_key_id AND p.credential_id = NEW.credential_id)
BEGIN SELECT RAISE(ABORT, 'personal_codex_unavailable'); END;

CREATE TRIGGER xai_access_binding_insert BEFORE INSERT ON api_key_surface_credentials
WHEN NEW.surface_grant = 'surface:xai' AND NOT EXISTS (
  SELECT 1 FROM api_keys k JOIN xai_connection_access g ON g.user_id = k.user_id
  WHERE k.id = NEW.api_key_id AND g.credential_id = NEW.credential_id AND g.granted = 1)
BEGIN SELECT RAISE(ABORT, 'xai_access_denied'); END;

CREATE TRIGGER xai_access_binding_update BEFORE UPDATE OF credential_id, surface_grant, api_key_id ON api_key_surface_credentials
WHEN NEW.surface_grant = 'surface:xai' AND NOT EXISTS (
  SELECT 1 FROM api_keys k JOIN xai_connection_access g ON g.user_id = k.user_id
  WHERE k.id = NEW.api_key_id AND g.credential_id = NEW.credential_id AND g.granted = 1)
BEGIN SELECT RAISE(ABORT, 'xai_access_denied'); END;

ALTER TABLE user_surface_credit_usage DROP COLUMN opening_credits;

UPDATE operator_mutation_audit SET actor_kind = 'console' WHERE actor_kind = 'access';
ALTER TABLE operator_mutation_audit DROP COLUMN actor_subject;

ALTER TABLE request_audit DROP COLUMN observation_error_code;
ALTER TABLE request_audit DROP COLUMN cache_write_input_tokens;
ALTER TABLE request_audit DROP COLUMN api_price_version;

-- One transport-failure code for every provider; earlier Codex rows used their own name.
UPDATE request_audit SET error_code = 'provider_upstream_transport_error'
WHERE error_code = 'codex_upstream_transport_error';
