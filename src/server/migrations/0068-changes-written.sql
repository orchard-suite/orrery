-- concurrently: the activity log is written by nearly every change, so this index is built without holding a write.
-- A write an activity log recorded is kept once for each source and the log's own reference, however often it is read (ORC-6006).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS changes_written ON changes (source, (detail->'event'->>'key')) WHERE kind = 'change.written';
