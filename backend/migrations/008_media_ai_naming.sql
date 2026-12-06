-- Background AI naming queue for media assets.
--
-- Uploads are ingested immediately with a safe fallback name. The naming worker
-- later selects assets in this queue, asks Gemini Vision for a descriptive slug
-- and renames the object in Silo.
--
-- Existing rows default to 'pending' so the current library is backfilled by the
-- worker over time (MEDIA_NAMING_LIMIT assets per run).
ALTER TABLE media_assets
  ADD COLUMN IF NOT EXISTS ai_name_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS ai_name_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ai_name_error TEXT,
  ADD COLUMN IF NOT EXISTS ai_named_at TIMESTAMPTZ;

ALTER TABLE media_assets
  ADD CONSTRAINT media_assets_ai_name_status_check
  CHECK (ai_name_status IN ('pending', 'named', 'failed', 'skipped'));

CREATE INDEX IF NOT EXISTS idx_media_assets_ai_naming_pending
  ON media_assets (created_at)
  WHERE active = true AND ai_name_status = 'pending';
