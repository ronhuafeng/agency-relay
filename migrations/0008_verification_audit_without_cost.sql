-- A probe runs only free plans (`scenarioFor` requires a zero credit charge), so a verification
-- attempt has no cost to record; nothing wrote or read this column.
ALTER TABLE verification_audit DROP COLUMN cost;
