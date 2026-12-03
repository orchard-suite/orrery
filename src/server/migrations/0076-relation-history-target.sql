-- concurrently: every link that moves writes a point here, so this index is built without holding a write.
-- A read of the past finds who pointed at an entity from what the link points at, rather than walking every link of
-- every entity that could have.
CREATE INDEX CONCURRENTLY IF NOT EXISTS relation_history_target ON relation_history (target_blueprint, target_key);
