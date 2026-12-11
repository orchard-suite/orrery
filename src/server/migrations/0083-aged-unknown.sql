-- concurrently: entities are written by every push, so this index is built without holding a write.
-- The rows whose age is not worked out yet (new, or a layer moved since): the expiry pass finds them here, never by
-- reading the kind whole.
CREATE INDEX CONCURRENTLY IF NOT EXISTS entities_unaged ON entities (blueprint) WHERE aged_from IS NULL AND state <> 'deleted';
