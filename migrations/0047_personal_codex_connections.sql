-- Sticky key bindings keep their physical codex_auths ID; org-only operations
-- continue to select kind='shared'. Provider tokens never enter D1.
CREATE TABLE personal_codex_connections (
  codex_auth_id TEXT PRIMARY KEY REFERENCES codex_auths(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  session_epoch INTEGER NOT NULL,
  issuer TEXT NOT NULL,
  client_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  credential_generation INTEGER NOT NULL CHECK(credential_generation > 0),
  vault_id TEXT UNIQUE,
  cleanup_vault_id TEXT UNIQUE,
  upstream_cleanup TEXT CHECK(upstream_cleanup IN ('pending','confirmed','unconfirmed')),
  CHECK (cleanup_vault_id IS NULL OR (vault_id IS NULL AND upstream_cleanup IS NOT NULL AND upstream_cleanup IN ('pending','unconfirmed'))),
  UNIQUE (issuer, client_id, subject)
);
CREATE TABLE personal_codex_transactions (
  state_hash TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES console_sessions(token_hash) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  session_epoch INTEGER NOT NULL,
  target_id TEXT REFERENCES personal_codex_connections(codex_auth_id),
  target_generation INTEGER,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX personal_codex_transactions_expiry ON personal_codex_transactions(expires_at);
