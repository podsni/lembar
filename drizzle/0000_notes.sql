CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  days INTEGER NOT NULL CHECK (days BETWEEN 1 AND 30),
  expires_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  password_salt TEXT,
  password_hash TEXT,
  access_token TEXT
);
--> statement-breakpoint
CREATE INDEX notes_expiration ON notes (expires_at);
--> statement-breakpoint
CREATE TABLE rate_limits (
  id TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX rate_limits_expiration ON rate_limits (expires_at);
