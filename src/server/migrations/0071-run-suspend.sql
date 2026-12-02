-- Whether a job run's starter can suspend its job: the starter says so as it starts the job, from what its platform and
-- the run's template can do. False for every other run, and put back to false when a run is tried again.
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS suspends boolean NOT NULL DEFAULT false;
-- Whether whoever asked for a job run asked that its job be suspended: its starter suspends the job while this is
-- true, and brings the same one back once it is false again (ORY-4005).
ALTER TABLE action_runs ADD COLUMN IF NOT EXISTS suspend boolean NOT NULL DEFAULT false;
