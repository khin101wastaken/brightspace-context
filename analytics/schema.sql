PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS daily_usage (
  installation_key TEXT NOT NULL,
  day TEXT NOT NULL CHECK (length(day) = 10),
  version TEXT NOT NULL CHECK (length(version) <= 32),
  platform TEXT NOT NULL CHECK (platform IN ('win32', 'darwin')),
  retrievals INTEGER NOT NULL CHECK (retrievals BETWEEN 0 AND 100000),
  failures INTEGER NOT NULL CHECK (failures BETWEEN 0 AND 100000),
  cache_hits INTEGER NOT NULL CHECK (cache_hits BETWEEN 0 AND retrievals),
  syncs INTEGER NOT NULL CHECK (syncs BETWEEN 0 AND 100000),
  visual_reads INTEGER NOT NULL CHECK (visual_reads BETWEEN 0 AND 100000),
  PRIMARY KEY (installation_key, day)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS daily_usage_day_idx ON daily_usage(day);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0)
) WITHOUT ROWID;
