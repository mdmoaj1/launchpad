-- LaunchPad database schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS accounts (
  id               TEXT PRIMARY KEY,          -- yt:<channelId> | fb:<pageId> | ig:<igUserId>
  platform         TEXT NOT NULL,             -- youtube | facebook | instagram
  external_id      TEXT NOT NULL,
  name             TEXT,
  avatar           TEXT,
  access_token     TEXT,
  refresh_token    TEXT,
  token_expires_at INTEGER,
  meta             TEXT,                      -- JSON
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS media (
  key          TEXT PRIMARY KEY,
  filename     TEXT,
  content_type TEXT NOT NULL,
  size         INTEGER,
  kind         TEXT NOT NULL,                 -- video | image
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,                 -- short | long | post
  title        TEXT,
  caption      TEXT,
  link         TEXT,
  media_key    TEXT,
  scheduled_at INTEGER NOT NULL,              -- unix ms
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS targets (
  id              TEXT PRIMARY KEY,
  post_id         TEXT NOT NULL,
  account_id      TEXT NOT NULL,
  platform        TEXT NOT NULL,
  format          TEXT NOT NULL,              -- short | video | reel | post
  options         TEXT,                       -- JSON (privacy, tags, ...)
  status          TEXT NOT NULL,              -- pending | processing | published | failed
  state           TEXT,                       -- JSON, for multi-step uploads
  remote_id       TEXT,
  remote_url      TEXT,
  error           TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  locked_until    INTEGER,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_targets_due  ON targets (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_targets_post ON targets (post_id);
CREATE INDEX IF NOT EXISTS idx_posts_time   ON posts (scheduled_at);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);
