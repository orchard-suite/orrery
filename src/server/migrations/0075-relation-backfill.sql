-- A source's backfill gives links as well as values (ORY-3004): a link it gave for a moment before the hub kept
-- links is marked, so sending it again replaces it and never a link the hub saw itself. A row with no target is
-- the mark that a backfill gave the relation's whole set at that moment. Adding a column with a constant default
-- rewrites nothing.
ALTER TABLE relation_history ADD COLUMN IF NOT EXISTS backfill BOOLEAN NOT NULL DEFAULT false;

-- A link the hub sees at a moment a backfill named replaces the backfill's word for it.
CREATE OR REPLACE FUNCTION orrery_links_kept() RETURNS trigger AS $$
BEGIN
  IF current_setting('orrery.history', true) = 'off' THEN RETURN NULL; END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present)
      SELECT DISTINCT blueprint, key, relation, layer, source, target_blueprint, target_key, now(), false FROM dropped
      ON CONFLICT (blueprint, key, relation, layer, source, target_blueprint, target_key, at) DO UPDATE SET present = false, backfill = false;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present)
      SELECT DISTINCT blueprint, key, relation, layer, source, target_blueprint, target_key, now(), true FROM added
      ON CONFLICT (blueprint, key, relation, layer, source, target_blueprint, target_key, at) DO UPDATE SET present = true, backfill = false;
  END IF;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;
