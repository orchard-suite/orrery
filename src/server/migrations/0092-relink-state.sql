-- Where the last re-link pass stopped reading the link journal, the model it ran on, and when it last re-linked
-- everything: a hub that starts takes up from there.
CREATE TABLE IF NOT EXISTS relink_state (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
  model TEXT NOT NULL,
  horizon TEXT NOT NULL,
  looked_at TIMESTAMPTZ NOT NULL,
  all_at TIMESTAMPTZ NOT NULL
);
