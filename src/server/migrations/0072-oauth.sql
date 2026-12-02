-- The hub as the authorization server for its own /mcp (ORY-2006): a client registers itself, a person approves it in
-- the browser, and the client trades the code for an access token and a refresh token the hub issues. Each grant
-- signs in one agent of its person, so disconnecting the agent ends the grant. Codes and tokens are kept as hashes.
ALTER TABLE agents DROP CONSTRAINT IF EXISTS agents_via_check;
ALTER TABLE agents ADD CONSTRAINT agents_via_check CHECK (via IN ('key', 'issuer', 'oauth'));
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_grants (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  agent TEXT NOT NULL,
  access_hash TEXT NOT NULL UNIQUE,
  access_expires_at TIMESTAMPTZ NOT NULL,
  refresh_hash TEXT NOT NULL UNIQUE,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS oauth_grants_client ON oauth_grants(client_id);
