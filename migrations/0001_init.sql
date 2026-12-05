-- Brand asset catalogue. File bytes live in R2; this table describes them.
CREATE TABLE assets (
  id               TEXT PRIMARY KEY,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  category         TEXT NOT NULL DEFAULT 'other',
  kind             TEXT NOT NULL,              -- image | vector | video | audio | document | font | archive | design | other
  file_key         TEXT NOT NULL,              -- R2 key of the original
  file_name        TEXT NOT NULL,
  mime_type        TEXT NOT NULL,
  size_bytes       INTEGER NOT NULL DEFAULT 0,
  width            INTEGER,
  height           INTEGER,
  duration_seconds REAL,
  thumb_key        TEXT,                       -- R2 key of the preview image, if any
  status           TEXT NOT NULL DEFAULT 'uploading', -- uploading | ready
  upload_id        TEXT,                       -- R2 multipart upload id while uploading
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX idx_assets_status_created ON assets (status, created_at DESC);
CREATE INDEX idx_assets_category ON assets (category);
CREATE INDEX idx_assets_kind ON assets (kind);

CREATE TABLE asset_tags (
  asset_id TEXT NOT NULL REFERENCES assets (id) ON DELETE CASCADE,
  tag      TEXT NOT NULL,
  PRIMARY KEY (asset_id, tag)
);

CREATE INDEX idx_asset_tags_tag ON asset_tags (tag);
