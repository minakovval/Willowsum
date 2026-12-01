-- BUD-14@PoC FR 18 (wave 2 row 244): «Застосувати правила до транзакцій без категорії» — one run of all the enabled rules
-- over the transactions that have no category, each record with its own rules (as an acceptance's run, BUD-21 FR 22).
--
-- Expand only: a column with a default, and two columns that may now be empty (such a run has no one rule or category of
-- its own). The previous code never writes a run like that and reads only the runs it wrote.
ALTER TABLE rule_runs ADD COLUMN uncategorized boolean NOT NULL DEFAULT false;
ALTER TABLE rule_runs ALTER COLUMN rule_id DROP NOT NULL;
ALTER TABLE rule_runs ALTER COLUMN category_id DROP NOT NULL;
