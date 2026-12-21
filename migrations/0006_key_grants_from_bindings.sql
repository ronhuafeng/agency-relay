-- A key's surface grants are its api_key_surface_credentials rows. Issuance writes one
-- binding per grant, a binding row is only ever rebound, and a key's bindings stay after
-- revocation, so api_keys.scopes held the same fact twice. The copy goes.

-- The migration stops before the drop if any active key's copy names a different set of
-- surfaces than its bindings.
CREATE TABLE IF NOT EXISTS key_grants_match_bindings (mismatched INTEGER NOT NULL CHECK (mismatched = 0));
INSERT INTO key_grants_match_bindings
SELECT COUNT(*) FROM api_keys AS k
WHERE k.revoked_at IS NULL AND (
  NOT json_valid(k.scopes)
  OR EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(k.scopes) THEN k.scopes ELSE '[]' END) AS grant_copy
    WHERE NOT EXISTS (SELECT 1 FROM api_key_surface_credentials AS b
                      WHERE b.api_key_id = k.id AND b.surface_grant = grant_copy.value))
  OR EXISTS (
    SELECT 1 FROM api_key_surface_credentials AS b
    WHERE b.api_key_id = k.id AND NOT EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(k.scopes) THEN k.scopes ELSE '[]' END) AS grant_copy
      WHERE grant_copy.value = b.surface_grant))
);
DROP TABLE key_grants_match_bindings;

ALTER TABLE api_keys DROP COLUMN scopes;
