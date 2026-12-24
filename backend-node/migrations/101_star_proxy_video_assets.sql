-- Only new video requests explicitly targeting a bound Star Proxy material
-- account create rows. The original library projection stays on its old key.
CREATE TABLE IF NOT EXISTS richbest_video_asset_jobs (
  generation_id INTEGER PRIMARY KEY,
  authorization_id TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  asset_config_id INTEGER NOT NULL,
  sources_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'preparing',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS richbest_video_asset_copies (
  source_binding_id INTEGER NOT NULL,
  source_fingerprint TEXT NOT NULL,
  scope_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  remote_name TEXT NOT NULL,
  remote_group_id TEXT,
  remote_asset_id TEXT,
  provider_request_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(source_binding_id, source_fingerprint, scope_hash)
);
