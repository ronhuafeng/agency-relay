-- Only the latest explicit tool check, scoped to the owner and grant generation.
-- No catalog, arguments, link identifiers or provider responses are retained.
CREATE TABLE personal_mcp_checks (
  credential_id TEXT NOT NULL REFERENCES personal_codex_connections(credential_id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  generation INTEGER NOT NULL,
  tool_hash TEXT NOT NULL,
  started TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('success','failed','unknown')),
  PRIMARY KEY (credential_id, owner_user_id, generation, tool_hash)
) WITHOUT ROWID;
