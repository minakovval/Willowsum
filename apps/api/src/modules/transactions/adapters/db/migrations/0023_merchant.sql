-- BUD-12@PoC FR 14 (owner decision 2026-12-07, notes № 23, 26; row D4): the merchant of a transaction is determined once
-- from the text the bank gave it and kept on the transaction, so the queue of «До розбору», the name of a record, search
-- and sorting all take it from here (module merchants' `normalizeDescription`, the one function that already names the
-- merchants of the space).
--
-- `merchant_key`: the match key of the merchant (module merchants: letters and digits, lower case) — the same key
-- as `merchants.match_key`, so a rename or a merge of the merchant never touches the transactions. `merchant_source`:
-- where the text came from — `counterparty` (the counterparty column, or the text a file without it was given, IMP/BUD-14
-- FR 19) or `bank_description` (the original description, when there is no counterparty); `none` — there is nothing to
-- take a merchant from («Без мерчанта»: no counterparty and no description, or nothing but numbers once cleaned).
-- Null source — not determined yet: every row written before this migration, a row of the previous code, and a row whose
-- counterparty was changed after (the UPDATE of the row clears it); the application fills them in per space before it
-- reads the queue (`backfillMerchants`), with the same function as the import, so no SQL backfill is needed.
--
-- Expand only: two nullable columns with a CHECK (the previous code writes neither and reads neither), one partial index
-- for the rows still to fill and one for the queue's groups. The table already has row-level security (ARC-03 FR 2).
ALTER TABLE transactions ADD COLUMN merchant_key text CHECK (merchant_key IS NULL OR char_length(merchant_key) BETWEEN 1 AND 200);
ALTER TABLE transactions ADD COLUMN merchant_source text CHECK (merchant_source IN ('counterparty', 'bank_description', 'none'));
ALTER TABLE transactions ADD CONSTRAINT transactions_merchant_check
  CHECK ((merchant_source IN ('counterparty', 'bank_description')) = (merchant_key IS NOT NULL));
CREATE INDEX transactions_merchant_pending ON transactions (household_id) WHERE merchant_source IS NULL;
CREATE INDEX transactions_review_merchant ON transactions (household_id, merchant_key)
  WHERE review = 'queued' AND NOT hidden;
