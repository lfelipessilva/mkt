-- Família do bait de intriga. Null nos 26 gatilhos de mistério.
ALTER TABLE baits ADD COLUMN IF NOT EXISTS family TEXT;

CREATE INDEX IF NOT EXISTS idx_baits_family ON baits (family);
