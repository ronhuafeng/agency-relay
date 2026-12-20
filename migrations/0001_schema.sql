-- The Agency Relay database schema. A new database is built from this file;
-- later migrations change it from here.

-- Tables

CREATE TABLE operator_mutation_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_email TEXT,
  actor_subject TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  result TEXT NOT NULL,
  request_id TEXT,
  meta TEXT,
  actor_user_id TEXT, actor_role TEXT
  CHECK (actor_role IS NULL OR actor_role IN ('admin', 'user')));

CREATE TABLE oauth_pending_sessions (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  state TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
, credential_account_id TEXT);

CREATE TABLE xai_file_owners (
  file_id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('upload', 'image_output', 'video_output')),
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE user_surface_credit_usage (
  user_id TEXT NOT NULL,
  surface_grant TEXT NOT NULL,
  period_start TEXT NOT NULL
    CHECK (length(period_start) = 10 AND substr(period_start, 9, 2) = '01'),
  consumed_credits INTEGER NOT NULL DEFAULT 0
    CHECK (consumed_credits >= 0 AND consumed_credits <= 9007199254740991),
  admitted_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (admitted_attempts >= 0 AND admitted_attempts <= 9007199254740991),
  last_seen_at TEXT NOT NULL, opening_credits INTEGER
  CHECK (opening_credits IS NULL OR (opening_credits >= 0 AND opening_credits <= 9007199254740991)),
  PRIMARY KEY (user_id, surface_grant, period_start),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE upstream_identity_version (
  identity TEXT PRIMARY KEY CHECK (identity IN ('codex_cli', 'grok_build')),
  version TEXT NOT NULL
);

CREATE TABLE console_login_states (
  state TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
, return_path TEXT NOT NULL DEFAULT '/');

CREATE TABLE console_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
, session_epoch INTEGER NOT NULL DEFAULT 0);

CREATE TABLE service_account_owners (
  service_user_id TEXT PRIMARY KEY REFERENCES users(id),
  owner_user_id TEXT REFERENCES users(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE credit_admissions (
  attempt_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  key_id TEXT,
  surface_grant TEXT NOT NULL,
  period_start TEXT NOT NULL CHECK (length(period_start) = 10 AND substr(period_start, 9, 2) = '01'),
  plan_id TEXT NOT NULL,
  credit_charge INTEGER NOT NULL CHECK (credit_charge > 0 AND credit_charge <= 9007199254740991),
  admitted_at TEXT NOT NULL,
  terminal_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (terminal_confirmed IN (0, 1))
);

CREATE TABLE runtime_installations (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL UNIQUE,
  profile TEXT NOT NULL,
  profile_revision INTEGER NOT NULL,
  label TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('disabled', 'enabled', 'retired')),
  revision INTEGER NOT NULL CHECK (revision > 0),
  authority_revision INTEGER NOT NULL CHECK (authority_revision > 0),
  credential_ref TEXT,
  credential_revision INTEGER,
  operation_id TEXT,
  phase TEXT NOT NULL DEFAULT 'ready' CHECK (phase IN ('ready', 'writing', 'cleaning')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, credential_header TEXT, feishu_tools TEXT,
  CHECK ((credential_ref IS NULL) = (credential_revision IS NULL))
);

CREATE TABLE runtime_installation_access (
  installation_id TEXT NOT NULL REFERENCES runtime_installations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  state TEXT NOT NULL CHECK (state IN ('granted', 'revoked')),
  expires_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, user_id)
);

CREATE TABLE runtime_resource_reservations (
  resource TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL REFERENCES runtime_installations(id)
);

CREATE TABLE credit_admission_lookups (
  attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES credit_admissions(attempt_id) ON DELETE CASCADE,
  lookup_hash TEXT NOT NULL,
  admitted_at TEXT NOT NULL
);

CREATE TABLE codex_media_bindings (
  resource_hash TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE video_jobs (
  request_id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  capability TEXT NOT NULL CHECK (capability IN ('video_generation', 'video_edit', 'video_extension')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed', 'expired')),
  video_seconds REAL CHECK (video_seconds IS NULL OR video_seconds >= 0),
  outputs INTEGER CHECK (outputs IS NULL OR outputs >= 0),
  provider_cost_usd_ticks INTEGER CHECK (provider_cost_usd_ticks IS NULL OR provider_cost_usd_ticks >= 0),
  start_upstream_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  terminal_at TEXT,
  usage_finalized_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE request_audit (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  plan_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  key_id TEXT,
  credential_id TEXT,
  usage_observer TEXT NOT NULL DEFAULT 'none' CHECK (usage_observer IN ('responses', 'image', 'video', 'none')),
  response_model TEXT NOT NULL DEFAULT 'N/A',
  status TEXT NOT NULL,
  upstream_status INTEGER,
  error_code TEXT,
  terminal_event TEXT,
  observation_error_code TEXT,
  latency_ms INTEGER,
  input_tokens INTEGER,
  cached_input_tokens INTEGER,
  cache_write_input_tokens INTEGER CHECK (cache_write_input_tokens >= 0),
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  total_tokens INTEGER,
  provider_cost_usd_ticks INTEGER CHECK (provider_cost_usd_ticks >= 0),
  api_equivalent_usd_ticks INTEGER CHECK (api_equivalent_usd_ticks >= 0),
  api_price_version TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  canonical_email TEXT,
  login_capable INTEGER NOT NULL DEFAULT 0
    CHECK (login_capable IN (0, 1) AND (login_capable = 0 OR canonical_email IS NOT NULL)),
  console_session_epoch INTEGER NOT NULL DEFAULT 0,
  account_kind TEXT NOT NULL CHECK (account_kind IN ('human', 'service')),
  display_name TEXT,
  admin_protected INTEGER NOT NULL DEFAULT 0
    CHECK (admin_protected IN (0, 1) AND (admin_protected = 0 OR (
      role = 'admin' AND status = 'active' AND account_kind = 'human' AND login_capable = 1
    )))
);

CREATE TABLE usage_daily (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  response_model TEXT NOT NULL DEFAULT 'N/A',
  upstream_id TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL DEFAULT 0,
  ok_requests INTEGER NOT NULL DEFAULT 0,
  error_requests INTEGER NOT NULL DEFAULT 0,
  terminal_measurements INTEGER NOT NULL DEFAULT 0,
  confirmed_completions INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  token_measurements INTEGER NOT NULL DEFAULT 0,
  provider_cost_usd_ticks INTEGER NOT NULL DEFAULT 0,
  cost_measurements INTEGER NOT NULL DEFAULT 0,
  api_equivalent_usd_ticks INTEGER NOT NULL DEFAULT 0,
  api_equivalent_measurements INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (day, user_id, plan_id, response_model, upstream_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE media_usage_daily (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  upstream_id TEXT NOT NULL DEFAULT '',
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
  PRIMARY KEY (day, user_id, plan_id, capability, upstream_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE credentials (
  id TEXT PRIMARY KEY,
  capability_source TEXT NOT NULL CHECK (capability_source IN ('chatgpt', 'grok')),
  -- A personal connection belongs to one member; only ChatGPT has them.
  kind TEXT NOT NULL DEFAULT 'shared' CHECK (kind IN ('shared', 'personal')),
  label TEXT NOT NULL,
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

CREATE TABLE xai_connection_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  granted INTEGER NOT NULL DEFAULT 1 CHECK (granted IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (user_id, credential_id)
);

CREATE TABLE codex_daily_usage_observations (
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  reset_at INTEGER NOT NULL,
  window_seconds INTEGER NOT NULL,
  low_bps INTEGER NOT NULL CHECK (low_bps BETWEEN 0 AND 10000),
  high_bps INTEGER NOT NULL CHECK (high_bps BETWEEN low_bps AND 10000),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (credential_id, day, reset_at, window_seconds)
);

CREATE TABLE personal_codex_connections (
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

CREATE TABLE personal_codex_transactions (
  state_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES console_sessions(token_hash) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  session_epoch INTEGER NOT NULL,
  target_id TEXT REFERENCES "personal_codex_connections"(credential_id),
  target_generation INTEGER,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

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

CREATE TABLE api_key_surface_credentials (
  api_key_id TEXT NOT NULL,
  surface_grant TEXT NOT NULL CHECK (surface_grant IN (
    'surface:codex',
    'surface:grok',
    'surface:xai'
  )),
  credential_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The provider a surface is served by. The foreign key below makes a binding
  -- name a connection of that provider.
  capability_source TEXT GENERATED ALWAYS AS (
    CASE surface_grant WHEN 'surface:codex' THEN 'chatgpt' ELSE 'grok' END
  ) VIRTUAL,
  PRIMARY KEY (api_key_id, surface_grant),
  FOREIGN KEY (api_key_id) REFERENCES api_keys(id) ON DELETE CASCADE,
  FOREIGN KEY (credential_id, capability_source) REFERENCES credentials(id, capability_source) ON DELETE RESTRICT
);

CREATE TABLE organization_surface_credential_defaults (
  surface_grant TEXT PRIMARY KEY CHECK (surface_grant IN (
    'surface:codex',
    'surface:grok',
    'surface:xai'
  )),
  credential_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The provider a surface is served by. The foreign key below makes a binding
  -- name a connection of that provider.
  capability_source TEXT GENERATED ALWAYS AS (
    CASE surface_grant WHEN 'surface:codex' THEN 'chatgpt' ELSE 'grok' END
  ) VIRTUAL,
  FOREIGN KEY (credential_id, capability_source) REFERENCES credentials(id, capability_source) ON DELETE RESTRICT
);

CREATE TABLE organization_surface_credit_defaults (
  surface_grant TEXT PRIMARY KEY
    CHECK (surface_grant IN (
      'surface:codex',
      'surface:grok',
      'surface:xai'
    )),
  monthly_allowance INTEGER NOT NULL
    CHECK (monthly_allowance >= 0 AND monthly_allowance <= 9007199254740991),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO organization_surface_credit_defaults (surface_grant, monthly_allowance, created_at, updated_at) VALUES ('surface:codex', 0, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z');

INSERT INTO organization_surface_credit_defaults (surface_grant, monthly_allowance, created_at, updated_at) VALUES ('surface:grok', 0, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z');

INSERT INTO organization_surface_credit_defaults (surface_grant, monthly_allowance, created_at, updated_at) VALUES ('surface:xai', 0, '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z');

CREATE TABLE user_surface_credit_policies (
  user_id TEXT NOT NULL,
  surface_grant TEXT NOT NULL
    CHECK (surface_grant IN (
      'surface:codex',
      'surface:grok',
      'surface:xai'
    )),
  mode TEXT NOT NULL CHECK (mode IN ('limited', 'unlimited', 'disabled')),
  monthly_allowance INTEGER
    CHECK (monthly_allowance >= 0 AND monthly_allowance <= 9007199254740991),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, surface_grant),
  FOREIGN KEY (user_id) REFERENCES users(id),
  -- A cap exists exactly when the mode is limited.
  CHECK ((mode = 'limited') = (monthly_allowance IS NOT NULL))
);

-- Indexes

CREATE INDEX idx_operator_mutation_audit_at
  ON operator_mutation_audit(at);

CREATE INDEX idx_operator_mutation_audit_target
  ON operator_mutation_audit(target_type, target_id);

CREATE UNIQUE INDEX idx_oauth_pending_state
  ON oauth_pending_sessions(state);

CREATE INDEX idx_oauth_pending_expires
  ON oauth_pending_sessions(expires_at);

CREATE INDEX idx_xai_file_owners_user_created
  ON xai_file_owners(user_id, created_at);

CREATE INDEX idx_xai_file_owners_expiry
  ON xai_file_owners(expires_at)
  WHERE expires_at IS NOT NULL;

CREATE INDEX idx_surface_credit_usage_period
  ON user_surface_credit_usage(period_start, surface_grant);

CREATE INDEX console_login_states_expires_at ON console_login_states(expires_at);

CREATE INDEX console_sessions_user_id ON console_sessions(user_id);

CREATE INDEX service_account_owners_by_human ON service_account_owners(owner_user_id);

CREATE INDEX idx_credit_admissions_scope
  ON credit_admissions(user_id, period_start, surface_grant);

CREATE INDEX idx_credit_admissions_key_time
  ON credit_admissions(user_id, key_id, admitted_at DESC, attempt_id DESC);

CREATE INDEX idx_credit_admission_lookups_hash ON credit_admission_lookups(lookup_hash, admitted_at DESC, attempt_id DESC);

CREATE INDEX idx_credit_admission_lookups_time ON credit_admission_lookups(admitted_at);

CREATE INDEX codex_media_expiry ON codex_media_bindings(expires_at);

CREATE INDEX idx_video_jobs_user_created ON video_jobs(user_id, created_at);

CREATE INDEX idx_video_jobs_updated ON video_jobs(updated_at);

CREATE INDEX idx_request_audit_created ON request_audit(created_at);

CREATE INDEX idx_request_audit_user_created ON request_audit(user_id, created_at);

CREATE INDEX idx_request_audit_key_created ON request_audit(key_id, created_at);

CREATE INDEX idx_request_audit_request_id ON request_audit(request_id);

CREATE INDEX idx_request_audit_plan_status_created ON request_audit(plan_id, status, created_at);

CREATE UNIQUE INDEX idx_users_login_canonical_email
  ON users(canonical_email)
  WHERE login_capable = 1;

CREATE UNIQUE INDEX users_service_name_unique
  ON users(lower(trim(display_name)))
  WHERE account_kind = 'service';

CREATE INDEX idx_usage_daily_user_plan_last_seen ON usage_daily(user_id, plan_id, last_seen_at);

CREATE INDEX idx_usage_daily_user_last_seen ON usage_daily(user_id, last_seen_at);

CREATE INDEX idx_media_usage_daily_user_plan_last_seen ON media_usage_daily(user_id, plan_id, last_seen_at);

CREATE INDEX personal_codex_transactions_expiry ON personal_codex_transactions(expires_at);

CREATE UNIQUE INDEX idx_api_keys_prefix ON api_keys(key_prefix);

CREATE INDEX idx_api_keys_user_status ON api_keys(user_id, status);

CREATE INDEX idx_api_key_surface_credentials_credential ON api_key_surface_credentials(credential_id);

-- Views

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

CREATE VIEW usable_personal_codex_connections AS
SELECT pc.credential_id, pc.owner_user_id, pc.client_id, pc.credential_generation
FROM personal_codex_connections pc
JOIN credentials c ON c.id = pc.credential_id
JOIN users u ON u.id = pc.owner_user_id
WHERE c.kind = 'personal'
  AND c.status = 'active' AND c.admission_state = 'enabled'
  AND u.account_kind = 'human' AND u.status = 'active' AND u.login_capable = 1
  AND pc.session_epoch = u.console_session_epoch AND pc.vault_id IS NOT NULL;

-- Rules enforced by the database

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

CREATE TRIGGER credit_admissions_confirmation_witness
BEFORE UPDATE OF terminal_confirmed ON credit_admissions
WHEN OLD.terminal_confirmed = 0 AND NEW.terminal_confirmed = 1 AND NOT EXISTS (
  SELECT 1 FROM request_audit WHERE id = NEW.attempt_id
    AND user_id IS NEW.user_id AND key_id IS NEW.key_id AND plan_id IS NEW.plan_id
)
BEGIN SELECT RAISE(ABORT, 'credit_terminal_witness_missing'); END;

CREATE TRIGGER credit_admissions_immutable
BEFORE UPDATE ON credit_admissions
WHEN NEW.attempt_id IS NOT OLD.attempt_id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.key_id IS NOT OLD.key_id OR NEW.surface_grant IS NOT OLD.surface_grant
  OR NEW.period_start IS NOT OLD.period_start OR NEW.plan_id IS NOT OLD.plan_id
  OR NEW.credit_charge IS NOT OLD.credit_charge OR NEW.admitted_at IS NOT OLD.admitted_at
  OR NEW.terminal_confirmed < OLD.terminal_confirmed
BEGIN SELECT RAISE(ABORT, 'credit_admission_immutable'); END;

CREATE TRIGGER credit_admissions_terminal_confirm
AFTER INSERT ON request_audit
BEGIN
  UPDATE credit_admissions SET terminal_confirmed = 1 WHERE attempt_id = NEW.id;
END;

CREATE TRIGGER credit_admissions_terminal_identity
BEFORE INSERT ON request_audit
WHEN EXISTS (
  SELECT 1 FROM credit_admissions WHERE attempt_id = NEW.id
    AND (user_id IS NOT NEW.user_id OR key_id IS NOT NEW.key_id OR plan_id IS NOT NEW.plan_id)
)
BEGIN SELECT RAISE(ABORT, 'credit_terminal_identity_mismatch'); END;

CREATE TRIGGER credit_opening_immutable
BEFORE UPDATE OF opening_credits ON user_surface_credit_usage
WHEN OLD.opening_credits IS NOT NULL AND NEW.opening_credits IS NOT OLD.opening_credits
BEGIN SELECT RAISE(ABORT, 'credit_opening_immutable'); END;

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

CREATE TRIGGER runtime_access_on_human_disable
AFTER UPDATE OF status ON users
WHEN OLD.account_kind = 'human' AND OLD.status = 'active' AND NEW.status = 'disabled'
BEGIN
  UPDATE runtime_installation_access SET revision = revision + 1, updated_at = NEW.updated_at
  WHERE user_id = NEW.id;
END;

CREATE TRIGGER runtime_reserve_resource_on_create
AFTER INSERT ON runtime_installations
BEGIN
  INSERT INTO runtime_resource_reservations VALUES (NEW.resource, NEW.id);
END;

CREATE TRIGGER runtime_reserve_resource_on_move
AFTER UPDATE OF resource ON runtime_installations
WHEN OLD.resource <> NEW.resource
BEGIN
  INSERT INTO runtime_resource_reservations VALUES (NEW.resource, NEW.id);
END;

CREATE TRIGGER service_account_owner_insert BEFORE INSERT ON service_account_owners
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.service_user_id AND account_kind = 'service')
  OR (NEW.owner_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_user_id AND account_kind = 'human'
      AND status = 'active' AND login_capable = 1 AND canonical_email IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'invalid_service_owner'); END;

CREATE TRIGGER service_account_owner_update BEFORE UPDATE ON service_account_owners
WHEN NEW.service_user_id <> OLD.service_user_id
  OR (NEW.owner_user_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.owner_user_id AND account_kind = 'human'
      AND status = 'active' AND login_capable = 1 AND canonical_email IS NOT NULL))
BEGIN SELECT RAISE(ABORT, 'invalid_service_owner'); END;

CREATE TRIGGER users_service_identity_insert BEFORE INSERT ON users
WHEN NEW.account_kind = 'service' AND (
  NEW.login_capable <> 0 OR NEW.email IS NOT NULL OR NEW.canonical_email IS NOT NULL
  OR NEW.role <> 'user' OR NEW.display_name IS NULL
  OR length(trim(NEW.display_name)) NOT BETWEEN 1 AND 64
)
BEGIN SELECT RAISE(ABORT, 'invalid_service_identity'); END;

CREATE TRIGGER users_service_identity_update BEFORE UPDATE ON users
WHEN NEW.account_kind <> OLD.account_kind OR
  (NEW.account_kind = 'service' AND (
    NEW.login_capable <> 0 OR NEW.email IS NOT NULL OR NEW.canonical_email IS NOT NULL
    OR NEW.role <> 'user' OR NEW.display_name IS NULL
    OR length(trim(NEW.display_name)) NOT BETWEEN 1 AND 64
  ))
BEGIN SELECT RAISE(ABORT, 'invalid_service_identity'); END;

CREATE TRIGGER video_start_usage AFTER INSERT ON video_jobs
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, upstream_id, started_jobs, last_seen_at)
  VALUES (substr(NEW.created_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
          coalesce(NEW.start_upstream_id, ''), 1, NEW.created_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

CREATE TRIGGER video_terminal_usage AFTER UPDATE OF usage_finalized_at ON video_jobs
WHEN OLD.usage_finalized_at IS NULL AND NEW.usage_finalized_at IS NOT NULL
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, upstream_id, completed_jobs, failed_jobs,
     expired_jobs, outputs, video_seconds, output_measurements, duration_measurements,
     provider_cost_usd_ticks, cost_measurements, last_seen_at)
  VALUES (substr(NEW.usage_finalized_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
    coalesce(NEW.start_upstream_id, ''), NEW.status = 'done', NEW.status = 'failed', NEW.status = 'expired',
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
