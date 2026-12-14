-- Fingerprint of the file's bytes, to spot duplicate uploads (see src/fingerprint.ts):
-- 'sha256:<hex>' of the whole file up to 128 MiB, 'sample:<hex>' (size + start, middle and end) above that.
-- NULL until worked out; the hourly job fills in older assets.
ALTER TABLE assets ADD COLUMN content_hash TEXT;
CREATE INDEX idx_assets_content_hash ON assets (content_hash);
CREATE INDEX idx_assets_name_size ON assets (file_name, size_bytes);
