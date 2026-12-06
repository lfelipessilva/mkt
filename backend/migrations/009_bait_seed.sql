-- Semente curada de config/intriga.json usada para gerar o bait de intriga.
-- Nula quando o post usou um gatilho de mistério ou quando a biblioteca faltou.
ALTER TABLE carousel_runs ADD COLUMN IF NOT EXISTS bait_seed TEXT;
