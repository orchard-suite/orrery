-- An entity of a held blueprint that waits to be vetted, or that was released to some audiences only (ORY-2005). An
-- entity with no row is open to whoever its blueprint lets in: it arrived before its blueprint was held, or was
-- released to everyone. Hubs keep these rows in memory, so a change is told to the others like a definition's.
CREATE TABLE IF NOT EXISTS entity_holds (
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  held_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Null while it waits.
  released_at TIMESTAMPTZ,
  released_by TEXT,
  -- The audiences it was released to; null with released_at set is everyone.
  released_to TEXT[],
  PRIMARY KEY (blueprint, key)
);
DROP TRIGGER IF EXISTS definitions_changed ON entity_holds;
CREATE TRIGGER definitions_changed AFTER INSERT OR UPDATE OR DELETE ON entity_holds FOR EACH STATEMENT EXECUTE FUNCTION orrery_definitions_changed();
