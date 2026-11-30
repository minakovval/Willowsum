-- IMP-16@PoC FR 7, AC3 (lead decision 2026-11-29, docs/decisions/log/2026-11-29-imp16-gaps.md): the rows an applied batch
-- skipped as duplicates of the transactions of another import batch. After that batch is rolled back, the rows are
-- written from the later batch's sealed parse as its own transactions (a job of the import-sessions queue,
-- `import-sessions.restore-skipped`), so the operations do not vanish and the balance agrees with the statement.
--
-- One row per skipped row of the later batch (`batch_id`, `batch_file_id`, `row_number`: the key of the row in its file;
-- the row's text and amounts are never kept here, they are read from the sealed parse). `of_transaction_id` and
-- `of_batch_id` name the transaction (module transactions) the row duplicated and the batch it belongs to — ids only.
-- `restored_at`: the row was written after the rollback. The table goes with its batch (ON DELETE CASCADE).
--
-- Expand only: a new table; the previous code never reads or writes it. Row-level security on household_id is added by
-- the migration runner (ARC-03 FR 2).
CREATE TABLE skipped_rows (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  batch_file_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number >= 1),
  account_id uuid NOT NULL,
  of_transaction_id uuid NOT NULL,
  of_batch_id uuid NOT NULL,
  restored_at timestamptz,
  PRIMARY KEY (household_id, batch_id, batch_file_id, row_number),
  -- Checked at commit: a load of whole tables in name order (the synthetic data) writes this table before batches.
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
-- The rows still to restore after the rollback of `of_batch_id`.
CREATE INDEX skipped_rows_by_original ON skipped_rows (household_id, of_batch_id) WHERE restored_at IS NULL;
