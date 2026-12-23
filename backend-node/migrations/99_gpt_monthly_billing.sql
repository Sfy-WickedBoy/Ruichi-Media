-- Separate monthly balances for new LinkCredit authorizations. No backfill.
CREATE TABLE IF NOT EXISTS gpt_monthly_accounts (
  user_id INTEGER NOT NULL REFERENCES users(id),
  period TEXT NOT NULL,
  total_recharged_micro INTEGER NOT NULL DEFAULT 0,
  total_consumed_micro INTEGER NOT NULL DEFAULT 0,
  frozen_micro INTEGER NOT NULL DEFAULT 0,
  balance_micro INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, period),
  CHECK (total_consumed_micro >= 0 AND frozen_micro >= 0 AND balance_micro >= frozen_micro
    AND total_recharged_micro = balance_micro + total_consumed_micro)
);

CREATE TABLE IF NOT EXISTS gpt_quota_updates (
  idempotency_key TEXT NOT NULL PRIMARY KEY,
  actor_id INTEGER NOT NULL,
  period TEXT NOT NULL,
  request_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS gpt_operations (
  authorization_id TEXT PRIMARY KEY REFERENCES billing_transactions(id),
  user_id INTEGER NOT NULL,
  period TEXT NOT NULL,
  site TEXT NOT NULL,
  engine TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id, period) REFERENCES gpt_monthly_accounts(user_id, period)
);
CREATE INDEX IF NOT EXISTS idx_gpt_operations_month ON gpt_operations(period, user_id, created_at);

-- One record per HTTP attempt, even if several requests share an authorization.
CREATE TABLE IF NOT EXISTS gpt_call_charges (
  call_id TEXT PRIMARY KEY REFERENCES cost_calls(id),
  authorization_id TEXT NOT NULL REFERENCES gpt_operations(authorization_id),
  raw_usage_json TEXT,
  usage_json TEXT,
  manual_usage INTEGER NOT NULL DEFAULT 0 CHECK(manual_usage IN (0,1)),
  list_micro INTEGER CHECK (list_micro >= 0),
  paid_micro INTEGER CHECK (paid_micro >= 0),
  confirmed_at TEXT,
  confirmed_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_gpt_charges_authorization ON gpt_call_charges(authorization_id);

CREATE TABLE IF NOT EXISTS gpt_monthly_rates (
  period TEXT NOT NULL,
  site TEXT NOT NULL,
  pay_percent INTEGER NOT NULL CHECK(pay_percent IN (85,80,78)),
  updated_at TEXT NOT NULL,
  updated_by INTEGER NOT NULL,
  PRIMARY KEY (period, site)
);
