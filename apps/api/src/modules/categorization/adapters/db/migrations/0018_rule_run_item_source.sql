-- BUD-14@PoC FR 18 (owner, 2026-12-31): «Поставити категорії транзакціям без категорії» also takes the sources of the
-- import where no rule gives a category — «як раніше», «з банку», «за словником» (BUD-01 FR 4).
--
-- `category_source`: the source the record's category comes from; null — a rule's (`rule_id`), as every record so far.
--
-- Expand only: a nullable column. The previous code does not write it; a record with it has no `rule_id`, which that
-- code takes as a rule that is gone: it leaves the transaction as it is.
ALTER TABLE rule_run_items ADD COLUMN category_source text
  CHECK (category_source IN ('merchant', 'bank', 'dictionary'));
