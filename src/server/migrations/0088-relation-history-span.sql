-- concurrently: every link that comes or goes writes the history, so this index is built without holding a write.
-- A kind's link changes inside a span (ORY-3013): read by range, never by walking the kind's whole history.
CREATE INDEX CONCURRENTLY IF NOT EXISTS relation_history_span ON relation_history (blueprint, at);
