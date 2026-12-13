-- IMP-16@main-flows FR 3, issue #1653 item 2 (G4): the opening balance an account had BEFORE the batch set it.
--
-- `batch_opening_balances`: one row for each currency of each account a batch gave a balance for today (made by the
-- batch or «Це мій наявний»), written before the balance is set — `before_figure` is the live «Початковий залишок» then,
-- decimal text in the journal's sign, or NULL when there was none. «Скасувати імпорт» puts it back (NULL: zero). A row
-- already there stays (a retried apply must not record the figure the first try set). It goes with its batch.
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE batch_opening_balances (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  account_id uuid NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  before_figure text CHECK (before_figure IS NULL OR before_figure ~ '^-?[0-9]+(\.[0-9]+)?$'),
  -- The live figure right after the batch set it (NULL with `after_at` set: no live event); the cancel puts `before`
  -- back only while the figure is still this one — a balance the person or a later batch set since stays.
  after_figure text CHECK (after_figure IS NULL OR after_figure ~ '^-?[0-9]+(\.[0-9]+)?$'),
  after_at timestamptz,
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, batch_id, account_id, currency),
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
