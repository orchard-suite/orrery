-- concurrently: entities are written by every push, so this index is built without holding a write.
-- What a kind that leaves by age holds, by when its age counts from: the expiry pass reads only what is due. Only
-- rows with an age are in it, so no read of a kind by its key alone takes it for the kind's own index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS entities_aged ON entities (blueprint, aged_from) WHERE aged_from IS NOT NULL AND state <> 'deleted';
