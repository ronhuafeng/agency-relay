-- Four ledgers with one envelope (an id, an ISO-8601 UTC time, an action, an actor, a result):
-- request_audit (unchanged), admission_denials (new), control_changes (every state change, with
-- the objects it touches) and probes (connection and egress tests, ISO times).
--
-- This migration only adds. A migration is applied before the release that uses it, so the
-- previous Worker version runs against this schema until cutover: it keeps writing
-- operator_mutation_audit, egress_changes and verification_audit. The legacy_* triggers copy each
-- of those writes into the new tables, so nothing written in that window is lost. A later
-- migration drops the old tables, the triggers and the view once the new version is live.

-- control_changes: every state change, by a person, the operator bearer or the system.
-- `subjects` is the writer's explicit list of every object the change touches, as a JSON array
-- of [type, id] pairs; control_change_subjects indexes it so one object's history is a seek.
CREATE TABLE control_changes (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_email TEXT,
  actor_user_id TEXT,
  actor_role TEXT CHECK (actor_role IS NULL OR actor_role IN ('admin', 'user')),
  action TEXT NOT NULL,
  result TEXT NOT NULL,
  request_id TEXT,
  meta TEXT,
  subjects TEXT NOT NULL CHECK (json_valid(subjects) AND json_type(subjects) = 'array')
);
CREATE INDEX control_changes_at ON control_changes(at);
CREATE INDEX control_changes_actor ON control_changes(actor_user_id, at);

-- The closed set of objects an event can name: an account (person or service account), a key,
-- a connection (shared or personal), an upstream origin, an operation, a tool service and an
-- organization policy.
CREATE TABLE control_change_subjects (
  change_id TEXT NOT NULL REFERENCES control_changes(id),
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'api_key', 'credential', 'upstream', 'operation', 'tool', 'policy')),
  subject_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (change_id, subject_type, subject_id)
) WITHOUT ROWID;
CREATE INDEX control_change_subjects_object ON control_change_subjects(subject_type, subject_id, at);

-- An unknown subject type fails the insert, and with it the batch that carries the change.
-- A plain INSERT: OR IGNORE would also skip the CHECK and drop the unknown subject silently.
CREATE TRIGGER control_change_subjects_add AFTER INSERT ON control_changes
BEGIN
  INSERT INTO control_change_subjects (change_id, subject_type, subject_id, at)
  SELECT DISTINCT NEW.id, json_extract(value, '$[0]'), json_extract(value, '$[1]'), NEW.at
  FROM json_each(NEW.subjects)
  WHERE json_extract(value, '$[0]') IS NOT NULL AND json_extract(value, '$[1]') IS NOT NULL;
END;

-- The objects of a recorded operator change: its target and every id its details name, plus the
-- owner of a named key or personal connection. A target type outside the closed set names no
-- object; the change itself is kept.
CREATE VIEW legacy_changes AS
SELECT a.id, a.at, a.actor_kind, a.actor_email, a.actor_user_id, a.actor_role, a.action, a.result, a.request_id, a.meta,
  (SELECT json_group_array(json_array(t, i)) FROM (
    SELECT DISTINCT t, i FROM (
      SELECT CASE
          WHEN a.target_type = 'user' THEN 'user'
          WHEN a.target_type = 'api_key' THEN 'api_key'
          WHEN a.target_type = 'credential' AND a.action = 'credential_default.set' THEN 'policy'
          WHEN a.target_type IN ('credential', 'personal_codex_connection') THEN 'credential'
          WHEN a.target_type = 'runtime_installation' THEN 'tool'
          WHEN a.target_type = 'surface_credit' AND a.action = 'credit_default.set' THEN 'policy'
        END AS t,
        CASE
          WHEN a.target_type = 'credential' AND a.action = 'credential_default.set' THEN 'credential_default:' || a.target_id
          WHEN a.target_type = 'surface_credit' AND a.action = 'credit_default.set' THEN 'credit_default:' || a.target_id
          ELSE a.target_id
        END AS i
      UNION ALL SELECT 'credential', json_extract(a.m, '$.credential_id')
      UNION ALL SELECT 'credential', json_extract(a.m, '$.replacement_credential_id')
      UNION ALL SELECT 'api_key', json_extract(a.m, '$.api_key_id')
      UNION ALL SELECT 'user', json_extract(a.m, '$.user_id')
      UNION ALL SELECT 'user', json_extract(a.m, '$.owner_user_id')
      UNION ALL SELECT 'user', json_extract(a.m, '$.previous_owner_user_id')
      UNION ALL SELECT 'user', k.user_id FROM api_keys k
        WHERE k.id = CASE WHEN a.target_type = 'api_key' THEN a.target_id ELSE json_extract(a.m, '$.api_key_id') END
      UNION ALL SELECT 'user', p.owner_user_id FROM personal_codex_connections p
        WHERE a.target_type = 'personal_codex_connection' AND p.credential_id = a.target_id
    ) WHERE t IS NOT NULL AND typeof(i) = 'text'
  )) AS subjects
FROM (SELECT *, CASE WHEN json_valid(meta) THEN meta ELSE '{}' END AS m FROM operator_mutation_audit) a;

INSERT OR IGNORE INTO control_changes
  (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects)
SELECT id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects
FROM legacy_changes;

CREATE TRIGGER legacy_change_copy AFTER INSERT ON operator_mutation_audit
BEGIN
  INSERT OR IGNORE INTO control_changes
    (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects)
  SELECT id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects
  FROM legacy_changes WHERE id = NEW.id;
END;

-- egress_selections: the administrator's current egress per upstream. No row means the upstream
-- table default; `seq` orders changes for optimistic concurrency. Each change is an event in
-- control_changes.
CREATE TABLE egress_selections (
  upstream TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  selection TEXT CHECK (selection IS NULL OR selection IN ('direct', 'proxy')),
  seq INTEGER NOT NULL CHECK (seq > 0),
  updated_at TEXT NOT NULL
);

INSERT OR REPLACE INTO egress_selections (upstream, origin, selection, seq, updated_at)
SELECT upstream, origin, selection, seq,
  strftime('%Y-%m-%dT%H:%M:%S', changed / 1000, 'unixepoch') || '.' || printf('%03d', changed % 1000) || 'Z'
FROM egress_changes WHERE seq IN (SELECT MAX(seq) FROM egress_changes GROUP BY upstream);

INSERT OR IGNORE INTO control_changes
  (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects)
SELECT 'egr_' || seq,
  strftime('%Y-%m-%dT%H:%M:%S', changed / 1000, 'unixepoch') || '.' || printf('%03d', changed % 1000) || 'Z',
  'console', NULL, actor, NULL, CASE WHEN selection IS NULL THEN 'egress.restore' ELSE 'egress.set' END, 'ok', NULL,
  json_object('origin', origin, 'previous', previous, 'selection', selection, 'effective', effective),
  json_array(json_array('upstream', upstream))
FROM egress_changes;

CREATE TRIGGER legacy_egress_copy AFTER INSERT ON egress_changes
BEGIN
  INSERT OR REPLACE INTO egress_selections (upstream, origin, selection, seq, updated_at)
  VALUES (NEW.upstream, NEW.origin, NEW.selection, NEW.seq,
    strftime('%Y-%m-%dT%H:%M:%S', NEW.changed / 1000, 'unixepoch') || '.' || printf('%03d', NEW.changed % 1000) || 'Z');
  INSERT OR IGNORE INTO control_changes
    (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects)
  VALUES ('egr_' || NEW.seq,
    strftime('%Y-%m-%dT%H:%M:%S', NEW.changed / 1000, 'unixepoch') || '.' || printf('%03d', NEW.changed % 1000) || 'Z',
    'console', NULL, NEW.actor, NULL, CASE WHEN NEW.selection IS NULL THEN 'egress.restore' ELSE 'egress.set' END, 'ok', NULL,
    json_object('origin', NEW.origin, 'previous', NEW.previous, 'selection', NEW.selection, 'effective', NEW.effective),
    json_array(json_array('upstream', NEW.upstream)));
END;

-- probes: connection and egress tests. Admission and completion share a row; a lost worker
-- leaves a bounded lease. Kept 30 days by the daily retention cleanup.
CREATE TABLE probes (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL,
  upstream TEXT NOT NULL,
  connection TEXT NOT NULL,
  generation TEXT NOT NULL,
  revision TEXT NOT NULL,
  egress TEXT NOT NULL CHECK (egress IN ('direct', 'proxy')),
  colo TEXT NOT NULL,
  started TEXT NOT NULL,
  finished TEXT,
  status INTEGER,
  outcome TEXT NOT NULL DEFAULT 'running' CHECK (outcome IN
    ('running', 'edge', 'reached', 'success', 'denied', 'conditions', 'invalid', 'timeout', 'transport'))
);
CREATE INDEX probes_actor ON probes(actor, started);
CREATE INDEX probes_scope ON probes(upstream, operation, connection, started);
CREATE INDEX probes_active ON probes(started) WHERE finished IS NULL;

INSERT OR IGNORE INTO probes
  (id, actor, operation, upstream, connection, generation, revision, egress, colo, started, finished, status, outcome)
SELECT id, actor, operation, upstream, connection, generation, revision, egress, colo,
  strftime('%Y-%m-%dT%H:%M:%S', started / 1000, 'unixepoch') || '.' || printf('%03d', started % 1000) || 'Z',
  CASE WHEN finished IS NOT NULL THEN
    strftime('%Y-%m-%dT%H:%M:%S', finished / 1000, 'unixepoch') || '.' || printf('%03d', finished % 1000) || 'Z' END,
  status, outcome
FROM verification_audit;

CREATE TRIGGER legacy_probe_copy AFTER INSERT ON verification_audit
BEGIN
  INSERT OR IGNORE INTO probes
    (id, actor, operation, upstream, connection, generation, revision, egress, colo, started, finished, status, outcome)
  VALUES (NEW.id, NEW.actor, NEW.operation, NEW.upstream, NEW.connection, NEW.generation, NEW.revision, NEW.egress, NEW.colo,
    strftime('%Y-%m-%dT%H:%M:%S', NEW.started / 1000, 'unixepoch') || '.' || printf('%03d', NEW.started % 1000) || 'Z',
    CASE WHEN NEW.finished IS NOT NULL THEN
      strftime('%Y-%m-%dT%H:%M:%S', NEW.finished / 1000, 'unixepoch') || '.' || printf('%03d', NEW.finished % 1000) || 'Z' END,
    NEW.status, NEW.outcome);
END;

CREATE TRIGGER legacy_probe_finish AFTER UPDATE OF finished, status, outcome ON verification_audit
BEGIN
  UPDATE probes SET
    finished = CASE WHEN NEW.finished IS NOT NULL THEN
      strftime('%Y-%m-%dT%H:%M:%S', NEW.finished / 1000, 'unixepoch') || '.' || printf('%03d', NEW.finished % 1000) || 'Z' END,
    status = NEW.status, outcome = NEW.outcome
  WHERE id = NEW.id;
END;

-- admission_denials: how often an identified key was refused before dispatch, per UTC day, key,
-- service (its surface grant), connection and reason (the error code the client received).
-- An unidentified request has no owner and stays in the logs.
-- Writers coalesce per isolate, so `denials` is a lower bound. Kept 30 days.
-- `credential_id` is '' when the refusal came before a connection was chosen.
CREATE TABLE admission_denials (
  day TEXT NOT NULL,
  key_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  surface_grant TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  denials INTEGER NOT NULL CHECK (denials > 0),
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (day, key_id, surface_grant, credential_id, reason)
) WITHOUT ROWID;
CREATE INDEX admission_denials_user ON admission_denials(user_id, last_at);
CREATE INDEX admission_denials_key ON admission_denials(key_id, last_at);
CREATE INDEX admission_denials_credential ON admission_denials(credential_id, last_at);
CREATE INDEX admission_denials_recent ON admission_denials(last_at);

-- One connection's requests over time are an index seek, as one key's and one member's are.
CREATE INDEX request_audit_credential_created ON request_audit(credential_id, created_at);
