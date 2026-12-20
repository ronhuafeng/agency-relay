-- Keys issued before expiry became mandatory had none. Every key now expires:
-- those get the longest term a key may be issued with, one year from creation.
UPDATE api_keys SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+365 days')
WHERE expires_at IS NULL;

-- The column becomes NOT NULL, which needs a new table. Dropping the old one
-- would cascade to the bindings, so they are set aside and put back unchanged;
-- their rules are about choosing a connection and do not apply to a restore.
PRAGMA defer_foreign_keys = on;

CREATE TABLE held_bindings AS
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM api_key_surface_credentials;

CREATE TABLE held_keys AS SELECT * FROM api_keys;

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
  status TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  name TEXT,
  family_id TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (user_id) REFERENCES users(id)
);

INSERT INTO api_keys (id, user_id, key_prefix, key_hash, status, scopes, expires_at, last_used_at, created_at, revoked_at, name, family_id)
SELECT id, user_id, key_prefix, key_hash, status, scopes, expires_at, last_used_at, created_at, revoked_at, name, family_id FROM held_keys;

CREATE UNIQUE INDEX idx_api_keys_prefix ON api_keys(key_prefix);
CREATE INDEX idx_api_keys_user_status ON api_keys(user_id, status);

INSERT INTO api_key_surface_credentials (api_key_id, surface_grant, credential_id, created_at, updated_at)
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM held_bindings;

DROP TABLE held_bindings;
DROP TABLE held_keys;

CREATE TRIGGER api_key_surface_credentials_selectable_insert
BEFORE INSERT ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id
  AND (status IN ('retiring', 'revoked', 'disabled') OR admission_state = 'paused'))
BEGIN SELECT RAISE(ABORT, 'credential_not_selectable'); END;

CREATE TRIGGER api_key_surface_credentials_selectable_update
BEFORE UPDATE ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id
  AND (status IN ('retiring', 'revoked', 'disabled') OR admission_state = 'paused'))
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
WHEN NEW.surface_grant = 'surface:xai:production' AND NOT EXISTS (
  SELECT 1 FROM api_keys k JOIN xai_connection_access g ON g.user_id = k.user_id
  WHERE k.id = NEW.api_key_id AND g.credential_id = NEW.credential_id AND g.granted = 1)
BEGIN SELECT RAISE(ABORT, 'xai_access_denied'); END;

CREATE TRIGGER xai_access_binding_update BEFORE UPDATE OF credential_id, surface_grant, api_key_id ON api_key_surface_credentials
WHEN NEW.surface_grant = 'surface:xai:production' AND NOT EXISTS (
  SELECT 1 FROM api_keys k JOIN xai_connection_access g ON g.user_id = k.user_id
  WHERE k.id = NEW.api_key_id AND g.credential_id = NEW.credential_id AND g.granted = 1)
BEGIN SELECT RAISE(ABORT, 'xai_access_denied'); END;
