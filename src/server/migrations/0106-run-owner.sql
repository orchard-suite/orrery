-- The earliest a run may start, as whoever asked for it said. Null for one that starts as soon as it may.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS start_at timestamptz;
-- When a run came to wait for whoever asked for it to start it themselves, signed in. Null for one the hub starts.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS ready_at timestamptz;
