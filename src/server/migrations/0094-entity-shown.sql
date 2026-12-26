-- An entity whose state, hidden flag, or title moves without crossing into or out of deleted is written to the link
-- journal too, as itself and marked `shown`: a reader that names entities, or counts only the active and shown,
-- learns of it. A reader that follows only links and the deleted line reads past these rows. Row by row, and only
-- for those: a write that leaves all three alone fires nothing.
ALTER TABLE link_journal ADD COLUMN IF NOT EXISTS shown BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION orrery_entity_shown() RETURNS trigger AS $$
BEGIN
  INSERT INTO link_journal (blueprint, key, shown) VALUES (NEW.blueprint, NEW.key, true);
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS entity_shown ON entities;
CREATE TRIGGER entity_shown AFTER UPDATE OF state, hidden, title ON entities FOR EACH ROW
  WHEN ((OLD.state = 'deleted') = (NEW.state = 'deleted') AND (OLD.state <> NEW.state OR OLD.hidden <> NEW.hidden OR OLD.title <> NEW.title))
  EXECUTE FUNCTION orrery_entity_shown();
