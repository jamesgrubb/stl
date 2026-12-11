-- Several brands in one library. Each brand has its own settings row ('brand:<id>': name, colours, type, logo,
-- hero text) and its own assets. Tags stay shared. Everything that existed before belongs to Spark The Launch.
CREATE TABLE brands (
  id         TEXT PRIMARY KEY,           -- URL slug, e.g. spark-the-launch
  position   INTEGER NOT NULL DEFAULT 0, -- tab order
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO brands (id, position) VALUES
  ('spark-the-launch', 0),
  ('aho-lets-go', 1),
  ('international-team-meeting', 2),
  ('rhythm', 3);

ALTER TABLE assets ADD COLUMN brand TEXT NOT NULL DEFAULT 'spark-the-launch';
CREATE INDEX idx_assets_brand ON assets (brand, status, created_at DESC);

UPDATE settings SET key = 'brand:spark-the-launch' WHERE key = 'brand';
INSERT OR IGNORE INTO settings (key, value) VALUES ('brand:spark-the-launch', '{"name":"Spark The Launch"}');
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('brand:aho-lets-go', '{"name":"aHO Let''s Go","headline":"aHO Let''s Go","highlight":"Let''s Go","tagline":"","colours":[],"typography":[]}'),
  ('brand:international-team-meeting', '{"name":"8th International Team Meeting","headline":"8th International Team Meeting","highlight":"Team Meeting","tagline":"","colours":[],"typography":[]}'),
  ('brand:rhythm', '{"name":"Rhythm","headline":"Rhythm","highlight":"Rhythm","tagline":"","colours":[],"typography":[]}');
