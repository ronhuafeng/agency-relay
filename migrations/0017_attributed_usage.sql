-- Usage names the connection it went through: a shared connection, or '' for a member's own
-- subscription in usage_daily. Rows written before the connection was recorded cannot say which
-- connection carried them, and no member had an own subscription before 2026-12-08, so those rows
-- go. Media usage is only ever through a shared connection. Records of operations the catalog
-- no longer serves go too.
PRAGMA defer_foreign_keys = on;

DELETE FROM usage_daily WHERE credential_id = '' AND day < '2026-12-08';
DELETE FROM usage_daily WHERE plan_id = 'codex.responses_compact';
DELETE FROM credit_admissions WHERE plan_id IN ('codex.videos_create', 'codex.video_status');

CREATE TABLE held_video_jobs AS
SELECT request_id_hash, user_id, plan_id, capability, status, video_seconds, outputs, provider_cost_usd_ticks,
       start_credential_id, created_at, updated_at, terminal_at, usage_finalized_at
FROM video_jobs WHERE start_credential_id IS NOT NULL;
CREATE TABLE held_media_usage AS SELECT * FROM media_usage_daily WHERE credential_id <> '';

DROP TABLE video_jobs;
DROP TABLE media_usage_daily;

CREATE TABLE media_usage_daily (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  started_jobs INTEGER NOT NULL DEFAULT 0,
  completed_jobs INTEGER NOT NULL DEFAULT 0,
  failed_jobs INTEGER NOT NULL DEFAULT 0,
  expired_jobs INTEGER NOT NULL DEFAULT 0,
  outputs INTEGER NOT NULL DEFAULT 0,
  video_seconds REAL NOT NULL DEFAULT 0,
  output_measurements INTEGER NOT NULL DEFAULT 0,
  duration_measurements INTEGER NOT NULL DEFAULT 0,
  provider_cost_usd_ticks INTEGER NOT NULL DEFAULT 0,
  cost_measurements INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (day, user_id, plan_id, capability, credential_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (credential_id) REFERENCES credentials(id)
);
CREATE INDEX idx_media_usage_daily_user_plan_last_seen ON media_usage_daily(user_id, plan_id, last_seen_at);
INSERT INTO media_usage_daily SELECT * FROM held_media_usage;

CREATE TABLE video_jobs (
  request_id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  capability TEXT NOT NULL CHECK (capability IN ('video_generation', 'video_edit', 'video_extension')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed', 'expired')),
  video_seconds REAL CHECK (video_seconds IS NULL OR video_seconds >= 0),
  outputs INTEGER CHECK (outputs IS NULL OR outputs >= 0),
  provider_cost_usd_ticks INTEGER CHECK (provider_cost_usd_ticks IS NULL OR provider_cost_usd_ticks >= 0),
  start_credential_id TEXT NOT NULL REFERENCES credentials(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  terminal_at TEXT,
  usage_finalized_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX idx_video_jobs_user_created ON video_jobs(user_id, created_at);
CREATE INDEX idx_video_jobs_updated ON video_jobs(updated_at);
-- Restored before the usage triggers exist: their usage is already in media_usage_daily.
INSERT INTO video_jobs SELECT * FROM held_video_jobs;
DROP TABLE held_video_jobs;
DROP TABLE held_media_usage;

CREATE TRIGGER video_start_usage AFTER INSERT ON video_jobs
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, credential_id, started_jobs, last_seen_at)
  VALUES (substr(NEW.created_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
          NEW.start_credential_id, 1, NEW.created_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

CREATE TRIGGER video_terminal_usage AFTER UPDATE OF usage_finalized_at ON video_jobs
WHEN OLD.usage_finalized_at IS NULL AND NEW.usage_finalized_at IS NOT NULL
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, credential_id, completed_jobs, failed_jobs,
     expired_jobs, outputs, video_seconds, output_measurements, duration_measurements,
     provider_cost_usd_ticks, cost_measurements, last_seen_at)
  VALUES (substr(NEW.usage_finalized_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
    NEW.start_credential_id, NEW.status = 'done', NEW.status = 'failed', NEW.status = 'expired',
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.outputs, 0) ELSE 0 END,
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.video_seconds, 0) ELSE 0 END,
    NEW.status = 'done' AND NEW.outputs IS NOT NULL, NEW.status = 'done' AND NEW.video_seconds IS NOT NULL,
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.provider_cost_usd_ticks, 0) ELSE 0 END,
    NEW.status = 'done' AND NEW.provider_cost_usd_ticks IS NOT NULL,
    NEW.usage_finalized_at)
  ON CONFLICT DO UPDATE SET
    completed_jobs = completed_jobs + excluded.completed_jobs,
    failed_jobs = failed_jobs + excluded.failed_jobs,
    expired_jobs = expired_jobs + excluded.expired_jobs,
    outputs = outputs + excluded.outputs,
    video_seconds = video_seconds + excluded.video_seconds,
    output_measurements = output_measurements + excluded.output_measurements,
    duration_measurements = duration_measurements + excluded.duration_measurements,
    provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = cost_measurements + excluded.cost_measurements,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

-- A pending sign-in always names the connection it completes.
CREATE TABLE held_oauth_pending AS SELECT * FROM oauth_pending_sessions WHERE credential_id IS NOT NULL;
DROP TABLE oauth_pending_sessions;
CREATE TABLE oauth_pending_sessions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  state TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  credential_id TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_oauth_pending_state ON oauth_pending_sessions(state);
CREATE INDEX idx_oauth_pending_expires ON oauth_pending_sessions(expires_at);
INSERT INTO oauth_pending_sessions SELECT * FROM held_oauth_pending;
DROP TABLE held_oauth_pending;

-- The Worker has one OAuth client and one callback address; rows do not repeat them. An egress
-- selection is named by its upstream, whose origin the upstream table owns.
ALTER TABLE egress_selections DROP COLUMN origin;
ALTER TABLE personal_codex_transactions DROP COLUMN client_id;
ALTER TABLE personal_codex_transactions DROP COLUMN redirect_uri;

CREATE TABLE held_personal_codex AS
SELECT credential_id, owner_user_id, session_epoch, subject, upstream_account_id, credential_generation, vault_id
FROM personal_codex_connections;
DROP VIEW usable_personal_codex_connections;
DROP TABLE personal_codex_connections;
CREATE TABLE personal_codex_connections (
  credential_id TEXT PRIMARY KEY REFERENCES credentials(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  session_epoch INTEGER NOT NULL,
  subject TEXT NOT NULL,
  upstream_account_id TEXT NOT NULL,
  credential_generation INTEGER NOT NULL CHECK(credential_generation > 0),
  vault_id TEXT UNIQUE,
  UNIQUE (subject, upstream_account_id)
);
INSERT INTO personal_codex_connections SELECT * FROM held_personal_codex;
DROP TABLE held_personal_codex;
CREATE VIEW usable_personal_codex_connections AS
SELECT pc.credential_id, pc.owner_user_id, pc.credential_generation
FROM personal_codex_connections pc
JOIN credentials c ON c.id = pc.credential_id
JOIN users u ON u.id = pc.owner_user_id
WHERE c.kind = 'personal'
  AND c.status = 'active' AND c.admission_state = 'enabled'
  AND u.account_kind = 'human' AND u.status = 'active'
  AND pc.session_epoch = u.console_session_epoch AND pc.vault_id IS NOT NULL;

-- Every key belongs to a replacement chain named by the chain's first key. Keys issued before
-- chains had that name carry it now; the key table is rebuilt for the constraint, with its
-- bindings set aside and put back unchanged.
CREATE TABLE held_api_keys AS
SELECT id, user_id, key_prefix, key_hash, expires_at, last_used_at, created_at, revoked_at,
       name,
       CASE WHEN family_id GLOB 'legacy:?*' THEN 'family:' || substr(family_id, 8) ELSE family_id END AS family_id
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
  name TEXT NOT NULL,
  -- A key's replacement chain: the id of the chain's first key.
  family_id TEXT NOT NULL CHECK (family_id GLOB 'family:?*'),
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
