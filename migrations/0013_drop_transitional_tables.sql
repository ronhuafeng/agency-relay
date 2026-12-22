-- Drop what the ledgers replaced. Nothing reads or writes these since the release after 0011:
-- changes are in control_changes, connection and egress tests in probes, egress choices in
-- egress_selections, and Surface Credit admission no longer keeps a lookup journal. Writes the
-- previous version made between 0011 and that release are not copied.
DROP VIEW legacy_changes;
DROP TABLE operator_mutation_audit;
DROP TABLE egress_changes;
DROP TABLE verification_audit;
DROP TABLE credit_admission_lookups;
