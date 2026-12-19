-- Source precedence: where a blueprint ranks the sources that write it, each
-- source's last value of every field, and whether it keeps the entity alive,
-- by source id. The pushed layer is what it shows. A constant default adds the
-- column without rewriting the table.
ALTER TABLE entities ADD COLUMN IF NOT EXISTS ranked jsonb NOT NULL DEFAULT '{}'::jsonb;
