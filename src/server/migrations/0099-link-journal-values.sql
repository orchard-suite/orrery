-- A re-link pass reads what moved from the link journal alone, so the journal also says when a value a link is worked
-- out from moves. `relink_watch` names those values: by blueprint, a field's name, `$owner`, `$relations` (an entity's
-- own links with the titles they show), or `*` for anything at all. `worked` says the value is worked out and stands in
-- the derived row; the rest stand on the entity. The hub keeps it in step with the model.
CREATE TABLE IF NOT EXISTS relink_watch (
  blueprint TEXT NOT NULL,
  field TEXT NOT NULL,
  worked BOOLEAN NOT NULL,
  PRIMARY KEY (blueprint, worked, field)
);

-- The watched values that moved, on a row that is also marked `shown`: a reader that asks for neither reads past it.
ALTER TABLE link_journal ADD COLUMN IF NOT EXISTS fields TEXT[];

CREATE OR REPLACE FUNCTION orrery_value_watched() RETURNS trigger AS $$
DECLARE
  moved TEXT[];
BEGIN
  SELECT array_agg(w.field) INTO moved FROM relink_watch w
    WHERE w.blueprint = NEW.blueprint AND NOT w.worked AND CASE w.field
      WHEN '*' THEN true
      WHEN '$owner' THEN OLD.owner IS DISTINCT FROM NEW.owner
      ELSE (OLD.pushed -> w.field -> 'value') IS DISTINCT FROM (NEW.pushed -> w.field -> 'value')
        OR (OLD.ui -> w.field -> 'value') IS DISTINCT FROM (NEW.ui -> w.field -> 'value')
        OR (OLD.git -> w.field -> 'value') IS DISTINCT FROM (NEW.git -> w.field -> 'value')
        OR (OLD.override -> w.field) IS DISTINCT FROM (NEW.override -> w.field)
      END;
  IF moved IS NOT NULL THEN
    INSERT INTO link_journal (blueprint, key, shown, fields) VALUES (NEW.blueprint, NEW.key, true, moved);
  END IF;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION orrery_worked_watched() RETURNS trigger AS $$
DECLARE
  moved TEXT[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(w.field) INTO moved FROM relink_watch w WHERE w.blueprint = NEW.blueprint AND w.worked;
  ELSE
    SELECT array_agg(w.field) INTO moved FROM relink_watch w
      WHERE w.blueprint = NEW.blueprint AND w.worked AND CASE w.field
        WHEN '*' THEN true
        WHEN '$relations' THEN OLD.relations IS DISTINCT FROM NEW.relations
        ELSE (OLD.fields -> w.field) IS DISTINCT FROM (NEW.fields -> w.field)
        END;
  END IF;
  IF moved IS NOT NULL THEN
    INSERT INTO link_journal (blueprint, key, shown, fields) VALUES (NEW.blueprint, NEW.key, true, moved);
  END IF;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS value_watched ON entities;
DROP TRIGGER IF EXISTS worked_came ON derived;
DROP TRIGGER IF EXISTS worked_watched ON derived;
-- Row by row, and only for a write that names a layer or the owner: one that says only when an entity was seen fires nothing.
CREATE TRIGGER value_watched AFTER UPDATE OF pushed, ui, git, override, owner ON entities FOR EACH ROW EXECUTE FUNCTION orrery_value_watched();
CREATE TRIGGER worked_came AFTER INSERT ON derived FOR EACH ROW EXECUTE FUNCTION orrery_worked_watched();
-- A row derived the same keeps its fingerprint, and fires nothing.
CREATE TRIGGER worked_watched AFTER UPDATE ON derived FOR EACH ROW
  WHEN (NEW.fingerprint IS NULL OR OLD.fingerprint IS DISTINCT FROM NEW.fingerprint)
  EXECUTE FUNCTION orrery_worked_watched();
