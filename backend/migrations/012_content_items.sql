DO $$ BEGIN
  CREATE TYPE content_kind AS ENUM ('archetype', 'bait');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS content_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope content_scope NOT NULL,
  kind content_kind NOT NULL,
  text TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO content_items (scope, kind, text, sort_order, active, created_at, updated_at)
SELECT scope, 'archetype'::content_kind, title, sort_order, active, created_at, updated_at FROM archetypes
ON CONFLICT DO NOTHING;

INSERT INTO content_items (scope, kind, text, sort_order, active, created_at, updated_at)
SELECT DISTINCT ON (scope, body) scope, 'bait'::content_kind, body, sort_order, active, created_at, updated_at
FROM baits
ORDER BY scope, body, sort_order ASC, created_at ASC, id ASC
ON CONFLICT DO NOTHING;

CREATE UNIQUE INDEX IF NOT EXISTS content_items_archetype_title_unique
  ON content_items (scope, text) WHERE kind = 'archetype';
CREATE INDEX IF NOT EXISTS content_items_scope_kind_order
  ON content_items (scope, kind, sort_order, created_at, id);

DROP TABLE archetypes;
DROP TABLE baits;
