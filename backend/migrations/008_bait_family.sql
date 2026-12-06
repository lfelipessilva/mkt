-- Família do bait de intriga gerado pelo modelo (tempo, contradicao, ...).
-- Fica nula quando o post usou um gatilho de mistério de baits.json.
ALTER TABLE carousel_runs ADD COLUMN IF NOT EXISTS bait_family TEXT;

CREATE INDEX IF NOT EXISTS idx_carousel_runs_account_created
  ON carousel_runs (account_id, created_at DESC);
