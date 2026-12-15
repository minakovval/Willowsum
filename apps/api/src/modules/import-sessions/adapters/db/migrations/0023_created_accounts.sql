-- IMP-08@main-flows FR 8, IMP-16@main-flows FR 3 (G3 part 1, wave 8 row 6): the accounts a batch made.
--
-- `batch_created_accounts`: one row for each account the apply of a batch made from a file's data («Створити рахунок»),
-- written before the account is (the id is derived from the batch, file and account key, so a retried apply finds it).
-- G4's «Скасувати імпорт» reads it to know which accounts the import made; an account the row names that does not
-- exist (the apply stopped before it was made) is no account. It goes with its batch (ON DELETE CASCADE).
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2).
CREATE TABLE batch_created_accounts (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  file_id uuid NOT NULL,
  -- The account's key in the file (`a0`…), or `own` — the file's only account.
  account_key text NOT NULL CHECK (account_key ~ '^(a[0-9]{1,3}|own)$'),
  account_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, batch_id, file_id, account_key),
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX batch_created_accounts_by_account ON batch_created_accounts (household_id, account_id);
