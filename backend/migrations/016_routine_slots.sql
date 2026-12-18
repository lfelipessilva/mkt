CREATE TABLE routine_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_date DATE NOT NULL,
  window_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','awaiting_approval','done','failed','skipped')),
  attempts INT NOT NULL DEFAULT 0,
  scheduled_at TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  run_id UUID REFERENCES carousel_runs(id) ON DELETE SET NULL,
  last_error TEXT,
  started_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (slot_date, window_id, account_id)
);
CREATE INDEX routine_slots_status_due ON routine_slots (status, scheduled_at);
CREATE INDEX routine_slots_date ON routine_slots (slot_date, scheduled_at);

INSERT INTO routine_slots (slot_date, window_id, account_id, status, attempts, scheduled_at, window_end, run_id, last_error, started_at, approved_at, finished_at, created_at, updated_at)
SELECT s.slot_date, s.window_id, s.account_id, s.status, s.attempts, s.scheduled_at, s.window_end,
       COALESCE(s.run_id, r.id), s.last_error, s.started_at, s.approved_at, s.finished_at, s.created_at, s.updated_at
FROM auto_post_slots s
LEFT JOIN carousel_runs r ON r.auto_post_slot_id = s.id
WHERE COALESCE(s.run_id, r.id) IS NOT NULL
   OR s.attempts > 0
   OR s.status IN ('running', 'awaiting_approval')
ON CONFLICT DO NOTHING;

ALTER TABLE carousel_runs DROP COLUMN IF EXISTS auto_post_slot_id;
DROP TABLE auto_post_slots;
