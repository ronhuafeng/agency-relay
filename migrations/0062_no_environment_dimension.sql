-- There was one environment, so naming it added nothing: a grant was
-- `surface:<x>:production`, a Grok or xAI plan id carried `.production.`, and
-- every connection stored `environment = 'production'`. The names lose that
-- segment and the column goes.
PRAGMA defer_foreign_keys = on;

-- Triggers and views are restated at the end; none may fire or be re-checked
-- while the names underneath them change.
DROP VIEW response_usage_facts;
DROP VIEW usable_personal_codex_connections;
DROP TRIGGER api_key_surface_credentials_selectable_insert;
DROP TRIGGER api_key_surface_credentials_selectable_update;
DROP TRIGGER credit_admissions_confirmation_witness;
DROP TRIGGER credit_admissions_immutable;
DROP TRIGGER credit_admissions_terminal_confirm;
DROP TRIGGER credit_admissions_terminal_identity;
DROP TRIGGER credit_opening_immutable;
DROP TRIGGER organization_defaults_selectable_insert;
DROP TRIGGER organization_defaults_selectable_update;
DROP TRIGGER personal_codex_binding_insert;
DROP TRIGGER personal_codex_binding_update;
DROP TRIGGER personal_codex_no_default_insert;
DROP TRIGGER personal_codex_no_default_update;
DROP TRIGGER response_usage;
DROP TRIGGER runtime_access_on_human_disable;
DROP TRIGGER runtime_reserve_resource_on_create;
DROP TRIGGER runtime_reserve_resource_on_move;
DROP TRIGGER service_account_owner_insert;
DROP TRIGGER service_account_owner_update;
DROP TRIGGER users_service_identity_insert;
DROP TRIGGER users_service_identity_update;
DROP TRIGGER video_start_usage;
DROP TRIGGER video_terminal_usage;
DROP TRIGGER xai_access_binding_insert;
DROP TRIGGER xai_access_binding_update;

-- The allowed grants are a CHECK, so the table is restated.
CREATE TABLE api_key_surface_credentials_renamed (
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

INSERT INTO api_key_surface_credentials_renamed (api_key_id, surface_grant, credential_id, created_at, updated_at)
SELECT api_key_id, replace(surface_grant, ':production', ''), credential_id, created_at, updated_at FROM api_key_surface_credentials;

DROP TABLE api_key_surface_credentials;
ALTER TABLE api_key_surface_credentials_renamed RENAME TO api_key_surface_credentials;
CREATE INDEX idx_api_key_surface_credentials_credential ON api_key_surface_credentials(credential_id);

-- The allowed grants are a CHECK, so the table is restated.
CREATE TABLE organization_surface_credential_defaults_renamed (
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

INSERT INTO organization_surface_credential_defaults_renamed (surface_grant, credential_id, created_at, updated_at)
SELECT replace(surface_grant, ':production', ''), credential_id, created_at, updated_at FROM organization_surface_credential_defaults;

DROP TABLE organization_surface_credential_defaults;
ALTER TABLE organization_surface_credential_defaults_renamed RENAME TO organization_surface_credential_defaults;

-- The allowed grants are a CHECK, so the table is restated.
CREATE TABLE organization_surface_credit_defaults_renamed (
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

INSERT INTO organization_surface_credit_defaults_renamed (surface_grant, monthly_allowance, created_at, updated_at)
SELECT replace(surface_grant, ':production', ''), monthly_allowance, created_at, updated_at FROM organization_surface_credit_defaults;

DROP TABLE organization_surface_credit_defaults;
ALTER TABLE organization_surface_credit_defaults_renamed RENAME TO organization_surface_credit_defaults;

-- The allowed grants are a CHECK, so the table is restated.
CREATE TABLE user_surface_credit_policies_renamed (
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

INSERT INTO user_surface_credit_policies_renamed (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at)
SELECT user_id, replace(surface_grant, ':production', ''), mode, monthly_allowance, created_at, updated_at FROM user_surface_credit_policies;

DROP TABLE user_surface_credit_policies;
ALTER TABLE user_surface_credit_policies_renamed RENAME TO user_surface_credit_policies;

UPDATE api_keys SET scopes = replace(scopes, ':production"', '"');
UPDATE user_surface_credit_usage SET surface_grant = replace(surface_grant, ':production', '');
UPDATE credit_admissions
SET surface_grant = replace(surface_grant, ':production', ''), plan_id = replace(plan_id, '.production.', '.');
UPDATE request_audit SET plan_id = replace(plan_id, '.production.', '.') WHERE plan_id LIKE '%.production.%';
UPDATE usage_daily SET plan_id = replace(plan_id, '.production.', '.') WHERE plan_id LIKE '%.production.%';
UPDATE media_usage_daily SET plan_id = replace(plan_id, '.production.', '.') WHERE plan_id LIKE '%.production.%';
UPDATE video_jobs SET plan_id = replace(plan_id, '.production.', '.') WHERE plan_id LIKE '%.production.%';

-- Audit rows name grants in their target and details, and connection rows
-- recorded the environment they were created with.
UPDATE operator_mutation_audit SET target_id = replace(target_id, ':production', '')
WHERE target_id LIKE '%:production%';
UPDATE operator_mutation_audit SET meta = replace(meta, ':production', '')
WHERE meta LIKE '%:production%';
UPDATE operator_mutation_audit SET meta = json_remove(meta, '$.environment')
WHERE json_valid(meta) AND json_type(meta, '$.environment') IS NOT NULL;

ALTER TABLE credentials DROP COLUMN environment;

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
