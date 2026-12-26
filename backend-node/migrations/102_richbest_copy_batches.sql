CREATE TABLE IF NOT EXISTS richbest_copy_batches (
  request_key TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL,
  tenant_id INTEGER NOT NULL,
  config_id INTEGER NOT NULL,
  target_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS richbest_copy_items (
  request_key TEXT NOT NULL,
  binding_id INTEGER NOT NULL,
  owner_id INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(request_key,binding_id)
);
CREATE TABLE IF NOT EXISTS richbest_price_aliases (
  tenant_id INTEGER NOT NULL,
  service_type TEXT NOT NULL CHECK(service_type IN ('text','video','image')),
  model TEXT NOT NULL,
  original_model TEXT NOT NULL,
  PRIMARY KEY(tenant_id,service_type,model)
);
