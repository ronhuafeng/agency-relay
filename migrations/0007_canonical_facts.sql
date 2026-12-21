-- api_keys: `expires_at` is stored in one form, the ISO-8601 UTC text `Date#toISOString`
--   writes, so every reader compares it as text against the current instant. A row in
--   another form is rewritten to that instant; a row with no readable instant stops the
--   migration (the NOT NULL column refuses it) before anything is replaced.
-- user_surface_credit_usage: every positive debit writes exactly one credit_admissions row in
--   the same batch, so the period's admission count and latest admission time are read
--   from those rows. The counter keeps only consumed_credits, the cap it guards.
-- operator_mutation_audit: a key issuance records the key's surface grants under
--   `surface_grants`, the name the schema uses; earlier rows called them `scopes`.
-- credentials (personal): a connection is disconnected exactly when its vault_id is NULL;
--   the credential row's status says only whether the grant needs reauthorization.
--   Rows a disconnect marked `revoked` take the status a disconnect now leaves.
-- request_audit: a provider rejection is recorded as status `error` with its upstream
--   status and no error code; rows that named it `upstream_rejected` lose that code.
-- Organization defaults and service owners are written only by statements that already
--   require a usable shared credential or an organization human; the weaker trigger copies
--   of those rules go.

-- A CHECK needs a new api_keys table. Dropping the old one would delete the bindings that
-- reference it by cascade, so they are set aside and put back unchanged. The rules on
-- choosing a connection do not apply to a restore.
PRAGMA defer_foreign_keys = on;

CREATE TABLE held_api_keys AS
SELECT id, user_id, key_prefix, key_hash, strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) AS expires_at,
       last_used_at, created_at, revoked_at, name, family_id
FROM api_keys;

CREATE TABLE held_bindings AS
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM api_key_surface_credentials;

DROP TRIGGER api_key_surface_credentials_selectable_insert;
DROP TRIGGER api_key_surface_credentials_selectable_update;
DROP TRIGGER personal_codex_binding_insert;
DROP TRIGGER personal_codex_binding_update;
DROP TRIGGER xai_access_binding_insert;
DROP TRIGGER xai_access_binding_update;

DELETE FROM api_key_surface_credentials;
DROP TABLE api_keys;

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  -- The instant as toISOString writes it: text order is time order.
  expires_at TEXT NOT NULL CHECK (expires_at IS strftime('%Y-%m-%dT%H:%M:%fZ', expires_at)),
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

INSERT INTO api_keys (id, user_id, key_prefix, key_hash, expires_at, last_used_at, created_at,
                      revoked_at, name, family_id)
SELECT id, user_id, key_prefix, key_hash, expires_at, last_used_at, created_at,
       revoked_at, name, family_id
FROM held_api_keys;

INSERT INTO api_key_surface_credentials (api_key_id, surface_grant, credential_id, created_at, updated_at)
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM held_bindings;

DROP TABLE held_api_keys;
DROP TABLE held_bindings;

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

ALTER TABLE user_surface_credit_usage DROP COLUMN admitted_attempts;
ALTER TABLE user_surface_credit_usage DROP COLUMN last_seen_at;

UPDATE operator_mutation_audit
SET meta = json_set(json_remove(meta, '$.scopes'), '$.surface_grants', json_extract(meta, '$.scopes'))
WHERE action IN ('key.create', 'key.replace.create') AND json_valid(meta)
  AND json_type(meta, '$.scopes') IS NOT NULL;

DROP TRIGGER organization_defaults_selectable_insert;
DROP TRIGGER organization_defaults_selectable_update;
DROP TRIGGER personal_codex_no_default_insert;
DROP TRIGGER personal_codex_no_default_update;
DROP TRIGGER service_account_owner_insert;
DROP TRIGGER service_account_owner_update;

UPDATE credentials SET status = 'active'
WHERE kind = 'personal' AND status = 'revoked'
  AND id IN (SELECT credential_id FROM personal_codex_connections WHERE vault_id IS NULL);

UPDATE request_audit SET error_code = NULL WHERE error_code = 'upstream_rejected';
