-- An xAI grant names the Relay connection that supplies the shared team's authority.
CREATE TABLE xai_connection_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES subscription_accounts(id) ON DELETE CASCADE,
  updated_at TEXT NOT NULL,
  granted INTEGER NOT NULL DEFAULT 1 CHECK (granted IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  PRIMARY KEY (user_id, account_id)
);

-- During this one-time write, an unresolved legacy expiry must stop the whole
-- migration. SQLite does not implement JavaScript Date.parse. Ambiguity only
-- matters if no other evidence already grants the exact same connection.
CREATE TRIGGER xai_backfill_expiry_check BEFORE INSERT ON xai_connection_access
WHEN NEW.account_id IS NULL
BEGIN SELECT RAISE(ABORT, 'xai_migration_requires_legacy_expiry_review'); END;

-- Snapshot the former authorization once. A later default or quota change never
-- creates a grant. Keep existing bindings, owners, keys and balances untouched.
WITH policy AS (
  SELECT u.id AS user_id, m.mode,
    COALESCE(p.monthly_allowance, d.monthly_allowance) AS allowance
  FROM users AS u
  LEFT JOIN user_surface_credit_modes AS m ON m.user_id = u.id AND m.surface_grant = 'surface:xai:production'
  LEFT JOIN user_surface_credit_policies AS p ON p.user_id = u.id AND p.surface_grant = 'surface:xai:production'
  LEFT JOIN organization_surface_credit_defaults AS d ON d.surface_grant = 'surface:xai:production'
  WHERE u.status = 'active'
), previous_access AS (
  -- A positive effective policy allowed issuance on the exact issuance default.
  SELECT p.user_id, d.subscription_account_id AS account_id, 2 AS eligibility
  FROM policy AS p JOIN organization_surface_credential_defaults AS d ON d.surface_grant = 'surface:xai:production'
  JOIN subscription_accounts AS a ON a.id = d.subscription_account_id
  WHERE (p.mode = 'unlimited' OR (p.mode IS NULL AND p.allowance > 0))
    AND a.capability_source = 'grok' AND a.environment = 'production' AND a.status IN ('active','degraded')
  UNION
  -- Retiring connections can still serve incumbent keys. Finite zero still
  -- allows zero-charge requests. An expired active key can be replaced only
  -- under a positive issuance policy and usable replacement metadata.
  SELECT p.user_id, b.subscription_account_id,
    CASE
      WHEN k.expires_at IS NULL OR (a.status IN ('active','degraded')
        AND (p.mode = 'unlimited' OR (p.mode IS NULL AND p.allowance > 0))) THEN 2
      WHEN strftime('%Y-%m-%dT%H:%M:%fZ',k.expires_at) = k.expires_at
        OR strftime('%Y-%m-%dT%H:%M:%SZ',k.expires_at) = k.expires_at
        THEN CASE WHEN julianday(k.expires_at) > julianday('now') THEN 2 ELSE 0 END
      ELSE 1
    END AS eligibility
  FROM policy AS p JOIN api_keys AS k ON k.user_id = p.user_id
  JOIN api_key_surface_credentials AS b ON b.api_key_id = k.id
  JOIN subscription_accounts AS a ON a.id = b.subscription_account_id
  WHERE k.status = 'active' AND b.surface_grant = 'surface:xai:production'
    AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(k.scopes) THEN k.scopes ELSE '[]' END) WHERE value = b.surface_grant)
    AND a.capability_source = 'grok' AND a.environment = 'production'
    AND a.status IN ('active','degraded','retiring')
    AND (p.mode = 'unlimited' OR (p.mode IS NULL AND p.allowance >= 0))
)
INSERT INTO xai_connection_access (user_id, account_id, updated_at)
SELECT user_id, CASE WHEN MAX(eligibility) = 2 THEN account_id END, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM previous_access GROUP BY user_id, account_id HAVING MAX(eligibility) > 0;
DROP TRIGGER xai_backfill_expiry_check;

-- Check the actual key owner and actual selected connection inside every
-- issuance, replacement and rebind transaction. Failure aborts its whole batch.
CREATE TRIGGER xai_access_binding_insert BEFORE INSERT ON api_key_surface_credentials
WHEN NEW.surface_grant = 'surface:xai:production' AND NOT EXISTS (
  SELECT 1 FROM api_keys k JOIN xai_connection_access g ON g.user_id = k.user_id
  WHERE k.id = NEW.api_key_id AND g.account_id = NEW.subscription_account_id AND g.granted = 1)
BEGIN SELECT RAISE(ABORT, 'xai_access_denied'); END;

CREATE TRIGGER xai_access_binding_update BEFORE UPDATE OF subscription_account_id, surface_grant, api_key_id ON api_key_surface_credentials
WHEN NEW.surface_grant = 'surface:xai:production' AND NOT EXISTS (
  SELECT 1 FROM api_keys k JOIN xai_connection_access g ON g.user_id = k.user_id
  WHERE k.id = NEW.api_key_id AND g.account_id = NEW.subscription_account_id AND g.granted = 1)
BEGIN SELECT RAISE(ABORT, 'xai_access_denied'); END;
