-- concurrently: links are written by every push, so this index is built without holding a write.
-- Who points at one entity through one relation, from one blueprint: a grid filtered to one target, a count of who
-- points in, and a walk along an incoming hop read only those links.
CREATE INDEX CONCURRENTLY IF NOT EXISTS relations_pointing ON relations (target_blueprint, target_key, relation, blueprint);
