-- The product that asked for a run in a person's name, or that sent the event which started it. Null when none did.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS asked_through text;
-- The type of the event that started it. Null when none did.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS event text;
-- The agent that asked for a schedule, and whether its owner asked by hand, as a run keeps them. Null for one asked before the hub kept it.
ALTER TABLE action_schedules ADD COLUMN IF NOT EXISTS agent text;
ALTER TABLE action_schedules ADD COLUMN IF NOT EXISTS by_hand boolean;
