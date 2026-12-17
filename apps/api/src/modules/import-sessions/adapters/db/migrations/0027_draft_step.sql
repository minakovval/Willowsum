-- IMP-08@main-flows FR 2, AC22 (issue #1615): the wizard step an import draft was left on.
--
-- `batch_draft_steps`: one row for a batch, written when the person moves between steps of the wizard («×» on
-- «Категорії» keeps the draft on «Категорії»). A batch with no row is on «files». It goes with its batch.
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE batch_draft_steps (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('files', 'accounts', 'categories', 'review', 'result')),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, batch_id),
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
