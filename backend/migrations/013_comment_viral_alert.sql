-- Tracks the one-time viral alert per (account, post) so a post that crossed
-- the views threshold is never announced twice.
ALTER TABLE comment_inbox_state
  ADD COLUMN IF NOT EXISTS viral_alerted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS viral_alert_views BIGINT;
