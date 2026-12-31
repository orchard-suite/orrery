-- Where each stored secret may be sent, as origins. Null for one stored before the hub kept it: the hub names those once, from what uses them.
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS origins text[];
-- What a run that waited was asked to do, as a digest: what a yes is given for. Null where nobody had to say yes.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS asked_print text;
-- The refresh token a grant gave up for the one it holds now: one used again was sent twice, or is a copy.
ALTER TABLE oauth_grants ADD COLUMN IF NOT EXISTS spent_hash text;
CREATE INDEX IF NOT EXISTS oauth_grants_spent ON oauth_grants (spent_hash) WHERE spent_hash IS NOT NULL;
-- Every key the hub gave out and took back, by its hash, so one used again is known for what it is.
CREATE TABLE IF NOT EXISTS retired_keys (
  hash text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  source text,
  owner text,
  retired_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION retire_key() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO retired_keys (hash, kind, name, source, owner) VALUES (OLD.hash, OLD.kind, OLD.name, OLD.source, OLD.owner) ON CONFLICT (hash) DO NOTHING;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS tokens_retired ON tokens;
CREATE TRIGGER tokens_retired AFTER DELETE ON tokens FOR EACH ROW EXECUTE FUNCTION retire_key();
DROP TRIGGER IF EXISTS tokens_rehashed ON tokens;
CREATE TRIGGER tokens_rehashed AFTER UPDATE OF hash ON tokens FOR EACH ROW WHEN (OLD.hash IS DISTINCT FROM NEW.hash) EXECUTE FUNCTION retire_key();
