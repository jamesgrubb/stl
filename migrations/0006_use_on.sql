-- Which background an asset is made for: 'light', 'dark' or 'any' (it brings its own background, e.g. a
-- pattern, photo or a logo already placed on a background). NULL = not set yet.
ALTER TABLE assets ADD COLUMN use_on TEXT;
CREATE INDEX idx_assets_use_on ON assets (brand, use_on);

-- First guess from the file name; the same rules run on every new upload (guessUseOn in src/kinds.ts).
UPDATE assets SET use_on = CASE
  WHEN lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%background%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%pattern%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%texture%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%photo%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%stars%' THEN 'any'
  WHEN lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%white%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%ondark%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%reverse%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%negative%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%knockout%' THEN 'dark'
  WHEN lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%onlight%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%black%' OR lower(replace(replace(replace(replace(replace(file_name,' ',''),'-',''),'_',''),'.',''),'@','')) LIKE '%positive%' THEN 'light'
END;
