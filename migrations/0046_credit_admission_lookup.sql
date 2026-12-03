-- The financial fact outlives the member's short-lived correlation index.
CREATE INDEX idx_credit_admissions_key_time
  ON credit_admissions(user_id, key_id, admitted_at DESC, attempt_id DESC);

CREATE TABLE credit_admission_lookups (
  attempt_id TEXT PRIMARY KEY NOT NULL REFERENCES credit_admissions(attempt_id) ON DELETE CASCADE,
  lookup_hash TEXT NOT NULL,
  admitted_at TEXT NOT NULL
);
CREATE INDEX idx_credit_admission_lookups_hash ON credit_admission_lookups(lookup_hash, admitted_at DESC, attempt_id DESC);
CREATE INDEX idx_credit_admission_lookups_time ON credit_admission_lookups(admitted_at);
