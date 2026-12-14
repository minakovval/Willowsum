-- IMP-16@main-flows FR 3 (owner, 2026-12-14, #1782): the currencies (wallets) a batch added to existing accounts.
--
-- `batch_added_wallets`: one row for each wallet the apply of a batch is about to add to an account of the space that
-- already existed (the file has rows in a currency the account has no wallet for), written before the rows are, so a
-- write that fails after the wallet was made (another database, no shared transaction) still leaves the record.
-- «Скасувати імпорт» reads it: a wallet the row names goes away when it has no other records. A row whose wallet does
-- not exist (the write stopped before it was made, or the account does not take it) names nothing. It goes with its
-- batch (ON DELETE CASCADE).
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE batch_added_wallets (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  account_id uuid NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z][A-Z0-9]{2,9}$'),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, batch_id, account_id, currency),
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX batch_added_wallets_by_account ON batch_added_wallets (household_id, account_id);
