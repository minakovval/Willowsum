-- FIN-03@poc FR 24, edge case «Роз'єднання … з їхніми початковими полями»: on the bank's «Очікує» row merged by
-- «Об'єднати» — what went over from it to the «Проведена» one, so «Роз'єднати» takes off only that and puts back what it
-- replaced: {"into", "fields", "tagIds", "byHand", "counterparty", "description"}. No amounts. `into` — the row it went to: a record
-- about another one is ignored. Null — nothing recorded (merged by an import or before this migration): nothing is taken off.
-- Expand only: one nullable column; earlier code neither writes nor reads it.
ALTER TABLE transactions ADD COLUMN merge_carried jsonb
  CHECK (merge_carried IS NULL OR (source = 'imported' AND jsonb_typeof(merge_carried) = 'object'));
