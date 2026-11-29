-- BUD-01@PoC FR 4, AC1, AC9–AC11 (wave 2 row 20, import part): what an imported transaction keeps of the bank's own
-- classification — the category the statement printed (`bank_category`, text as the bank wrote it) and the merchant
-- category code (`mcc`, four digits). Module categorization reads them through the rule inputs when `transactions.created`
-- is handled (priority «категорія банку» > «словник ключових слів і MCC»). Written by the apply step only; the user's
-- edits never touch them. Rows imported before this migration keep null (no backfill).
--
-- Expand only: two nullable columns, no constraint (the application keeps the text one line of at most 100 characters
-- and the code four digits; the previous code writes neither), no index (read by the row's key). The columns hold
-- the space's data and sit in the table that already has row-level security on household_id (ARC-03 FR 2).
ALTER TABLE transactions ADD COLUMN bank_category text;
ALTER TABLE transactions ADD COLUMN mcc text;

-- BUD-01@PoC AC10: «остання ручна категорія мерчанта» finds the transactions of a merchant by their counterparties,
-- with no cap on how many manual changes lie between. Expand only: an index (not a constraint).
CREATE INDEX transactions_by_counterparty ON transactions (household_id, counterparty) WHERE counterparty IS NOT NULL;
