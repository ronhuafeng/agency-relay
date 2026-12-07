-- One admissibility predicate for new bindings and bearer use. Retain old
-- bindings across a disconnect or login-email change; do not rewrite history.
CREATE VIEW usable_personal_codex_connections AS
SELECT pc.codex_auth_id, pc.owner_user_id, pc.client_id, pc.credential_generation
FROM personal_codex_connections pc
JOIN codex_auths ca ON ca.id = pc.codex_auth_id
JOIN users u ON u.id = pc.owner_user_id
WHERE ca.kind = 'personal' AND ca.environment = 'production'
  AND ca.status = 'active' AND ca.admission_state = 'enabled'
  AND u.account_kind = 'human' AND u.status = 'active' AND u.login_capable = 1
  AND pc.session_epoch = u.console_session_epoch AND pc.vault_id IS NOT NULL;

CREATE TRIGGER personal_codex_binding_insert BEFORE INSERT ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM codex_auths WHERE id=NEW.codex_auth_id AND kind='personal')
 AND NOT EXISTS (SELECT 1 FROM usable_personal_codex_connections p JOIN api_keys k ON k.user_id=p.owner_user_id
                 WHERE k.id=NEW.api_key_id AND p.codex_auth_id=NEW.codex_auth_id)
BEGIN SELECT RAISE(ABORT,'personal_codex_unavailable'); END;

CREATE TRIGGER personal_codex_binding_update BEFORE UPDATE OF codex_auth_id,api_key_id,surface_grant ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM codex_auths WHERE id=NEW.codex_auth_id AND kind='personal')
 AND NOT EXISTS (SELECT 1 FROM usable_personal_codex_connections p JOIN api_keys k ON k.user_id=p.owner_user_id
                 WHERE k.id=NEW.api_key_id AND p.codex_auth_id=NEW.codex_auth_id)
BEGIN SELECT RAISE(ABORT,'personal_codex_unavailable'); END;

CREATE TRIGGER personal_codex_no_default_insert BEFORE INSERT ON organization_surface_credential_defaults
WHEN EXISTS (SELECT 1 FROM codex_auths WHERE id=NEW.codex_auth_id AND kind='personal')
BEGIN SELECT RAISE(ABORT,'personal_codex_unavailable'); END;

CREATE TRIGGER personal_codex_no_default_update BEFORE UPDATE OF codex_auth_id ON organization_surface_credential_defaults
WHEN EXISTS (SELECT 1 FROM codex_auths WHERE id=NEW.codex_auth_id AND kind='personal')
BEGIN SELECT RAISE(ABORT,'personal_codex_unavailable'); END;
