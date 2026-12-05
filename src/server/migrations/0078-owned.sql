-- What people own, kept where the background work runs and read by every hub (`ownership.ts`, `owned-walk.ts`). It
-- is cut at the first hop: each shared owner a person reaches in one hop (a team, a program) keeps what it reaches
-- below once, however many people reach it, and each person keeps only their first hop. A page reads a person's set
-- with a few indexed reads and never walks.

-- One row a root: a person (`node` 0), or a shared owner at the first-hop node it is reached at. `version` is the pass
-- that last moved its rows, or a person's shared owners; a copy older than `whole` is read whole, since what went
-- before it was let go. `built` is the pass that last walked it whole. `idle` is the pass a pruning found nobody
-- reaching a shared owner at: the next lets it go if still nobody does.
CREATE TABLE IF NOT EXISTS owned_roots (
  id BIGSERIAL PRIMARY KEY,
  node INT NOT NULL,
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 0,
  whole BIGINT NOT NULL DEFAULT 0,
  built BIGINT NOT NULL DEFAULT 0,
  idle BIGINT,
  UNIQUE (node, blueprint, key)
);

-- Each entity a root owns (`owns`, with the roles of the paths that end at it) or is opened to (`opens`, the
-- blueprints a path that opens them ends at it for). A row the root no longer reaches keeps neither, with the pass
-- that let it go, so a reader brings a copy up to date with what moved since its own pass.
CREATE TABLE IF NOT EXISTS owned (
  root BIGINT NOT NULL,
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  owns BOOLEAN NOT NULL,
  roles TEXT[] NOT NULL,
  opens TEXT[] NOT NULL,
  version BIGINT NOT NULL,
  PRIMARY KEY (root, blueprint, key)
);
CREATE INDEX IF NOT EXISTS owned_since ON owned (root, version);

-- The frontier: each entity a root reaches at its own node and at each node of its span that has a node under it. A
-- person's steps past their own entity are the shared owners they reach. A move works out again only what reaches
-- through what moved, from here.
CREATE TABLE IF NOT EXISTS owned_steps (
  root BIGINT NOT NULL,
  node INT NOT NULL,
  blueprint TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (root, blueprint, key, node)
);
CREATE INDEX IF NOT EXISTS owned_steps_at ON owned_steps (node, blueprint, key);

-- Where the keeping stands: the tree the roots are of, the snapshot of the link journal the last pass read, the pass
-- that last moved a root, the next transaction id as that pass read the journal (a write whose own id is below it is
-- in the sets), when a pass last looked, and the pass below which every root is walked whole again: a keeper that
-- could not read the journal for longer than it keeps walks everything afresh, while the sets are still read.
CREATE TABLE IF NOT EXISTS owned_state (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  tree TEXT,
  seen TEXT,
  version BIGINT NOT NULL DEFAULT 0,
  covers TEXT NOT NULL DEFAULT '0',
  looked_at TIMESTAMPTZ,
  rebuild BIGINT NOT NULL DEFAULT 0
);
INSERT INTO owned_state (id) VALUES (true) ON CONFLICT DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS owned_version;

-- Every other hub reads the state again when a pass moves it, as it does a definition.
DROP TRIGGER IF EXISTS definitions_changed ON owned_state;
CREATE TRIGGER definitions_changed AFTER UPDATE ON owned_state FOR EACH STATEMENT EXECUTE FUNCTION orrery_definitions_changed();
