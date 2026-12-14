-- Assets waiting for sign-off: the library shows them with a "Pending approval" watermark.
ALTER TABLE assets ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_assets_pending ON assets (pending) WHERE pending = 1;
