-- A person's policy for a surface was split across two tables: a finite
-- allowance in one, an unlimited or disabled mode in the other. Four triggers
-- kept a person from having a row in both. One table whose rows carry the mode
-- states the same rule as a column constraint.

CREATE TABLE credit_policy (
  user_id TEXT NOT NULL,
  surface_grant TEXT NOT NULL
    CHECK (surface_grant IN (
      'surface:codex:production',
      'surface:grok:production',
      'surface:xai:production'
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

INSERT INTO credit_policy (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at)
SELECT user_id, surface_grant, 'limited', monthly_allowance, created_at, updated_at
FROM user_surface_credit_policies;

INSERT INTO credit_policy (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at)
SELECT user_id, surface_grant, mode, NULL, created_at, updated_at
FROM user_surface_credit_modes;

-- The exclusion triggers go with their tables.
DROP TABLE user_surface_credit_modes;
DROP TABLE user_surface_credit_policies;
ALTER TABLE credit_policy RENAME TO user_surface_credit_policies;
