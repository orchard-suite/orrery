-- A page that reads someone the keeper keeps nothing for yet asks for them instead of walking them (`ownership.ts`).
-- The ask is a row of `owned_asks`, which no keeper's step holds, so asking never waits for one. It is told to every
-- hub as a definition is, so the keeper hears it at once, takes it, and marks the root `asked`: the keeper keeps the
-- people asked for before everyone else.
CREATE TABLE IF NOT EXISTS owned_asks (
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blueprint, key)
);

ALTER TABLE owned_roots ADD COLUMN IF NOT EXISTS asked TIMESTAMPTZ;

-- What a keeper has still to walk: the roots never built, or built before the pass that asked for everyone afresh.
CREATE INDEX IF NOT EXISTS owned_roots_due ON owned_roots (built);

DROP TRIGGER IF EXISTS definitions_changed ON owned_asks;
CREATE TRIGGER definitions_changed AFTER INSERT OR UPDATE ON owned_asks FOR EACH STATEMENT EXECUTE FUNCTION orrery_definitions_changed();
