-- Every tag ever written, so tags can be picked again even when no asset uses them right now.
CREATE TABLE IF NOT EXISTS tags (
  tag TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO tags (tag) SELECT DISTINCT tag FROM asset_tags;
