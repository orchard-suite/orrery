-- An agent is its own principal acting for one person (ORY-2003): the name it goes by, the client it came through,
-- and the machine it runs on. A personal key belongs to one agent; a token the issuer signed for a client, sent to
-- the agent door, is the agent of that person and client. Disconnected agents keep their row, so a token the issuer
-- signed before the disconnect is refused.
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  client TEXT NOT NULL,
  host TEXT,
  via TEXT NOT NULL CHECK (via IN ('key', 'issuer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS agents_owner ON agents(owner);
CREATE UNIQUE INDEX IF NOT EXISTS agents_issuer_live ON agents(owner, client) WHERE via = 'issuer' AND revoked_at IS NULL;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS agent TEXT;
-- Every key made before agents had rows becomes the agent it already stood for, named as the key.
INSERT INTO agents (id, owner, name, client, via, created_at, last_used_at)
  SELECT 'agt_' || id, owner, name, 'key', 'key', created_at, last_used_at FROM tokens WHERE kind = 'personal' AND agent IS NULL AND owner IS NOT NULL
  ON CONFLICT (id) DO NOTHING;
UPDATE tokens SET agent = 'agt_' || id WHERE kind = 'personal' AND agent IS NULL AND owner IS NOT NULL;
