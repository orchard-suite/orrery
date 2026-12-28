-- What each rule and each inherited relation said when a pass last worked its links out, as a fingerprint by the source of
-- its links: a pass works out again in full only those that say something else now.
ALTER TABLE relink_state ADD COLUMN IF NOT EXISTS prints JSONB;
