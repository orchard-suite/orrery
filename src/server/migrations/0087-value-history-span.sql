-- concurrently: every change to an entity writes the history, so this index is built without holding a write.
-- A kind's changes inside a span (ORY-3013): read by range, never by walking the kind's whole history.
CREATE INDEX CONCURRENTLY IF NOT EXISTS value_history_span ON value_history (blueprint, at);
