-- Tracks what the comment inbox already knows per (account, post), so the
-- panel can flag new comments and the Telegram poller never repeats an alert.
CREATE TABLE IF NOT EXISTS comment_inbox_state (
  account_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  known_comment_count INTEGER NOT NULL DEFAULT 0,
  seen_comment_count INTEGER NOT NULL DEFAULT 0,
  last_notified_comment_count INTEGER NOT NULL DEFAULT 0,
  last_comment_id TEXT,
  last_comment_text TEXT,
  last_comment_author TEXT,
  last_comment_at TIMESTAMPTZ,
  last_polled_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ,
  last_notified_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, post_id)
);

CREATE INDEX IF NOT EXISTS idx_comment_inbox_state_updated
  ON comment_inbox_state (updated_at DESC);
