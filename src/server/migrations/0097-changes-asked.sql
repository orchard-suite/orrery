-- concurrently: every write appends to the activity log, so this index is built without holding a write.
-- Whether a round of an action's run ever waited for a person: found by the run, never by opening every ask the log keeps.
CREATE INDEX CONCURRENTLY IF NOT EXISTS changes_asked ON changes ((detail->>'run')) WHERE kind = 'action.requested' AND detail->>'state' = 'awaiting';
