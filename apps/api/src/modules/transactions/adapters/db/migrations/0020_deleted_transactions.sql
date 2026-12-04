-- DS-03@PoC AC10, server part (wave 4 row 22, the first point of #1041): «Відмінити» in the toast after «Видалити» of a transaction
-- entered by hand. Deleting stays a deletion (FIN-03 FR 16): the row leaves `transactions` and its journal event is
-- reversed, so no list, total, balance, budget or report ever reads it. For the toast's window only, the deleted row is
-- kept here as it was — with the parts of its split and its «Не дубль» / «Не пара» pairs — so «Відмінити» puts it back
-- (its journal event posted again). Then it is erased: by its job `transactions.erase-deleted` at `restorable_until`,
-- and by the daily recovery for any left behind (lead decision 2026-12-04, wave-4.md: no recycle bin; a deleted
-- transaction is not kept longer than the toast's window).
--
-- Expand only: a new table; earlier code never reads or writes it (an earlier process deletes without keeping a copy,
-- and «Відмінити» of such a deletion answers 404). Row-level security on household_id is added by the migration runner
-- (ARC-03 FR 2).
CREATE TABLE deleted_transactions (
  household_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  -- The row's version when it was deleted; the job erases only this copy, never a later deletion's.
  version integer NOT NULL CHECK (version >= 1),
  -- The row of `transactions` as `to_jsonb` gave it (generated columns left out), the rows of `transaction_parts`,
  -- `duplicate_dismissals` and `transfer_dismissals` it had. The same data as the table it came from, never logged.
  row_data jsonb NOT NULL CHECK (jsonb_typeof(row_data) = 'object'),
  parts jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(parts) = 'array'),
  duplicate_dismissals jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(duplicate_dismissals) = 'array'),
  transfer_dismissals jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(transfer_dismissals) = 'array'),
  deleted_by uuid NOT NULL,
  deleted_at timestamptz NOT NULL,
  restorable_until timestamptz NOT NULL CHECK (restorable_until > deleted_at),
  -- FIN-03 FR 35: the hidden copies the deletion showed again ([{ transactionId, version }]); «Відмінити» hides each
  -- again if it is unchanged since, so the balance is as before the deletion.
  shown_copies jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(shown_copies) = 'array'),
  PRIMARY KEY (household_id, transaction_id)
);

-- The daily recovery erases what its job left behind.
CREATE INDEX deleted_transactions_by_deadline ON deleted_transactions (household_id, restorable_until);
