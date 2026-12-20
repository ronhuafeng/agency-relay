ALTER TABLE request_audit ADD COLUMN egress TEXT CHECK(egress IN ('direct','proxy'));
ALTER TABLE request_audit ADD COLUMN is_probe INTEGER NOT NULL DEFAULT 0 CHECK(is_probe IN (0,1));
CREATE INDEX request_traffic ON request_audit(created_at,plan_id,egress,status) WHERE egress IS NOT NULL;

-- Append-only policy journal. A NULL selection restores the table default.
CREATE TABLE egress_changes (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, upstream TEXT NOT NULL,
 origin TEXT NOT NULL, previous TEXT NOT NULL CHECK(previous IN ('direct','proxy')),
 selection TEXT CHECK(selection IN ('direct','proxy')), effective TEXT NOT NULL CHECK(effective IN ('direct','proxy')),
 changed INTEGER NOT NULL
);
CREATE INDEX egress_latest ON egress_changes(upstream,seq);

-- Admission and completion share a row. A lost worker leaves a bounded lease.
CREATE TABLE verification_audit (
 id TEXT PRIMARY KEY, actor TEXT NOT NULL, operation TEXT NOT NULL, upstream TEXT NOT NULL,
 connection TEXT NOT NULL, generation TEXT NOT NULL, revision TEXT NOT NULL,
 egress TEXT NOT NULL CHECK(egress IN ('direct','proxy')), colo TEXT NOT NULL,
 started INTEGER NOT NULL, finished INTEGER, cost INTEGER NOT NULL DEFAULT 0,
 status INTEGER, outcome TEXT NOT NULL DEFAULT 'running' CHECK(outcome IN
 ('running','edge','reached','success','denied','conditions','invalid','timeout','transport'))
);
CREATE INDEX verification_actor ON verification_audit(actor,started);
CREATE INDEX verification_scope ON verification_audit(upstream,operation,connection,started);
CREATE INDEX verification_active ON verification_audit(started) WHERE finished IS NULL;
