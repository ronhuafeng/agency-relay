-- HMACs only. Never persist provider identifiers, SDP, upload URLs or media.
CREATE TABLE codex_media_bindings (
  resource_hash TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX codex_media_expiry ON codex_media_bindings(expires_at);
