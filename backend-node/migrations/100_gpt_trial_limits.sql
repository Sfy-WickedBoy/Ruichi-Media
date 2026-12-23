-- Opt-in one-time allowances for a newly staged GPT connection. Never backfill.
CREATE TABLE IF NOT EXISTS gpt_trial_limits (
  connection_id INTEGER PRIMARY KEY REFERENCES ai_provider_connections(id),
  credential_digest TEXT NOT NULL UNIQUE,
  base_url TEXT NOT NULL,
  limit_micro INTEGER NOT NULL CHECK (limit_micro > 0),
  member_count INTEGER NOT NULL CHECK (member_count > 0),
  share_micro INTEGER NOT NULL CHECK (share_micro > 0 AND share_micro * member_count <= limit_micro),
  created_at TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  confirmed_at TEXT,
  confirmed_by INTEGER,
  stopped_at TEXT
);

-- Lifetime balances are separate from gpt_monthly_accounts and never roll over.
CREATE TABLE IF NOT EXISTS gpt_trial_members (
  connection_id INTEGER NOT NULL REFERENCES gpt_trial_limits(connection_id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  total_recharged_micro INTEGER NOT NULL CHECK (total_recharged_micro > 0),
  balance_micro INTEGER NOT NULL,
  frozen_micro INTEGER NOT NULL DEFAULT 0,
  total_consumed_micro INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (connection_id,user_id),
  CHECK (balance_micro >= frozen_micro AND frozen_micro >= 0 AND total_consumed_micro >= 0
    AND balance_micro + total_consumed_micro = total_recharged_micro)
);
CREATE INDEX IF NOT EXISTS idx_gpt_trial_members_user ON gpt_trial_members(user_id);

-- One trial submission per reservation. Retain both uncertain and rejected attempts.
CREATE TABLE IF NOT EXISTS gpt_trial_authorizations (
  authorization_id TEXT PRIMARY KEY REFERENCES gpt_operations(authorization_id),
  connection_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  call_id TEXT UNIQUE REFERENCES cost_calls(id),
  FOREIGN KEY (connection_id, user_id) REFERENCES gpt_trial_members(connection_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_gpt_trial_usage ON gpt_trial_authorizations(connection_id,user_id);
