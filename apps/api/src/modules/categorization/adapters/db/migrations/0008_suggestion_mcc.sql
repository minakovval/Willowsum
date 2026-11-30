-- BUD-21@PoC FR 32: the extra check of a suggestion — the most frequent MCC of its agreeing rows and how many of them
-- have it. Expand only: two nullable columns; earlier code never reads them. Never a condition of a rule.
ALTER TABLE history_suggestions
  ADD COLUMN mcc_code text CHECK (mcc_code ~ '^[0-9]{4}$'),
  ADD COLUMN mcc_rows integer CHECK (mcc_rows >= 1),
  ADD CONSTRAINT history_suggestions_mcc_both CHECK ((mcc_code IS NULL) = (mcc_rows IS NULL));
