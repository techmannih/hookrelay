CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(workspace_id,user_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('events:write','events:read','events:read-write')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS workspace_keys ON api_keys(workspace_id,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS auth_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS endpoints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  destination TEXT NOT NULL CHECK (destination='demo'),
  active INTEGER NOT NULL DEFAULT 1,
  verified INTEGER NOT NULL DEFAULT 0,
  receiver_mode TEXT NOT NULL DEFAULT 'success',
  signing_ciphertext TEXT NOT NULL,
  created_at TEXT NOT NULL,
  verified_at TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS relay_endpoints_workspace ON endpoints(workspace_id,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS subscriptions (
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id),
  event_type TEXT NOT NULL,
  PRIMARY KEY(endpoint_id,event_type)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(workspace_id,idempotency_key)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS relay_event_list ON events(workspace_id,created_at,id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS outbox (
  event_id TEXT PRIMARY KEY REFERENCES events(id),
  created_at TEXT NOT NULL,
  dispatched_at TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS relay_outbox_pending ON outbox(dispatched_at,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS outbox_targets (
  event_id TEXT NOT NULL REFERENCES events(id),
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id),
  PRIMARY KEY(event_id,endpoint_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  event_id TEXT NOT NULL REFERENCES events(id),
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id),
  status TEXT NOT NULL CHECK (status IN ('queued','processing','retrying','delivered','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  run_attempts INTEGER NOT NULL DEFAULT 0,
  replay_count INTEGER NOT NULL DEFAULT 0,
  next_at TEXT,
  lease_token TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(event_id,endpoint_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS relay_delivery_due ON deliveries(status,next_at,lease_until);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS relay_delivery_list ON deliveries(workspace_id,updated_at,id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS delivery_attempts (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL REFERENCES deliveries(id),
  attempt_no INTEGER NOT NULL,
  status_code INTEGER,
  duration_ms INTEGER,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  replay_no INTEGER NOT NULL DEFAULT 0,
  UNIQUE(delivery_id,attempt_no)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS receiver_receipts (
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id),
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(endpoint_id,event_id)
);
