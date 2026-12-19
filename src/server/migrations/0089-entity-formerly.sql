-- The keys an entity was known by before a fold gave it another: `key` of `blueprint` is, from then on, the entity
-- `became` of the same blueprint. Only a key that changed is kept: one that stayed is found through its blueprint's
-- former ids. Every hub keeps the table in memory, so a change to it is told like any definition.
CREATE TABLE IF NOT EXISTS entity_formerly (
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  became TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blueprint, key)
);
DROP TRIGGER IF EXISTS definitions_changed ON entity_formerly;
CREATE TRIGGER definitions_changed AFTER INSERT OR UPDATE OR DELETE ON entity_formerly FOR EACH STATEMENT EXECUTE FUNCTION orrery_definitions_changed();
