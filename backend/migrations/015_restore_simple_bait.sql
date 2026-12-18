UPDATE carousel_runs SET bait_body = bait_seed WHERE bait_body IS NULL AND bait_seed IS NOT NULL;
ALTER TABLE carousel_runs DROP COLUMN IF EXISTS bait_seed, DROP COLUMN IF EXISTS bait_family;
