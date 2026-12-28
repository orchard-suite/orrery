-- An ordered change set starts its runs one at a time, in its order, each once the one before it succeeded; a set a
-- job opens is filled by the runs it asks for, and theirs, and waits for no decision until that job seals it (ORY-5029).
ALTER TABLE change_sets ADD COLUMN IF NOT EXISTS ordered boolean NOT NULL DEFAULT false;
-- The run whose job opened the set, which alone seals or withdraws it while it is open.
ALTER TABLE change_sets ADD COLUMN IF NOT EXISTS opened_by_run text;
-- When it was given to its deciders; null while a job still fills it.
ALTER TABLE change_sets ADD COLUMN IF NOT EXISTS sealed_at timestamptz;
UPDATE change_sets SET sealed_at = created_at WHERE sealed_at IS NULL AND opened_by_run IS NULL;
-- The run whose job asked for this one, which may read it.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS asked_by_run text;
-- The template a starter started a run's job from, so a starter that cannot read one template's jobs judges none of its runs and every other's.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS job_template text;
CREATE INDEX IF NOT EXISTS action_runs_asked_by_run ON action_runs (asked_by_run) WHERE asked_by_run IS NOT NULL;
