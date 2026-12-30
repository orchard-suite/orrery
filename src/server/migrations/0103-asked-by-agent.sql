-- Whether the agent a run names gave its own name (`x-orrery-agent`) rather than signing in as one the hub knows:
-- such a name is a label, and lets nobody decide what they could not decide before (ORY-2003).
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS agent_named boolean NOT NULL DEFAULT false;
-- Whether a person asked for it by hand, in their own browser. Null for a run asked before the hub kept it.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS by_hand boolean;
