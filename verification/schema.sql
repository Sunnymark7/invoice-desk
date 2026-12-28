-- Only opaque identifiers and a reduced outcome, never invoice fields, IPs or API keys.
CREATE TABLE IF NOT EXISTS checks (
  ticket TEXT PRIMARY KEY,
  proof TEXT NOT NULL,
  day TEXT NOT NULL,
  client TEXT NOT NULL,
  created INTEGER NOT NULL,
  outcome TEXT
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS usage_day_client ON checks(day, client);
