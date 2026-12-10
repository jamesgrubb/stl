-- Colour mode (rgb | cmyk | gray | mixed, NULL = unknown / not applicable) and file extension, for filtering.
ALTER TABLE assets ADD COLUMN color_mode TEXT;
ALTER TABLE assets ADD COLUMN ext TEXT NOT NULL DEFAULT '';
-- 0 = colour mode not yet looked at (the hourly job and new uploads fill it in)
ALTER TABLE assets ADD COLUMN mode_checked INTEGER NOT NULL DEFAULT 0;

-- Text after the last dot of the file name.
UPDATE assets SET ext = CASE WHEN instr(file_name, '.') = 0 THEN ''
  ELSE lower(replace(file_name, rtrim(file_name, replace(file_name, '.', '')), '')) END;

CREATE INDEX IF NOT EXISTS idx_assets_color_mode ON assets(color_mode);
CREATE INDEX IF NOT EXISTS idx_assets_ext ON assets(ext);
