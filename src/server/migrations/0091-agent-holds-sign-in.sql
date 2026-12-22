-- An agent connected through the hub's own sign-in keeps, from its person's signed-in approval, the issuer's grant for
-- each delegate, sealed: what lets a run it asks call an API as that person. It goes with the grant.
ALTER TABLE oauth_codes ADD COLUMN IF NOT EXISTS behalf JSONB NOT NULL DEFAULT '{}';
ALTER TABLE oauth_grants ADD COLUMN IF NOT EXISTS behalf JSONB NOT NULL DEFAULT '{}';
