-- The hub that carries a run itself, while it does: its database name.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS carried_by text;
-- The run that published an edition.
ALTER TABLE report_editions ADD COLUMN IF NOT EXISTS run text;
