-- An audit row carried its time twice: `created_at` always equals `at`.
ALTER TABLE operator_mutation_audit DROP COLUMN created_at;

-- A personal credit policy change was first recorded under the table's name.
-- It is the same object the later rows call `surface_credit`, with the same id.
UPDATE operator_mutation_audit SET target_type = 'surface_credit'
WHERE target_type = 'user_surface_credit_policy';
