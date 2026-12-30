-- What a run is for, as whoever asked said it (ORC-1032): the names of its work, as they were sent, and why it is asked for.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS work jsonb;
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS why text;
