-- Summary snapshots, state per space and kind (ARC-10@accounts FR 2; C11 part 2). The pre-computed value itself comes
-- with the calculators (part 2b); this table holds what the refresh job needs: whether the snapshot is stale, since
-- when (the first change the snapshot has not covered: the 5-minute deadline counts from it), and the latest change
-- (tells a recomputation whether a change arrived while it ran). Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2); the module role gets SELECT, INSERT, UPDATE and DELETE by default.
CREATE TABLE snapshot_states (
  household_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('net-worth', 'history', 'report')),
  stale_since timestamptz,
  changed_at timestamptz,
  computed_at timestamptz,
  PRIMARY KEY (household_id, kind),
  -- Stale means «a change is not covered yet», and then both times are known; current means neither.
  CHECK ((stale_since IS NULL) = (changed_at IS NULL)),
  CHECK (stale_since IS NULL OR stale_since <= changed_at)
);
CREATE INDEX snapshot_states_stale ON snapshot_states (household_id, stale_since) WHERE stale_since IS NOT NULL;
