-- IMP-17@PoC FR 3, FR 4 (review round 1 of #876, lead decision 2026-12-01): the balance step of an applied batch, one row per
-- file that printed a closing balance — kept with the batch, so the step never depends on the apply's response and a
-- batch's rollback knows what to give back. Written in the apply's transaction together with its job
-- (`import-sessions.statement-balance`, queue 0002); the job reads the row, hands the figures to the account and records
-- the outcome here.
--
-- `choice`: the user's answer («update» — «Застосувати й оновити залишок», «keep» — «без оновлення»; null — the figures
-- agreed). `closing` is a decimal string in the currency's units (never a float). `state`: pending → done, or refused
-- (a permanent refusal of the account, `refusal` names its class only), or cancelled (rolled back before it ran); after a
-- rollback of a done step: reverted, or revert-skipped (the person changed the adjustment since, or the account refused).
-- `before_*` — the adjustment in effect before the step (recorded before the account is touched), `after_*` — as the step
-- left it; amounts are decimal strings, `before_recorded` tells «none» from «not read yet». Ids, dates and amounts only,
-- never a file's content.
--
-- Expand only: a new table; the previous code never reads or writes it. Row-level security on household_id is added by
-- the migration runner (ARC-03 FR 2). The table goes with its batch (ON DELETE CASCADE).
CREATE TABLE statement_steps (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  batch_file_id uuid NOT NULL,
  account_id uuid NOT NULL,
  currency text NOT NULL,
  statement_end date NOT NULL,
  closing text NOT NULL,
  choice text CHECK (choice IN ('update', 'keep')),
  actor_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'done', 'refused', 'cancelled', 'reverted', 'revert-skipped')),
  refusal text,
  before_recorded boolean NOT NULL DEFAULT false,
  before_amount text,
  before_date date,
  after_amount text,
  after_date date,
  PRIMARY KEY (household_id, batch_id, batch_file_id),
  -- Checked at commit: a load of whole tables in name order (the synthetic data) writes this table before batches.
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
