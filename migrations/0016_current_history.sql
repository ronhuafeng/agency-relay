-- History holds only what the current design writes and can name. A change record keeps its row
-- when its action is one the console describes, its actor is a signed-in account, the operator
-- bearer or the system, and every account, key and connection it names exists: accounts, keys and
-- connections are never deleted, so a record naming a missing one, an action no code writes or a
-- maintenance actor is history of a former design and goes. Requests to an operation the catalog
-- no longer serves go the same way. Requests through a removed connection were deleted in bounded
-- batches before this migration, because one statement over them would exceed D1's resource window.
CREATE TABLE former_changes AS
SELECT id FROM control_changes
WHERE action NOT IN (
  'credential.chatgpt_create', 'credential.chatgpt_daily_usage', 'credential.chatgpt_import', 
  'credential.chatgpt_oauth_complete', 'credential.chatgpt_oauth_start', 
  'credential.chatgpt_pause', 'credential.chatgpt_refresh', 'credential.chatgpt_resume', 
  'credential.cleanup', 'credential.cleanup_retry', 'credential.disconnect', 
  'credential.force_disconnect', 'credential.grok_create', 'credential.grok_import', 
  'credential.grok_oauth_complete', 'credential.grok_oauth_start', 'credential.grok_refresh', 
  'credential.migrate_bindings', 'credential.migrate_defaults', 'credential.reauth_required', 
  'credential.refresh_failed', 'credential.refresh_recovered', 'credential.retire', 
  'credential_default.set', 'credit_default.set', 'credit_policy.delete', 'credit_policy.set', 
  'egress.restore', 'egress.set', 'key.create', 'key.credential_binding.set', 'key.rename', 
  'key.replace.create', 'key.revoke', 'key.revoke_all', 'personal_codex.connect', 
  'personal_codex.disconnect', 'personal_codex.reconnect', 'runtime.access.granted', 
  'runtime.access.revoked', 'runtime.cleanup.completed', 'runtime.configure', 
  'runtime.credential.aborted', 'runtime.credential.bound', 'runtime.credential.staged', 
  'runtime.disable', 'runtime.enable', 'runtime.path', 'runtime.rename', 'runtime.retire', 
  'runtime.tools', 'service.create', 'service.owner.change', 'service.rename', 
  'user.admin_protect', 'user.admin_unprotect', 'user.create', 'user.demote', 'user.disable', 
  'user.email', 'user.enable', 'user.jit', 'user.promote', 'xai_access.grant', 'xai_access.revoke')
  OR actor_kind NOT IN ('console', 'admin_secret', 'system')
  OR (actor_kind = 'console' AND actor_user_id IS NULL)
  OR actor_user_id NOT IN (SELECT id FROM users)
  OR EXISTS (
    SELECT 1 FROM json_each(control_changes.subjects) AS s
    WHERE (json_extract(s.value, '$[0]') = 'user' AND json_extract(s.value, '$[1]') NOT IN (SELECT id FROM users))
       OR (json_extract(s.value, '$[0]') = 'api_key' AND json_extract(s.value, '$[1]') NOT IN (SELECT id FROM api_keys))
       OR (json_extract(s.value, '$[0]') = 'credential' AND json_extract(s.value, '$[1]') NOT IN (SELECT id FROM credentials)));

DELETE FROM control_change_subjects WHERE change_id IN (SELECT id FROM former_changes);
DELETE FROM control_changes WHERE id IN (SELECT id FROM former_changes);
DROP TABLE former_changes;

DELETE FROM request_audit WHERE plan_id IN ('codex.videos_create', 'codex.video_status');
