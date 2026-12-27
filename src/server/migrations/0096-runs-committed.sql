-- concurrently: every pusher opens and commits runs all day, so this index is built without holding a write.
-- Whether a later run of a source and scope committed: one probe for each run asked about, never a read of every run kept.
CREATE INDEX CONCURRENTLY IF NOT EXISTS runs_committed ON runs (source, scope, started_at DESC) WHERE state = 'committed';
