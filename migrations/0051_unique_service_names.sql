-- Service names stay reserved while disabled. Existing conflicts must be
-- resolved explicitly before applying this migration. Never rename an owner.
CREATE UNIQUE INDEX users_service_name_unique
  ON users(lower(trim(display_name)))
  WHERE account_kind = 'service';
