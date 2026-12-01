-- «Застосувати без оновлення залишку» (IMP-17@PoC FR 4, AC3): the closing balance of the statement that was applied
-- while the account's balance differed from it, kept on the currency until the next reconciled statement closes the
-- difference (or an adjustment / a transaction makes the balances agree: the difference is read, never stored).
-- Expand: two nullable columns without defaults; the previous code never names them. The balance is a decimal string
-- (never a float), the date is the statement's end.
ALTER TABLE subaccounts ADD COLUMN statement_balance text;
ALTER TABLE subaccounts ADD COLUMN statement_balance_on date;
