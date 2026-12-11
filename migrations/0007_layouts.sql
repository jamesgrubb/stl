-- Layouts: an example (e.g. a social post or the plenary screen) that lists the assets it's built from.
CREATE TABLE asset_links (
  layout_id TEXT NOT NULL,      -- the layout asset
  asset_id  TEXT NOT NULL,      -- an asset it uses
  position  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (layout_id, asset_id)
);
CREATE INDEX idx_asset_links_asset ON asset_links (asset_id);
