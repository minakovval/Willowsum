-- ws:contract 0001_transaction_categories.sql the check on source only widens ('file' is added, every earlier value still passes)
-- (also widens) 0004_rule_runs.sql the check on result only widens ('file' is added, every earlier value still passes)
-- (also widens) 0007_carried_categories.sql the check on before_source only widens ('file' is added, every earlier value still passes)
-- BUD-01@main-flows FR 4 (G6): «з файлу» — the category of the user's own table, matched on the step «Категорії» — is a
-- source of its own, `file`, between `manual` and `rule`. The checks only widen: every row the previous code wrote still
-- passes (ARC-03 FR 4, old code + new schema). A rule run's item that kept such a category has the result `file`
-- («Пропущено: з файлу», BUD-14@main-flows п. 8).
ALTER TABLE transaction_categories DROP CONSTRAINT transaction_categories_source_check;
ALTER TABLE transaction_categories ADD CONSTRAINT transaction_categories_source_check
  CHECK (source IN ('manual', 'file', 'rule', 'merchant', 'bank', 'dictionary', 'none'));

ALTER TABLE rule_run_items DROP CONSTRAINT rule_run_items_result_check;
ALTER TABLE rule_run_items ADD CONSTRAINT rule_run_items_result_check
  CHECK (result IN ('pending', 'changed', 'unchanged', 'manual', 'file', 'unavailable'));

ALTER TABLE carried_categories DROP CONSTRAINT carried_categories_before_source_check;
ALTER TABLE carried_categories ADD CONSTRAINT carried_categories_before_source_check
  CHECK (before_source IN ('manual', 'file', 'rule', 'merchant', 'bank', 'dictionary', 'none'));
