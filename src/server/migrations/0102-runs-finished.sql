-- concurrently: runs are written all day, so this index is built without holding a write.
-- The runs that ended, newest end first: what the desk lists, and what it counts a day by.
CREATE INDEX CONCURRENTLY IF NOT EXISTS action_runs_finished ON action_runs (finished_at DESC) WHERE finished_at IS NOT NULL;
