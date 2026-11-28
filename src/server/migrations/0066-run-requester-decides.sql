-- Whether the person a product asked a run for (requested_for) may decide it, when the approvers it names let them in.
-- The product says so as it asks; false keeps the rule that the person it is for never decides it.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS requester_decides BOOLEAN NOT NULL DEFAULT false;
