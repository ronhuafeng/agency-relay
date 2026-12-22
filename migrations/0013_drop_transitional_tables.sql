-- Drop the tables the ledgers hold: changes are in control_changes, connection and egress tests
-- in probes, egress choices in egress_selections, and Surface Credit admission keeps no lookup
-- journal.
DROP VIEW legacy_changes;
DROP TABLE operator_mutation_audit;
DROP TABLE egress_changes;
DROP TABLE verification_audit;
DROP TABLE credit_admission_lookups;
