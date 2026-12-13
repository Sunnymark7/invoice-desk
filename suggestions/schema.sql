CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  category TEXT NOT NULL CHECK (category IN ('建议','问题','体验')),
  message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 600),
  images TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT '已收到' CHECK(status IN ('已收到','处理中','已完成','暂不处理')),
  reply TEXT NOT NULL DEFAULT '',
  visible INTEGER NOT NULL DEFAULT 1 CHECK(visible IN (0,1))
);
CREATE INDEX IF NOT EXISTS wall_visible_id ON suggestions(visible, id DESC);
