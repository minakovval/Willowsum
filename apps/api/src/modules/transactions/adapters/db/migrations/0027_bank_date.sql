-- IMP-04@PoC AC2, FR 1, FR 4 (#1705): the date the bank's file printed for an imported transaction, kept apart from the
-- date the person sees and edits (`occurred_on`). The duplicate key and the candidate window of the import plan read it,
-- so changing the date of a merged transaction does not let the same bank row import again as a new one.
--
-- Null — no bank date: a manual transaction, and an imported one written by the code before this migration (read at
-- `occurred_on`, as before). Existing imported rows are backfilled from `occurred_on`, which is what the bank gave them.
--
-- Expand only: one nullable column; the previous code never reads or writes it and every row it writes (null) is read
-- at `occurred_on`, so «old code + new schema» is unchanged. The index is on the expression the window reads, so the
-- plan stays on an index by account and date.
ALTER TABLE transactions ADD COLUMN bank_date date
  CHECK (bank_date IS NULL OR source = 'imported');
UPDATE transactions SET bank_date = occurred_on WHERE source = 'imported' AND bank_date IS NULL;
CREATE INDEX transactions_by_bank_date ON transactions (household_id, account_id, (COALESCE(bank_date, occurred_on)));
