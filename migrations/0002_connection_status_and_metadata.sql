-- A connection's status becomes a closed set, the statuses something writes, and seven
-- columns that had a writer and no reader go. The provider's account id that Grok
-- connections kept in provider_account_ref moves to upstream_account_id, the column
-- ChatGPT connections already use.
UPDATE credentials SET upstream_account_id = provider_account_ref
WHERE upstream_account_id IS NULL AND provider_account_ref IS NOT NULL;

-- A CHECK and a dropped column need a new table. Dropping the old one would delete or
-- be refused by the rows that reference it, so those are set aside and put back
-- unchanged. The rules on choosing a connection do not apply to a restore.
PRAGMA defer_foreign_keys = on;

CREATE TABLE held_credentials AS
SELECT id, capability_source, kind, label, status, admission_state, expires_at, last_refresh_at,
       upstream_email, upstream_account_id, daily_usage_policy, daily_usage_revision, created_at, updated_at
FROM credentials;

CREATE TABLE held_bindings AS
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM api_key_surface_credentials;

CREATE TABLE held_defaults AS
SELECT surface_grant, credential_id, created_at, updated_at FROM organization_surface_credential_defaults;

CREATE TABLE held_xai_access AS
SELECT user_id, credential_id, updated_at, granted, revision FROM xai_connection_access;

CREATE TABLE held_daily_usage AS
SELECT credential_id, day, reset_at, window_seconds, low_bps, high_bps, observed_at FROM codex_daily_usage_observations;

CREATE TABLE held_personal_connections AS
SELECT credential_id, owner_user_id, session_epoch, client_id, subject, upstream_account_id, credential_generation, vault_id
FROM personal_codex_connections;

CREATE TABLE held_personal_transactions AS
SELECT state_hash, session_hash, owner_user_id, session_epoch, target_id, target_generation, client_id, redirect_uri, challenge, expires_at
FROM personal_codex_transactions;

DROP TRIGGER api_key_surface_credentials_selectable_insert;
DROP TRIGGER api_key_surface_credentials_selectable_update;
DROP TRIGGER organization_defaults_selectable_insert;
DROP TRIGGER organization_defaults_selectable_update;
DROP TRIGGER personal_codex_binding_insert;
DROP TRIGGER personal_codex_binding_update;
DROP TRIGGER personal_codex_no_default_insert;
DROP TRIGGER personal_codex_no_default_update;
DROP TRIGGER xai_access_binding_insert;
DROP TRIGGER xai_access_binding_update;

DELETE FROM personal_codex_transactions;
DELETE FROM personal_codex_connections;
DELETE FROM api_key_surface_credentials;
DELETE FROM organization_surface_credential_defaults;
DELETE FROM xai_connection_access;
DELETE FROM codex_daily_usage_observations;
DROP TABLE credentials;

CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  capability_source TEXT NOT NULL CHECK (capability_source IN ('chatgpt', 'grok')),
  -- A personal connection belongs to one member; only ChatGPT has them.
  kind TEXT NOT NULL DEFAULT 'shared' CHECK (kind IN ('shared', 'personal')),
  label TEXT NOT NULL,
  -- pending_credential: no token yet. retiring: serves the keys bound to it and takes
  -- no new ones. revoked: disconnected.
  status TEXT NOT NULL CHECK (status IN ('pending_credential', 'active', 'reauth_required', 'retiring', 'revoked')),
  admission_state TEXT NOT NULL DEFAULT 'enabled' CHECK (admission_state IN ('enabled', 'paused')),
  expires_at TEXT,
  last_refresh_at TEXT,
  upstream_email TEXT,
  -- The provider's own id for the account.
  upstream_account_id TEXT,
  daily_usage_policy TEXT CHECK (daily_usage_policy IS NULL OR json_valid(daily_usage_policy)),
  daily_usage_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, capability_source),
  CHECK (kind = 'shared' OR capability_source = 'chatgpt')
);

INSERT INTO credentials
  (id, capability_source, kind, label, status, admission_state, expires_at, last_refresh_at,
   upstream_email, upstream_account_id, daily_usage_policy, daily_usage_revision, created_at, updated_at)
SELECT id, capability_source, kind, label, status, admission_state, expires_at, last_refresh_at,
       upstream_email, upstream_account_id, daily_usage_policy, daily_usage_revision, created_at, updated_at
FROM held_credentials;

INSERT INTO xai_connection_access (user_id, credential_id, updated_at, granted, revision)
SELECT user_id, credential_id, updated_at, granted, revision FROM held_xai_access;

INSERT INTO codex_daily_usage_observations (credential_id, day, reset_at, window_seconds, low_bps, high_bps, observed_at)
SELECT credential_id, day, reset_at, window_seconds, low_bps, high_bps, observed_at FROM held_daily_usage;

INSERT INTO personal_codex_connections
  (credential_id, owner_user_id, session_epoch, client_id, subject, upstream_account_id, credential_generation, vault_id)
SELECT credential_id, owner_user_id, session_epoch, client_id, subject, upstream_account_id, credential_generation, vault_id
FROM held_personal_connections;

INSERT INTO personal_codex_transactions
  (state_hash, session_hash, owner_user_id, session_epoch, target_id, target_generation, client_id, redirect_uri, challenge, expires_at)
SELECT state_hash, session_hash, owner_user_id, session_epoch, target_id, target_generation, client_id, redirect_uri, challenge, expires_at
FROM held_personal_transactions;

INSERT INTO api_key_surface_credentials (api_key_id, surface_grant, credential_id, created_at, updated_at)
SELECT api_key_id, surface_grant, credential_id, created_at, updated_at FROM held_bindings;

INSERT INTO organization_surface_credential_defaults (surface_grant, credential_id, created_at, updated_at)
SELECT surface_grant, credential_id, created_at, updated_at FROM held_defaults;

DROP TABLE held_personal_transactions;
DROP TABLE held_personal_connections;
DROP TABLE held_daily_usage;
DROP TABLE held_xai_access;
DROP TABLE held_defaults;
DROP TABLE held_bindings;
DROP TABLE held_credentials;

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

CREATE TRIGGER organization_defaults_selectable_insert
BEFORE INSERT ON organization_surface_credential_defaults
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND admission_state = 'paused')
BEGIN SELECT RAISE(ABORT, 'credential_not_selectable'); END;

CREATE TRIGGER organization_defaults_selectable_update
BEFORE UPDATE ON organization_surface_credential_defaults
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND admission_state = 'paused')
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

CREATE TRIGGER personal_codex_no_default_insert BEFORE INSERT ON organization_surface_credential_defaults
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND kind = 'personal')
BEGIN SELECT RAISE(ABORT, 'personal_codex_unavailable'); END;

CREATE TRIGGER personal_codex_no_default_update BEFORE UPDATE OF credential_id ON organization_surface_credential_defaults
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id AND kind = 'personal')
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
