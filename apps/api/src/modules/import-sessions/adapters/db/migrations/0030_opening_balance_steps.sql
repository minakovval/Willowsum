-- IMP-08@main-flows FR 8, FIN-01@main-flows FR 2 (issue #2687): a balance the person gave that the apply could not set,
-- the journal not having taken a large file's rows yet — one row per account and currency of the batch, written in the
-- transaction that finishes the apply together with its job (`import-sessions.opening-balance`, queue 0002). The job
-- hands the figure to module accounts and records the outcome here.
--
-- `amount`: the figure as typed, a decimal string (never a float). `state`: pending → done, refused (`refusal` names the
-- class only), superseded (the person or a newer batch has said the balance since) or cancelled (rolled back first).
-- `said_at` — when the apply started, `said_day` — the space's «today» then, `operations` — the sum of the account's
-- operations in the currency as it was then (a decimal string): the figure is set only over a journal that holds exactly
-- that. `expected_state` / `after_state` — module accounts' mark of what was said about the balance before and after the
-- step (ids and a flag, no amounts). Never a file's content.
--
-- Expand only: a new table; the previous code never reads or writes it. Row-level security on household_id is added by
-- the migration runner (ARC-03 FR 2). The table goes with its batch (ON DELETE CASCADE).
CREATE TABLE opening_balance_steps (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  account_id uuid NOT NULL,
  currency text NOT NULL,
  amount text NOT NULL,
  actor_id uuid NOT NULL,
  said_at timestamptz NOT NULL,
  said_day date,
  operations text,
  expected_state text,
  after_state text,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'done', 'refused', 'superseded', 'cancelled')),
  refusal text,
  PRIMARY KEY (household_id, batch_id, account_id, currency),
  -- Checked at commit: a load of whole tables in name order (the synthetic data) writes this table after batches.
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
-- A newer batch's apply looks for the older steps of the same account and currency.
CREATE INDEX opening_balance_steps_by_wallet ON opening_balance_steps (household_id, account_id, currency);
