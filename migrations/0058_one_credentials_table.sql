-- An upstream connection was stored in one of two tables by provider:
-- `codex_auths` for ChatGPT and `subscription_accounts` for Grok. Every table that
-- points at a connection therefore carried two nullable columns, a CHECK choosing
-- between them, and triggers written once per provider. One `credentials` table
-- holds both, keyed by the id the audit and usage ledgers already record.

PRAGMA defer_foreign_keys = on;

DROP TRIGGER response_usage;
DROP VIEW response_usage_facts;
DROP VIEW usable_personal_codex_connections;

CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  capability_source TEXT NOT NULL CHECK (capability_source IN ('chatgpt', 'grok')),
  -- A personal connection belongs to one member; only ChatGPT has them.
  kind TEXT NOT NULL DEFAULT 'shared' CHECK (kind IN ('shared', 'personal')),
  label TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'production',
  status TEXT NOT NULL,
  admission_state TEXT NOT NULL DEFAULT 'enabled' CHECK (admission_state IN ('enabled', 'paused')),
  expires_at TEXT,
  last_refresh_at TEXT,
  upstream_email TEXT,
  upstream_account_id TEXT,
  daily_usage_policy TEXT CHECK (daily_usage_policy IS NULL OR json_valid(daily_usage_policy)),
  daily_usage_revision INTEGER NOT NULL DEFAULT 0,
  provider_account_ref TEXT,
  refresh_available INTEGER NOT NULL DEFAULT 0,
  reauth_required_at TEXT,
  last_success_at TEXT,
  last_failure_at TEXT,
  last_test_at TEXT,
  last_test_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, capability_source),
  CHECK (kind = 'shared' OR capability_source = 'chatgpt')
);

INSERT INTO credentials
  (id, capability_source, kind, label, environment, status, admission_state, expires_at, last_refresh_at,
   upstream_email, upstream_account_id, daily_usage_policy, daily_usage_revision, created_at, updated_at)
SELECT id, 'chatgpt', kind, label, environment, status, admission_state, expires_at, last_refresh_at,
       upstream_email, upstream_account_id, daily_usage_policy, daily_usage_revision, created_at, updated_at
FROM codex_auths;

INSERT INTO credentials
  (id, capability_source, kind, label, environment, status, expires_at, last_refresh_at,
   provider_account_ref, refresh_available, reauth_required_at, last_success_at, last_failure_at,
   last_test_at, last_test_status, created_at, updated_at)
SELECT id, capability_source, 'shared', label, environment, status, expires_at, last_refresh_at,
       provider_account_ref, refresh_available, reauth_required_at, last_success_at, last_failure_at,
       last_test_at, last_test_status, created_at, updated_at
FROM subscription_accounts;

CREATE TABLE key_bindings (
  api_key_id TEXT NOT NULL,
  surface_grant TEXT NOT NULL CHECK (surface_grant IN (
    'surface:codex:production',
    'surface:grok:production',
    'surface:xai:production'
  )),
  credential_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The provider a surface is served by. The foreign key below makes a binding
  -- name a connection of that provider.
  capability_source TEXT GENERATED ALWAYS AS (
    CASE surface_grant WHEN 'surface:codex:production' THEN 'chatgpt' ELSE 'grok' END
  ) VIRTUAL,
  PRIMARY KEY (api_key_id, surface_grant),
  FOREIGN KEY (api_key_id) REFERENCES api_keys(id) ON DELETE CASCADE,
  FOREIGN KEY (credential_id, capability_source) REFERENCES credentials(id, capability_source) ON DELETE RESTRICT
);
INSERT INTO key_bindings (api_key_id, surface_grant, credential_id, created_at, updated_at)
SELECT api_key_id, surface_grant, coalesce(codex_auth_id, subscription_account_id), created_at, updated_at
FROM api_key_surface_credentials;
DROP TABLE api_key_surface_credentials;
ALTER TABLE key_bindings RENAME TO api_key_surface_credentials;
CREATE INDEX idx_api_key_surface_credentials_credential ON api_key_surface_credentials(credential_id);

CREATE TABLE surface_defaults (
  surface_grant TEXT PRIMARY KEY CHECK (surface_grant IN (
    'surface:codex:production',
    'surface:grok:production',
    'surface:xai:production'
  )),
  credential_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The provider a surface is served by. The foreign key below makes a binding
  -- name a connection of that provider.
  capability_source TEXT GENERATED ALWAYS AS (
    CASE surface_grant WHEN 'surface:codex:production' THEN 'chatgpt' ELSE 'grok' END
  ) VIRTUAL,
  FOREIGN KEY (credential_id, capability_source) REFERENCES credentials(id, capability_source) ON DELETE RESTRICT
);
INSERT INTO surface_defaults (surface_grant, credential_id, created_at, updated_at)
SELECT surface_grant, coalesce(codex_auth_id, subscription_account_id), created_at, updated_at
FROM organization_surface_credential_defaults;
DROP TABLE organization_surface_credential_defaults;
ALTER TABLE surface_defaults RENAME TO organization_surface_credential_defaults;

CREATE TABLE xai_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  granted INTEGER NOT NULL DEFAULT 1 CHECK (granted IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (user_id, credential_id)
);
INSERT INTO xai_access (user_id, credential_id, updated_at, granted, revision)
SELECT user_id, account_id, updated_at, granted, revision FROM xai_connection_access;
DROP TABLE xai_connection_access;
ALTER TABLE xai_access RENAME TO xai_connection_access;

CREATE TABLE daily_usage_observations (
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  reset_at INTEGER NOT NULL,
  window_seconds INTEGER NOT NULL,
  low_bps INTEGER NOT NULL CHECK (low_bps BETWEEN 0 AND 10000),
  high_bps INTEGER NOT NULL CHECK (high_bps BETWEEN low_bps AND 10000),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (credential_id, day, reset_at, window_seconds)
);
INSERT INTO daily_usage_observations
SELECT account_id, day, reset_at, window_seconds, low_bps, high_bps, observed_at
FROM codex_daily_usage_observations;
DROP TABLE codex_daily_usage_observations;
ALTER TABLE daily_usage_observations RENAME TO codex_daily_usage_observations;

CREATE TABLE personal_connections (
  credential_id TEXT PRIMARY KEY REFERENCES credentials(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  session_epoch INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  upstream_account_id TEXT NOT NULL,
  credential_generation INTEGER NOT NULL CHECK(credential_generation > 0),
  vault_id TEXT UNIQUE,
  UNIQUE (client_id, subject, upstream_account_id)
);
INSERT INTO personal_connections
SELECT codex_auth_id, owner_user_id, session_epoch, client_id, subject, upstream_account_id,
       credential_generation, vault_id
FROM personal_codex_connections;

CREATE TABLE personal_transactions (
  state_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES console_sessions(token_hash) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  session_epoch INTEGER NOT NULL,
  target_id TEXT REFERENCES personal_connections(credential_id),
  target_generation INTEGER,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
INSERT INTO personal_transactions
SELECT state_hash, session_hash, owner_user_id, session_epoch, target_id, target_generation,
       client_id, redirect_uri, challenge, expires_at
FROM personal_codex_transactions;
DROP TABLE personal_codex_transactions;
DROP TABLE personal_codex_connections;
ALTER TABLE personal_connections RENAME TO personal_codex_connections;
ALTER TABLE personal_transactions RENAME TO personal_codex_transactions;
CREATE INDEX personal_codex_transactions_expiry ON personal_codex_transactions(expires_at);

DROP TABLE codex_auths;
DROP TABLE subscription_accounts;

CREATE VIEW usable_personal_codex_connections AS
SELECT pc.credential_id, pc.owner_user_id, pc.client_id, pc.credential_generation
FROM personal_codex_connections pc
JOIN credentials c ON c.id = pc.credential_id
JOIN users u ON u.id = pc.owner_user_id
WHERE c.kind = 'personal' AND c.environment = 'production'
  AND c.status = 'active' AND c.admission_state = 'enabled'
  AND u.account_kind = 'human' AND u.status = 'active' AND u.login_capable = 1
  AND pc.session_epoch = u.console_session_epoch AND pc.vault_id IS NOT NULL;

-- A retired or paused connection cannot be chosen for a key or as a default.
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

-- A personal connection serves only its owner's keys and is never a default.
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

-- The xAI surface reaches a shared provider team, so its key needs the owner's grant on that connection.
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

-- Usage is attributed to a shared connection; a member's personal connection stays unnamed.
CREATE VIEW response_usage_facts AS
SELECT a.id, a.user_id, substr(a.created_at, 1, 10) AS day, a.plan_id,
       a.response_model, a.created_at,
       coalesce(c.id, '') AS upstream_id,
       a.status = 'ok' AS ok_requests, a.status = 'error' AS error_requests,
       a.terminal_event IS NOT NULL AS terminal_measurements,
       CASE WHEN a.terminal_event = 'completed' AND a.status = 'ok' AND a.upstream_status BETWEEN 200 AND 299
            THEN 1 ELSE 0 END AS confirmed_completions,
       coalesce(a.input_tokens, 0) AS input_tokens,
       coalesce(a.cached_input_tokens, 0) AS cached_input_tokens,
       coalesce(a.output_tokens, 0) AS output_tokens,
       coalesce(a.reasoning_tokens, 0) AS reasoning_tokens,
       coalesce(a.total_tokens, 0) AS total_tokens,
       a.total_tokens IS NOT NULL AS token_measurements,
       coalesce(a.provider_cost_usd_ticks, 0) AS provider_cost_usd_ticks,
       a.provider_cost_usd_ticks IS NOT NULL AS cost_measurements,
       coalesce(a.api_equivalent_usd_ticks, 0) AS api_equivalent_usd_ticks,
       a.api_equivalent_usd_ticks IS NOT NULL AS api_equivalent_measurements
FROM request_audit a
LEFT JOIN credentials c ON c.id = a.credential_id AND c.kind = 'shared'
WHERE a.usage_observer = 'responses';

CREATE TRIGGER response_usage AFTER INSERT ON request_audit
BEGIN
  INSERT INTO usage_daily
    (day, user_id, plan_id, response_model, upstream_id,
     requests, ok_requests, error_requests, terminal_measurements, confirmed_completions, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, last_seen_at)
  SELECT day, user_id, plan_id, response_model, upstream_id,
         1, ok_requests, error_requests, terminal_measurements, confirmed_completions,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
         total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements,
         api_equivalent_usd_ticks, api_equivalent_measurements, created_at
  FROM response_usage_facts WHERE id = NEW.id
  ON CONFLICT DO UPDATE SET
    requests = requests + excluded.requests,
    ok_requests = ok_requests + excluded.ok_requests,
    error_requests = error_requests + excluded.error_requests,
    terminal_measurements = terminal_measurements + excluded.terminal_measurements,
    confirmed_completions = confirmed_completions + excluded.confirmed_completions,
    input_tokens = input_tokens + excluded.input_tokens,
    cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
    output_tokens = output_tokens + excluded.output_tokens,
    reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
    total_tokens = total_tokens + excluded.total_tokens,
    token_measurements = token_measurements + excluded.token_measurements,
    provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = cost_measurements + excluded.cost_measurements,
    api_equivalent_usd_ticks = api_equivalent_usd_ticks + excluded.api_equivalent_usd_ticks,
    api_equivalent_measurements = api_equivalent_measurements + excluded.api_equivalent_measurements,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

-- An audit row names a connection by one target type.
UPDATE operator_mutation_audit SET target_type = 'credential'
WHERE target_type IN ('codex_auth', 'subscription_account');
