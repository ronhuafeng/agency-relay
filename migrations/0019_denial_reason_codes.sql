-- An admission denial's reason is the error code the client received. Refusals counted under codes
-- the request path no longer returns are folded into the code it returns for the same refusal:
-- an unknown route is `not_found`, every permanent refresh failure is `reauth_required`, a transient
-- Codex refresh failure is `codex_token_refresh_failed`, and a key rebound after slot selection is
-- `credential_binding_unavailable`.
WITH renamed(old_reason, reason) AS (VALUES
  ('path_not_allowed', 'not_found'),
  ('missing_refresh_token', 'reauth_required'),
  ('missing_grok_oidc_metadata', 'reauth_required'),
  ('invalid_grant', 'reauth_required'),
  ('invalid_client', 'reauth_required'),
  ('invalid_token_response', 'codex_token_refresh_failed'),
  ('codex_binding_unavailable', 'credential_binding_unavailable')
)
INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
SELECT d.day, d.key_id, d.user_id, d.surface_grant, d.credential_id, r.reason, d.denials, d.first_at, d.last_at
FROM admission_denials d JOIN renamed r ON r.old_reason = d.reason WHERE true
ON CONFLICT (day, key_id, surface_grant, credential_id, reason) DO UPDATE SET
  denials = denials + excluded.denials,
  first_at = min(first_at, excluded.first_at),
  last_at = max(last_at, excluded.last_at);

DELETE FROM admission_denials WHERE reason IN ('path_not_allowed', 'missing_refresh_token', 'missing_grok_oidc_metadata',
  'invalid_grant', 'invalid_client', 'invalid_token_response', 'codex_binding_unavailable');
