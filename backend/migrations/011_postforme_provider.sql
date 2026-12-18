-- Post for Me provider support.
-- tiktok_posts keeps one row per run; `platform` records where it was sent
-- (tiktok/instagram) and the extra Instagram counters are stored alongside the
-- existing ones. `video_url` is reused as the external post URL.

ALTER TABLE tiktok_posts
  ADD COLUMN IF NOT EXISTS platform TEXT,
  ADD COLUMN IF NOT EXISTS reach BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profile_visits BIGINT NOT NULL DEFAULT 0;

ALTER TABLE tiktok_metrics
  ADD COLUMN IF NOT EXISTS reach BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS profile_visits BIGINT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_tiktok_posts_provider
  ON tiktok_posts(provider);

CREATE INDEX IF NOT EXISTS idx_accounts_social_provider
  ON accounts(social_provider);
