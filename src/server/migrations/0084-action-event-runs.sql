-- The run each event started of each action it names, kept once a pair: an event delivered again finds its run here
-- and starts nothing (`triggers.ts`).
CREATE TABLE IF NOT EXISTS action_event_runs (
  action TEXT NOT NULL,
  event TEXT NOT NULL,
  run TEXT NOT NULL,
  type TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (action, event)
);
