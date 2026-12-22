-- A hold gates only the version it holds (ORY-2005 point 5): an entity held again keeps serving the version released
-- before it, to whom that version was released, until a person releases the new one. released_values are the values
-- a person released; prior says an earlier version was released when the entity was held again, prior_to to whom
-- (null is everyone), and prior_values the values it had then, null when none were kept.
ALTER TABLE entity_holds ADD COLUMN IF NOT EXISTS released_values JSONB;
ALTER TABLE entity_holds ADD COLUMN IF NOT EXISTS prior BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE entity_holds ADD COLUMN IF NOT EXISTS prior_to TEXT[];
ALTER TABLE entity_holds ADD COLUMN IF NOT EXISTS prior_values JSONB;
