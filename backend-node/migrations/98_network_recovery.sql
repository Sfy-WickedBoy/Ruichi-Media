-- Opt-in only. No backfill or changes to the meaning of historical tasks.
CREATE TABLE IF NOT EXISTS submission_receipts (
  owner_user_id INTEGER NOT NULL,
  tenant_id INTEGER NOT NULL DEFAULT 0,
  operation_id TEXT NOT NULL,
  route TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  drama_id INTEGER,
  task_id TEXT,
  status_code INTEGER,
  response_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner_user_id, tenant_id, operation_id)
);
CREATE INDEX IF NOT EXISTS idx_submission_task ON submission_receipts(task_id) WHERE task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS submission_dispatches (
  authorization_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  provider_request_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_submission_dispatch_operation ON submission_dispatches(operation_id);

-- Only queued work can be claimed. The claim is committed before any provider call.
CREATE TABLE IF NOT EXISTS resource_image_queue (
  task_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  owner_user_id INTEGER NOT NULL,
  tenant_id INTEGER NOT NULL DEFAULT 0,
  drama_id INTEGER NOT NULL,
  resource_kind TEXT NOT NULL,
  resource_id INTEGER NOT NULL,
  options_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  claimed_at TEXT
);

CREATE TABLE IF NOT EXISTS media_upload_sessions (
  id TEXT PRIMARY KEY,
  owner_user_id INTEGER NOT NULL,
  tenant_id INTEGER NOT NULL DEFAULT 0,
  client_id TEXT NOT NULL,
  drama_id INTEGER,
  purpose TEXT NOT NULL,
  file_json TEXT NOT NULL,
  total_bytes INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  result_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner_user_id, tenant_id, client_id)
);
CREATE TABLE IF NOT EXISTS media_upload_parts (
  upload_id TEXT NOT NULL REFERENCES media_upload_sessions(id),
  part_number INTEGER NOT NULL,
  checksum TEXT NOT NULL,
  PRIMARY KEY (upload_id, part_number)
);
