-- When each entity's age is counted from, for a blueprint whose entities leave by age (`lifecycle.expire`). The
-- expiry pass works it out once from the entity's values and keeps it here, so a pass finds what is due by an index
-- instead of reading every entity of the kind. A write that moves any layer makes it unknown again (NULL), whoever
-- wrote it; the next pass works out only those. `aged_marks` says which field each blueprint's kept instants were read
-- from ('' for when the hub first saw the entity): a policy that names another field makes every one unknown again.
ALTER TABLE entities ADD COLUMN IF NOT EXISTS aged_from TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION orrery_aged_unknown() RETURNS trigger AS $$
BEGIN
  IF NEW.ui IS DISTINCT FROM OLD.ui OR NEW.pushed IS DISTINCT FROM OLD.pushed OR NEW.override IS DISTINCT FROM OLD.override OR NEW.git IS DISTINCT FROM OLD.git THEN
    NEW.aged_from := NULL;
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS aged_unknown ON entities;
CREATE TRIGGER aged_unknown BEFORE UPDATE OF ui, pushed, override, git ON entities FOR EACH ROW EXECUTE FUNCTION orrery_aged_unknown();

CREATE TABLE IF NOT EXISTS aged_marks (
  blueprint TEXT PRIMARY KEY,
  field TEXT NOT NULL
);
