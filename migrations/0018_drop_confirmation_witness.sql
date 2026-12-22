-- Only request_audit's insert confirms an admission, after credit_admissions_terminal_identity matched it.
DROP TRIGGER credit_admissions_confirmation_witness;
