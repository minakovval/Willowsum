-- BUD-21@PoC FR 32: the extra check of a suggestion — the most frequent MCC of its agreeing rows and how many of them
-- have it. Expand only: two nullable columns; earlier code never reads them. Never a condition of a rule.
-- The pairing rule (both set or both null) is a column CHECK of the new column, not ADD CONSTRAINT (ARC-03 FR 4).
ALTER TABLE history_suggestions
  ADD COLUMN mcc_code text CHECK (mcc_code ~ '^[0-9]{4}$'),
  ADD COLUMN mcc_rows integer CHECK ((mcc_rows IS NULL) = (mcc_code IS NULL) AND (mcc_rows IS NULL OR mcc_rows >= 1));
