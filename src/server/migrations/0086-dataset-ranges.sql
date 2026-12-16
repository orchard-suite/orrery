-- A dataset read over a time range keeps one answer for each range it was
-- read over (ORY-3012); a dataset read whole keeps its one answer under ''.
ALTER TABLE dataset_answers ADD COLUMN IF NOT EXISTS range text NOT NULL DEFAULT '';
ALTER TABLE dataset_answers DROP CONSTRAINT IF EXISTS dataset_answers_pkey;
ALTER TABLE dataset_answers ADD PRIMARY KEY (action, range);
