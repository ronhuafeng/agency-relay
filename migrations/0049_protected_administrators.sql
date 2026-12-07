ALTER TABLE users ADD COLUMN admin_protected INTEGER NOT NULL DEFAULT 0
  CHECK (
    admin_protected IN (0, 1)
    AND (admin_protected = 0 OR (
      role = 'admin' AND status = 'active' AND account_kind = 'human' AND login_capable = 1
    ))
  );
