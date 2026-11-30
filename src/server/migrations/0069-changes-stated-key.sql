-- concurrently: the activity log is written by nearly every change, so this index is built without holding a write.
-- A logged write is matched to the run whose change.stated event names it, read by that event's key.
CREATE INDEX CONCURRENTLY IF NOT EXISTS changes_stated_key ON changes ((detail->'event'->>'key')) WHERE kind = 'change.stated';
