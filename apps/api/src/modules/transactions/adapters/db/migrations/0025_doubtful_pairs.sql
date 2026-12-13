-- IMP-04@main-flows FR 7, AC12 (G5 part 3): the doubtful pairs of an import — a statement row written beside a transaction
-- of the account that is not a sure match (a date beyond ±3 days, another amount, a refund, a transfer): both stay, the
-- pair waits for the person's decision («Лишилось вирішити» of the batch, `GET /v1/duplicate-proposals?batchId=`).
--
-- One row for a pair, in the order of its ids. `reason` is the plan's reason (`date`, `amount`, `refund`, `transfer`,
-- `ambiguous`); `amount_difference` — for `amount`, the second's amount minus the first's, in the currency of both (never
-- a float). `import_batch_id` — the batch whose apply wrote the pair. A pair is open while both transactions are shown
-- (not hidden, merged, rolled back); «Не дубль» (`duplicate_dismissals`) closes it, a merge hides a side. Gone with
-- either transaction (ON DELETE CASCADE, as `duplicate_dismissals`).
-- Expand only: a new table; earlier code never reads or writes it, so «old code + new schema» is unchanged. Row-level
-- security on household_id is added by the migration runner (ARC-03 FR 2).
CREATE TABLE doubtful_pairs (
  household_id uuid NOT NULL,
  first_id uuid NOT NULL,
  second_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('date', 'amount', 'ambiguous', 'refund', 'transfer')),
  amount_difference numeric(38, 18),
  import_batch_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (household_id, first_id, second_id),
  CHECK (first_id < second_id),
  CHECK ((reason = 'amount') = (amount_difference IS NOT NULL)),
  FOREIGN KEY (household_id, first_id) REFERENCES transactions (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, second_id) REFERENCES transactions (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX doubtful_pairs_by_second ON doubtful_pairs (household_id, second_id);
CREATE INDEX doubtful_pairs_by_batch ON doubtful_pairs (household_id, import_batch_id);
