-- concurrently: every pusher opens and commits runs all day, so this index is built without holding a write.
-- The runs that hold a refused write, which a finding reads: few of them, found without opening the many that hold none.
CREATE INDEX CONCURRENTLY IF NOT EXISTS runs_refused ON runs (started_at DESC) WHERE errors <> '[]'::jsonb;
