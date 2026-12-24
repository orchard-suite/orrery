-- A run whose action asks its approver for values states its change once those values are in: until then its
-- change events wait, and this says they have not been written yet.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS change_later BOOLEAN NOT NULL DEFAULT false;
