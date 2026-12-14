-- BUD-21@main-flows FR 11, FR 12 (G7 part 3): an acceptance of rules «з історії» recorded for «Відмінити» — the rules it
-- wrote and, when it applied them to existing transactions, its run. Undo: within 7 days, once (`undone_at`).
--
-- Expand only: a new table; earlier code never reads or writes it (its acceptances leave no row, so they have no
-- «Відмінити» of the rules). Row-level security on household_id is added by the migration runner (ARC-03 FR 2).
CREATE TABLE history_acceptances (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  derivation_id uuid NOT NULL,
  actor_account_id uuid NOT NULL,
  rule_ids uuid[] NOT NULL,
  run_id uuid,
  created_at timestamptz NOT NULL,
  undone_at timestamptz,
  PRIMARY KEY (household_id, id)
);
