-- WordToVideo State Manager / schema 1。一库一项目，仅用于新库。
-- 线上每条连接也要启用外键和设置 busy_timeout、synchronous。
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
BEGIN IMMEDIATE;

-- 业务库只保存内容摘要。所有持久文件都应登记，禁止写入本机绝对路径。
CREATE TABLE objects (
  sha256 TEXT PRIMARY KEY CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  bytes INTEGER NOT NULL CHECK(bytes>=0),
  media_type TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE publications (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES publications(id),
  source_id TEXT REFERENCES publications(id),
  reason TEXT NOT NULL CHECK(reason IN ('init','import','adopt','edit','restore','revert','confirm')),
  source_sha TEXT NOT NULL REFERENCES objects(sha256),
  entities_sha TEXT NOT NULL REFERENCES objects(sha256),
  overrides_sha TEXT NOT NULL REFERENCES objects(sha256),
  config_sha TEXT NOT NULL REFERENCES objects(sha256),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(parent_id IS NULL OR parent_id<>id)
) STRICT;
CREATE TABLE project (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  id TEXT NOT NULL UNIQUE,
  head_id TEXT NOT NULL REFERENCES publications(id)
) STRICT;
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  parent_run TEXT REFERENCES runs(id),
  thread_id TEXT UNIQUE,
  base_id TEXT NOT NULL REFERENCES publications(id),
  graph_version TEXT NOT NULL,
  target_json TEXT NOT NULL CHECK(json_valid(target_json)),
  status TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  node_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  target_key TEXT NOT NULL,
  iteration INTEGER NOT NULL DEFAULT 0 CHECK(iteration>=0),
  status TEXT NOT NULL,
  UNIQUE(run_id,node_id,stage,target_key,iteration)
) STRICT;
CREATE TABLE executions (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES operations(id),
  attempt INTEGER NOT NULL CHECK(attempt>0),
  base_id TEXT NOT NULL REFERENCES publications(id),
  input_fingerprint TEXT NOT NULL,
  input_sha TEXT REFERENCES objects(sha256),
  status TEXT NOT NULL,
  error_json TEXT CHECK(json_valid(error_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT,
  UNIQUE(operation_id,attempt)
) STRICT;
CREATE TABLE external_tasks (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES operations(id),
  provider TEXT NOT NULL,
  request_key TEXT NOT NULL UNIQUE,
  remote_id TEXT,
  status TEXT NOT NULL,
  review_sha TEXT REFERENCES objects(sha256),
  UNIQUE(provider,remote_id)
) STRICT;
CREATE TABLE artifact_slots (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  entity_ids TEXT NOT NULL CHECK(json_valid(entity_ids) AND json_type(entity_ids)='array')
) STRICT;
CREATE TABLE artifact_revisions (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES artifact_slots(id),
  version INTEGER NOT NULL CHECK(version>0),
  execution_id TEXT NOT NULL REFERENCES executions(id),
  data_sha TEXT NOT NULL REFERENCES objects(sha256),
  output_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(slot_id,version),
  UNIQUE(slot_id,id)
) STRICT;
CREATE TABLE revision_assets (
  revision_id TEXT NOT NULL REFERENCES artifact_revisions(id),
  role TEXT NOT NULL,
  ordinal INTEGER NOT NULL DEFAULT 0 CHECK(ordinal>=0),
  sha256 TEXT NOT NULL REFERENCES objects(sha256),
  PRIMARY KEY(revision_id,role,ordinal)
) STRICT;
CREATE TABLE dependencies (
  revision_id TEXT NOT NULL REFERENCES artifact_revisions(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  source_key TEXT NOT NULL,
  selector TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('generation','routing','validation')),
  mode TEXT NOT NULL CHECK(mode IN ('current','pinned')),
  observed_revision TEXT REFERENCES artifact_revisions(id),
  value_hash TEXT NOT NULL,
  PRIMARY KEY(revision_id,ordinal),
  CHECK(mode<>'pinned' OR observed_revision IS NOT NULL)
) STRICT;
CREATE INDEX reverse_dependencies ON dependencies(source_key,selector,revision_id);
CREATE TABLE publication_members (
  publication_id TEXT NOT NULL REFERENCES publications(id) DEFERRABLE INITIALLY DEFERRED,
  slot_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  PRIMARY KEY(publication_id,slot_id),
  FOREIGN KEY(slot_id,revision_id) REFERENCES artifact_revisions(slot_id,id)
) STRICT;
CREATE INDEX member_history ON publication_members(slot_id,revision_id);
CREATE TABLE receipts (
  command TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  operation_id TEXT REFERENCES operations(id),
  publication_id TEXT REFERENCES publications(id),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  PRIMARY KEY(command,request_id)
) STRICT;
CREATE INDEX receipts_by_op ON receipts(operation_id);
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

-- 先写完整成员，再写发布行封存；同一个事务内完成。旧版不能补写成员。
CREATE TRIGGER seal_members BEFORE INSERT ON publication_members
WHEN EXISTS(SELECT 1 FROM publications WHERE id=NEW.publication_id)
BEGIN SELECT RAISE(ABORT,'publication already sealed'); END;
CREATE TRIGGER frozen_members BEFORE UPDATE ON publication_members
BEGIN SELECT RAISE(ABORT,'immutable publication members'); END;
CREATE TRIGGER keep_members BEFORE DELETE ON publication_members
BEGIN SELECT RAISE(ABORT,'immutable publication members'); END;
CREATE TRIGGER frozen_publications BEFORE UPDATE ON publications
BEGIN SELECT RAISE(ABORT,'immutable publication'); END;
CREATE TRIGGER keep_publications BEFORE DELETE ON publications
BEGIN SELECT RAISE(ABORT,'immutable publication'); END;
CREATE TRIGGER frozen_revisions BEFORE UPDATE ON artifact_revisions
BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
CREATE TRIGGER keep_revisions BEFORE DELETE ON artifact_revisions
BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
CREATE TRIGGER head_appends BEFORE UPDATE OF head_id ON project
WHEN (SELECT parent_id FROM publications WHERE id=NEW.head_id) IS NOT OLD.head_id
BEGIN SELECT RAISE(ABORT,'new publication must extend current HEAD'); END;
INSERT INTO schema_migrations(version,name) VALUES(1,'bootstrap');
PRAGMA user_version=1;
COMMIT;
