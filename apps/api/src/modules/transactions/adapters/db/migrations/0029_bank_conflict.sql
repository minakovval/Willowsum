-- FIN-03@accounts FR 44, edge case 3: the bank's completed row of an already merged «в обробці» transaction.
-- `superseded_by_bank`: the earlier version of the bank's row, merged into the completed one when the records merged into
-- it moved there; «Роз'єднати» never gives it back (the operation would count twice).
-- `edited_amount`, `edited_date`: the amount and date the person had set by hand that the bank's completed row differs
-- from — the conflict shown while the row is in «До розбору»; the money is the bank's.
-- Expand only: columns with a default or nullable. Earlier code neither writes nor reads them.
ALTER TABLE transactions ADD COLUMN superseded_by_bank boolean NOT NULL DEFAULT false;
ALTER TABLE transactions ADD COLUMN edited_amount numeric(38, 18) CHECK (edited_amount <> 0);
ALTER TABLE transactions ADD COLUMN edited_currency text CHECK (edited_currency ~ '^[A-Z][A-Z0-9]{2,9}$');
ALTER TABLE transactions ADD COLUMN edited_date date;
ALTER TABLE transactions ADD CONSTRAINT transactions_edited_pair
  CHECK ((edited_amount IS NULL) = (edited_currency IS NULL));
