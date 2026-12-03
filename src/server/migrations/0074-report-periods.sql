-- An edition may cover a named period, and a period may be published again as its next revision (ORY-5012). An edition
-- published before keeps neither: it covers what it said it covered.
ALTER TABLE report_editions ADD COLUMN IF NOT EXISTS period TEXT;
ALTER TABLE report_editions ADD COLUMN IF NOT EXISTS revision INTEGER;
CREATE INDEX IF NOT EXISTS report_editions_period ON report_editions (report, period, revision DESC) WHERE period IS NOT NULL;
