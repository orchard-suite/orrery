-- The history of every stored value and link (ORY-3004). The database writes it, whoever changed the row: a value
-- row for each layer entry whose value moved, and a state row when an entity's state moved. It keeps layers, never
-- which one wins: `resolve` in `values.ts` works that out when the past is read. A rename turns it off for its own
-- transaction (`orrery.history`) and renames the history itself.
CREATE TABLE IF NOT EXISTS value_history (
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  -- '' for the state series.
  field TEXT NOT NULL,
  -- ui, pushed, override, git, or state.
  layer TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL,
  -- The layer's entry as it became, without its own times; null when it left the layer. The state series holds the state.
  entry JSONB,
  -- Given by a source for a moment before it was written here, never seen live.
  backfill BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (blueprint, key, field, layer, at)
);
CREATE INDEX IF NOT EXISTS value_history_at ON value_history USING brin (at);

CREATE TABLE IF NOT EXISTS relation_history (
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  relation TEXT NOT NULL,
  layer TEXT NOT NULL,
  source TEXT NOT NULL,
  target_blueprint TEXT NOT NULL,
  target_key TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL,
  present BOOLEAN NOT NULL,
  PRIMARY KEY (blueprint, key, relation, layer, source, target_blueprint, target_key, at)
);
CREATE INDEX IF NOT EXISTS relation_history_at ON relation_history USING brin (at);

-- When the database began keeping it: before then a value is known only where a seeded or backfilled point says so.
INSERT INTO settings (key, value) VALUES ('history.since', to_jsonb(now())) ON CONFLICT (key) DO NOTHING;

-- One statement a write: a batch of entities costs two inserts here, never a call a row.
CREATE OR REPLACE FUNCTION orrery_values_came() RETURNS trigger AS $$
BEGIN
  IF current_setting('orrery.history', true) = 'off' THEN RETURN NULL; END IF;
  INSERT INTO value_history (blueprint, key, field, layer, at, entry)
    SELECT blueprint, key, '', 'state', created_at, to_jsonb(state) FROM came
    ON CONFLICT (blueprint, key, field, layer, at) DO UPDATE SET entry = EXCLUDED.entry, backfill = false;
  INSERT INTO value_history (blueprint, key, field, layer, at, entry)
    SELECT c.blueprint, c.key, f.key, l.layer, c.created_at, f.value - 'at' - 'prev' - 'observedAt'
    FROM came c
    CROSS JOIN LATERAL (VALUES ('ui', c.ui), ('pushed', c.pushed), ('override', c.override), ('git', c.git)) AS l(layer, n)
    CROSS JOIN LATERAL jsonb_each(l.n) AS f
    ON CONFLICT (blueprint, key, field, layer, at) DO UPDATE SET entry = EXCLUDED.entry, backfill = false;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

-- A point is written only where a layer entry's value or basis moved, or the state did: a write that touches only
-- when an entity was seen writes nothing. A transition table takes no column list, so the join decides.
CREATE OR REPLACE FUNCTION orrery_values_moved() RETURNS trigger AS $$
BEGIN
  IF current_setting('orrery.history', true) = 'off' THEN RETURN NULL; END IF;
  INSERT INTO value_history (blueprint, key, field, layer, at, entry)
    SELECT n.blueprint, n.key, '', 'state', CASE WHEN n.updated_at IS DISTINCT FROM o.updated_at THEN n.updated_at ELSE now() END, to_jsonb(n.state)
    FROM now_rows n JOIN was_rows o USING (blueprint, key)
    WHERE n.state IS DISTINCT FROM o.state
    ON CONFLICT (blueprint, key, field, layer, at) DO UPDATE SET entry = EXCLUDED.entry, backfill = false;
  INSERT INTO value_history (blueprint, key, field, layer, at, entry)
    SELECT n.blueprint, n.key, f.field, l.layer, CASE WHEN n.updated_at IS DISTINCT FROM o.updated_at THEN n.updated_at ELSE now() END, (l.n -> f.field) - 'at' - 'prev' - 'observedAt'
    FROM now_rows n JOIN was_rows o USING (blueprint, key)
    CROSS JOIN LATERAL (VALUES ('ui', o.ui, n.ui), ('pushed', o.pushed, n.pushed), ('override', o.override, n.override), ('git', o.git, n.git)) AS l(layer, o, n)
    CROSS JOIN LATERAL (SELECT jsonb_object_keys(l.o) UNION SELECT jsonb_object_keys(l.n)) AS f(field)
    WHERE l.o IS DISTINCT FROM l.n
      AND ((l.o -> f.field -> 'value') IS DISTINCT FROM (l.n -> f.field -> 'value') OR (l.o -> f.field -> 'basis') IS DISTINCT FROM (l.n -> f.field -> 'basis'))
    ON CONFLICT (blueprint, key, field, layer, at) DO UPDATE SET entry = EXCLUDED.entry, backfill = false;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS values_came ON entities;
DROP TRIGGER IF EXISTS values_moved ON entities;
CREATE TRIGGER values_came AFTER INSERT ON entities REFERENCING NEW TABLE AS came FOR EACH STATEMENT EXECUTE FUNCTION orrery_values_came();
CREATE TRIGGER values_moved AFTER UPDATE ON entities REFERENCING OLD TABLE AS was_rows NEW TABLE AS now_rows FOR EACH STATEMENT EXECUTE FUNCTION orrery_values_moved();

CREATE OR REPLACE FUNCTION orrery_links_kept() RETURNS trigger AS $$
BEGIN
  IF current_setting('orrery.history', true) = 'off' THEN RETURN NULL; END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present)
      SELECT DISTINCT blueprint, key, relation, layer, source, target_blueprint, target_key, now(), false FROM dropped
      ON CONFLICT (blueprint, key, relation, layer, source, target_blueprint, target_key, at) DO UPDATE SET present = false;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO relation_history (blueprint, key, relation, layer, source, target_blueprint, target_key, at, present)
      SELECT DISTINCT blueprint, key, relation, layer, source, target_blueprint, target_key, now(), true FROM added
      ON CONFLICT (blueprint, key, relation, layer, source, target_blueprint, target_key, at) DO UPDATE SET present = true;
  END IF;
  RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS links_kept_added ON relations;
DROP TRIGGER IF EXISTS links_kept_dropped ON relations;
DROP TRIGGER IF EXISTS links_kept_moved ON relations;
CREATE TRIGGER links_kept_added AFTER INSERT ON relations REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION orrery_links_kept();
CREATE TRIGGER links_kept_dropped AFTER DELETE ON relations REFERENCING OLD TABLE AS dropped FOR EACH STATEMENT EXECUTE FUNCTION orrery_links_kept();
CREATE TRIGGER links_kept_moved AFTER UPDATE ON relations REFERENCING OLD TABLE AS dropped NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION orrery_links_kept();
