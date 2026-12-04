-- The findings, worked out where the background work runs and kept for every hub on the database: a hub that only
-- serves reads them here, and is told on the definitions channel when another hub keeps new ones (`findings.ts`).
CREATE TABLE IF NOT EXISTS findings_kept (
  id TEXT PRIMARY KEY,
  findings JSONB NOT NULL,
  built_at TIMESTAMPTZ NOT NULL
);

DROP TRIGGER IF EXISTS definitions_changed ON findings_kept;
CREATE TRIGGER definitions_changed AFTER INSERT OR UPDATE ON findings_kept FOR EACH STATEMENT EXECUTE FUNCTION orrery_definitions_changed();
