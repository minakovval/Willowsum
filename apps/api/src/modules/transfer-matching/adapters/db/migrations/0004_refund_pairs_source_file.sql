-- ws:contract 0001_refund_pairs.sql the check on before_source only widens ('file' is added, every earlier value still passes)
-- BUD-01@main-flows FR 4 (G6): a refund pair keeps the category source its refund had before the pair; «з файлу» (`file`)
-- is now one of the category sources (module categorization). Only widens: old code + new schema (ARC-03 FR 4).
ALTER TABLE refund_pairs DROP CONSTRAINT refund_pairs_before_source_check;
ALTER TABLE refund_pairs ADD CONSTRAINT refund_pairs_before_source_check
  CHECK (before_source IN ('manual', 'file', 'rule', 'merchant', 'bank', 'dictionary', 'none'));
